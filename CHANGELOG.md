# Via Mia Pizza Camden — Website Changelog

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
