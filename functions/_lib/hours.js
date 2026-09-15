/* Via Mia — ONLINE ORDERING hours (website checkout only).
 *
 * IMPORTANT: these are the hours the WEBSITE accepts online orders. They
 * are NOT the store's actual/physical open hours - the store may open,
 * close, or take phone/walk-in/dine-in orders on a different schedule.
 * This file has zero effect on the POS, staff, or the physical store in
 * any way - it only gates the checkout button on the website.
 *
 * Shared by checkout.js (the actual enforcement) and store-status.js (what
 * the site polls to show the banner/note up front). Cloudflare Pages
 * excludes any path starting with "_" from routing, so this file is not
 * itself a reachable endpoint - it's just a shared helper.
 *
 * All times are wall-clock PACIFIC time (the store's real timezone),
 * computed from the server clock via Intl - this is deliberate so the
 * result is correct regardless of the Worker's own UTC clock or the
 * customer's device timezone (a customer browsing from another timezone
 * must not see the store open/closed at the wrong moment).
 *
 * Rules as given by the store owner (2026-09-14, supersedes the original
 * 2026-09-08 rules below - no more Sun-Thu/Fri-Sat split, same cutoff
 * every day of the week now, but DELIVERY and PICKUP close at different
 * times):
 *   - Online ordering opens 8:00 AM every day.
 *   - DELIVERY: stops taking orders at 8:30 PM, daily.
 *   - PICKUP: stops taking orders at 8:45 PM, daily.
 *   - Orders placed before 10:50 AM are still accepted (ordering opened at
 *     8:00 AM), but the kitchen isn't ready before then, so those orders'
 *     earliest pickup time is 10:50 AM. This is INFORMATIONAL ONLY - it
 *     never blocks placing the order, it just sets expectations. Applies
 *     the same way to both order types.
 *
 * If these hours ever change, this is the only file that needs editing -
 * both checkout.js (the actual gate) and store-status.js (the banner/note
 * text) read from here, so they can't drift apart.
 */

const TIMEZONE = 'America/Los_Angeles';

const OPEN_HOUR = 8, OPEN_MINUTE = 0;
const EARLIEST_PICKUP_HOUR = 10, EARLIEST_PICKUP_MINUTE = 50;
const CLOSE_DELIVERY = { hour: 20, minute: 30 }; // 8:30 PM
const CLOSE_PICKUP = { hour: 20, minute: 45 };   // 8:45 PM

// Which close time applies. `orderType` is only known once a customer has
// actually picked pickup/delivery (checkout.js always has it by then) - the
// passive/general status check (store-status.js, polled before that choice
// exists yet) omits it and gets the LATER of the two times, since that's
// the correct answer to "is online ordering open for anything at all right
// now" - the precise, type-aware cutoff is still enforced for real at
// checkout time regardless.
function closeTimeFor(orderType) {
  return orderType === 'delivery' ? CLOSE_DELIVERY : CLOSE_PICKUP;
}
function closeLabel(orderType) {
  const c = closeTimeFor(orderType);
  return (c.hour % 12 === 0 ? 12 : c.hour % 12) + ':' + String(c.minute).padStart(2, '0') + (c.hour >= 12 ? ' PM' : ' AM');
}

function pacificParts(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE, hour12: false,
    weekday: 'short', hour: '2-digit', minute: '2-digit'
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type).value;
  return {
    weekday: get('weekday'),              // 'Sun'..'Sat'
    hour: parseInt(get('hour'), 10) % 24, // Intl can return "24" for midnight
    minute: parseInt(get('minute'), 10)
  };
}

const toMinutes = (h, m) => h * 60 + m;

// Manual kill switch - set to true to fully stop online ordering (both
// ASAP and scheduled) regardless of hours, until explicitly turned back
// off. Deliberately NOT tied to the bridge heartbeat (store-offline) check -
// that value gets refreshed automatically every ~60s by the bridge's own
// polling, so it can't be used for a durable manual disable. This flag is
// the only thing that can - flip it back to false to fully restore normal
// service, no other change needed anywhere.
const MANUAL_DISABLE = true; // 2026-09-14 - owner: turn off online ordering until print/stuck-order issues are fixed
const MANUAL_DISABLE_MESSAGE = "Online ordering is not available right now. Please call the store at (408) 264-6222.";

