/* Via Mia — cart + Shift4 checkout
 * - Auto-wires every .menu-card with Add-to-cart controls by parsing its .price
 * - Cart state persisted in localStorage
 * - Checkout opens Shift4 hosted card form, tokenizes client-side, then POSTs
 *   the token + cart to the Cloudflare Worker which recomputes the total and charges.
 */
(function () {
  'use strict';

  var CFG = window.VIA_MIA_CONFIG || {};
  var STORAGE_KEY = 'viamia-cart-v1';
  // Shift4.js — collects card data in a secure iframe and tokenizes it.
  // The pk_ key selects test/live mode.
  var SHIFT4_JS = 'https://js.dev.shift4.com/shift4.js';

  // ── Cart state ────────────────────────────────────────────────────────
  // Each line: { id, name, size, price, qty }
  var cart = loadCart();

  function loadCart() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; }
    catch (e) { return []; }
  }
  function saveCart() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cart)); } catch (e) {}
  }
  function money(n) { return '$' + (Math.round(n * 100) / 100).toFixed(2); }

  function lineId(name, size) { return name + '||' + size; }

  function addToCart(name, size, price) {
    var id = lineId(name, size);
    var existing = cart.find(function (l) { return l.id === id; });
    if (existing) { existing.qty += 1; }
    else { cart.push({ id: id, name: name, size: size, price: price, qty: 1 }); }
    saveCart(); renderCart(); pulseCart();
  }
  function setQty(id, qty) {
    var line = cart.find(function (l) { return l.id === id; });
    if (!line) return;
    line.qty = qty;
    if (line.qty <= 0) cart = cart.filter(function (l) { return l.id !== id; });
    saveCart(); renderCart();
  }

  function orderType() {
    var el = document.querySelector('input[name="order-type"]:checked');
    return el ? el.value : 'pickup';
  }
  function subtotal() {
    return cart.reduce(function (s, l) { return s + l.price * l.qty; }, 0);
  }
  function totals() {
    var sub = subtotal();
    var delivery = orderType() === 'delivery' ? (CFG.deliveryFee || 0) : 0;
    var tax = (sub + delivery) * (CFG.taxRate || 0);
    return { sub: sub, delivery: delivery, tax: tax, total: sub + delivery + tax };
  }

  // ── Parse a .price string into selectable options ─────────────────────
  // Handles:  "M $24.99 | L $29.99 | XL $39.99 | PTY $69.99"
  //           "$7.99"
  //           "8 for $12.99"
  function parsePrice(text) {
    return text.split('|').map(function (seg) {
      seg = seg.trim();
      var m = seg.match(/\$\s*([0-9]+(?:\.[0-9]{1,2})?)/);
      if (!m) return null;
      var price = parseFloat(m[1]);
      var label = seg.slice(0, m.index).replace(/[-–:]/g, '').trim(); // text before the $
      return { label: label, price: price };
    }).filter(Boolean);
  }

  // ── Wire Add-to-cart controls onto every menu card ────────────────────
  function wireMenuCards() {
    var cards = document.querySelectorAll('.menu-card');
    cards.forEach(function (card) {
      var nameEl = card.querySelector('h3');
      var priceEl = card.querySelector('.price');
      if (!nameEl || !priceEl) return;
      var name = nameEl.textContent.trim();
      var opts = parsePrice(priceEl.textContent);
      if (!opts.length) return;

      var content = card.querySelector('.menu-card-content') || card;
      var controls = document.createElement('div');
      controls.className = 'card-cart-controls';

      var select = null;
      if (opts.length > 1) {
        select = document.createElement('select');
        select.className = 'card-size-select';
        opts.forEach(function (o, i) {
          var opt = document.createElement('option');
          opt.value = i;
          opt.textContent = (o.label ? o.label + ' — ' : '') + money(o.price);
          select.appendChild(opt);
        });
        controls.appendChild(select);
      }

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-add-cart';
      btn.textContent = 'Add to cart';
      btn.addEventListener('click', function () {
        var idx = select ? parseInt(select.value, 10) : 0;
        var o = opts[idx];
        addToCart(name, o.label || 'Regular', o.price);
      });
      controls.appendChild(btn);
      content.appendChild(controls);
    });
  }

  // ── Render the cart panel ─────────────────────────────────────────────
  function renderCart() {
    var count = cart.reduce(function (s, l) { return s + l.qty; }, 0);
    setText('cart-count', count);
    setText('cart-count-mobile', count);
    toggle('cart-count', count === 0); // hidden when 0

    var itemsEl = document.getElementById('cart-items');
    var summaryEl = document.getElementById('cart-summary');
    if (!itemsEl) return;

    if (!cart.length) {
      itemsEl.innerHTML = '<p class="cart-empty">Your cart is empty. Add items from the menu.</p>';
      if (summaryEl) summaryEl.hidden = true;
      return;
    }

    itemsEl.innerHTML = '';
    cart.forEach(function (l) {
      var row = document.createElement('div');
      row.className = 'cart-item';
      row.innerHTML =
        '<div class="cart-item-info">' +
          '<span class="cart-item-name">' + escapeHtml(l.name) + '</span>' +
          (l.size && l.size !== 'Regular' ? '<span class="cart-item-size">' + escapeHtml(l.size) + '</span>' : '') +
        '</div>' +
        '<div class="cart-item-qty">' +
          '<button type="button" class="qty-btn" data-act="dec">−</button>' +
          '<span>' + l.qty + '</span>' +
          '<button type="button" class="qty-btn" data-act="inc">+</button>' +
        '</div>' +
        '<span class="cart-item-price">' + money(l.price * l.qty) + '</span>' +
        '<button type="button" class="cart-item-remove" data-act="rm" aria-label="Remove">&#x2715;</button>';
      row.querySelector('[data-act="dec"]').addEventListener('click', function () { setQty(l.id, l.qty - 1); });
      row.querySelector('[data-act="inc"]').addEventListener('click', function () { setQty(l.id, l.qty + 1); });
      row.querySelector('[data-act="rm"]').addEventListener('click', function () { setQty(l.id, 0); });
      itemsEl.appendChild(row);
    });

    var t = totals();
    setText('cart-subtotal', money(t.sub));
    setText('cart-delivery', money(t.delivery));
    setText('cart-tax', money(t.tax));
    setText('cart-total', money(t.total));
    toggle('cart-delivery-row', t.delivery === 0);
    if (summaryEl) summaryEl.hidden = false;
  }

  // ── Panel open/close ──────────────────────────────────────────────────
  function openCart() {
    show('cart-overlay'); show('cart-panel');
    document.getElementById('cart-panel').classList.add('open');
    document.body.style.overflow = 'hidden';
  }
  function closeCart() {
    document.getElementById('cart-panel').classList.remove('open');
    hide('cart-overlay'); hide('cart-panel');
    document.body.style.overflow = '';
  }
  function pulseCart() {
    var c = document.getElementById('cart-count');
    if (c) { c.classList.remove('pulse'); void c.offsetWidth; c.classList.add('pulse'); }
  }

  // ── Checkout ──────────────────────────────────────────────────────────
  var shift4Loaded = null;
  function loadShift4() {
    if (shift4Loaded) return shift4Loaded;
    shift4Loaded = new Promise(function (resolve, reject) {
      if (window.Shift4) return resolve(window.Shift4);
      var s = document.createElement('script');
      s.src = SHIFT4_JS;
      s.onload = function () {
        if (window.Shift4) resolve(window.Shift4);
        else reject(new Error('Shift4.js did not load'));
      };
      s.onerror = function () { reject(new Error('Failed to load Shift4')); };
      document.head.appendChild(s);
    });
    return shift4Loaded;
  }

  // Lazily create the Shift4 instance and mount the card component once.
  var shift4Instance = null, cardComponent = null;
  function ensureCardMounted() {
    return loadShift4().then(function (Shift4) {
      if (!shift4Instance) shift4Instance = Shift4(CFG.shift4PublicKey);
      if (!cardComponent) {
        cardComponent = shift4Instance.createComponent('card');
        cardComponent.mount('#card-element');
      }
      return shift4Instance;
    });
  }

  function openCheckout() {
    if (!cart.length) return;
    show('checkout-overlay');
    var t = totals();
    setText('co-total', money(t.total));
    toggle('co-address-field', orderType() !== 'delivery');
    // Mount the secure Shift4 card field (no-op if already mounted / key missing).
    if (CFG.shift4PublicKey && CFG.shift4PublicKey.indexOf('REPLACE') === -1) {
      ensureCardMounted().catch(function () {
        checkoutError('Could not load the secure card form. Check your connection.');
      });
    }
  }
  function closeCheckout() { hide('checkout-overlay'); }

  function checkoutError(msg) {
    var el = document.getElementById('checkout-error');
    if (!el) return;
    el.textContent = msg; el.hidden = !msg;
  }

  function handleCheckoutSubmit(e) {
    e.preventDefault();
    checkoutError('');
    var name = val('co-name'), phone = val('co-phone'), email = val('co-email');
    var address = val('co-address');
    if (!name || !phone || !email) { checkoutError('Please fill in name, phone and email.'); return; }
    if (orderType() === 'delivery' && !address) { checkoutError('Please enter a delivery address.'); return; }
    if (!CFG.shift4PublicKey || CFG.shift4PublicKey.indexOf('REPLACE') !== -1) {
      checkoutError('Payment is not configured yet (missing Shift4 public key).'); return;
    }

    var payBtn = document.getElementById('co-pay-btn');
    payBtn.disabled = true; payBtn.textContent = 'Processing…';
    var customer = { name: name, phone: phone, email: email, address: address };

    // 1) Tokenize the card in Shift4's secure iframe (card data never touches us).
    // 2) Send the token + cart to our Function, which recomputes the total and charges.
    ensureCardMounted()
      .then(function (shift4) { return shift4.createToken(cardComponent); })
      .then(function (token) { return chargeOnServer(token.id, customer); })
      .then(function (data) { onPaymentSuccess(data); })
      .catch(function (err) {
        checkoutError(shift4Message(err));
        payBtn.disabled = false; payBtn.textContent = 'Pay Now';
      });
  }

  // Send the token + cart to our Pages Function; it recomputes the total and charges.
  function chargeOnServer(token, customer) {
    return fetch(CFG.checkoutEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: token,
        orderType: orderType(),
        items: cart.map(function (l) { return { name: l.name, size: l.size, price: l.price, qty: l.qty }; }),
        customer: customer
      })
    }).then(function (r) {
      return r.json().then(function (data) {
        if (!r.ok || !data.success) throw new Error(data.error || 'Charge declined.');
        return data;
      });
    });
  }

  // Shift4.js rejects createToken with an object that has .message or .error.message.
  function shift4Message(err) {
    if (!err) return 'Payment failed. Please try again.';
    if (err.error && err.error.message) return err.error.message;
    if (err.message) return err.message;
    return 'Payment failed. Please check your card details.';
  }

  function onPaymentSuccess(data) {
    cart = []; saveCart(); renderCart();
    closeCheckout(); closeCart();
    var ref = data && data.chargeId ? '\n\nOrder reference: ' + data.chargeId : '';
    alert('Thank you! Your order has been placed and payment received. We will call you when it is ready.' + ref);
  }

  // ── Small DOM helpers ─────────────────────────────────────────────────
  function setText(id, v) { var e = document.getElementById(id); if (e) e.textContent = v; }
  function val(id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; }
  function show(id) { var e = document.getElementById(id); if (e) e.hidden = false; }
  function hide(id) { var e = document.getElementById(id); if (e) e.hidden = true; }
  function toggle(id, hidden) { var e = document.getElementById(id); if (e) e.hidden = hidden; }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ── Init ──────────────────────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', function () {
    wireMenuCards();
    renderCart();

    on('cart-toggle', 'click', openCart);
    on('cart-toggle-mobile', 'click', openCart);
    on('cart-close', 'click', closeCart);
    on('cart-overlay', 'click', closeCart);
    on('cart-checkout-btn', 'click', openCheckout);
    on('checkout-close', 'click', closeCheckout);
    on('checkout-overlay', 'click', function (e) { if (e.target.id === 'checkout-overlay') closeCheckout(); });

    document.querySelectorAll('input[name="order-type"]').forEach(function (r) {
      r.addEventListener('change', function () {
        renderCart();
        toggle('co-address-field', orderType() !== 'delivery');
      });
    });

    var form = document.getElementById('checkout-form');
    if (form) form.addEventListener('submit', handleCheckoutSubmit);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeCheckout(); closeCart(); }
    });
  });

  function on(id, evt, fn) { var e = document.getElementById(id); if (e) e.addEventListener(evt, fn); }
})();
