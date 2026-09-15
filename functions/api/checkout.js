/* Via Mia — checkout (Cloudflare Pages Function)
 *
 * Lives at POST /api/checkout on your own domain (no separate deploy, no CORS).
 * Handles two payment methods, selected by the client via `paymentMethod`:
 *
 *   'card'  (default) — Stripe PaymentIntents. Recommended flow for an
 *           inline (non-redirect) card field:
 *             Browser: user fills cart + info, clicks Pay
 *             Here:    recompute the total (never trust the client), create
 *                      a PaymentIntent with Stripe, return its client_secret
 *             Browser: Stripe.js mounts a Card Element, then
 *                      stripe.confirmCardPayment(clientSecret, {...})
 *                      confirms the charge directly against Stripe (card
 *                      data never touches this Function)
 *
 *   'later' — "Pay at counter" (pickup) / "Pay upon delivery" (delivery).
 *           No card, no Stripe call at all — the order is written straight
 *           to the POS-bridge queue as status:'paid' so it reaches the POS
 *           immediately, but the bridge (Import-OnlineOrders.ps1) skips the
 *           payment-row insert for these, so the order shows an OPEN/UNPAID
 *           balance in Order Entry until staff or the driver settles it.
 *           Name/phone/email (and address for delivery) are required on the
 *           client for every order regardless of payment method — for this
 *           path that's the only thing standing between a real order and a
 *           prank/no-show one, since no card is charged up front.
 *
 * Required secret (Cloudflare Pages -> Settings -> Environment variables, ENCRYPTED):
 *   STRIPE_SECRET_KEY = sk_test_xxxx   (live: sk_live_...) - only needed for
 *   the 'card' path; 'later' orders never touch Stripe.
 * Optional: TAX_RATE (default 0.10), DELIVERY_FEE (default 4)
 *
 * POS bridge: on success this stashes the order into PENDING_ORDERS KV for
 * the store's Import-OnlineOrders.ps1 script. 'card' orders go in as
 * 'awaiting_payment' - stripe-webhook.js flips them to 'paid' once Stripe
 * confirms the charge. 'later' orders go straight in as 'paid' (meaning
 * "confirmed and ready for the POS", not "money collected" - the bridge
 * tells those two cases apart via `paymentMethod`, see Import-OnlineOrders.ps1).
 * See pending-orders.js for the rest of the pipeline.
 */

import { getStoreHoursStatus, validateScheduledOrder } from '../_lib/hours.js';

