# Via Mia Pizza Camden — Website Changelog

---

## [2026-09-14d] - EMERGENCY: online ordering routed to ToGo Order, on-site cart hidden

**Why:** Multiple in-store future/time orders and online orders on 9/14
(#110, #113, #116, #126, #132, and others) got stuck mid-process on the
store PC's Order Processor - a print failure inside that program cancels
the step that marks the order as real, leaving it invisible on every POS
screen and un-printed at the kitchen. Root cause is still being
investigated (see notes below); it is store-side (the Order Processor
service) and will NOT be touched further without the owner's explicit
go-ahead. Until it's resolved, owner directive: stop taking new orders
through the custom checkout entirely.

**Sequence of changes tonight (each superseded by the next):**
1. First tried: MANUAL_DISABLE=true in functions/_lib/hours.js (full
   shutdown, "please call the store" message). Also had to patch
   functions/api/checkout.js - the disable check previously only ran for
   ASAP orders, so a SCHEDULED order would have slipped through; added an
   unconditional `hours.disabled` check before the scheduled-order
   exemption so a manual disable now blocks every order type.
2. Owner then asked to route to ToGo Order instead (their pre-existing
   ordering platform, https://togoorder.com/web/1491#/, used before this
   custom checkout was built) - added togoFallbackActive/togoOrderUrl to
   js/config.js and redirect logic in js/cart.js on the .js-order-online
   buttons and cart-checkout-btn.
3. Owner then flagged that customers could still build a cart on-site
   before hitting the redirect, wasting their effort when sent to ToGo's
   separate menu. Fixed: while togoFallbackActive is true, cart.js now
   injects a stylesheet hiding .btn-add-cart, #cart-toggle,
   #cart-toggle-mobile, #store-offline-banner and #store-hours-banner -
   the entire on-site cart flow and all hours-restriction messaging are
   hidden, "Order Online" is the only active control and it goes straight
   to ToGo.

**MANUAL_DISABLE stays true** as a server-side backstop even with the
ToGo redirect active - if a customer has a stale cached page open, the
checkout API still refuses the order rather than silently accepting one
into the broken pipeline.

**To fully revert to normal on-site ordering later:** set
togoFallbackActive back to false (js/config.js) AND MANUAL_DISABLE back to
false (functions/_lib/hours.js). Nothing else needs to change - both
flags were built specifically so reverting is a two-line change.

**Also bumped sw.js CACHE_NAME** v28 -> v31 across these changes so they
reach already-cached browsers promptly.

**Does not fix already-stuck orders** placed before tonight's changes -
those still need the direct SQL fix
(`UPDATE tbl_Orders SET Status = 1 WHERE Status IN (4,5,14) AND
PrintTime <= GETDATE()`) run against the store's real database, and a
manual kitchen reprint for each, separately from this.

---

## [2026-09-14c] — Preparation time (scheduling lead time): pickup 20 min, delivery 40 min

**Why:** Owner directive (2026-09-14): the minimum notice required before a
scheduled order's promised time should be 20 minutes for pickup and 40
minutes for delivery - not the previous flat 60 minutes for both.

**Changed, in unctions/_lib/hours.js**: MIN_LEAD_MINUTES (flat 60)
replaced with MIN_LEAD_PICKUP (20) / MIN_LEAD_DELIVERY (40), selected
by minLeadFor(orderType) - same pattern as the delivery/pickup close
times above. alidateScheduledOrder already takes orderType (added for
the close-time change), so this reuses that. The "must be at least..."
error message is now dynamic (states the real number for that order type)
instead of a hardcoded "1 hour."

**Changed, js/config.js and js/cart.js**: scheduleHours.minLeadMinutes
replaced with minLeadPickup / minLeadDelivery; the time-picker's
earliest-selectable-time math now reads whichever applies to the customer's
current order type - already refreshes on switching pickup/delivery thanks
to the listener added for the close-time change just above.

**Verified**: tested both boundaries directly (pickup rejects a 15-minute-
out time, accepts 25; delivery rejects 25, accepts 45) before deploying.

## [2026-09-14b] — Online ordering hours: separate delivery/pickup cutoffs, replaces Sun-Thu/Fri-Sat split

**Why:** Owner directive (2026-09-14): online ordering should accept
DELIVERY orders until 8:30 PM and PICKUP orders until 8:45 PM, every day of
the week - explicitly replacing the previous rule (8:45 PM Sun-Thu / 9:45 PM
Fri-Sat, same cutoff for both order types). As always: this is ONLY about
when the WEBSITE takes online orders, not the store's actual physical hours.

**Changed, in `functions/_lib/hours.js`** (single source of truth, same
file both the checkout gate and the banner/note text already read from):
- Removed the day-of-week (Sun-Thu vs Fri-Sat) branching entirely.
- `CLOSE_DELIVERY` (8:30 PM) / `CLOSE_PICKUP` (8:45 PM) replace
  `CLOSE_SUN_THU` / `CLOSE_FRI_SAT`, selected by order type via new
  `closeTimeFor(orderType)`.
- `getStoreHoursStatus(date, orderType)` and
  `validateScheduledOrder(dateStr, timeStr, now, orderType)` both take a
  new `orderType` parameter. When omitted (the passive/general status poll
  in `store-status.js`, called before a customer has picked an order type
  yet), it uses pickup's later time - the correct answer to "is online
  ordering open for anything right now"; the real, type-aware cutoff is
  still enforced for real at checkout time regardless.
- `checkout.js` now passes its already-known `orderType` into both calls -
  this is the actual enforcement point, so real orders always get their
  correct (not the general) cutoff checked.
- Error/closed messages now say which cutoff applies and mention "daily"
  instead of a day-range.

**Changed, `js/config.js` and `js/cart.js`**: `scheduleHours.closeSunThu` /
`closeFriSat` replaced with `closeDelivery` / `closePickup`; the "schedule
for later" time picker (`populateScheduleTimes`) now reads the customer's
actual selected order type instead of the target date's weekday, and
re-runs automatically when the customer switches between pickup and
delivery (previously only re-ran when the date changed) so a stale time
from the other order type's longer window can't be left selected.

**Verified** with a standalone test of every exported function against the
real boundary times (8:29, 8:35, 8:50 PM) for both order types, and the
general no-orderType case - all matched the intended rule exactly before
deploying.

## [2026-09-14] — 2 Liter Bottle Drink: same flavor picker as canned soda

**Added:** "2 Liter Bottle Drink" tagged `data-choice="soda"`, same as "12 oz.
Canned Soda" - no JS changes needed, the existing soda-flavor dropdown
mechanism (`SODA_FLAVOR_OPTIONS`, folds into `toppings` as "Flavor: X")
already handles any card tagged this way.

## [2026-09-13c] — Meal combo customization: pizza topping, wing flavor, soda

**Why:** Client reported a printed "Meal 5" ticket that showed no pizza
topping, wing flavor, or soda choice at all - the 6 "Meal" combo cards
(Meal 1-6) never had any customization UI; "Add to cart" just added the
combo at its flat price with zero choices captured.

**Added, in `index.html` and `js/cart.js`:**
- Each Meal card tagged `data-choice="meal"` with `data-pizzas="1"` or
  `"2"` (Meal 2/4 include two pizzas) and `data-wings="true"` (Meal 5/6
  only, which include 10 wings).
- New `wireMenuCards()` branch for `data-choice="meal"`: renders one
  topping `<select>` per included pizza, a wing-flavor `<select>` when
  `data-wings` is set, and a soda-flavor `<select>` (reusing the same
  `SODA_FLAVOR_OPTIONS` list added for canned soda) - always alongside
  the "Add to cart" button.
- **Deliberately a single `<select>` per pizza, not the multi-pick pizza
  customizer** - owner request: a combo pizza is priced as "1 topping",
  so a single-choice dropdown is what actually enforces exactly one
  topping at the UI level, not just a suggestion.
- `MEAL_TOPPING_OPTIONS` - the same 28-item topping list the real pizza
  customizer offers, so a combo pizza's choices always match a
  build-your-own pizza's.
- `MEAL_WING_OPTIONS` - Buffalo, BBQ, Teriyaki, Mango Habanero (matches
  the site's boneless wing flavors, the closest match to "10 wings").
- Every choice folds into the cart line's `toppings` array with a clear
  label ("Pizza Topping: Pepperoni", "Pizza 1 Topping: X" / "Pizza 2
  Topping: Y" for two-pizza meals, "Wings: Buffalo", "Soda: Sprite") -
  same mechanism the salad-dressing/soda-flavor feature already uses, so
  this needed zero bridge or database changes. Verified end-to-end with a
  simulated "Meal 5" order: all three choices landed as separate detail
  rows exactly as expected.

## [2026-09-13b] — FUTURE ORDER banner: fixed mid-word wrapping on a real store printer

See `OnlineOrderBridge/CHANGELOG.md` for the full writeup - this only
affects the bridge script, not this website's own files.

## [2026-09-13] — Salad dressing choice, canned soda flavor choice

**Why:** Online orders offered no way to pick a salad dressing or a soda
flavor - "Add to cart" just added the item as-is with no choice at all.

**Added:** every salad now shows a "Choice of Dressing" dropdown (Ranch,
Italian, Caesar, Balsamic Vinaigrette, Blue Cheese - Caesar-named salads
default to Caesar, matching their description); "12 oz. Canned Soda" now
shows a flavor dropdown (Classic Coke, Diet Coke, Coke Zero, Sprite,
Fanta Orange). Both fold into the cart line's `toppings` array ("Dressing:
Ranch" / "Flavor: Sprite"), the same mechanism pizza toppings already use
end-to-end to reach the printed kitchen ticket - no bridge or database
changes needed. Deployed to production and verified live the same night.

## [2026-09-08] — Business-hours enforcement for online ordering

**Why:** Client set explicit ordering hours: opens 8:00 AM daily; stops
taking orders at 8:45 PM Sun-Thu and 9:45 PM Fri-Sat (later weekend close);
orders placed before 10:50 AM are still accepted but the kitchen's earliest
pickup time is 10:50 AM (informational, not a block).

**Added:**
- `functions/_lib/hours.js` (new) - single source of truth for the schedule.
  Computes wall-clock **Pacific time** via `Intl.DateTimeFormat` (not the
  Worker's UTC clock, not the customer's device timezone) so "open/closed"
  is correct for every visitor regardless of where they're browsing from.
  Returns `{ openNow, message, earlyPickupNote }`. Cloudflare Pages excludes
  any `_`-prefixed path from routing, so this file isn't a reachable
  endpoint - just a shared helper imported by both files below.
- `functions/api/checkout.js` - imports the helper and **hard-blocks**
  checkout with a 503 (`closedForHours: true`) when outside hours. This is
  the actual enforcement - same backstop pattern as the existing
  store-offline (internet down) guard, since client-side JS can be bypassed
  or simply stale by the time someone clicks Pay.
- `functions/api/store-status.js` - now also returns `openNow`,
  `hoursMessage` (set when closed), and `earlyPickupNote` (set when open
  but before 10:50 AM) alongside the existing `online`/`lastSeen` fields,
  so the site can show the right banner without a second endpoint.
- `index.html` - new `#store-hours-banner` element (reuses the offline
  banner's sticky red styling by default; gets an added `.hours-note`
  class for the informational amber version).
- `css/styles.css` - `.store-offline-banner.hours-note` amber variant,
  so the non-blocking early-pickup note doesn't read as alarming as "we're
  closed."
- `js/cart.js` - new `storeOpenNow` state (separate from `storeOnline`,
  which is about internet/bridge connectivity, not hours).
  `checkStoreStatus()` (already polling every 60s) now also toggles the
  hours banner between the "closed" and "early pickup" messages, and
  `openCheckout()` blocks with an alert when `!storeOpenNow` - same
  pattern as the existing offline check.
- `sw.js` - `CACHE_NAME` bumped v12 -> v13 (cache-bust for this deploy).

**Not touched:** the existing store-offline (internet down) banner/guard,
delivery minimum/fee, order notes, tax rate - all independent of this change.

**To change the hours later:** edit only `functions/_lib/hours.js` - both
the checkout gate and the banner/note text read from it, so they can't
drift out of sync with each other.

## [2026-09-08b] — Clarified: these are ONLINE-ORDERING hours, not store hours

**Why:** Client flagged that the hours given (8 AM open, 8:45 PM / 9:45 PM
Fri-Sat close, 10:50 AM earliest pickup) are specifically when the
**website** accepts online orders - not the store's actual/physical open
hours, which may differ (phone/dine-in/walk-in could be on a different
schedule). The enforcement added earlier today was already correctly scoped
(only gates the website checkout, zero effect on the POS or the physical
store) - this pass only fixes wording that could be misread.

**Changed (wording/comments only, no behavior change):**
- `functions/_lib/hours.js` - header comment now explicitly says these are
  online-ordering hours, not the store's actual hours, and that this file
  has zero effect on the POS/staff/physical store.
- Customer-facing closed message changed from "We're closed right now..."
  to "Online ordering is closed right now... Please call the store directly
  to check if we can still take your order." - avoids implying the whole
  store is shut when only the website's ordering window is closed.
- `js/cart.js` - matching alert wording, and the `storeOpenNow` comment
  now says "ONLINE-ORDERING hours gate ... NOT the store's actual open
  hours."
- `sw.js` - `CACHE_NAME` bumped v13 -> v14 (cache-bust for this deploy).

## [2026-09-08c] — Schedule orders for later (future/time orders)

**Why:** Client wants customers to be able to schedule a pickup/delivery
time in advance, using the exact same "Future/Time Order" mechanism the POS
already has, so it shows up and auto-prints the same way a staff-entered
future order already does - no POS/service changes needed (see
OnlineOrderBridge/CHANGELOG.md for the discovery of how that engine works).
Decisions from the client: scheduling up to **7 days ahead**, minimum
**1 hour** lead time before the picked time.

**Added:**
- `functions/_lib/hours.js` - new `validateScheduledOrder(dateStr, timeStr)`.
  Takes plain `"YYYY-MM-DD"`/`"HH:MM"` (24h) meaning **Pacific wall-clock
  time** (never the customer's own timezone), converts to a real instant via
  the actual Pacific UTC offset for that date (handles PDT/PST correctly),
  and checks: at least 1 hour out, at most 7 days out, and within that day's
  online-ordering hours (>= 10:50 AM, <= that day's close time).
- `functions/api/checkout.js` - reads optional `scheduledDate`/
  `scheduledTime` from the request; validates them server-side
  (authoritative - same backstop pattern as the hours/offline checks); on
  success stores `scheduledFor: {date, time, promiseTimestamp}` in the
  order written to the POS-bridge KV queue (both the card and pay-later
  paths); on failure returns a 400 with a clear reason. Card orders also get
  `[SCHEDULED <date> <time>]` appended to the Stripe dashboard description.
- `index.html` - "When do you want this?" ASAP / Schedule-for-later choice
  in the checkout form, with date + time `<select>`s shown only when
  scheduling is picked.
- `js/cart.js` - builds the date (today + 7 days) and time (15-min steps,
  10:50 AM through that day's close, floored to +1hr when the date is today)
  options from a small mirrored copy of the hours rules (see
  `config.js`'s `scheduleHours` below) purely for a responsive picker -
  the server re-validates regardless, so a stale mirror can only make the
  *picker* offer a bad time, never let one through. Includes the choice in
  both checkout request bodies, blocks submit client-side if "scheduled" is
  picked with no valid time, and shows the scheduled time back on the
  success screen.
- `js/config.js` - `scheduleHours` block mirroring `hours.js`'s
  constants, with a comment warning both must be kept in sync.
- `css/styles.css` - layout for the new schedule fields.
- `sw.js` - `CACHE_NAME` bumped v14 -> v15.

**Verified live:** curl-tested all four edges directly against the deployed
site - too-soon (<1hr), too-far (>7 days), too-early-in-the-day (<10:50 AM),
and a valid tomorrow-evening time - each returned exactly the expected
result. The one order that validation accepted was a throwaway test
(fake name/phone/email) and was deleted from the live pending-orders queue
immediately after, before the production bridge's next poll could pick it
up and put a fake order in front of staff.

**Depends on:** `OnlineOrderBridge/Import-OnlineOrders.ps1` actually
turning `scheduledFor` into the right POS row - see that project's own
CHANGELOG.md for the bridge-side half of this feature.

## [2026-09-08d] — Closed-for-hours no longer blocks scheduling ahead

**Why:** Testing the schedule-for-later feature while the store happened to
be closed revealed a real gap: the "we're closed right now" gate was
blocking ALL checkouts, including someone trying to *schedule* an order for
tomorrow - which makes no sense, since a scheduled order doesn't need us to
be open right now. Also made same-hour testing awkward.

**Fixed:**
- `functions/api/checkout.js` - the business-hours "closed right now"
  check is now skipped entirely when the request includes a valid
  `scheduledFor` - it only applies to ASAP orders. The scheduled MOMENT
  itself is still fully validated as before (1hr-7day window, within that
  day's online-ordering hours). The store-offline (internet down) check
  still applies to both - if the bridge has no internet, it can't relay
  either kind of order to the POS.
- `js/cart.js` - `openCheckout()` no longer turns the customer away when
  closed. Instead it forces "Schedule for later" mode (disables the ASAP
  radio, auto-selects Scheduled) so they can still place an order for
  whenever the store reopens.
- `sw.js` - `CACHE_NAME` bumped v15 -> v16.

**Verified live:** with the store genuinely closed at test time (confirmed
via `/api/store-status`), an ASAP request correctly got
`closedForHours: true`, and a request scheduled for the next evening
succeeded normally. Test order deleted from the live pending-orders queue
immediately after (see the "near miss" note in OnlineOrderBridge's own
CHANGELOG.md - same lesson applied again here).

## [2026-09-08e] — Removed the red "closed" banner; friendly prompt instead; fixed navbar overlap

**Why:** Client feedback, two issues:
1. The red "closed right now" banner reads as "this store cannot take
   online orders" to a customer glancing at the top of the page - not true,
   it just means an immediate order can't be started right now. Client
   wants it gone entirely.
2. Cosmetic bug spotted on a real device: the red banner was visually
   covering the navbar/cart icon.

**Fixed:**
- `js/cart.js` - the red "closed" banner is gone. `checkStoreStatus()`
  no longer shows it at all; the amber early-pickup note (informational,
  non-blocking) still shows when relevant. Being closed is now handled as a
  plain `confirm()` prompt right when the customer tries to check out -
  *"We're not taking orders for right now, but you can still place one for
  a future date and time. Would you like to schedule this order for
  later?"* - Yes forces scheduling mode, No/Cancel just backs out, nothing
  opens. checkout.js's server-side enforcement (ASAP blocked when closed,
  scheduled always allowed within its own window) is unchanged - this was
  purely a client-side messaging/UX change.
- **Root cause of the overlap (a real, pre-existing bug, not new today):**
  `.navbar` is `position: fixed; top: 0` - fixed elements do not get
  pushed down by anything earlier in the page, so any banner rendered above
  it in the HTML was always going to sit underneath/behind the fixed
  navbar, not push it down. This has been true since the very first
  store-offline banner was added weeks ago; it just hadn't been noticed on
  a real device until now.
- Added a `--banner-offset` CSS variable (`styles.css`), read by
  `.navbar`, `.pwa-banner`, and `.menu-sidebar` (all
  fixed/sticky-to-viewport-top elements) instead of their old hardcoded
  `top` values. `js/cart.js`'s new `updateBannerOffset()` measures the
  actual height of whichever banner(s) are currently visible and sets that
  variable, called every time banner visibility changes. The remaining
  banner (internet-down) and the amber note are the only two that can still
  appear, so this is what keeps them from covering the navbar going forward.
- `sw.js` - `CACHE_NAME` bumped v16 -> v17.

## [2026-09-09] — Custom "Proceed / Cancel" prompt instead of the browser's confirm()

**Why:** Client saw the plain browser confirm() dialog ("www.viamiacamden.com
says... OK / Cancel") for the closed-hours scheduling prompt and asked for
something that looks like part of the site, with simpler wording.

**Added:**
- `index.html` - new `#confirm-overlay`/`#confirm-modal` (message +
  Cancel/Proceed buttons), styled to match the existing success/checkout
  modals.
- `css/styles.css` - matching styles.
- `js/cart.js` - new `showConfirm(message)` helper, returns a Promise
  (true = Proceed, false = Cancel); falls back to a real `confirm()` if
  the modal markup is ever missing, so this can't silently break the flow.
  `openCheckout()` is now `async` and awaits it. Wording simplified to
  "We're closed right now. Schedule this order for later instead?"
- `sw.js` - `CACHE_NAME` bumped v17 -> v18.

## [2026-09-09b] — Mobile menu categories closer together (no more long horizontal scroll)

**Why:** Client feedback: on mobile, reaching "APPETIZERS" meant
scrolling horizontally past all of PIZZA's sub-buttons (Meat/Chicken/
Veggie/Create Your Own) first - the categories effectively weren't
navigable without a lot of side-scrolling. Wanted the main sections
(Pizza, Appetizers, Meals) closer together, without affecting
responsiveness.

**Fixed (mobile only - the >=992px desktop sidebar layout in the
same file's media query is untouched):**
- `css/styles.css` - `.menu-nav` now wraps categories onto new lines
  (`flex-wrap: wrap`) instead of relying on horizontal scroll-only,
  `.nav-group` spacing tightened (25px -> 15px right margin, small bottom
  margin added for wrapped rows), and `.nav-group-items` (each category's
  own row of sub-buttons) also wraps with a `max-width: 100%` safety net
  on both - this is what actually prevents a single category with several
  sub-buttons from overflowing a narrow phone screen horizontally, which a
  plain wrap alone would not have caught.
- `sw.js` - `CACHE_NAME` bumped v18 -> v19.

## [2026-09-09c] — Reverted mobile menu category wrap change

**Why:** Client saw the result and it looked distorted (category titles
floating with uneven gaps, e.g. "MEALS" pushed far right on its own) -
worse than the original horizontal-scroll layout, not better.

**Reverted:** `.nav-group`, `.nav-group-items`, `.menu-nav` in
`css/styles.css` back to exactly their prior values (25px margin, no
flex-wrap, horizontal scroll). `sw.js` bumped v20 -> v21.

**Status:** the "categories require horizontal scrolling on mobile" request
is back to unaddressed - a different, more careful approach would be
needed (e.g. a fixed-height horizontal tab strip showing only the four
category titles, with sub-items appearing separately per selection) rather
than a plain CSS wrap, which doesn't hold up given how uneven the category
sizes are (PIZZA has 4 sub-items, MEALS has 1).

## [2026-09-07] — Order notes field (checkout)

**Why:** Client asked for customers to be able to add a note to the whole
order (e.g. "ring doorbell", "extra napkins") - separate from the existing
per-pizza "special instructions" box in the customizer, which only applies
to pizzas.

**Added:**
- `index.html` / `css/styles.css` - a "Order notes (optional)" textarea in
  the checkout form, capped at 120 characters.
- `js/cart.js` - reads it (`val('co-notes')`) and includes it as
  `orderNotes` in both checkout request bodies (card and pay-later paths).
- `functions/api/checkout.js` - accepts `orderNotes`, trims/caps it
  server-side too (defense in depth, same as every other field here),
  threads it through both payment handlers, and includes it in the order
  object written to KV for the bridge to pick up.

**Bridge-side companion change** (see `C:\ABS\Systems\OnlineOrderBridge\CHANGELOG.md`
on the store PC): `Import-OnlineOrders.ps1` needs the matching update to
actually write this note into the POS (`tbl_Orders.Comments`) - website and
bridge changes for a shared feature must be deployed together, same lesson
as the 2026-08-27 pay-at-counter incident.

**sw.js cache bumped** `v11` -> `v12` per the deploy checklist (this touches
HTML/CSS/JS).

**Deployed and verified live** - `npx wrangler pages deploy . --project-name
viamiacamden --branch main --commit-dirty=true`. First two attempts crashed
with a native Node/npm buffer-allocation assertion failure fetching the
wrangler package (unrelated to this site's code) - `npm cache clean --force`
fixed it. Confirmed via curl against production: notes field markup,
`orderNotes` in `cart.js`, and `via-mia-v12` cache name all present.
## [2026-09-03] — Store-offline detection: no more charging customers a store can't reach

**Why:** Client asked what happens when the store's internet is down - until
now, nothing stopped a customer from paying for an order the POS would never
receive.

**Added:**
- `functions/api/pending-orders.js` now writes a `store:heartbeat` KV key
  (180s TTL) on every authenticated GET - i.e. every time the store's bridge
  (`Import-OnlineOrders.ps1`) successfully polls, about once a minute. No
  bridge-side change needed; this just observes traffic that already exists.
- `functions/api/store-status.js` (new, public, no auth) - `GET
  /api/store-status` returns `{ online, lastSeen }` based on whether that
  heartbeat key has expired. Three missed polls (~3 min) before it flips to
  offline - long enough to ride out one flaky poll, short enough that
  customers aren't left ordering into a dead store for long.
- `functions/api/checkout.js` - refuses to create a PaymentIntent (or accept
  a pay-later order) when the store is offline, `503` with a clear message.
  This is the real backstop - the client-side check below is just so
  customers see it before they even try, not what actually prevents a charge.
- `index.html` / `css/styles.css` - a sticky red banner ("Sorry, we're unable
  to take online orders right now. Please call the store at (408) 264-6222")
  shown site-wide when offline.
- `js/cart.js` - `checkStoreStatus()` polls `/api/store-status` on page load
  and every 60s, toggles the banner, and blocks `openCheckout()` (a friendly
  alert with the store's number) while offline.

**Deployed and verified live** (2026-09-03, same day) -
`npx wrangler pages deploy . --project-name viamiacamden --branch main
--commit-dirty=true`, `sw.js` cache bumped `v10` -> `v11` first per the
deploy checklist above. Confirmed against the real production URL:
`curl https://viamiacamden.pages.dev/api/store-status` returned
`{"online":true,"lastSeen":"<a few seconds old>"}` - i.e. the live store
bridge's heartbeat is already flowing through in production, not just
theoretically wired up. Also confirmed the banner markup, `checkStoreStatus`,
and the bumped cache name are all present in the deployed files.

**Not yet tested:** the actual *offline* path - i.e. stopping the bridge and
confirming the banner appears within ~3 minutes and checkout is refused both
client- and server-side. Confirming "online" reads correctly is not the same
as confirming "offline" behaves correctly - that still needs a real test.

---
## [2026-08-27] (4) — Rewrote CHECKOUT_SETUP.md as a full handoff doc

The old `CHECKOUT_SETUP.md` was written for the original Shift4-era
pre-bridge architecture and never updated - still described test-mode-only
Stripe with no mention of the POS bridge, pay-later, delivery minimum, or
how deploys actually happen. Replaced entirely with a current-state handoff
reference covering: architecture diagram, repo layout, the actual manual
deploy command and a checklist for using it (cache-bust reminder,
CHANGELOG discipline, live-verification via curl), the real current
Cloudflare env var state (which are set vs. relying on code defaults),
and this dev machine's specific gotchas (network-share edit tool failures,
the disk-space-ran-out incident). Intended for handing this project to
another developer without them having to reverse-engineer it from git
history.

---


---

## [2026-08-27] (3) — Delivery-only $22 minimum order

- Added a $22.00 minimum order (food subtotal, before tax/delivery fee) for
  **delivery only** - pickup has no minimum.
- Enforced **server-side** in `functions/api/checkout.js` (the actual
  boundary - applies to both the card and pay-later paths, since the check
  runs before either branch), configurable via optional env var
  `DELIVERY_MINIMUM` (defaults to 22).
- Client-side (`js/cart.js`, `config.js` `deliveryMinimum: 22.00`) shows a
  warning in the cart summary ("Add $X.XX more to meet the $22.00 delivery
  minimum, or switch to pickup") and disables the Checkout button while
  under the minimum - pure UX convenience, not the real enforcement.
- Also fixed: the cart summary's tax row had hardcoded "9.375%" in the
  label, stale since the tax rate was changed to 10% - now reads the rate
  from config instead of a hardcoded string.
- Bumped `sw.js` `CACHE_NAME` to `via-mia-v9`.

---


---

## [2026-08-27] (2) — LIVE PAYMENTS — switched from Stripe test mode to live mode

**Real money now moves through this site.** `js/config.js`'s
`stripePublishableKey` switched from `pk_test_...` to `pk_live_...`.
`STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` were updated to their live
equivalents directly in the Cloudflare Pages dashboard (not by me) — a new,
separate live-mode webhook endpoint was registered in Stripe for this
(test and live webhooks are entirely separate registrations).
Bumped `sw.js` `CACHE_NAME` to `via-mia-v8`.

**Before this, always test with `4242 4242 4242 4242`** — that card only
works in test mode. Any real card entered now will actually be charged.

---


---

## [2026-08-27] — Pay at Counter / Pay Upon Delivery + Google Analytics

- Added a "Pay at counter" (pickup) / "Pay upon delivery" (delivery) option
  alongside "Pay now with card" on checkout. Selecting it skips Stripe
  entirely — the order still reaches the POS bridge immediately, but shows
  as an **open/unpaid balance** in Order Entry (no payment row inserted)
  until staff or the driver actually collects payment and settles it, same
  as any normal phone order taken before payment.
- Name, phone, and email remain required for every order regardless of
  payment method (already were) — for a pay-later order this is the only
  thing standing between a real order and a prank/no-show one, since no
  card is charged up front.
- `functions/api/checkout.js`: now branches on a `paymentMethod` field
  (`card` default, or `later`). The `later` path writes straight to
  `PENDING_ORDERS` KV with `status:'paid'` (meaning "confirmed and ready
  for the POS", not "money collected" — the bridge tells the two apart via
  `paymentMethod`) and a 30-day TTL, no Stripe call at all. Order id prefix
  `po_` (Pay-later Order) makes these visually distinct from Stripe's `pi_`
  ids in the bridge's logs.
- Success modal message now reads correctly for pay-later orders ("please
  have payment ready...") instead of the "payment was received" wording
  used for card payments.
- Added Google Analytics (`gtag.js`, G-TJLMJXN15W) to both `index.html` and
  `coupons.html`.
- Bumped `sw.js` `CACHE_NAME` to `via-mia-v7`.

**POS-side change required alongside this** — see
`C:\ABS\Systems\OnlineOrderBridge\CHANGELOG.md`: `Import-OnlineOrders.ps1`
now skips the payment-row insert for these orders and flags them in
Comments (`UNPAID - PAY AT COUNTER` / `UNPAID - COLLECT ON DELIVERY`).
**Not yet verified in a live Order Entry session** that a zero-payment
order displays correctly there — confirm on first real use.

---


---

## [2026-08-26] — Styled Order Confirmation (replaces plain browser alert)

- Replaced the plain `alert()` shown after a successful checkout with a
  proper `#success-overlay` modal matching the site's existing checkout
  modal styling: animated green checkmark icon, "Order Placed!" heading,
  confirmation message, and the order reference in a small boxed
  monospace field (only shown if a reference exists).
- Closeable via the "Done" button, the X close button, clicking outside,
  or Escape (added to the existing Escape-key layering: success -> customizer
  -> checkout -> cart -> page).
- `js/cart.js`: `onPaymentSuccess()` now calls new `openSuccess()`/
  `closeSuccess()` instead of `alert(...)`.
- Bumped `sw.js` `CACHE_NAME` to `via-mia-v6` so returning visitors get the
  updated HTML/CSS/JS instead of the cached pre-modal versions.

---


---

## [2026-08-26] — Meal 6 Added

- Added Meal 6 to the Combo Deals menu: 1 large 1-topping pizza, 10 wings,
  garlic bread and a 2-liter soda - $37.99. Description inferred from the
  provided photo (large pepperoni-style pizza, wings, garlic bread, 2-liter
  soda), following the same pattern as Meal 5 but with a large pizza -
  not explicitly confirmed in text, so double-check wing count/bread type
  if this doesn't match what's actually intended.
- Image: Cloudflare Images URL provided directly by the user.

---


---

## [2026-08-26] — Halal Badge Moved Next to Logo (Local Image)

- Moved the Halal Certified badge from the right side of the navbar (next to
  Call Now / Order Online) to sit directly beside the store logo on the
  left, wrapped together in a new `.brand-group` flex container.
- Replaced the external Cloudflare Images URL with a local file
  (`img/halal.webp`) - the badge image the user provided (`halal.png`,
  1080x1080, 192 KB) was resized to 220x220 and converted to WebP (9.9 KB)
  since it only ever displays at 38px tall.

---


---

## [2026-08-26] — Meal Price Updates, Delivery Fee, and Sales Tax Change

- Updated Combo Deals pricing in `index.html`:
  - Meal 1: $22.99 -> $24.99
  - Meal 2: $30.99 -> $34.99
  - Meal 3: $26.99 -> $29.99
  - Meal 4: $36.99 -> $41.99
  - Meal 5: $29.99 -> $34.99
  - Meal 6: pending - price given ($37.99) but no description/contents/photo
    yet, so not added to the menu. Add once details are provided.
- Delivery fee: $5.00 -> $4.00 (`js/config.js` `deliveryFee`, and
  `functions/api/checkout.js`'s `DELIVERY_FEE` fallback default - no
  Cloudflare env var override was set for either, so both hardcoded
  defaults were updated to match).
- Sales tax: 9.375% -> 10% (`js/config.js` `taxRate`, and
  `functions/api/checkout.js`'s `TAX_RATE` fallback default, same reasoning
  as above).

---


---

## [2026-08-25] — Image Optimization

- Converted `hero-pizza.png` (870 KB) and `coupons.png` (2.29 MB) to WebP
  (`hero-pizza.webp` 136 KB, `coupons.webp` 297 KB) via ffmpeg/libwebp -
  84% and 87% smaller respectively, no visible quality loss (verified
  visually on both). Updated the reference in `css/styles.css` (hero
  background-image) and `coupons.html` (`<img>` + the "Download Coupons"
  link, renamed to `via-mia-coupons.webp`).
- Deleted `medium.png`, `large.png`, `extra large.png`, `party.png`
  (~6.2 MB combined) - confirmed unreferenced anywhere in the site's
  HTML/CSS/JS, pure dead weight.
- Bumped `sw.js` `CACHE_NAME` to `via-mia-v5` (also updated its `ASSETS`
  list to the new `.webp` filenames) so returning visitors' service workers
  pick up the new images instead of continuing to precache the deleted PNGs.
- `img/` folder: 9.4 MB -> ~760 KB. The hero image (CSS background, loads on
  every homepage visit, not lazy-loadable) was the likely Largest
  Contentful Paint bottleneck - should now load significantly faster,
  especially on mobile/cellular.

---


---

## [2026-08-25] — Fixed False "Payment Received" Popup on Incomplete Charges

**Bug:** Multiple real test checkouts showed the site's success popup ("payment
received") while the matching PaymentIntent in the Stripe Dashboard showed
**Incomplete**, not Succeeded — meaning the customer was told they'd been
charged when Stripe had not actually confirmed the charge.

**Root cause:** In `js/cart.js`, `handleCheckoutSubmit()`'s `.then()` after
`stripe.confirmCardPayment(...)` only checked `if (result.error) throw
result.error;` and otherwise unconditionally called `onPaymentSuccess()`. But
`confirmCardPayment` can resolve with no `.error` while
`result.paymentIntent.status` is still something other than `'succeeded'`
(e.g. stuck at `requires_action` / `requires_payment_method`) — the code never
looked at the actual status.

**Fix:** After the `.error` check, now also verifies
`result.paymentIntent.status === 'succeeded'` before calling
`onPaymentSuccess()`; otherwise throws (routes to the existing `.catch` ->
`checkoutError()` -> keeps the cart, lets the customer retry) instead of
showing the false success popup.

**Also:** Bumped `sw.js` `CACHE_NAME` to `via-mia-v4` so returning visitors'
service workers pick up the fixed `cart.js` instead of serving the stale
cached buggy version.

**Still to verify:** exactly why `confirmCardPayment` was resolving without an
error for a card that didn't actually complete — check the affected
PaymentIntent's Timeline in the Stripe Dashboard (payment method attached?
any `requires_action` step? test card used?) to confirm whether this was pure
client-side under-checking or also involves an unusual test-card/SCA path.

---

## [2026-08-24] — Wired Up to the Store POS (Stripe PaymentIntents + Webhook)
- Added `functions/api/pending-orders.js`: internal endpoint (shared-secret
  protected via `X-Bridge-Key`, never called from the browser) that the
  store's `Import-OnlineOrders.ps1` bridge polls every minute to pick up paid
  orders and acknowledge them once imported into the Pics91 POS
- Added `functions/api/stripe-webhook.js`: verifies Stripe's `Stripe-Signature`
  header (Web Crypto HMAC-SHA256, no SDK dependency) on `payment_intent.succeeded`
  events, then flips the matching `PENDING_ORDERS` KV entry from
  `awaiting_payment` to `paid` — this is what actually confirms a card was
  charged before an order reaches the POS, since PaymentIntents confirm
  client-side (`stripe.confirmCardPayment`) *after* `checkout.js` already
  returned, so `checkout.js` alone can't know the payment succeeded
- `functions/api/checkout.js`: after creating the PaymentIntent, now also
  writes the order (items, customer, totals) into `PENDING_ORDERS` KV keyed
  by the PaymentIntent id, status `awaiting_payment`, 24h TTL so abandoned
  carts self-clean; never blocks or fails the checkout response if the KV
  write fails
- The full pipeline (this site → Pics91 POS) is documented in
  `C:\ABS\Systems\OnlineOrderBridge\INTEGRATION.md` on the store PC
- Setup still needed on the Cloudflare/Stripe side before this is live: bind
  a `PENDING_ORDERS` KV namespace to this Pages project, add
  `BRIDGE_SHARED_SECRET` and `STRIPE_WEBHOOK_SECRET` env vars, and register
  the webhook endpoint in the Stripe Dashboard (see INTEGRATION.md "Setup")

---

## [2026-08-24] — Migrated Checkout from Shift4 to Stripe (PaymentIntents, test mode)
- Replaced the Shift4 tokenize-then-charge flow with **Stripe PaymentIntents**: client sends the cart/customer to `/api/checkout` (no card data), the Function recomputes the total and creates a PaymentIntent, then the browser confirms the card payment directly with Stripe via `stripe.confirmCardPayment()` using a Stripe Elements card field mounted at the existing `#card-element`
- `functions/api/checkout.js`: swapped `api.shift4.com/charges` (Basic auth) for `api.stripe.com/v1/payment_intents` (Bearer auth); env var renamed `SHIFT4_SECRET_KEY` → `STRIPE_SECRET_KEY`; response now returns `clientSecret` instead of a finished `chargeId`; removed the `onRequest` fallback, which had a bug returning an empty body for POST requests (was masked behind Cloudflare's routing to `onRequestPost`, but a landmine)
- `js/cart.js`: `chargeOnServer` → `createPaymentIntent`, now defensively parses the response (`r.text()` + guarded `JSON.parse`, `r.ok` check) before trusting it — fixes a `"Failed to execute 'json' on 'Response': Unexpected end of JSON input"` crash that could occur on any empty/non-JSON response and was previously masked as a generic "Payment failed" error
- `js/config.js`: `shift4PublicKey` → `stripePublishableKey` (placeholder `pk_test_...`, needs a real Stripe test key)
- `sw.js`: bumped `CACHE_NAME` to `via-mia-v3` so returning visitors don't get served stale precached Shift4-era `config.js`/`cart.js`
- Same server-authoritative total recompute and itemized-order-in-metadata behavior preserved for the kitchen

---

## [2026-06-18] — Shift4 Flow Corrected to Match the Account (tokenize-then-charge)
- Probed the account's test secret key: it authenticates against the **classic** `api.shift4.com` (`pk_`/`sk_` keys). `/charges`, `/tokens`, `/customers`, `/plans` exist; `/checkout/sessions` and `/checkout/request` return 404 — so the signed-checkout-request and checkout-session flows do NOT apply to this account
- Switched to the supported model: client uses **Shift4.js** to show a secure card field and `createToken(card)` → `token.id`; the Pages Function recomputes the total and creates the charge via `POST api.shift4.com/charges` with the token + secret key
- `functions/api/checkout.js` rewritten from HMAC-signing to charge creation (still server-authoritative total; customer name/phone/email/address saved as charge metadata)
- `js/cart.js`: loads `https://js.dev.shift4.com/shift4.js`, mounts a `#card-element` when the checkout modal opens, tokenizes on submit, then charges
- Added `#card-element` to the checkout modal + styling
- `js/config.js` pre-filled with the test **public** key `pk_test_…`; secret key stays in Cloudflare env `SHIFT4_SECRET_KEY`

---

## [2026-06-18] — Shift4 Integration Corrected to Real API (superseded same day)
- Reviewed Shift4's actual developer docs; fixed wrong assumptions in the first cut:
  - Keys are `pu_`/`pr_` (public/secret), not Stripe-style `pk_`/`sk_`
  - There is no `shift4.openCheckout()`; the hosted flow is `Shift4Checkout.open({ key, checkoutRequest })` via `https://dev.shift4.com/checkout.js`
- Switched backend from a standalone Cloudflare Worker to a **Cloudflare Pages Function** (`functions/api/checkout.js`) since the site is on Cloudflare Pages — deploys with the site, same domain, no CORS
- Backend now builds and **signs a Shift4 Checkout Request** with the secret key using HMAC-SHA256 (Web Crypto), format `base64(hmacHex + "|" + chargeJson)` (confirmed by decoding Shift4's own sample); still recomputes the total server-side to prevent tampering
- Secret key now lives as a Cloudflare Pages env variable `SHIFT4_SECRET_KEY` (not in repo)
- Removed the old `worker/` folder; updated `config.js` (`pu_test_`, `checkoutEndpoint`) and rewrote the checkout half of `cart.js`
- Rewrote `CHECKOUT_SETUP.md` for the Pages Function flow and correct key prefixes

---

## [2026-06-09] — Cart + Shift4 Checkout Added
- Added a shopping cart: navbar cart button with live item-count badge, plus a "View Cart" button in the mobile menu
- `js/cart.js` auto-wires every menu card with an "Add to cart" button (and a size selector for multi-size items), parsing the existing `.price` text (handles `M $.. | L $..`, single `$..`, and `8 for $..` formats)
- Slide-out cart panel: line items with qty +/− and remove, Pickup/Delivery toggle, subtotal, delivery fee (delivery only), CA San Jose tax (9.375%), and total; cart persisted in `localStorage`
- Checkout modal collects name, phone, email (and delivery address when applicable)
- Payment via **Shift4**: card tokenized client-side with the public key, then charged by a **Cloudflare Worker** (`worker/worker.js`) that holds the secret key and recomputes the total server-side to prevent price tampering
- Added `js/config.js` for the Shift4 public key + worker URL + tax/delivery settings
- Added `CHECKOUT_SETUP.md` with dashboard key steps and Worker deploy instructions
- Updated service worker to v2: caches the new JS, and now only serves same-origin GETs from cache so checkout POSTs / Shift4 requests always hit the network

---

## [2026-06-09] — Menu and Header Updates
- Removed the "Via Mia Spring Salad" from the menu section
- Replaced food photos with new high-quality images:
  - Bone-In Buffalo Wings
  - Chicken Bacon Ranch Pizza
  - Via Mia Chicken Salad
  - Chicken Caesar Salad
  - Honey BBQ Wings
  - Boneless Mango Habanero Wings
  - Boneless Buffalo Wings
- Added Halal Certified symbol to the upper-right area of the website header (navbar) next to the ordering buttons/mobile toggle
- Added hover micro-animations and responsive layout for the Halal Certified badge

---

## [2026-05-22] — PWA Support Added
- Created `manifest.json` with app name, icons, theme color (#C62828), and standalone display mode
- Created `sw.js` service worker — caches all local assets on install, serves them offline via cache-first strategy
- Added manifest link, theme-color meta, and Apple mobile web app meta tags to `<head>`
- Added green install banner fixed below the navbar with Via Mia logo, install text, Install button, and dismiss (✕) button
- Android/Desktop Chrome: uses `beforeinstallprompt` event to trigger native install dialog
- iOS Safari: detects Safari on iOS and shows banner with tap-Share instructions instead
- Banner is suppressed for the session once dismissed
- Banner auto-hides after successful installation

---

## [2026-05-22] — Second Coupon Image Added
- Added a second coupon/offer image to the Coupons section (hosted via Cloudflare Images)

---

## [2026-05-22] — Additional Item Photos Added & Replaced
- Replaced: Via Mia Hot Wings, Honey BBQ Wings, BBQ Hawaiian Pizza, Chicken Bacon Ranch Pizza
- Added first-time photos to: Via Mia Spring Salad, 2 Liter Bottle Drink (previously text-only)

---

## [2026-05-22] — Meal Photos Replaced & Order Buttons Removed
- Replaced all 5 meal combo images with correct dedicated photos
- Removed individual "Order Now" buttons from each meal card (redundant with site-wide order button)

---

## [2026-05-22] — Meals Section Corrected
- Fixed all 5 meal names, descriptions, and prices to match the original website screenshot
- Meal 1: 1 medium 1 topping pizza, cheesy bread and 2 liter soda — $22.99
- Meal 2: 2 medium 1 topping pizzas, cheesy bread and 2 liter soda — $30.99
- Meal 3: 1 large 1 topping pizza, cheesy bread and 2 liter soda — $26.99
- Meal 4: 2 large 1 topping pizzas, cheesy bread and 2 liter soda — $36.99
- Meal 5: 1 medium 1 topping pizza, 10 wings, garlic bread and 2 liter soda — $29.99
- Added "For Pickup Only" badge to the Meals section
- Added individual "Order Now" buttons on each meal card linking to https://togoorder.com/web/1491#/
- Removed the 4 incorrect combo deals that were previously listed

---

## [2026-05-22] — Meals Section Added
- Added new **Meals / Combo Deals** section to the menu with 9 combo deals sourced from the original menu listings
- Added 4 meal images (Meal 1, Meal 2, Meal 4, Meal 5) with matching photos
- Added **MEALS** nav group to the sidebar with "Meal Deals" link
- Added `#meals` nav link to the sidebar scroll-spy system

---

## [2026-05-22] — Menu Item Photos Updated (Round 2)
- Replaced images for: All Meat Pizza, Italiana, Hawaiian Pizza, Garlic Bread, Via Mia Greek Bread, Via Mia Cheesy Bread, Via Mia Pesto Bread, Bread Stix, Garlic Knots, Bacon Ranch Sticks, Mozzarella Sticks, Bruschetta Bread, Boneless BBQ Wings, Jalapeno Poppers, Oven Baked Onion Rings, Caesar Salad
- Added first-time images to: Calzone, Pizza Brownie (previously had no photo)

---

## [2026-05-22] — Menu Item Photos Added (Round 1)
- Added food photos to all 59 menu cards that had a matching image URL provided
- Images added across: all meat/chicken/veggie pizzas, breads, wings & sides, salads, desserts, beverages
- Cards without a provided image (Spring Salad, 2 Liter Bottle) display text-only

---

## [2026-05-22] — Coupons Section Redesigned
- Replaced text-only coupon box with full display of `coupons.png` image
- Moved Coupons section to appear directly after the hero (second section) so it's visible on first load
- Added HTML `download` attribute to coupon button so clicking it saves the file instead of opening it
- Added red border and drop shadow styling to coupon image

---

## [2026-05-22] — Logo & Favicon Added
- Replaced text logo in navbar with `new logo.jpeg` image (54px tall, links back to top)
- Added `new logo.jpeg` to footer brand section (80px tall)
- Wired up all pre-existing favicon files: `favicon.ico`, `favicon-16x16.png`, `favicon-32x32.png`, `apple-touch-icon.png`

---

## [2026-05-22] — Missing Menu Items Added
**Chicken Pizzas:**
- Added #35 Chicken Bacon Ranch

**Breads:**
- Added Bacon Ranch Sticks ($10.99)
- Added Mozzarella Sticks ($9.99)
- Added Bruschetta Bread ($9.49)

**Wings & Sides:**
- Added Boneless BBQ Wings, Boneless Teriyaki Wings, Boneless Mango Habanero Wings
- Added Jalapeno Poppers
- Corrected prices on Onion Rings, Potato Wedges, Chicken Tenders

**Salads:**
- Added Caesar Salad ($7.99)
- Added Via Mia Spring Salad ($8.35)
- Corrected Via Mia Greek Salad price to $9.99

**New Sections:**
- Added Dipping Sauces section (6 items)
- Added Desserts section (Chocolate Chip Pizza Cookie, Pizza Brownie)
- Added Beverages section (12oz Canned Soda, 2 Liter Bottle)
- Added corresponding EXTRAS nav group to sidebar

---

## [2026-05-22] — Hero Tagline Corrected
- Updated hero subtitle to match original viamiacamden.com exactly:
  *"Best Quality Pizzas and Fresh Food at an affordable Price. Made from only the freshest and finest Ingredients. Experience our delicious Pizza Masterpiece."*

---

## [2026-05-22] — Mobile Navigation Fixed
- Enlarged hamburger button tap target to 44×44px minimum with hover state
- Restyled mobile menu: nav links are now left-aligned with large touch targets and subtle separators
- Made Call Now and Order Online buttons full-width inside the mobile menu with proper visual separation from nav links
- Added red top border to mobile menu for brand consistency
- Added dimmed overlay backdrop when mobile menu is open
- Added click-outside-to-close: tapping the overlay closes the menu
- Added ESC key to close the menu
- Page scroll is locked while the menu is open

---

## [Pre-session] — Initial Website Build
- Single-page static HTML website for Via Mia Pizza Camden (5251 Camden Ave, San Jose, CA 95124)
- Sections: Hero, Menu, Coupons, Contact, Footer
- Menu with sidebar navigation covering: Meat Pizzas, Chicken Pizzas, Veggie Pizzas, Create Your Own, Breads, Wings & Sides, Salads
- Responsive layout with mobile hamburger menu
- Embedded Google Map, Order Online (togoorder.com), Call Now links
- Google Fonts (Outfit), CSS custom properties, smooth scroll, menu scroll-spy
