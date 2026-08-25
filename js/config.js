// ── Via Mia checkout config ──────────────────────────────────────────────
// The PUBLIC key is safe to expose in the browser. Test public keys start with
// pk_test_, live with pk_live_. The SECRET key (sk_...) must NEVER be in this file —
// it lives only as a Cloudflare Pages env secret (STRIPE_SECRET_KEY).
window.VIA_MIA_CONFIG = {
  // Stripe publishable (public) key — test mode.
  stripePublishableKey: 'pk_test_51U71pGDF2SVPvkOdT9qILVsId62VUwUhsRXTLH0TR7ZA991MuY3V6joW8j1gOD1qSwFOYQtU2UbMojVvdoerZ9QP00sYxJfya7',

  // Our Cloudflare Pages Function that creates the PaymentIntent (same domain).
  checkoutEndpoint: '/api/checkout',

  // Order settings (must match the values in the Pages Function env)
  taxRate: 0.09375,      // San Jose, CA combined sales tax
  deliveryFee: 5.00,     // flat delivery fee
  currency: 'USD'
};
