// ── Via Mia checkout config ──────────────────────────────────────────────
// The PUBLIC key is safe to expose in the browser. Test public keys start with
// pk_test_, live with pk_live_. The SECRET key (sk_...) must NEVER be in this file —
// it lives only as a Cloudflare Pages env secret (STRIPE_SECRET_KEY).
window.VIA_MIA_CONFIG = {
  // Stripe publishable (public) key — LIVE mode (real charges).
  stripePublishableKey: 'pk_live_51U71pGDF2SVPvkOdkycDpW1ux3NSwyPAhjuTWZtNsH3tkUifI55S21NEEea7UZvskTI4bbOYe6JRlW1aHm2bp2EN000YNCQekz',

  // Our Cloudflare Pages Function that creates the PaymentIntent (same domain).
  checkoutEndpoint: '/api/checkout',

  // Order settings (must match the values in the Pages Function env)
  taxRate: 0.10,           // San Jose, CA combined sales tax
  deliveryFee: 4.00,       // flat delivery fee
  deliveryMinimum: 22.00,  // delivery-only minimum order (food subtotal, before tax/fee) - no minimum for pickup

  // Mirrors index/functions/_lib/hours.js - MUST stay in sync with it. Used
  // only to build the "schedule for later" date/time picker options in the
  // browser; checkout.js re-validates every scheduled time server-side
  // against that same file regardless of what this sends, so this being
  // stale would only make the *picker* wrong, never let a bad time through.
  scheduleHours: {
    openHour: 8, openMinute: 0,
    earliestPickupHour: 10, earliestPickupMinute: 50,
    closeDelivery: { hour: 20, minute: 30 },  // 8:30 PM, daily
    closePickup: { hour: 20, minute: 45 },    // 8:45 PM, daily
    maxDaysAhead: 7,
    minLeadPickup: 20, minLeadDelivery: 40  // owner directive 2026-09-14 - was a flat minLeadMinutes: 60
  },
  currency: 'USD',

  // EMERGENCY FALLBACK - 2026-09-14: owner asked to route customers to ToGo
  // Order instead of our own checkout while the store's Order Processor is
  // intermittently failing to print/register some online and future orders.
  // Set togoFallbackActive to false to restore normal on-site checkout -
  // nothing else in the site needs to change.
  togoFallbackActive: true, // 2026-09-14 - owner: route to ToGo Order (their pre-existing ordering link) while print/stuck-order issues are being fixed
  togoOrderUrl: 'https://togoorder.com/web/1491#/'
};
