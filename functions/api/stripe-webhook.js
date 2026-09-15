/* Via Mia — Stripe webhook (Cloudflare Pages Function)
 *
 * Listens for `payment_intent.succeeded` and flips the matching
 * PENDING_ORDERS KV entry (written by checkout.js, keyed by PaymentIntent
 * id) from 'awaiting_payment' to 'paid'. This is the only place that
 * confirms a card was actually charged before the order reaches the store
 * POS — everything here is verified against Stripe's signature, so it can't
 * be spoofed into inserting an unpaid "free" order.
 *
 * Required secret (Cloudflare Pages -> Settings -> Environment variables, ENCRYPTED):
 *   STRIPE_WEBHOOK_SECRET = whsec_xxxx
 *   (from Stripe Dashboard -> Developers -> Webhooks -> your endpoint -> Signing secret)
 *
 * Register this endpoint in Stripe Dashboard -> Developers -> Webhooks:
 *   URL:    https://<your-domain>/api/stripe-webhook
 *   Events: payment_intent.succeeded
 */

const TOLERANCE_SECONDS = 300; // reject events whose signature timestamp is older than this (replay protection)

export async function onRequestPost({ request, env }) {
  if (!env.STRIPE_WEBHOOK_SECRET) {
    return new Response('Webhook not configured', { status: 500 });
  }

  const sigHeader = request.headers.get('Stripe-Signature');
  const rawBody = await request.text(); // must verify the exact raw bytes Stripe signed

  const verified = await verifyStripeSignature(rawBody, sigHeader, env.STRIPE_WEBHOOK_SECRET);
  if (!verified) {
    return new Response('Invalid signature', { status: 400 });
  }

  let event;
  try { event = JSON.parse(rawBody); }
  catch { return new Response('Invalid JSON', { status: 400 }); }

  if (event.type === 'payment_intent.succeeded' && env.PENDING_ORDERS) {
    const pi = event.data && event.data.object;
    if (pi && pi.id) {
      try {
        const existing = await env.PENDING_ORDERS.get(pi.id);
        if (existing) {
          const order = JSON.parse(existing);
          order.status = 'paid';
          order.chargeId = pi.latest_charge || pi.id;
          order.paidAt = new Date().toISOString();
          // 30 days, NOT the 24h used for unpaid carts. This entry represents a
          // customer who has actually been charged - if the store bridge is down
          // (network, SQL, bad deploy) a 24h TTL silently deletes a PAID order and
          // the customer never gets their food. 30 days is far longer than any
          // realistic outage, and the entry is removed on successful import anyway.
          await env.PENDING_ORDERS.put(pi.id, JSON.stringify(order), { expirationTtl: 2592000 });
        }
        // If there's no KV entry (e.g. it already expired or checkout.js's
        // write failed), there's nothing to promote — the order will just
        // need manual entry, same as any other KV-write failure.
      } catch (e) { /* best effort; Stripe will retry the webhook on non-2xx, not on our internal errors */ }
    }
  }

  // Always ack quickly, including for event types we don't care about.
  return new Response('ok', { status: 200 });
}

// Stripe's documented signature scheme: the `Stripe-Signature` header looks like
//   t=1699999999,v1=<hex hmac>,v0=<legacy hmac>
// The signed payload is `${t}.${rawBody}`, HMAC-SHA256'd with the webhook secret.
async function verifyStripeSignature(rawBody, sigHeader, secret) {
  if (!sigHeader) return false;

  const parts = {};
  for (const kv of sigHeader.split(',')) {
    const idx = kv.indexOf('=');
    if (idx === -1) continue;
    parts[kv.slice(0, idx)] = kv.slice(idx + 1);
  }
  const timestamp = parts.t;
  const expectedSig = parts.v1;
  if (!timestamp || !expectedSig) return false;

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;

  const signedPayload = `${timestamp}.${rawBody}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuffer = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signedPayload));
  const computedSig = Array.from(new Uint8Array(sigBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return timingSafeEqual(computedSig, expectedSig);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}
