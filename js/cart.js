/* Via Mia — cart + Stripe checkout
 * - Auto-wires every .menu-card with Add-to-cart controls by parsing its .price
 * - Cart state persisted in localStorage
 * - Checkout sends the cart to the Cloudflare Function, which recomputes the
 *   total and creates a Stripe PaymentIntent, then confirms the card payment
 *   client-side via Stripe Elements.
 */
(function () {
  'use strict';

  var CFG = window.VIA_MIA_CONFIG || {};
  var STORAGE_KEY = 'viamia-cart-v1';

  // ── Pizza customizer options (mirror the ToGo ordering flow) ──────────
  // Crust, sauce and toppings — plus their upcharges — all change with the
  // pizza SIZE, exactly as shown on the ToGo medium/large/extra-large/party
  // screens. The model below is keyed by the size labels the menu uses
  // (M, L, XL, PTY). Edit the numbers here if the shop's pricing changes.
  //
  // Each size defines: crust[], sauce[], toppings[] — every entry is
  // { label, extra } where `extra` is the dollar upcharge (0 = included).
  var PIZZA_OPTIONS = {
    M: {
      crust: [
        { label: 'Original Medium Crust', extra: 0 },
        { label: 'Thin Crust', extra: 0 },
        { label: 'Extra Thick Crust', extra: 1.35 },
        { label: 'Cauliflower Gluten Free', extra: 3.00 }
      ],
      sauce: sauces(3.00),
      toppings: toppingsFor('M')
    },
    L: {
      crust: [
        { label: 'Original Medium Crust', extra: 0 },
        { label: 'Thin Crust', extra: 0 },
        { label: 'Extra Thick Crust', extra: 1.90 },
        { label: 'Large 14" Gluten Free', extra: 3.99 }
      ],
      sauce: sauces(3.00),
      toppings: toppingsFor('L')
    },
    XL: {
      crust: [
        { label: 'Original Medium Crust', extra: 0 },
        { label: 'Thin Crust', extra: 0 },
        { label: 'Extra Thick Crust', extra: 2.16 }
      ],
      sauce: sauces(3.00),
      toppings: toppingsFor('XL')
    },
    PTY: {
      crust: [
        { label: 'Regular Crust', extra: 0 },
        { label: 'Thin Crust', extra: 0 },
        { label: 'Thick Crust', extra: 6.00 }
      ],
      sauce: [
        { label: 'Tomato Sauce', extra: 0 },
        { label: 'Garlic Sauce', extra: 6.00 },
        { label: 'Pesto Sauce', extra: 6.00 },
        { label: 'Chipotle Sauce', extra: 6.00 },
        { label: 'BBQ Sauce', extra: 6.00 },
        { label: 'Alfredo Sauce', extra: 6.00 }
      ],
      toppings: toppingsFor('PTY')
    }
  };

  // Premium sauces share one upcharge per size; Tomato is always included.
  function sauces(extra) {
    return [
      { label: 'Tomato Sauce', extra: 0 },
      { label: 'Pesto Sauce', extra: extra },
      { label: 'BBQ Sauce', extra: extra },
      { label: 'Chipotle Sauce', extra: extra },
      { label: 'Alfredo Sauce', extra: extra },
      { label: 'Garlic Sauce', extra: extra }
    ];
  }

  // Additional-toppings list per size. Most toppings sit at a "base" price;
  // a set of premium toppings costs more. Party size is a flat rate for all.
  // (Transcribed from the ToGo size screens.)
  function toppingsFor(size) {
    // [base, premium] price per size, and the premium-topping set.
    var TABLE = {
      M:   { base: 1.99, premium: 2.49 },
      L:   { base: 2.99, premium: 3.49 },
      XL:  { base: 3.99, premium: 4.99 },
      PTY: { base: 6.00, premium: 6.00 }
    };
    var premiumSet = {
      'Linguica': 1, 'Sausage': 1, 'Bacon': 1, 'Extra Cheese': 1, 'Pesto': 1,
      'Sundried Tomato': 1, 'Grilled Chicken': 1, 'Marinated Artichoke Hearts': 1,
      'Steak': 1, 'Anchovies': 1
    };
    // Per the images: Sausage is premium at M but base at L; Feta is premium
    // at M/L but base at XL; Anchovies base at XL. Handle those exceptions.
    var exceptions = {
      L:   { 'Sausage': 'base', 'Pepperoni': 'base' },
      XL:  { 'Feta Cheese': 'base', 'Anchovies': 'base', 'Sausage': 'base', 'Pepperoni': 'base', 'Linguica': 'base' }
    };
    // Feta is premium at M and L.
    var fetaPremium = { M: 1, L: 1 };

    var names = [
      'Cheese',
      'Chopped Garlic', 'Zucchini', 'Pineapple', 'Mild Peppers', 'Black Olives',
      'Red Onions', 'Spinach', 'Green Peppers', 'Broccoli', 'Mushrooms',
      'Roma Tomatoes', 'Ground Beef', 'Salami', 'Linguica', 'Sausage',
      'Pepperoni', 'Ham', 'Jalapeno Peppers', 'Bacon', 'Extra Cheese',
      'Pesto', 'Sundried Tomato', 'Grilled Chicken', 'Marinated Artichoke Hearts',
      'Steak', 'Feta Cheese', 'Anchovies'
    ];
    var t = TABLE[size];
    return names.map(function (name) {
      // Plain "Cheese" is included on M/L/XL; Party charges for it like the rest.
      if (name === 'Cheese') return { label: 'Cheese', extra: size === 'PTY' ? t.base : 0 };
      var isPremium = !!premiumSet[name];
      if (name === 'Feta Cheese') isPremium = !!fetaPremium[size];
      var ex = exceptions[size] && exceptions[size][name];
      if (ex === 'base') isPremium = false;
      if (ex === 'premium') isPremium = true;
      return { label: name, extra: isPremium ? t.premium : t.base };
    });
  }

  // Cards inside these containers are pizzas → they open the customizer.
  var PIZZA_SECTION_IDS = ['meat-pizzas', 'chicken-pizzas', 'veggie-pizzas'];
  // Stripe.js — collects card data in a secure iframe (Elements).
  // The pk_ key selects test/live mode.
  var STRIPE_JS = 'https://js.stripe.com/v3/';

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

  function lineId(name, size, opts) {
    opts = opts || {};
    var toppings = (opts.toppings || []).join(',');
    return [name, size, opts.crust || '', opts.sauce || '', toppings,
            opts.whoFor || '', opts.notes || ''].join('||');
  }

  // Simple items (non-pizza): name + size + price, quantity merges.
  function addToCart(name, size, price) {
    addLine({ name: name, size: size, price: price, qty: 1 });
  }

  // General add: a fully-formed line (used by the pizza customizer too).
  // Lines with identical name/size/options merge; anything different is its
  // own line so a customized pizza never collides with a plain one.
  function addLine(line) {
    var toppings = line.toppings || [];
    var opts = { crust: line.crust, sauce: line.sauce, toppings: toppings,
                 whoFor: line.whoFor, notes: line.notes };
    var id = lineId(line.name, line.size, opts);
    var qty = line.qty || 1;
    var existing = cart.find(function (l) { return l.id === id; });
    if (existing) { existing.qty += qty; }
    else {
      cart.push({
        id: id, name: line.name, size: line.size, price: line.price, qty: qty,
        crust: line.crust || '', sauce: line.sauce || '', toppings: toppings,
        whoFor: line.whoFor || '', notes: line.notes || ''
      });
    }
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

  // Is this card a pizza (lives in one of the pizza sections)?
  function isPizzaCard(card) {
    return PIZZA_SECTION_IDS.some(function (id) {
      var sec = document.getElementById(id);
      return sec && sec.contains(card);
    });
  }

  // Create Your Own Pizza: an info-only card (no parseable .price). Give it a
  // "Customize & add" button that opens the same customizer with its own base
  // prices and a plain-cheese start. Crust/sauce/toppings pricing comes from
  // the shared per-size model (PIZZA_OPTIONS keyed on M/L/XL), same as ToGo.
  var CYO_SIZES = [
    { label: 'M', price: 15.35 },
    { label: 'L', price: 21.49 },
    { label: 'XL', price: 29.99 }
  ];
  function wireCreateYourOwn() {
    var sec = document.getElementById('create-your-own');
    if (!sec) return;
    var card = sec.querySelector('.menu-card');
    if (!card || card.querySelector('.card-cart-controls')) return; // already wired
    var content = card.querySelector('.menu-card-content') || card;
    var controls = document.createElement('div');
    controls.className = 'card-cart-controls';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-add-cart';
    btn.textContent = 'Customize & add';
    btn.addEventListener('click', function () {
      openCustomizer({
        name: 'Create Your Own Pizza',
        desc: 'Build your own — choose size, crust, sauce and toppings.',
        sizes: CYO_SIZES,
        preselectToppings: ['Cheese']   // starts as a plain cheese pizza
      });
    });
    controls.appendChild(btn);
    content.appendChild(controls);
  }

  // ── Wire Add-to-cart controls onto every menu card ────────────────────
  function wireMenuCards() {
    wireCreateYourOwn();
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

      // Pizzas open the ToGo-style customizer (crust, sauce, who-for, qty…).
      if (isPizzaCard(card)) {
        var descEl = card.querySelector('p');
        var desc = descEl ? descEl.textContent.trim() : '';
        var pbtn = document.createElement('button');
        pbtn.type = 'button';
        pbtn.className = 'btn btn-add-cart';
        pbtn.textContent = 'Customize & add';
        pbtn.addEventListener('click', function () {
          openCustomizer({ name: name, desc: desc, sizes: opts });
        });
        controls.appendChild(pbtn);
        content.appendChild(controls);
        return;
      }

      // Non-pizza items: inline size picker + straight Add to cart.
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
      // Detail lines: crust, sauce, who-for, notes (only what's present).
      var details = [];
      if (l.crust) details.push(escapeHtml(l.crust));
      if (l.sauce) details.push(escapeHtml(l.sauce));
      var detailHtml = details.length
        ? '<span class="cart-item-detail">' + details.join(' · ') + '</span>' : '';
      if (l.toppings && l.toppings.length) {
        detailHtml += '<span class="cart-item-detail">+ ' +
          escapeHtml(l.toppings.join(', ')) + '</span>';
      }
      if (l.whoFor) detailHtml += '<span class="cart-item-detail">For: ' + escapeHtml(l.whoFor) + '</span>';
      if (l.notes) detailHtml += '<span class="cart-item-detail">Note: ' + escapeHtml(l.notes) + '</span>';
      row.innerHTML =
        '<div class="cart-item-info">' +
          '<span class="cart-item-name">' + escapeHtml(l.name) + '</span>' +
          (l.size && l.size !== 'Regular' ? '<span class="cart-item-size">' + escapeHtml(l.size) + '</span>' : '') +
          detailHtml +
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

  // ── Pizza customizer ──────────────────────────────────────────────────
  // Holds the in-progress selection for the open customizer.
  var cz = null;

  // The per-size crust/sauce/toppings for whatever size is currently selected.
  // Falls back to XL pricing if a pizza uses a size label we don't recognise.
  function czSizeConfig() {
    var label = cz.pizza.sizes[cz.sizeIdx].label;
    return PIZZA_OPTIONS[label] || PIZZA_OPTIONS.XL;
  }

  // Render a group of radio-style option buttons; onPick(index) fires on click.
  function renderOptionGroup(containerId, options, selectedIdx, onPick) {
    var wrap = document.getElementById(containerId);
    if (!wrap) return;
    wrap.innerHTML = '';
    options.forEach(function (o, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'cz-option' + (i === selectedIdx ? ' selected' : '');
      // For sizes, o.price is the absolute price; show it. For crust/sauce show upcharge only.
      var priceTag = (typeof o.price === 'number')
        ? ' <span class="cz-option-price">' + money(o.price) + '</span>'
        : (o.extra ? ' <span class="cz-option-price">+' + money(o.extra) + '</span>' : '');
      b.innerHTML = '<span class="cz-radio"></span><span class="cz-option-label">' +
        escapeHtml(o.label || 'Regular') + '</span>' + priceTag;
      b.addEventListener('click', function () { onPick(i); });
      wrap.appendChild(b);
    });
  }

  // Render the multi-select toppings checkboxes for the current size.
  // cz.toppings is a set of selected topping labels (persists across size
  // changes so a checked topping stays checked, just re-priced).
  function renderToppings() {
    var wrap = document.getElementById('cz-topping-options');
    if (!wrap) return;
    var list = czSizeConfig().toppings;
    wrap.innerHTML = '';
    list.forEach(function (o) {
      var checked = !!cz.toppings[o.label];
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'cz-option cz-topping' + (checked ? ' selected' : '');
      var priceTag = o.extra
        ? ' <span class="cz-option-price">+' + money(o.extra) + '</span>' : '';
      b.innerHTML = '<span class="cz-check"></span><span class="cz-option-label">' +
        escapeHtml(o.label) + '</span>' + priceTag;
      b.addEventListener('click', function () {
        if (cz.toppings[o.label]) delete cz.toppings[o.label];
        else cz.toppings[o.label] = true;
        b.classList.toggle('selected');
        refreshCustomizer();
      });
      wrap.appendChild(b);
    });
  }

  function openCustomizer(pizza) {
    // pizza = { name, desc, sizes:[{label,price}], preselectToppings:[labels] }
    var pre = {};
    (pizza.preselectToppings || []).forEach(function (t) { pre[t] = true; });
    cz = {
      pizza: pizza,
      sizeIdx: 0,          // default first size
      crustIdx: 0,         // first crust (included)
      sauceIdx: 0,         // Tomato (included)
      toppings: pre,       // set of pre-selected topping labels (e.g. Cheese)
      qty: 1
    };
    setText('cz-name', pizza.name);
    setText('cz-desc', pizza.desc || '');
    toggle('cz-desc', !pizza.desc);

    renderOptionGroup('cz-size-options', pizza.sizes, cz.sizeIdx, function (i) {
      cz.sizeIdx = i;
      // Size drives crust/sauce/toppings pricing — reset crust/sauce to the
      // included default and re-render every dependent group.
      cz.crustIdx = 0;
      cz.sauceIdx = 0;
      renderSizeDependentGroups();
      refreshCustomizer();
    });
    // Only one size? Hide the size group to match ToGo's single-price items.
    toggle('cz-size-group', pizza.sizes.length <= 1);

    renderSizeDependentGroups();

    document.getElementById('cz-whofor').value = '';
    document.getElementById('cz-notes').value = '';
    setText('cz-qty-val', '1');

    refreshCustomizer();
    show('customizer-overlay');
    document.body.style.overflow = 'hidden';
    document.querySelector('.customizer-body').scrollTop = 0;
  }

  // (Re)build crust, sauce and toppings for the currently-selected size.
  function renderSizeDependentGroups() {
    var cfg = czSizeConfig();
    renderOptionGroup('cz-crust-options', cfg.crust, cz.crustIdx, function (i) {
      cz.crustIdx = i; refreshCustomizer();
    });
    renderOptionGroup('cz-sauce-options', cfg.sauce, cz.sauceIdx, function (i) {
      cz.sauceIdx = i; refreshCustomizer();
    });
    renderToppings();
  }

  // Sum of upcharges for the currently-selected toppings at this size.
  function czToppingsTotal() {
    var cfg = czSizeConfig();
    return cfg.toppings.reduce(function (s, o) {
      return s + (cz.toppings[o.label] ? o.extra : 0);
    }, 0);
  }

  // Unit price = size price + crust + sauce + toppings (rounded to cents).
  function czUnitPrice() {
    if (!cz) return 0;
    var cfg = czSizeConfig();
    var sum = cz.pizza.sizes[cz.sizeIdx].price +
      cfg.crust[cz.crustIdx].extra +
      cfg.sauce[cz.sauceIdx].extra +
      czToppingsTotal();
    return Math.round(sum * 100) / 100;
  }

  // Re-highlight selections and update the button price.
  function refreshCustomizer() {
    markSelected('cz-size-options', cz.sizeIdx);
    markSelected('cz-crust-options', cz.crustIdx);
    markSelected('cz-sauce-options', cz.sauceIdx);
    setText('cz-price', money(czUnitPrice() * cz.qty));
  }
  function markSelected(containerId, idx) {
    var wrap = document.getElementById(containerId);
    if (!wrap) return;
    Array.prototype.forEach.call(wrap.children, function (c, i) {
      c.classList.toggle('selected', i === idx);
    });
  }

  function closeCustomizer() {
    hide('customizer-overlay');
    cz = null;
    // Return to whatever was open underneath (cart panel keeps its own lock).
    var panel = document.getElementById('cart-panel');
    if (!panel || panel.hidden) document.body.style.overflow = '';
  }

  // Ordered list of the currently-selected topping labels (menu order).
  function czSelectedToppings() {
    return czSizeConfig().toppings
      .filter(function (o) { return cz.toppings[o.label]; })
      .map(function (o) { return o.label; });
  }

  function customizerAdd() {
    if (!cz) return;
    var size = cz.pizza.sizes[cz.sizeIdx];
    var cfg = czSizeConfig();
    addLine({
      name: cz.pizza.name,
      size: size.label || 'Regular',
      price: czUnitPrice(),
      qty: cz.qty,
      crust: cfg.crust[cz.crustIdx].label,
      sauce: cfg.sauce[cz.sauceIdx].label,
      toppings: czSelectedToppings(),
      whoFor: val('cz-whofor'),
      notes: val('cz-notes')
    });
    closeCustomizer();
    openCart(); // show the cart so they see what was added, like ToGo
  }

  // ── Checkout ──────────────────────────────────────────────────────────
  var stripeLoaded = null;
  function loadStripe() {
    if (stripeLoaded) return stripeLoaded;
    stripeLoaded = new Promise(function (resolve, reject) {
      if (window.Stripe) return resolve(window.Stripe);
      var s = document.createElement('script');
      s.src = STRIPE_JS;
      s.onload = function () {
        if (window.Stripe) resolve(window.Stripe);
        else reject(new Error('Stripe.js did not load'));
      };
      s.onerror = function () { reject(new Error('Failed to load Stripe')); };
      document.head.appendChild(s);
    });
    return stripeLoaded;
  }

  // Lazily create the Stripe instance and mount the card element once.
  var stripeInstance = null, stripeElements = null, cardElement = null;
  function ensureCardMounted() {
    return loadStripe().then(function (Stripe) {
      if (!stripeInstance) stripeInstance = Stripe(CFG.stripePublishableKey);
      if (!stripeElements) stripeElements = stripeInstance.elements();
      if (!cardElement) {
        cardElement = stripeElements.create('card');
        cardElement.mount('#card-element');
      }
      return stripeInstance;
    });
  }

  function openCheckout() {
    if (!cart.length) return;
    show('checkout-overlay');
    document.body.style.overflow = 'hidden';
    checkoutError('');
    resetPayButton();
    var t = totals();
    setText('co-total', money(t.total));
    toggle('co-address-field', orderType() !== 'delivery');
    // Mount the Stripe Elements card field (no-op if already mounted / key missing).
    if (CFG.stripePublishableKey && CFG.stripePublishableKey.indexOf('REPLACE') === -1) {
      ensureCardMounted().catch(function () {
        checkoutError('Could not load the secure card form. Check your connection.');
      });
    }
  }
  // Closing checkout returns you to the cart panel, which keeps its own scroll
  // lock; only release the lock if the cart is closed too.
  function closeCheckout() {
    hide('checkout-overlay');
    resetPayButton();
    var panel = document.getElementById('cart-panel');
    if (!panel || panel.hidden) document.body.style.overflow = '';
  }

  function resetPayButton() {
    var b = document.getElementById('co-pay-btn');
    if (b) { b.disabled = false; b.textContent = 'Pay Now'; }
  }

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
    if (!CFG.stripePublishableKey || CFG.stripePublishableKey.indexOf('REPLACE') !== -1) {
      checkoutError('Payment is not configured yet (missing Stripe publishable key).'); return;
    }

    var payBtn = document.getElementById('co-pay-btn');
    payBtn.disabled = true; payBtn.textContent = 'Processing…';
    var customer = { name: name, phone: phone, email: email, address: address };

    // 1) Ask our Function to recompute the total and create a Stripe PaymentIntent.
    // 2) Confirm the card payment directly with Stripe (card data never touches us).
    createPaymentIntent(customer)
      .then(function (clientSecret) {
        return ensureCardMounted().then(function (stripe) {
          return stripe.confirmCardPayment(clientSecret, {
            payment_method: {
              card: cardElement,
              billing_details: { name: name, email: email, phone: phone }
            }
          });
        });
      })
      .then(function (result) {
        if (result.error) throw result.error;
        onPaymentSuccess(result.paymentIntent);
      })
      .catch(function (err) {
        checkoutError(stripeMessage(err));
        resetPayButton();
      });
  }

  // Ask our Pages Function to recompute the total and create a PaymentIntent.
  function createPaymentIntent(customer) {
    return fetch(CFG.checkoutEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderType: orderType(),
        items: cart.map(function (l) {
          return {
            name: l.name, size: l.size, price: l.price, qty: l.qty,
            crust: l.crust || '', sauce: l.sauce || '',
            toppings: l.toppings || [],
            whoFor: l.whoFor || '', notes: l.notes || ''
          };
        }),
        customer: customer
      })
    }).then(function (r) {
      return r.text().then(function (text) {
        var data;
        try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
        if (!r.ok || !data.clientSecret) {
          throw new Error(data.error || 'Could not start payment (server error).');
        }
        return data.clientSecret;
      });
    });
  }

  // Stripe's confirmCardPayment rejects with { type, code, message }; our own
  // createPaymentIntent rejects with a plain Error — both have .message.
  function stripeMessage(err) {
    if (!err) return 'Payment failed. Please try again.';
    if (err.message) return err.message;
    return 'Payment failed. Please check your card details.';
  }

  function onPaymentSuccess(data) {
    cart = []; saveCart(); renderCart();
    closeCheckout(); closeCart();
    var ref = data && data.id ? '\n\nOrder reference: ' + data.id : '';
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

    // "Order Online" buttons now open the on-site cart instead of ToGo.
    document.querySelectorAll('.js-order-online').forEach(function (btn) {
      btn.addEventListener('click', function () {
        // If it lives in the mobile menu, close that first so it isn't
        // left open behind the cart panel.
        var mm = document.querySelector('.mobile-menu');
        if (mm && mm.classList.contains('active') && mm.contains(btn)) {
          mm.classList.remove('active');
          var mt = document.querySelector('.mobile-toggle');
          var mo = document.getElementById('mobileOverlay');
          if (mt) mt.classList.remove('active');
          if (mo) mo.classList.remove('active');
        }
        openCart();
      });
    });
    on('cart-close', 'click', closeCart);
    on('cart-overlay', 'click', closeCart);
    on('cart-checkout-btn', 'click', openCheckout);
    on('checkout-close', 'click', closeCheckout);
    on('checkout-overlay', 'click', function (e) { if (e.target.id === 'checkout-overlay') closeCheckout(); });

    // Pizza customizer
    on('customizer-close', 'click', closeCustomizer);
    on('customizer-overlay', 'click', function (e) { if (e.target.id === 'customizer-overlay') closeCustomizer(); });
    on('cz-add', 'click', customizerAdd);
    on('cz-qty-dec', 'click', function () { if (cz && cz.qty > 1) { cz.qty--; setText('cz-qty-val', cz.qty); refreshCustomizer(); } });
    on('cz-qty-inc', 'click', function () { if (cz && cz.qty < 20) { cz.qty++; setText('cz-qty-val', cz.qty); refreshCustomizer(); } });

    document.querySelectorAll('input[name="order-type"]').forEach(function (r) {
      r.addEventListener('change', function () {
        renderCart();
        toggle('co-address-field', orderType() !== 'delivery');
      });
    });

    var form = document.getElementById('checkout-form');
    if (form) form.addEventListener('submit', handleCheckoutSubmit);

    // Escape backs out one layer at a time: customizer → checkout → cart → page.
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var czOv = document.getElementById('customizer-overlay');
      var co = document.getElementById('checkout-overlay');
      if (czOv && !czOv.hidden) closeCustomizer();
      else if (co && !co.hidden) closeCheckout();
      else closeCart();
    });
  });

  function on(id, evt, fn) { var e = document.getElementById(id); if (e) e.addEventListener(evt, fn); }
})();
