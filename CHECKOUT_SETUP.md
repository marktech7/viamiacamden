# Via Mia — Shift4 Checkout Setup

A real shopping cart + card checkout on the static site, using **Shift4** for payment.

Your Shift4 account uses the **classic API** (`api.shift4.com`, `pk_`/`sk_` keys). We
confirmed (by probing your test key) that it supports the **tokenize-then-charge** model
and does NOT have checkout-session / checkout-request endpoints. So the flow is:

```
Browser (static cart)                      Pages Function /api/checkout        Shift4
─────────────────────                      ────────────────────────────        ──────
cart.js builds the cart
   │  Shift4.js shows a secure card field (card data never touches our code)
   │  click "Pay Now" → shift4.createToken(card) → token.id
   │
   ├─ POST /api/checkout { token, items } ─► recompute total, then
   │                                         POST api.shift4.com/charges with the
   │                                         token + SECRET key (sk_...)
   │◄──────── { success, chargeId } ────────┘
   │
   └─ show order reference, clear cart
```

The site is on **Cloudflare Pages**, so the server bit is a **Pages Function**
(`functions/api/checkout.js`) — it deploys with the site, same domain, no CORS.

**Why the server bit is unavoidable:** charging the token needs your **secret key**, and a
static site can't hold a secret safely. The Function also **recomputes the order total** so
the price can't be tampered with in the browser.

---

## Step 1 — Keys (already partly done)

Test keys from your dashboard (<https://dev.shift4.com/dashboard>, TEST mode):
- **Public:** `pk_test_LkTDbWtT9F9ENiKfbG7ITFeH` — already set in `js/config.js`.
- **Secret:** `sk_test_...` — goes ONLY in Cloudflare (Step 2). Never in the repo.

> Shift4 keys are `pk_`/`sk_`. Public is safe in the browser; secret must stay server-side.

---

## Step 2 — Add the SECRET key to Cloudflare Pages

Cloudflare dashboard → your Pages project → **Settings → Environment variables**:

| Variable | Value | Notes |
|----------|-------|-------|
| `SHIFT4_SECRET_KEY` | `sk_test_xxxxxxxx` | **Mark as Secret / encrypted** |
| `TAX_RATE` | `0.09375` | optional (default) |
| `DELIVERY_FEE` | `5` | optional (default) |

Save and redeploy so the Function picks them up.

---

## Step 3 — Test

1. Run locally with the Functions runtime: `npx wrangler pages dev .`
   (plain `python -m http.server` serves the site but NOT `/api/checkout`.)
2. Add items → choose Pickup/Delivery → **Checkout** → fill name/phone/email → enter card
   in the Shift4 field → **Pay Now**.
3. Use a Shift4 **test card** (e.g. `4242 4242 4242 4242`, any future expiry, any CVC).
4. The charge appears in your Shift4 dashboard (test mode); the success popup shows the
   `chargeId`.

---

## Step 4 — Go live (later)

You can request a live account anytime. Then:
1. Dashboard → **Live** → copy `pk_live_...` and `sk_live_...`.
2. Set `shift4PublicKey` in `js/config.js` to the **live public** key.
3. In Cloudflare env, set `SHIFT4_SECRET_KEY` to the **live secret** key; redeploy.
4. `js/cart.js` uses `https://js.dev.shift4.com/shift4.js`; the key prefix selects the
   mode, so no code change is needed (confirm the live JS host in Shift4's docs if they
   differ).

---

## Files

| File | Purpose |
|------|---------|
| `js/config.js` | Public key + endpoint + tax/delivery settings |
| `js/cart.js` | Cart logic, auto-wires menu cards, mounts Shift4 card field, tokenizes, calls the Function |
| `functions/api/checkout.js` | Pages Function: recompute total, create the charge with the secret key |
| `index.html` `#card-element`, `css/styles.css` | Card field container + cart/checkout UI |

## Notes

- Customer **name / phone / email / address** are sent to the Function and stored on the
  charge as `metadata` (visible in your Shift4 dashboard).
- Card data is entered in Shift4's hosted iframe field, so raw card numbers never reach our
  code (lowest PCI burden).