const STRIPE_API = 'https://api.stripe.com/v1/payment_intents';

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); }
  catch { return json({ error: 'Invalid JSON' }, 400); }

  const { items, orderType, customer } = body || {};
  const paymentMethod = body && body.paymentMethod === 'later' ? 'later' : 'card';
  // Free-text note for the whole order (e.g. "ring doorbell", "extra napkins") -
  // optional, capped well under the POS's own Comments column limit (150 chars,
  // shared with the payment-method flag prepended in the bridge) so nothing
  // gets silently truncated there.
  const orderNotes = (body && typeof body.orderNotes === 'string' ? body.orderNotes : '').trim().slice(0, 120);

  // Optional: customer scheduled a future pickup/delivery time instead of
  // ASAP. Sent as plain "YYYY-MM-DD" / "HH:MM" (24h) meaning PACIFIC
  // wall-clock time (see ../_lib/hours.js) - never trust/interpret these in
  // the customer's own timezone. Validated here (server-authoritative, same
  // pattern as the hours/offline checks above); the bridge
  // (Import-OnlineOrders.ps1) turns a valid one into a Future/Time-status
  // POS order using the exact same mechanism the POS's own "Time Order"
  // screen already uses, so it prints automatically at the right moment
  // with zero POS changes. Parsed BEFORE the "are we open right now" check
  // below, since a scheduled order deliberately does not need us to be open
  // right now - only ASAP orders do.
  const scheduledDateRaw = body && typeof body.scheduledDate === 'string' ? body.scheduledDate.trim() : '';
  const scheduledTimeRaw = body && typeof body.scheduledTime === 'string' ? body.scheduledTime.trim() : '';
  let scheduledFor = null;
  if (scheduledDateRaw || scheduledTimeRaw) {
    const check = validateScheduledOrder(scheduledDateRaw, scheduledTimeRaw, null, orderType);
    if (!check.ok) {
      return json({ error: check.error }, 400);
    }
    scheduledFor = { date: scheduledDateRaw, time: scheduledTimeRaw, promiseTimestamp: check.promiseTimestamp };
  }

  // Refuse an ASAP order outside business hours (see ../_lib/hours.js) - a
  // SCHEDULED order is exempt, since the customer isn't asking us to start
  // on it right now. Client-side already warns/blocks via the same polled
  // status before this is ever called; this is the backstop, since JS can
  // be bypassed or stale by the time someone clicks Pay.
  const hours = getStoreHoursStatus(null, orderType);
  if (hours.disabled) {
    return json({ error: hours.message, closedForHours: true }, 503);
  }
  if (!scheduledFor) {
    if (!hours.openNow) {
      return json({ error: hours.message, closedForHours: true }, 503);
    }
  }

  // Refuse to take (and definitely never charge for) an order the store
  // cannot currently receive - see store-status.js for what "online" means.
  // Applies even to scheduled orders - if the bridge itself has no
  // internet, it cannot promise it will even see this order to relay to the
  // POS in time. Client-side already warns/blocks via the same check before
  // this is ever called; this is the backstop that actually prevents a
  // charge, since JS can be bypassed or simply stale by the time someone
  // clicks Pay.
  if (env.PENDING_ORDERS) {
    const lastSeen = await env.PENDING_ORDERS.get('store:heartbeat');
    if (!lastSeen) {
      return json({
        error: 'Sorry, this store cannot take online orders right now. Please call the store directly to place your order.',
        storeOffline: true
      }, 503);
    }
  }
  if (!Array.isArray(items) || items.length === 0) {
    return json({ error: 'Cart is empty' }, 400);
  }
  // "Pay later" still requires real contact info - it's the only fraud
  // check standing between this and a prank order, since no card is charged.
  if (paymentMethod === 'later') {
    if (!customer || !customer.name || !customer.phone || !customer.email) {
      return json({ error: 'Name, phone, and email are required.' }, 400);
    }
    if (orderType === 'delivery' && !customer.address) {
      return json({ error: 'Delivery address is required.' }, 400);
    }
  }
  if (paymentMethod === 'card' && !env.STRIPE_SECRET_KEY) {
    return json({ error: 'Server not configured (missing STRIPE_SECRET_KEY)' }, 500);
  }

  // ── Recompute the total from the submitted lines (server-authoritative) ──
  // Same for both payment methods - an unpaid order still needs a correct
  // total for staff to actually collect at the counter or on delivery.
  let subtotalCents = 0;
  for (const line of items) {
    const qty = Math.max(0, parseInt(line.qty, 10) || 0);
    const priceCents = Math.round(Number(line.price) * 100);
    if (!qty || !priceCents || priceCents > 30000) {
      return json({ error: 'Invalid cart line' }, 400);
    }
    subtotalCents += priceCents * qty;
  }
  if (subtotalCents <= 0 || subtotalCents > 200000) {
    return json({ error: 'Order total out of range' }, 400);
  }

  // Delivery-only minimum order (food subtotal, before tax/delivery fee) -
  // pickup has no minimum. Server-authoritative like everything else here;
  // the client checks this too for a nicer UX, but this is what actually
  // stops a below-minimum delivery order regardless of what the client sends.
  const deliveryMinimumCents = Math.round(Number(env.DELIVERY_MINIMUM || '22') * 100);
  if (orderType === 'delivery' && subtotalCents < deliveryMinimumCents) {
    return json({
      error: `Minimum order for delivery is $${(deliveryMinimumCents / 100).toFixed(2)}. ` +
             `Please add more items, or switch to pickup.`
    }, 400);
  }

  const taxRate = Number(env.TAX_RATE || '0.10');
  const deliveryFeeCents = orderType === 'delivery'
    ? Math.round(Number(env.DELIVERY_FEE || '4') * 100)
    : 0;
  const taxCents = Math.round((subtotalCents + deliveryFeeCents) * taxRate);
  const totalCents = subtotalCents + deliveryFeeCents + taxCents;

  if (paymentMethod === 'later') {
    return await handlePayLater({ env, orderType, customer, items, orderNotes, scheduledFor, subtotalCents, deliveryFeeCents, taxCents, totalCents });
  }
  return await handleCardPayment({ env, orderType, customer, items, orderNotes, scheduledFor, subtotalCents, deliveryFeeCents, taxCents, totalCents });
}

