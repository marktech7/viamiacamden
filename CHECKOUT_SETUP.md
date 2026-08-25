# Via Mia — Stripe Checkout Setup

A real shopping cart + card checkout on the static site, using **Stripe** for payment.

Stripe's recommended flow for an inline (non-redirect) card field is
**PaymentIntents**:

```
Browser (static cart)                      Pages Function /api/checkout        Stripe
─────────────────────                      ────────────────────────────        ──────
cart.js builds the cart
   │  click "Pay Now"
   │
   ├─ POST /api/checkout { items, ... } ──► recompute total, then
   │                                        POST api.stripe.com/v1/payment_intents
   │                                        with the SECRET key (sk_...)
   │◄──────── { success, clientSecret } ────┘
   │
   │  Stripe.js shows a secure card field (card data never touches our code)
   │  stripe.confirmCardPayment(clientSecret, { payment_method: { card } })
   │  ─────────────────────────────────────────────────────────────────────►
   │◄──────────────────────── { paymentIntent } ────────────────────────────
   │
   └─ show order reference, clear cart
```

The site is on **Cloudflare Pages**, so the server bit is a **Pages Function**
(`functions/api/checkout.js`) — it deploys with the site, same domain, no CORS.

**Why the server bit is unavoidable:** creating the PaymentIntent needs your **secret
key**, and a static site can't hold a secret safely. The Function also **recomputes
the order total** so the price can't be tampered with in the browser.

---

## Step 1 — Keys

Test keys from your dashboard (<https://dashboard.stripe.com/test/apikeys>, TEST mode):
- **Publishable:** `pk_test_...` — goes in `js/config.js` (`stripePublishableKey`).
- **Secret:** `sk_test_...` — goes ONLY in Cloudflare (Step 2). Never in the repo.

> Stripe keys are `pk_`/`sk_`. Publishable is safe in the browser; secret must stay
> server-side.

---

## Step 2 — Add the SECRET key to Cloudflare Pages

Cloudflare dashboard → your Pages project → **Settings → Environment variables**:

| Variable | Value | Notes |
|----------|-------|-------|
| `STRIPE_SECRET_KEY` | `sk_test_xxxxxxxx` | **Mark as Secret / encrypted** |
| `TAX_RATE` | `0.09375` | optional (default) |
| `DELIVERY_FEE` | `5` | optional (default) |

Save and redeploy so the Function picks them up.

---

## Step 3 — Test

1. Run locally with the Functions runtime: `npx wrangler pages dev .`
   (plain `python -m http.server` serves the site but NOT `/api/checkout`.)
2. Add items → choose Pickup/Delivery → **Checkout** → fill name/phone/email → enter card
   in the Stripe field → **Pay Now**.
3. Use a Stripe **test card** (e.g. `4242 4242 4242 4242`, any future expiry, any CVC,
   any ZIP). Use `4000 0000 0000 0002` to test a decline.
4. The PaymentIntent appears in your Stripe dashboard (Test mode → Payments); the
   success popup shows the `paymentIntent.id` (`pi_...`).

---

## Step 4 — Go live (later)

You can switch to a live account anytime. Then:
1. Dashboard → toggle off **Test mode** → copy `pk_live_...` and `sk_live_...`.
2. Set `stripePublishableKey` in `js/config.js` to the **live publishable** key.
3. In Cloudflare env, set `STRIPE_SECRET_KEY` to the **live secret** key; redeploy.
4. `js/cart.js` always loads Stripe.js from `https://js.stripe.com/v3/` — the key
   prefix selects test/live mode, so no code change is needed there.

---

## Files

| File | Purpose |
|------|---------|
| `js/config.js` | Publishable key + endpoint + tax/delivery settings |
| `js/cart.js` | Cart logic, auto-wires menu cards, mounts the Stripe card field, confirms payment with Stripe.js |
| `functions/api/checkout.js` | Pages Function: recompute total, create a PaymentIntent with the secret key |
| `index.html` `#card-element`, `css/styles.css` | Card field container + cart/checkout UI |

## Notes

- Customer **name / phone / email / address** are sent to the Function and stored on
  the PaymentIntent as `metadata` (visible in your Stripe dashboard).
- Card data is entered in Stripe Elements' hosted iframe field, so raw card numbers
  never reach our code (lowest PCI burden).
