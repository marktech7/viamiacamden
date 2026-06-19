// ── Via Mia checkout config ──────────────────────────────────────────────
// The PUBLIC key is safe to expose in the browser. Test public keys start with
// pk_test_, live with pk_live_. The SECRET key (sk_...) must NEVER be in this file —
// it lives only as a Cloudflare Pages env secret (SHIFT4_SECRET_KEY).
window.VIA_MIA_CONFIG = {
  // Shift4 publishable (public) key — test mode.
  shift4PublicKey: 'pk_test_LkTDbWtT9F9ENiKfbG7ITFeH',

  // Our Cloudflare Pages Function that signs the checkout request (same domain).
  checkoutEndpoint: '/api/checkout',

  // Order settings (must match the values in the Pages Function env)
  taxRate: 0.09375,      // San Jose, CA combined sales tax
  deliveryFee: 5.00,     // flat delivery fee
  currency: 'USD'
};