// ── 'card' path: create a Stripe PaymentIntent ────────────────────────────
async function handleCardPayment({ env, orderType, customer, items, orderNotes, scheduledFor, subtotalCents, deliveryFeeCents, taxCents, totalCents }) {
  const auth = 'Bearer ' + env.STRIPE_SECRET_KEY;
  const form = new URLSearchParams();
  form.set('amount', String(totalCents));
  form.set('currency', 'usd');
  form.set('payment_method_types[]', 'card');

  // Description shows at a glance in the Stripe dashboard payment list, e.g.
  //   "Via Mia pickup — Jane Doe (408-555-1212)"
  var who = '';
  if (customer && customer.name) who = ' — ' + customer.name;
  if (customer && customer.phone) who += ' (' + customer.phone + ')';
  var description = ('Via Mia ' + (orderType || 'pickup') + who + (scheduledFor ? ' [SCHEDULED ' + scheduledFor.date + ' ' + scheduledFor.time + ']' : '')).slice(0, 250);
  form.set('description', description);

  if (customer) {
    if (customer.email) form.set('metadata[email]', customer.email);
    if (customer.name) form.set('metadata[name]', customer.name);
    if (customer.phone) form.set('metadata[phone]', customer.phone);
    form.set('metadata[orderType]', orderType || 'pickup');
    if (orderType === 'delivery' && customer.address) {
      form.set('metadata[address]', customer.address);
    }
  }

  // Itemized order (with pizza crust/sauce/who-for/notes) into metadata so the
  // kitchen can read the full order off the Stripe dashboard payment.
  form.set('metadata[order]', formatOrderLines(items).join(' | ').slice(0, 490));

  let res, data;
  try {
    res = await fetch(STRIPE_API, {
      method: 'POST',
      headers: {
        'Authorization': auth,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: form.toString()
    });
    data = await res.json();
  } catch (e) {
    return json({ error: 'Payment gateway unreachable' }, 502);
  }

  if (!res.ok || (data && data.error)) {
    const msg = (data && data.error && data.error.message) || 'Could not start payment';
    return json({ error: msg }, 402);
  }

  // ── Stash the order for the store POS bridge ──────────────────────────────
  // The card isn't actually charged yet (that happens client-side next, via
  // stripe.confirmCardPayment), so this is written as 'awaiting_payment'.
  // stripe-webhook.js flips it to 'paid' once Stripe confirms
  // payment_intent.succeeded; pending-orders.js (polled by the store's
  // Import-OnlineOrders.ps1 bridge) only ever serves 'paid' entries.
  // Never let a KV hiccup break the customer's checkout.
  if (env.PENDING_ORDERS) {
    try {
      await env.PENDING_ORDERS.put(data.id, JSON.stringify({
        id: data.id,
        status: 'awaiting_payment',
        paymentMethod: 'card',
        orderType: orderType || 'pickup',
        items,
        orderNotes,
        scheduledFor,
        customer: customer || {},
        subtotalCents,
        deliveryFeeCents,
        taxCents,
        totalCents,
        createdAt: new Date().toISOString()
      }), { expirationTtl: 86400 });
    } catch (e) { /* order just won't auto-reach the POS; not fatal to checkout */ }
  }

  return json({ success: true, clientSecret: data.client_secret, amount: totalCents });
}

// ── 'later' path: no card, no Stripe - straight to the POS bridge, unpaid ──
async function handlePayLater({ env, orderType, customer, items, orderNotes, scheduledFor, subtotalCents, deliveryFeeCents, taxCents, totalCents }) {
  // 'po_' prefix (Pay-later Order) makes these visually distinct from Stripe's
  // 'pi_' ids at a glance - e.g. in the Import-OnlineOrders.ps1 logs.
  const id = 'po_' + Date.now().toString(36) + '_' + crypto.randomUUID().slice(0, 8);

  if (env.PENDING_ORDERS) {
    try {
      await env.PENDING_ORDERS.put(id, JSON.stringify({
        id,
        status: 'paid', // "confirmed and ready for the POS" - see paymentMethod below for the unpaid distinction
        paymentMethod: orderType === 'delivery' ? 'pay_on_delivery' : 'pay_at_counter',
        orderType: orderType || 'pickup',
        items,
        orderNotes,
        scheduledFor,
        customer: customer || {},
        subtotalCents,
        deliveryFeeCents,
        taxCents,
        totalCents,
        createdAt: new Date().toISOString(),
        paidAt: new Date().toISOString()
      }), { expirationTtl: 2592000 }); // 30 days - same as any other confirmed order, must survive a store outage
    } catch (e) {
      // If we can't even queue it, don't tell the customer it worked.
      return json({ error: 'Could not place your order right now. Please try again or call us.' }, 502);
    }
  } else {
    return json({ error: 'Ordering is temporarily unavailable. Please call us.' }, 502);
  }

  return json({ success: true, id, amount: totalCents });
}

function formatOrderLines(items) {
  return items.map((l) => {
    let s = `${l.qty}x ${l.name}`;
    if (l.size && l.size !== 'Regular') s += ` (${l.size})`;
    const mods = [l.crust, l.sauce].filter(Boolean).join(', ');
    if (mods) s += ` [${mods}]`;
    if (Array.isArray(l.toppings) && l.toppings.length) s += ` +${l.toppings.join(', ')}`;
    if (l.whoFor) s += ` for ${l.whoFor}`;
    if (l.notes) s += ` — note: ${l.notes}`;
    return s;
  });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}
