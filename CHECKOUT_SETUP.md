# Via Mia Camden — Website + Checkout + POS Bridge

Handoff reference for whoever works on this next. For the full history of
*why* things are the way they are (bugs found, decisions made, dates), see
`CHANGELOG.md` in this folder — this doc is the current-state summary;
CHANGELOG.md is the story of how it got here.

## What this is

A static site (Cloudflare Pages) for Via Mia Pizza Camden with a real
shopping cart, Stripe checkout (live payments), and a bridge that feeds
completed online orders directly into the store's Pics91 POS (Order Entry)
without anyone re-typing them.

**Live site:** https://viamiacamden.pages.dev
**Repo:** `github.com/marktech7/viamiacamden` (git-connected only loosely —
see "How deploys actually happen" below, deploys are currently manual, not
git-push-triggered)
**Cloudflare project name:** `viamiacamden`

## Architecture

```
Browser (this site)                    Cloudflare Pages Functions              Store PC
────────────────────                    ─────────────────────────              ────────
cart.js: cart, checkout modal,
Stripe Elements card field
        │
        ├─ POST /api/checkout ────────► checkout.js
        │                                 - recomputes total server-side
        │                                 - branches on paymentMethod:
        │                                   'card'  -> creates a Stripe
        │                                              PaymentIntent, writes
        │                                              KV status:'awaiting_payment'
        │                                   'later' -> writes KV status:'paid'
        │                                              directly, no Stripe at all
        │                                              (pay at counter / on delivery)
        │◄── clientSecret (card) or id (later) ──┘
        │
        │  (card path only) stripe.confirmCardPayment(...)
        │  ─────────────────────────────────────────────────► Stripe
        │
        │                               stripe-webhook.js
        │                                 Stripe calls this on
        │                                 payment_intent.succeeded (signed) ->
        │                                 flips KV entry to status:'paid'
        │
        │                               pending-orders.js          <--poll--  Import-OnlineOrders.ps1
        │                                 GET: list status:'paid' orders       (Task Scheduler, every 1 min)
        │                                 POST: acknowledge/remove one  <--ack---  inserts into Pics91 SQL Server,
        │                                                                          commits, acks back
        │
        │                               order-audit.js             <--poll--  Verify-OnlineOrders.ps1
        │                                 lists every payment Stripe          (Task Scheduler, every 10 min)
        │                                 says actually succeeded              cross-checks against tbl_Orders,
        │                                                                      alerts on anything missed
```

Existing "Pics91 Order Processor" Windows Service (pre-existing, not part of
this project) auto-promotes the imported `Status=14` orders to normal
`Status=1` within about a minute. Staff see them in Order Entry → Trans List
→ Outstanding, same as a phone order.