export function getStoreHoursStatus(date, orderType) {
  if (MANUAL_DISABLE) {
    return { openNow: false, message: MANUAL_DISABLE_MESSAGE, earlyPickupNote: null, disabled: true };
  }
  const { hour, minute } = pacificParts(date || new Date());
  const nowMin = toMinutes(hour, minute);
  const openMin = toMinutes(OPEN_HOUR, OPEN_MINUTE);
  // No orderType yet (general/passive check) -> use pickup's later close
  // time as "is online ordering open for anything right now" - see
  // closeTimeFor's comment above.
  const close = closeTimeFor(orderType);
  const closeMin = toMinutes(close.hour, close.minute);
  const earliestPickupMin = toMinutes(EARLIEST_PICKUP_HOUR, EARLIEST_PICKUP_MINUTE);

  const openNow = nowMin >= openMin && nowMin < closeMin;

  const closedMessage = orderType
    ? `Online ordering for ${orderType} is closed right now (hours: 8:00 AM - ${closeLabel(orderType)} daily). Please call the store directly to check if we can still take your order.`
    : `Online ordering is closed right now (hours: 8:00 AM - ${closeLabel('delivery')} daily for delivery, 8:00 AM - ${closeLabel('pickup')} daily for pickup). Please call the store directly to check if we can still take your order.`;

  return {
    openNow,
    message: openNow ? null : closedMessage,
    // Informational only - never blocks the order, just sets expectations
    // for anyone ordering right when we open.
    earlyPickupNote: (openNow && nowMin < earliestPickupMin)
      ? 'Heads up: orders placed before 10:50 AM will be ready for pickup starting at 10:50 AM.'
      : null
  };
}

/* -- Scheduled ("future") orders -----------------------------------------
 *
 * A customer can pick a pickup/delivery time up to MAX_DAYS_AHEAD days out,
 * at least MIN_LEAD_MINUTES from now. This has nothing to do with openNow
 * above (that's "can I order right now") - this validates a PROPOSED FUTURE
 * moment, reusing the same earliest-pickup/closing-time rules.
 *
 * The scheduled date/time is sent by the browser as plain
 * "YYYY-MM-DD" / "HH:MM" (24h) strings meaning PACIFIC wall-clock time, not
 * interpreted in the customer's own timezone - a customer in another
 * timezone must schedule "6:30 PM at the store", not 6:30 PM their own
 * clock. This function is the only place that turns those strings into a
 * real instant, via the Pacific UTC offset (-7 PDT / -8 PST) on that date.
 */

const MAX_DAYS_AHEAD = 7;
// Minimum notice before a scheduled order's promised time - this is the
// site's "preparation time" (owner directive 2026-09-14): pickup needs
// less lead than delivery (which also has drive time on top of prep).
const MIN_LEAD_PICKUP = 20;
const MIN_LEAD_DELIVERY = 40;
function minLeadFor(orderType) {
  return orderType === 'delivery' ? MIN_LEAD_DELIVERY : MIN_LEAD_PICKUP;
}

function pacificOffsetHours(y, m, d) {
  // Noon UTC comfortably avoids any midnight/DST-boundary ambiguity for
  // finding which offset (PDT -7 or PST -8) applies to this calendar date.
  const ref = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE, timeZoneName: 'shortOffset'
  }).formatToParts(ref);
  const tzPart = parts.find((p) => p.type === 'timeZoneName');
  const match = tzPart && tzPart.value.match(/GMT([+-]\d+)/);
  return match ? parseInt(match[1], 10) : -8; // fall back to standard time
}

function pacificDateTimeToUtc(dateStr, timeStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  const offset = pacificOffsetHours(y, mo, d);
  return new Date(Date.UTC(y, mo - 1, d, h - offset, mi, 0));
}

// Returns { ok:true, promiseTimestamp:"<ISO>" } or { ok:false, error:"..." }.
export function validateScheduledOrder(dateStr, timeStr, now, orderType) {
  if (MANUAL_DISABLE) {
    return { ok: false, error: MANUAL_DISABLE_MESSAGE };
  }
  now = now || new Date();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '') || !/^\d{2}:\d{2}$/.test(timeStr || '')) {
    return { ok: false, error: 'Invalid scheduled date/time.' };
  }
  const target = pacificDateTimeToUtc(dateStr, timeStr);
  if (isNaN(target.getTime())) {
    return { ok: false, error: 'Invalid scheduled date/time.' };
  }

  const minLead = minLeadFor(orderType);
  if (target.getTime() < now.getTime() + minLead * 60000) {
    return { ok: false, error: `Scheduled time must be at least ${minLead} minutes from now.` };
  }
  if (target.getTime() > now.getTime() + MAX_DAYS_AHEAD * 24 * 3600000) {
    return { ok: false, error: 'Scheduled time must be within the next 7 days.' };
  }

  const { hour, minute } = pacificParts(target);
  const targetMin = toMinutes(hour, minute);
  const close = closeTimeFor(orderType);
  const closeMin = toMinutes(close.hour, close.minute);
  const earliestMin = toMinutes(EARLIEST_PICKUP_HOUR, EARLIEST_PICKUP_MINUTE);

  if (targetMin < earliestMin) {
    return { ok: false, error: 'Earliest available pickup/delivery time is 10:50 AM.' };
  }
  if (targetMin > closeMin) {
    return { ok: false, error: `That time is after we stop taking online ${orderType === 'delivery' ? 'delivery' : 'pickup'} orders (${closeLabel(orderType)} that day).` };
  }

  return { ok: true, promiseTimestamp: target.toISOString() };
}