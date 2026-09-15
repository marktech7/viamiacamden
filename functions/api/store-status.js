/* Via Mia — public store-status endpoint (Cloudflare Pages Function)
 *
 * GET /api/store-status -> { online: true|false, lastSeen: "<ISO>"|null }
 *
 * No auth - this is meant to be called by every visitor's browser. Tells the
 * site whether the store's bridge (Import-OnlineOrders.ps1, on the store PC)
 * has phoned home recently, i.e. whether the store currently has internet
 * and can actually receive an online order at all.
 *
 * "online" just means the 'store:heartbeat' KV key hasn't expired yet - see
 * pending-orders.js, which writes/refreshes it on every bridge poll (every
 * ~60s) with a 180s TTL. Three missed polls in a row (~3 minutes) before this
 * flips to offline - long enough to ride out one flaky poll, short enough
 * that customers aren't left placing orders into a dead store for long.
 *
 * Also reports business-hours status (see ../_lib/hours.js) - `openNow`,
 * `hoursMessage` (set when closed) and `earlyPickupNote` (set when open but
 * before the kitchen's ready time). checkout.js enforces the same hours
 * server-side; this is just what the site polls to show the banner/note.
 */

import { getStoreHoursStatus } from '../_lib/hours.js';

export async function onRequestGet({ env }) {
  const hours = getStoreHoursStatus();

  const hoursOut = { openNow: hours.openNow, hoursMessage: hours.message, earlyPickupNote: hours.earlyPickupNote, disabled: !!hours.disabled };

  if (!env.PENDING_ORDERS) {
    // No KV bound at all (e.g. still-unconfigured local/dev deploy) - fail
    // open rather than block every checkout on a deploy config issue.
    return json({ online: true, lastSeen: null, ...hoursOut });
  }

  const lastSeen = await env.PENDING_ORDERS.get('store:heartbeat');
  return json({ online: !!lastSeen, lastSeen: lastSeen || null, ...hoursOut });
}
function json(obj) {
  return new Response(JSON.stringify(obj), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}