**The POS-side half of this lives in a separate location** —
`C:\ABS\Systems\OnlineOrderBridge\` on the store's server PC, with its own
`INTEGRATION.md` and `CHANGELOG.md`. Read that before touching the bridge.

## Repo layout (this folder)

| Path | Purpose |
|---|---|
| `index.html`, `coupons.html` | The two pages |
| `js/cart.js` | Cart, checkout modal, Stripe Elements, pay-later flow |
| `js/config.js` | Publishable key, tax rate, delivery fee/minimum (client display only - not authoritative, see below) |
| `js/scripts.js` | Non-cart page behavior (nav, scroll-spy, etc.) |
| `css/styles.css` | All styling |
| `sw.js` | Service worker - **bump `CACHE_NAME` on every deploy that touches HTML/CSS/JS**, or returning visitors get stale cached files (see "Gotchas" below) |
| `functions/api/checkout.js` | Recomputes total, branches Stripe card vs. pay-later, writes to `PENDING_ORDERS` KV |
| `functions/api/stripe-webhook.js` | Confirms real Stripe payments, flips KV to `paid` |
| `functions/api/pending-orders.js` | What the store's bridge script polls |
| `functions/api/order-audit.js` | What the store's missed-order safety net polls |
| `img/` | All images - keep new ones small (WebP, resized to actual display size - see CHANGELOG for the image-optimization pass) |
| `CHANGELOG.md` | Full history, most recent first |
| `wrangler.toml` | KV namespace binding (`PENDING_ORDERS`) |

## How deploys actually happen

**There is no CI/CD.** GitHub is not wired to auto-deploy (confirmed
`origin/main` is several commits behind local — don't trust it as "what's
live"). Every deploy is a manual command run from this folder:

```powershell
npx wrangler pages deploy . --project-name viamiacamden --branch main --commit-dirty=true
```

Whoever runs this needs `wrangler` authenticated against the Cloudflare
account that owns this project (`wrangler login`, or an already-authenticated
machine - check with `npx wrangler whoami`).

**Checklist for any change that touches HTML/CSS/JS:**
1. Make the edit.
2. If you touched `index.html`, `coupons.html`, `css/styles.css`, or any
   `js/*.js` file, **bump `CACHE_NAME` in `sw.js`** (e.g. `via-mia-v9` →
   `v10`). Skipping this means returning visitors keep running old cached
   code until their browser eventually re-checks on its own - which can take
   a while, and has caused real confusion during this project (see
   CHANGELOG "still ugly popup" entries).
3. Add a `CHANGELOG.md` entry - date, what changed, why.
4. Run the deploy command above.
5. Verify against the **live** URL with `curl`, not by trusting the deploy
   output alone - e.g.:
   ```powershell
   curl -s https://viamiacamden.pages.dev/js/config.js | Select-String "stripePublishableKey"
   curl -s https://viamiacamden.pages.dev/sw.js | Select-String "CACHE_NAME"
   ```
6. For anything payment-related, test with a real browser + hard refresh
   (Ctrl+Shift+R) before considering it done - `curl` proves the file
   deployed, not that the UI works.

**Environment gotcha on this dev machine specifically:** this folder lives on
a network share (`\\vmware-host\...`). The Edit/Write tools used by Claude
Code fail on that path with an `fchmod` error - map it to a drive letter
first (`net use W: "\\vmware-host\Shared Folders\SHARED VM\Pics9.1-original - Copy"`)
and edit via `W:\index\...`, or edit locally and `Copy-Item` over. Also ran
out of disk space on `C:` once mid-project - `npm cache clean --force` freed
enough room; check `Get-PSDrive C` if `npx` starts failing with `ENOSPC`.

## Environment variables / secrets (Cloudflare Pages → Settings → Environment variables)

Currently set (confirmed via `wrangler pages secret list`):

| Variable | Set? | Purpose |
|---|---|---|
| `STRIPE_SECRET_KEY` | ✅ Encrypted | **LIVE** mode (`sk_live_...`) as of 2026-08-27 - real charges |
| `STRIPE_WEBHOOK_SECRET` | ✅ Encrypted | Matches a **live-mode** webhook endpoint registered in Stripe (test/live webhooks are separate registrations) |
| `BRIDGE_SHARED_SECRET` | ✅ Encrypted | Must match `$BridgeKey` in the store PC's `bridge-config.json` |
| `TAX_RATE` | ❌ not set | Falls back to the code default in `checkout.js` (currently `0.10`) |
| `DELIVERY_FEE` | ❌ not set | Falls back to code default (currently `4`) |
| `DELIVERY_MINIMUM` | ❌ not set | Falls back to code default (currently `22`) |

**To change tax rate / delivery fee / delivery minimum:** either (a) set the
corresponding Cloudflare env var (no code change, no redeploy of code needed
- but Cloudflare env var changes still need the project redeployed at least
once to take effect on the live Function), or (b) edit the fallback default
directly in `functions/api/checkout.js` and redeploy. **Either way, also
update `js/config.js`'s matching value** (`taxRate`, `deliveryFee`,
`deliveryMinimum`) - it's a separate, client-side-only copy used for display
and the pre-submit UX checks; `checkout.js` is what actually enforces
amounts, `config.js` just needs to agree with it so the UI doesn't show a
different number than what gets charged.

The publishable key (`js/config.js` → `stripePublishableKey`) is **not** a
secret - it's meant to be public - but it must be the `pk_live_...` key
matching whichever `STRIPE_SECRET_KEY` mode is currently set. Mismatched
test/live keys between client and server break checkout entirely (the two
modes are completely separate in Stripe, not just a flag).

## Current feature set (as of 2026-08-27 - check CHANGELOG.md for anything newer)

- Cart + Stripe Elements checkout (live payments)
- **Pay at counter / Pay upon delivery** - skips Stripe, order still reaches
  the POS immediately but shows an open/unpaid balance in Order Entry until
  settled in person. Name/phone/email (+address for delivery) still
  required - the only fraud/no-show check since no card is charged.
- **$22 delivery-only minimum order** (food subtotal, before tax/fee) -
  enforced server-side, no minimum for pickup.
- PWA install banner, offline-capable via service worker cache
- Google Analytics (`gtag.js`, `G-TJLMJXN15W`)
- Missed-order safety net comparing Stripe's real payment record against
  what actually landed in the POS (store-side, see
  `OnlineOrderBridge\INTEGRATION.md`)

## Testing without real money

There's no test-mode toggle anymore now that live keys are in place - you'd
need to temporarily swap `STRIPE_SECRET_KEY` (Cloudflare) and
`stripePublishableKey` (`config.js`) back to their `sk_test_`/`pk_test_`
pair to test card payments without charging a real card. The "pay at
counter"/"pay upon delivery" path never touches Stripe either way, so it's
always safe to test for free - just remember to clean up any test order
from the real POS database afterward (see `OnlineOrderBridge\INTEGRATION.md`
→ "Troubleshooting" for the cleanup SQL) since it does reach production
Order Entry.
