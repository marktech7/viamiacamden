/* Via Mia — Shift4 charge (Cloudflare Pages Function)
 *
 * Lives at POST /api/checkout on your own domain (no separate deploy, no CORS).
 *
 * Your Shift4 account (api.shift4.com, pk_/sk_ keys) uses the classic
 * tokenize-then-charge model — there is no checkout-session/checkout-request
 * endpoint. So the flow is:
 *
 *   Browser: Shift4.js collects the card -> createToken(card) -> token id
 *   Here:    recompute the total (never trust the client), then
 *            POST https://api.shift4.com/charges  with card=<token>, amount, currency
 *
 * Required secret (Cloudflare Pages -> Settings -> Environment variables, ENCRYPTED):
 *   SHIFT4_SECRET_KEY = sk_test_xxxx   (live: sk_live_...)
 * Optional: TAX_RATE (default 0.09375), DELIVERY_FEE (default 5)
 */

const SHIFT4_API = 'https://api.shift4.com/charges';

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); }
  catch { return json({ error: 'Invalid JSON' }, 400); }

  const { token, items, orderType, customer } = body || {};
  if (!token) return json({ error: 'Missing card token' }, 400);
  if (!Array.isArray(items) || items.length === 0) {
    return json({ error: 'Cart is empty' }, 400);
  }
  if (!env.SHIFT4_SECRET_KEY) {
    return json({ error: 'Server not configured (missing SHIFT4_SECRET_KEY)' }, 500);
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

  // ── Create the charge ────────────────────────────────────────────────────
  // Auth: secret key as Basic-auth username, blank password.
  const auth = 'Basic ' + btoa(env.SHIFT4_SECRET_KEY + ':');
  const form = new URLSearchParams();
  form.set('amount', String(totalCents));
  form.set('currency', 'USD');
  form.set('card', token);

  // Description shows at a glance in the Shift4 dashboard charge list, e.g.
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
  // kitchen can read the full order off the Shift4 dashboard charge.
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
  // Shift4 metadata values are capped ~500 chars; keep it safe.
  form.set('metadata[order]', orderLines.join(' | ').slice(0, 490));

  let res, data;
  try {
    res = await fetch(SHIFT4_API, {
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
    const msg = (data && data.error && data.error.message) || 'Charge declined';
    return json({ error: msg }, 402);
  }

  return json({ success: true, chargeId: data.id, amount: totalCents });
}

export async function onRequest({ request }) {
  if (request.method === 'POST') return; // handled by onRequestPost
  return json({ error: 'Method not allowed' }, 405);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}
