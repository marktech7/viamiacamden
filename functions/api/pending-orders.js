/* Via Mia — pending-orders bridge endpoint (Cloudflare Pages Function)
 *
 * Only ever called by the store's Import-OnlineOrders.ps1 script (Task
 * Scheduler, every ~1 minute) — never by the browser.
 *
 *   GET  /api/pending-orders   -> { orders: [...] }  (only 'paid' orders)
 *   POST /api/pending-orders   { "id": "..." }        -> acknowledge/remove one
 *
 * Both require header: X-Bridge-Key: <BRIDGE_SHARED_SECRET>
 *
 * Orders land in PENDING_ORDERS KV as 'awaiting_payment' from checkout.js,
 * then get flipped to 'paid' by stripe-webhook.js once Stripe confirms the
 * charge. Only 'paid' orders are ever handed to the bridge, so an abandoned
 * cart or a declined card never creates an order in the POS.
 */

export async function onRequestGet({ request, env }) {
  if (!authorized(request, env)) return unauthorized();
  if (!env.PENDING_ORDERS) return json({ orders: [] });

  // Heartbeat: the bridge (Import-OnlineOrders.ps1) calls this endpoint every
  // ~60s whenever the store has internet. Recording that here - with a TTL
  // that expires it if the calls stop - is what store-status.js uses to tell
  // customers "sorry, we can't take online orders right now" instead of
  // letting them pay for an order the store will never see. No bridge-side
  // change needed; this just observes traffic the bridge already generates.
  await env.PENDING_ORDERS.put('store:heartbeat', new Date().toISOString(), { expirationTtl: 180 });

  const orders = [];
  let cursor;
  do {
    const list = await env.PENDING_ORDERS.list({ cursor });
    for (const key of list.keys) {
      const raw = await env.PENDING_ORDERS.get(key.name);
      if (!raw) continue;
      let order;
      try { order = JSON.parse(raw); } catch { continue; }
      if (order && order.status === 'paid') orders.push(order);
    }
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor);

  return json({ orders });
}

export async function onRequestPost({ request, env }) {
  if (!authorized(request, env)) return unauthorized();

  let body;
  try { body = await request.json(); }
  catch { return json({ error: 'Invalid JSON' }, 400); }

  const id = body && body.id;
  if (!id) return json({ error: 'Missing id' }, 400);

  if (env.PENDING_ORDERS) {
    await env.PENDING_ORDERS.delete(id);
  }
  return json({ success: true });
}

function authorized(request, env) {
  const key = request.headers.get('X-Bridge-Key');
  return !!env.BRIDGE_SHARED_SECRET && key === env.BRIDGE_SHARED_SECRET;
}

function unauthorized() {
  return json({ error: 'Unauthorized' }, 401);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}
