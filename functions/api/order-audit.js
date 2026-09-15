/* Via Mia — order audit / safety net (Cloudflare Pages Function)
 *
 *   GET /api/order-audit?days=7      (header: X-Bridge-Key: <BRIDGE_SHARED_SECRET>)
 *
 * Returns EVERY Stripe payment that actually succeeded in the last N days,
 * each annotated with what the PENDING_ORDERS queue currently thinks of it.
 *
 * Why this exists
 * ---------------
 * Stripe is the only system that authoritatively knows "this customer's card
 * was charged". Everything between Stripe and the POS - the webhook, the KV
 * queue, the store's internet, the bridge script, SQL - can fail, and several
 * of them have. When they fail the customer is charged and the store never
 * sees the order, which is the single worst outcome for this integration.
 *
 * So the store never trusts its own queue to tell it what it might have
 * missed. Verify-OnlineOrders.ps1 calls this, then checks each id against
 * tbl_Orders directly. Anything Stripe says was paid but the POS has no order
 * for is a MISSED ORDER and gets escalated loudly.
 *
 * `queueStatus` is diagnostic only - it says where the order got stuck:
 *   paid             -> waiting for the bridge to import it (normal, brief)
 *   awaiting_payment -> the webhook never landed; payment succeeded anyway
 *   missing          -> no KV entry at all (expired, or checkout's write failed)
 *
 * Requires: STRIPE_SECRET_KEY, BRIDGE_SHARED_SECRET, PENDING_ORDERS (all already set).
 */

const STRIPE_PI_API = 'https://api.stripe.com/v1/payment_intents';

export async function onRequestGet({ request, env }) {
  const key = request.headers.get('X-Bridge-Key');
  if (!env.BRIDGE_SHARED_SECRET || key !== env.BRIDGE_SHARED_SECRET) {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!env.STRIPE_SECRET_KEY) {
    return json({ error: 'Server not configured (missing STRIPE_SECRET_KEY)' }, 500);
  }

  const url = new URL(request.url);
  let days = parseInt(url.searchParams.get('days'), 10);
  if (!Number.isFinite(days) || days < 1) days = 7;
  if (days > 30) days = 30;               // KV retention for paid orders is 30d
  const createdGte = Math.floor(Date.now() / 1000) - days * 86400;

  // Page through Stripe. Never cap this at a single page - silently truncating
  // the list would defeat the entire point of an audit that must not miss anything.
  const succeeded = [];
  let startingAfter = null;
  for (let page = 0; page < 50; page++) {
    const qs = new URLSearchParams();
    qs.set('limit', '100');
    qs.set('created[gte]', String(createdGte));
    if (startingAfter) qs.set('starting_after', startingAfter);

    let res, data;
    try {
      res = await fetch(`${STRIPE_PI_API}?${qs.toString()}`, {
        headers: { 'Authorization': 'Bearer ' + env.STRIPE_SECRET_KEY }
      });
      data = await res.json();
    } catch (e) {
      return json({ error: 'Could not reach Stripe' }, 502);
    }
    if (!res.ok || (data && data.error)) {
      return json({ error: (data && data.error && data.error.message) || 'Stripe list failed' }, 502);
    }

    const batch = data.data || [];
    for (const pi of batch) {
      if (pi.status === 'succeeded') succeeded.push(pi);
    }
    if (!data.has_more || batch.length === 0) break;
    startingAfter = batch[batch.length - 1].id;
  }

  const orders = [];
  for (const pi of succeeded) {
    let queueStatus = 'missing';
    try {
      const raw = env.PENDING_ORDERS ? await env.PENDING_ORDERS.get(pi.id) : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        queueStatus = parsed.status || 'unknown';
      }
    } catch (e) { queueStatus = 'unknown'; }

    const m = pi.metadata || {};
    orders.push({
      id: pi.id,
      chargeId: pi.latest_charge || pi.id,
      amountCents: pi.amount,
      paidAt: new Date(pi.created * 1000).toISOString(),
      queueStatus,
      // Enough detail for a human to key the order in by hand if it was missed.
      name: m.name || '',
      phone: m.phone || '',
      email: m.email || '',
      address: m.address || '',
      orderType: m.orderType || '',
      order: m.order || ''
    });
  }

  orders.sort((a, b) => a.paidAt.localeCompare(b.paidAt));
  return json({ days, count: orders.length, orders });
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}
