/* Via Mia — Stripe PaymentIntents (Cloudflare Pages Function)
 *
 * Lives at POST /api/checkout on your own domain (no separate deploy, no CORS).
 *
 * Stripe's recommended flow for an inline (non-redirect) card field is
 * PaymentIntents:
 *
 *   Browser: user fills cart + info, clicks Pay
 *   Here:    recompute the total (never trust the client), create a
 *            PaymentIntent with Stripe, return its client_secret
 *   Browser: Stripe.js mounts a Card Element, then
 *            stripe.confirmCardPayment(clientSecret, { payment_method: ... })
 *            confirms the charge directly against Stripe (card data never
 *            touches this Function)
 *
 * Required secret (Cloudflare Pages -> Settings -> Environment variables, ENCRYPTED):
 *   STRIPE_SECRET_KEY = sk_test_xxxx   (live: sk_live_...)
 * Optional: TAX_RATE (default 0.09375), DELIVERY_FEE (default 5)
 */

const STRIPE_API = 'https://api.stripe.com/v1/payment_intents';

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); }
  catch { return json({ error: 'Invalid JSON' }, 400); }

  const { items, orderType, customer } = body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return json({ error: 'Cart is empty' }, 400);
  }
  if (!env.STRIPE_SECRET_KEY) {
    return json({ error: 'Server not configured (missing STRIPE_SECRET_KEY)' }, 500);
  }

  // ── Recompute the total from the submitted lines (server-authoritative) ──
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

  const taxRate = Number(env.TAX_RATE || '0.09375');
  const deliveryFeeCents = orderType === 'delivery'
    ? Math.round(Number(env.DELIVERY_FEE || '5') * 100)
    : 0;
  const taxCents = Math.round((subtotalCents + deliveryFeeCents) * taxRate);
  const totalCents = subtotalCents + deliveryFeeCents + taxCents;

  // ── Create the PaymentIntent ─────────────────────────────────────────────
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
  var description = ('Via Mia ' + (orderType || 'pickup') + who).slice(0, 250);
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
  const orderLines = items.map((l) => {
    let s = `${l.qty}x ${l.name}`;
    if (l.size && l.size !== 'Regular') s += ` (${l.size})`;
    const mods = [l.crust, l.sauce].filter(Boolean).join(', ');
    if (mods) s += ` [${mods}]`;
    if (Array.isArray(l.toppings) && l.toppings.length) s += ` +${l.toppings.join(', ')}`;
    if (l.whoFor) s += ` for ${l.whoFor}`;
    if (l.notes) s += ` — note: ${l.notes}`;
    return s;
  });
  // Stripe metadata values are capped ~500 chars; keep it safe.
  form.set('metadata[order]', orderLines.join(' | ').slice(0, 490));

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

  return json({ success: true, clientSecret: data.client_secret, amount: totalCents });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}
