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

  // EMERGENCY FALLBACK - 2026-09-14: while togoFallbackActive is true,
  // hide the whole on-site cart flow (add-to-cart buttons, the cart icon,
  // and the hours-restriction banners) instead of just redirecting the
  // 'Order Online'/checkout buttons - letting customers build a cart that
  // dead-ends at ToGo just makes them redo the order there anyway. Setting
  // togoFallbackActive back to false removes this style block and restores
  // the normal cart UI with zero other changes needed. Injected immediately
  // (not waiting for DOMContentLoaded) so nothing flashes visible first.
  if (CFG.togoFallbackActive) {
    var togoStyle = document.createElement('style');
    togoStyle.textContent = '.btn-add-cart, #cart-toggle, #cart-toggle-mobile, ' +
      '#store-offline-banner, #store-hours-banner { display: none !important; }';
    document.head.appendChild(togoStyle);
  }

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
  var storeOnline = true; // assume online until the first check completes - avoids a flash of "offline" on a slow connection
  var storeOpenNow = true; // ONLINE-ORDERING hours gate (see ../functions/_lib/hours.js), NOT the store's actual open hours - separate from storeOnline (internet/bridge up)
  var storeDisabled = false; // manual kill-switch (hours.js MANUAL_DISABLE) - when true, scheduling is ALSO blocked server-side, so don't even offer it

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
  // 'card' (pay now via Stripe) or 'later' (pay at counter / on delivery -
  // order still gets placed and reaches the POS, but with no payment taken;
  // it shows as an open/unpaid balance until staff or the driver settles it).
  function payType() {
    var el = document.querySelector('input[name="pay-type"]:checked');
    return el ? el.value : 'card';
  }
  // 'asap' (default) or 'scheduled' (customer picked a future pickup/delivery
  // time - see the co-schedule-fields block and populateScheduleDates/Times
  // below). checkout.js re-validates any scheduled time server-side.
  function whenType() {
    var el = document.querySelector('input[name="when-type"]:checked');
    return el ? el.value : 'asap';
  }
  function subtotal() {
    return cart.reduce(function (s, l) { return s + l.price * l.qty; }, 0);
  }
  // Delivery-only minimum (food subtotal, before tax/delivery fee) - pickup
  // has none. This is a UX convenience; checkout.js enforces the real limit
  // server-side regardless of what this returns.
  function belowDeliveryMinimum() {
    return orderType() === 'delivery' && subtotal() < (CFG.deliveryMinimum || 0);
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

  // Salad dressing / canned-soda flavor choices. Folded into the same
  // `toppings` list a pizza's toppings use when the item is added, so they
  // print on the kitchen ticket ("+ Dressing: Ranch" / "+ Flavor: Sprite")
  // with zero bridge or back-end changes - toppings already flow all the
  // way through checkout to the printed ticket.
  var DRESSING_OPTIONS = ['Ranch', 'Italian', 'Caesar', 'Balsamic Vinaigrette', 'Blue Cheese'];
  var SODA_FLAVOR_OPTIONS = ['Classic Coke', 'Diet Coke', 'Coke Zero', 'Sprite', 'Fanta Orange'];

  // Meal combo deals ("Meal 1"-"Meal 6") are priced as a "1 topping" pizza
  // (or two, for Meal 2/4) - a single <select> per pizza, not the full
  // multi-pick pizza customizer, is what actually enforces "exactly one
  // topping" at the UI level (owner request 2026-09-13: a combo customer
  // must not be able to pick more toppings than the deal is priced for).
  // Same 28-name list the real pizza customizer offers (see toppingsFor
  // above), so a combo pizza's topping choices always match what a
  // build-your-own pizza offers.
  var MEAL_TOPPING_OPTIONS = [
    'Cheese', 'Chopped Garlic', 'Zucchini', 'Pineapple', 'Mild Peppers', 'Black Olives',
    'Red Onions', 'Spinach', 'Green Peppers', 'Broccoli', 'Mushrooms',
    'Roma Tomatoes', 'Ground Beef', 'Salami', 'Linguica', 'Sausage',
    'Pepperoni', 'Ham', 'Jalapeno Peppers', 'Bacon', 'Extra Cheese',
    'Pesto', 'Sundried Tomato', 'Grilled Chicken', 'Marinated Artichoke Hearts',
    'Steak', 'Feta Cheese', 'Anchovies'
  ];
  // Matches the site's boneless wing flavors (Wings & Sides section) - the
  // format Meal 5/6's "10 wings" most closely resembles.
  var MEAL_WING_OPTIONS = ['Buffalo', 'BBQ', 'Teriyaki', 'Mango Habanero'];
  function buildChoiceSelect(options, defaultValue) {
    var sel = document.createElement('select');
    sel.className = 'card-size-select';
    options.forEach(function (label) {
      var opt = document.createElement('option');
      opt.value = label;
      opt.textContent = label;
      if (label === defaultValue) opt.selected = true;
      sel.appendChild(opt);
    });
    return sel;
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

      // Meal combos ("Meal 1"-"Meal 6"): 1-2 pizza-topping selects (exactly
      // one topping each - a single <select> is what actually enforces
      // "exactly one topping" at the UI level, per owner request
      // 2026-09-13), an optional wing-flavor select (Meal 5/6 only, via
      // data-wings), and a soda-flavor select. Every choice folds into
      // `toppings` with a clear label - same mechanism as the
      // dressing/soda dropdowns above, so it needs no bridge/back-end
      // changes and prints on the kitchen ticket the same way.
      if (card.dataset.choice === 'meal') {
        var pizzaCount = parseInt(card.dataset.pizzas, 10) || 1;
        var hasWings = card.dataset.wings === 'true';
        var toppingSelects = [];
        for (var p = 0; p < pizzaCount; p++) {
          var tSel = buildChoiceSelect(MEAL_TOPPING_OPTIONS, 'Pepperoni');
          toppingSelects.push(tSel);
          controls.appendChild(tSel);
        }
        var wingSelect = hasWings ? buildChoiceSelect(MEAL_WING_OPTIONS, MEAL_WING_OPTIONS[0]) : null;
        if (wingSelect) controls.appendChild(wingSelect);
        var mealSodaSelect = buildChoiceSelect(SODA_FLAVOR_OPTIONS, SODA_FLAVOR_OPTIONS[0]);
        controls.appendChild(mealSodaSelect);

        var mealBtn = document.createElement('button');
        mealBtn.type = 'button';
        mealBtn.className = 'btn btn-add-cart';
        mealBtn.textContent = 'Add to cart';
        mealBtn.addEventListener('click', function () {
          var mealToppings = [];
          toppingSelects.forEach(function (sel, i) {
            var label = pizzaCount > 1 ? ('Pizza ' + (i + 1) + ' Topping') : 'Pizza Topping';
            mealToppings.push(label + ': ' + sel.value);
          });
          if (wingSelect) mealToppings.push('Wings: ' + wingSelect.value);
          mealToppings.push('Soda: ' + mealSodaSelect.value);
          addLine({ name: name, size: 'Regular', price: opts[0].price, qty: 1, toppings: mealToppings });
        });
        controls.appendChild(mealBtn);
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

      // Salads get a "Choice of Dressing" dropdown; canned soda gets a
      // flavor dropdown. Caesar-named salads default to Caesar dressing
      // (matching their menu description) - every other salad defaults to
      // Ranch, the most common pick. Either can still be changed before
      // adding to cart.
      var choiceSelect = null;
      var choiceLabel = null;
      if (card.dataset.choice === 'dressing') {
        choiceLabel = 'Dressing';
        choiceSelect = buildChoiceSelect(DRESSING_OPTIONS, /Caesar/i.test(name) ? 'Caesar' : 'Ranch');
        controls.appendChild(choiceSelect);
      } else if (card.dataset.choice === 'soda') {
        choiceLabel = 'Flavor';
        choiceSelect = buildChoiceSelect(SODA_FLAVOR_OPTIONS, SODA_FLAVOR_OPTIONS[0]);
        controls.appendChild(choiceSelect);
      }

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-add-cart';
      btn.textContent = 'Add to cart';
      btn.addEventListener('click', function () {
        var idx = select ? parseInt(select.value, 10) : 0;
        var o = opts[idx];
        if (choiceSelect) {
          addLine({ name: name, size: o.label || 'Regular', price: o.price, qty: 1,
                     toppings: [choiceLabel + ': ' + choiceSelect.value] });
        } else {
          addToCart(name, o.label || 'Regular', o.price);
        }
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
      itemsEl.innerHTML = '<p class="cart-empty">Your cart is empty.</p>' +
        '<button type="button" id="cart-browse-btn" class="btn btn-primary btn-large cart-browse-btn">Browse the menu</button>';
      var browseBtn = document.getElementById('cart-browse-btn');
      if (browseBtn) browseBtn.addEventListener('click', function () {
        closeCart();
        var menu = document.getElementById('menu');
        if (menu) menu.scrollIntoView({ behavior: 'smooth' });
      });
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
    setText('cart-tax-rate', Math.round((CFG.taxRate || 0) * 10000) / 100);
    setText('cart-tax', money(t.tax));
    setText('cart-total', money(t.total));
    toggle('cart-delivery-row', t.delivery === 0);

    var minWarnEl = document.getElementById('cart-delivery-min-warning');
    var belowMin = belowDeliveryMinimum();
    if (minWarnEl) {
      minWarnEl.hidden = !belowMin;
      if (belowMin) {
        var remaining = (CFG.deliveryMinimum || 0) - t.sub;
        minWarnEl.textContent = 'Add ' + money(remaining) + ' more to meet the ' +
          money(CFG.deliveryMinimum || 0) + ' delivery minimum, or switch to pickup.';
      }
    }
    var checkoutBtn = document.getElementById('cart-checkout-btn');
    if (checkoutBtn) checkoutBtn.disabled = belowMin;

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

  async function openCheckout() {
    if (!cart.length) return;
    if (!storeOnline) {
      alert("Sorry, we're unable to take online orders right now. Please call the store at (408) 264-6222 to place your order.");
      return;
    }
    if (storeDisabled) {
      alert("Online ordering is not available right now. Please call the store at (408) 264-6222.");
      return;
    }
    // Closed right now only blocks an ASAP order - a customer can still
    // schedule ahead for whenever we reopen (checkout.js enforces this same
    // split server-side). Ask first, in plain language, instead of a scary
    // banner or silently switching modes on them.
    var asapRadio = document.getElementById('co-when-asap');
    var schedRadio = document.getElementById('co-when-scheduled');
    if (!storeOpenNow) {
      var wantsSchedule = await showConfirm("Online ordering isn't available right now. Schedule this order for later instead?");
      if (!wantsSchedule) { return; }
      if (asapRadio) asapRadio.disabled = true;
      if (schedRadio) { schedRadio.checked = true; schedRadio.disabled = false; }
      toggle('co-schedule-fields', false);
    } else {
      // Always reopen defaulted to ASAP - a "schedule for later" choice from a
      // previous cart session shouldn't silently carry over.
      if (asapRadio) { asapRadio.disabled = false; asapRadio.checked = true; }
      if (schedRadio) schedRadio.disabled = false;
      toggle('co-schedule-fields', true);
    }
    populateScheduleDates();
    show('checkout-overlay');
    document.body.style.overflow = 'hidden';
    checkoutError('');
    // Always reopen defaulted to "pay now" - a "pay later" choice from a
    // previous cart session shouldn't silently carry over.
    var cardRadio = document.querySelector('input[name="pay-type"][value="card"]');
    if (cardRadio) cardRadio.checked = true;
    updatePayLaterUI();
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

  // "Pay at counter" (pickup) / "Pay upon delivery" (delivery) - relabels the
  // pay-later option to match order type, and shows/hides the card field and
  // its note accordingly. Called on checkout open and whenever order type or
  // payment type changes.
  function updatePayLaterUI() {
    setText('co-paytype-later-label', orderType() === 'delivery' ? 'Pay upon delivery' : 'Pay at counter');
    var isLater = payType() === 'later';
    toggle('co-card-field', isLater);
    toggle('co-paylater-note', !isLater);
    var btn = document.getElementById('co-pay-btn');
    if (btn && !btn.disabled) btn.textContent = isLater ? 'Place Order' : 'Pay Now';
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
    if (b) { b.disabled = false; b.textContent = payType() === 'later' ? 'Place Order' : 'Pay Now'; }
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
    // Required for every order regardless of payment type - for "pay later"
    // orders this is the only thing standing between a real order and a
    // prank/no-show one, since no card is charged.
    if (!name || !phone || !email) { checkoutError('Please fill in name, phone and email.'); return; }
    if (orderType() === 'delivery' && !address) { checkoutError('Please enter a delivery address.'); return; }
    if (belowDeliveryMinimum()) {
      checkoutError('Minimum order for delivery is ' + money(CFG.deliveryMinimum || 0) + '.'); return;
    }


    if (whenType() === 'scheduled' && !val('co-schedule-time')) {
      checkoutError('Please pick a valid pickup/delivery time, or switch to As soon as possible.'); return;
    }
    var pt = payType();
    var customer = { name: name, phone: phone, email: email, address: address };
    var payBtn = document.getElementById('co-pay-btn');

    // Human-readable "Tomorrow (Wed 9/10) at 6:30 PM" for the success screen -
    // read from the selected <option> labels, not rebuilt from scratch.
    var scheduledLabel = '';
    if (whenType() === 'scheduled') {
      var dSel = document.getElementById('co-schedule-date');
      var tSel = document.getElementById('co-schedule-time');
      var dOpt = dSel && dSel.options[dSel.selectedIndex];
      var tOpt = tSel && tSel.options[tSel.selectedIndex];
      scheduledLabel = (dOpt ? dOpt.textContent : '') + (tOpt && tOpt.value ? ' at ' + tOpt.textContent : '');
    }

    if (pt === 'later') {
      payBtn.disabled = true; payBtn.textContent = 'Placing order…';
      createUnpaidOrder(customer)
        .then(function (data) { onPaymentSuccess(data, scheduledLabel); })
        .catch(function (err) {
          checkoutError(stripeMessage(err));
          resetPayButton();
        });
      return;
    }

    if (!CFG.stripePublishableKey || CFG.stripePublishableKey.indexOf('REPLACE') !== -1) {
      checkoutError('Payment is not configured yet (missing Stripe publishable key).'); return;
    }

    payBtn.disabled = true; payBtn.textContent = 'Processing…';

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
        var pi = result.paymentIntent;
        // confirmCardPayment can resolve with no .error while the
        // PaymentIntent still isn't actually 'succeeded' (e.g. it's stuck at
        // requires_action/requires_payment_method) - never tell the customer
        // they were charged unless Stripe's own status says so.
        if (!pi || pi.status !== 'succeeded') {
          throw new Error('Payment was not completed (status: ' +
            (pi && pi.status ? pi.status : 'unknown') +
            '). Please try again or use a different card.');
        }
        onPaymentSuccess(pi, scheduledLabel);
      })
      .catch(function (err) {
        checkoutError(stripeMessage(err));
        resetPayButton();
      });
  }

  // Cart lines in the shape both /api/checkout and /api/checkout's pay-later
  // path expect - shared so the two request builders can't drift apart.
  function cartItemsPayload() {
    return cart.map(function (l) {
      return {
        name: l.name, size: l.size, price: l.price, qty: l.qty,
        crust: l.crust || '', sauce: l.sauce || '',
        toppings: l.toppings || [],
        whoFor: l.whoFor || '', notes: l.notes || ''
      };
    });
  }

  // Empty strings (not omitted) when ASAP, so the server always sees both
  // fields and treats "" the same as "not scheduled" - see checkout.js.
  function scheduledPayload() {
    if (whenType() !== 'scheduled') return { scheduledDate: '', scheduledTime: '' };
    return { scheduledDate: val('co-schedule-date'), scheduledTime: val('co-schedule-time') };
  }
  // Ask our Pages Function to recompute the total and create a PaymentIntent.
  function createPaymentIntent(customer) {
    return fetch(CFG.checkoutEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({
        paymentMethod: 'card',
        orderType: orderType(),
        items: cartItemsPayload(),
        orderNotes: val('co-notes'),
        customer: customer
      }, scheduledPayload()))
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

  // "Pay at counter" / "Pay upon delivery" - no card, no Stripe at all. The
  // Function still recomputes the total server-side and writes the order
  // straight to the POS-bridge queue, just flagged unpaid instead of paid.
  function createUnpaidOrder(customer) {
    return fetch(CFG.checkoutEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({
        paymentMethod: 'later',
        orderType: orderType(),
        items: cartItemsPayload(),
        orderNotes: val('co-notes'),
        customer: customer
      }, scheduledPayload()))
    }).then(function (r) {
      return r.text().then(function (text) {
        var data;
        try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
        if (!r.ok || !data.success) {
          throw new Error(data.error || 'Could not place the order (server error).');
        }
        return data;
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

  function onPaymentSuccess(data, scheduledLabel) {
    var wasPayLater = payType() === 'later';
    var deliveryOrder = orderType() === 'delivery';
    cart = []; saveCart(); renderCart();
    closeCheckout(); closeCart();
    openSuccess(data && data.id, wasPayLater, deliveryOrder, scheduledLabel);
  }

  // -- Order success modal --------------------------------------------------
  function openSuccess(ref, unpaid, isDelivery, scheduledLabel) {
    var refEl = document.getElementById('success-ref');
    if (ref) {
      setText('success-ref-id', ref);
      if (refEl) refEl.hidden = false;
    } else if (refEl) {
      refEl.hidden = true;
    }
    var msg = unpaid
      ? ("Thank you! Your order has been placed. Please have payment ready " +
         (isDelivery ? "for the driver on delivery." : "to pay at the counter.") +
         " We'll text you when it's ready!")
      : "Thank you! Your payment was received. We'll text you when it's ready!";
    if (scheduledLabel) {
      msg = "Thank you! Your order is scheduled for " + scheduledLabel + ". " +
            (unpaid ? "Please have payment ready " + (isDelivery ? "for the driver on delivery." : "to pay at the counter.") : "Your payment was received.");
    }
    setText('success-message', msg);
    show('success-overlay');
    document.body.style.overflow = 'hidden';
  }
  function closeSuccess() {
    hide('success-overlay');
    document.body.style.overflow = '';
  }

  // ── Small DOM helpers ─────────────────────────────────────────────────
  function setText(id, v) { var e = document.getElementById(id); if (e) e.textContent = v; }
  function val(id) { var e = document.getElementById(id); return e ? e.value.trim() : ''; }
  function show(id) { var e = document.getElementById(id); if (e) e.hidden = false; }
  function hide(id) { var e = document.getElementById(id); if (e) e.hidden = true; }
  function toggle(id, hidden) { var e = document.getElementById(id); if (e) e.hidden = hidden; }
  // Custom-styled replacement for the browser's plain confirm() - resolves
  // true (Proceed) or false (Cancel). Falls back to a real confirm() if the
  // modal markup is somehow missing, so this never silently breaks a flow.
  function showConfirm(message) {
    return new Promise(function (resolve) {
      var overlay = document.getElementById('confirm-overlay');
      var msgEl = document.getElementById('confirm-message');
      var proceedBtn = document.getElementById('confirm-proceed-btn');
      var cancelBtn = document.getElementById('confirm-cancel-btn');
      if (!overlay || !msgEl || !proceedBtn || !cancelBtn) { resolve(window.confirm(message)); return; }
      msgEl.textContent = message;
      overlay.hidden = false;
      function cleanup(result) {
        overlay.hidden = true;
        proceedBtn.removeEventListener('click', onProceed);
        cancelBtn.removeEventListener('click', onCancel);
        resolve(result);
      }
      function onProceed() { cleanup(true); }
      function onCancel() { cleanup(false); }
      proceedBtn.addEventListener('click', onProceed);
      cancelBtn.addEventListener('click', onCancel);
    });
  }

  // The navbar (and anything else pinned to the viewport top - the PWA
  // install banner, the menu category sidebar) is position: fixed/sticky
  // and does NOT get pushed down just because a banner exists before it in
  // the page - fixed/sticky elements ignore normal document flow. This
  // measures whatever red/amber banner(s) are actually visible right now
  // and feeds that height into a CSS variable those rules read, so they
  // shift down instead of being covered. Call this any time banner
  // visibility changes.
  function updateBannerOffset() {
    var total = 0;
    ['store-offline-banner', 'store-hours-banner'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && !el.hidden) total += el.offsetHeight;
    });
    document.documentElement.style.setProperty('--banner-offset', total + 'px');
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Polls whether the store's bridge has phoned home recently (see
  // functions/api/store-status.js). Shows/hides the top banner and blocks
  // opening checkout when offline - checkout.js also refuses the charge
  // server-side regardless, this is just so customers see it up front
  // instead of getting all the way to Pay Now first.
  // -- Schedule-for-later date/time picker --------------------------------
  // Mirrors index/functions/_lib/hours.js (see js/config.js's scheduleHours
  // comment) purely to build sensible <select> options in the customer's
  // browser. checkout.js is the real authority - it re-validates whatever
  // gets submitted against the server's own copy of these rules regardless
  // of what this generates, so a stale mirror here can only make the picker
  // offer a bad time (which the server then rejects), never let one through.
  function pacificNowParts() {
    var parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short'
    }).formatToParts(new Date());
    var get = function (t) { return parts.filter(function (p) { return p.type === t; })[0].value; };
    return {
      y: parseInt(get('year'), 10), m: parseInt(get('month'), 10), d: parseInt(get('day'), 10),
      hour: parseInt(get('hour'), 10) % 24, minute: parseInt(get('minute'), 10),
      weekday: get('weekday')
    };
  }
  function addDaysUTC(y, m, d, days) {
    var dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0)); // noon UTC - safely mid-day in every US timezone
    dt.setUTCDate(dt.getUTCDate() + days);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  }
  function weekdayForDate(y, m, d) {
    var dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short' }).format(dt);
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dateKey(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
  function formatTimeLabel(hh, mm) {
    var ampm = hh >= 12 ? 'PM' : 'AM';
    var h12 = hh % 12; if (h12 === 0) h12 = 12;
    return h12 + ':' + pad2(mm) + ' ' + ampm;
  }

  function populateScheduleDates() {
    var sel = document.getElementById('co-schedule-date');
    if (!sel) return;
    var sh = CFG.scheduleHours || {};
    var maxDays = sh.maxDaysAhead || 7;
    var now = pacificNowParts();
    sel.innerHTML = '';
    for (var i = 0; i <= maxDays; i++) {
      var dd = addDaysUTC(now.y, now.m, now.d, i);
      var wd = weekdayForDate(dd.y, dd.m, dd.d);
      var label = i === 0 ? 'Today' : (i === 1 ? 'Tomorrow (' + wd + ' ' + dd.m + '/' + dd.d + ')' : wd + ' ' + dd.m + '/' + dd.d);
      var opt = document.createElement('option');
      opt.value = dateKey(dd.y, dd.m, dd.d);
      opt.textContent = label;
      sel.appendChild(opt);
    }
    populateScheduleTimes();
  }

  function populateScheduleTimes() {
    var dateSel = document.getElementById('co-schedule-date');
    var timeSel = document.getElementById('co-schedule-time');
    if (!dateSel || !timeSel || !dateSel.value) return;
    var sh = CFG.scheduleHours || {};
    var parts = dateSel.value.split('-').map(Number);
    var y = parts[0], m = parts[1], d = parts[2];
    var close = orderType() === 'delivery'
      ? (sh.closeDelivery || { hour: 20, minute: 30 })
      : (sh.closePickup || { hour: 20, minute: 45 });
    var startMin = (sh.earliestPickupHour || 10) * 60 + (sh.earliestPickupMinute || 50);
    var endMin = close.hour * 60 + close.minute;

    var now = pacificNowParts();
    if (y === now.y && m === now.m && d === now.d) {
      var minLead = orderType() === 'delivery' ? (sh.minLeadDelivery || 40) : (sh.minLeadPickup || 20);
      var nowMin = Math.ceil((now.hour * 60 + now.minute + minLead) / 15) * 15;
      if (nowMin > startMin) startMin = nowMin;
    }

    timeSel.innerHTML = '';
    for (var t = startMin; t <= endMin; t += 15) {
      var hh = Math.floor(t / 60), mm = t % 60;
      var opt = document.createElement('option');
      opt.value = pad2(hh) + ':' + pad2(mm);
      opt.textContent = formatTimeLabel(hh, mm);
      timeSel.appendChild(opt);
    }
    if (!timeSel.options.length) {
      var opt2 = document.createElement('option');
      opt2.value = '';
      opt2.textContent = 'No times left that day';
      timeSel.appendChild(opt2);
    }
  }
  function checkStoreStatus() {
    fetch('/api/store-status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        storeOnline = !!(data && data.online);
        toggle('store-offline-banner', storeOnline);

        storeOpenNow = !(data && data.openNow === false);
        storeDisabled = !!(data && data.disabled);
        // No top banner for "closed right now" - a big red notice up front
        // reads as "this store can't take online orders", which isn't true
        // (it can, just not for immediate pickup). Being closed is instead
        // handled as a friendly prompt at checkout time - see openCheckout().
        // The amber early-pickup note is still shown here since it's
        // informational, not alarming, and doesn't block anything.
        var hoursBanner = document.getElementById('store-hours-banner');
        if (hoursBanner) {
          // Per owner request (2026-09-13): removed the persistent red
          // "closed" bar entirely - including the manual maintenance-mode
          // message it used to show. Being unavailable is still enforced
          // and explained at checkout time (see openCheckout()); it's just
          // not a page-wide banner anymore. The amber early-pickup note is
          // kept since it's informational, not an alarming "closed" message.
          if (storeOpenNow && data && data.earlyPickupNote) {
            hoursBanner.textContent = data.earlyPickupNote;
            hoursBanner.classList.add('hours-note');
            hoursBanner.hidden = false;
          } else {
            hoursBanner.hidden = true;
          }
        }
        updateBannerOffset();
      })
      .catch(function () {
        storeOnline = true;
        storeOpenNow = true;
        toggle('store-offline-banner', true);
        toggle('store-hours-banner', true);
        updateBannerOffset();
      });
  }
  // ── Init ──────────────────────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', function () {
    wireMenuCards();
    renderCart();
    checkStoreStatus();
    setInterval(checkStoreStatus, 60000);
    on('cart-toggle', 'click', openCart);
    on('cart-toggle-mobile', 'click', openCart);

    // "Order Online" buttons now open the on-site cart instead of ToGo.
    document.querySelectorAll('.js-order-online').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        if (CFG.togoFallbackActive && CFG.togoOrderUrl) {
          e.preventDefault();
          window.open(CFG.togoOrderUrl, '_blank', 'noopener');
          return;
        }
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
    on('cart-checkout-btn', 'click', function () {
      if (CFG.togoFallbackActive && CFG.togoOrderUrl) {
        window.open(CFG.togoOrderUrl, '_blank', 'noopener');
        return;
      }
      openCheckout();
    });
    on('checkout-close', 'click', closeCheckout);
    on('checkout-overlay', 'click', function (e) { if (e.target.id === 'checkout-overlay') closeCheckout(); });

    // Order success modal
    on('success-close', 'click', closeSuccess);
    on('success-done-btn', 'click', closeSuccess);
    on('success-overlay', 'click', function (e) { if (e.target.id === 'success-overlay') closeSuccess(); });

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
        updatePayLaterUI();
        // Delivery and pickup close at different times (see
        // js/config.js scheduleHours) - refresh the picker so switching
        // order type doesn't leave a now-invalid time selected.
        populateScheduleTimes();
      });
    });

    document.querySelectorAll('input[name="pay-type"]').forEach(function (r) {
      r.addEventListener('change', function () {
        checkoutError('');
        updatePayLaterUI();
        // Only bother loading Stripe once the customer actually picks "pay now".
        if (payType() === 'card' && CFG.stripePublishableKey && CFG.stripePublishableKey.indexOf('REPLACE') === -1) {
          ensureCardMounted().catch(function () {
            checkoutError('Could not load the secure card form. Check your connection.');
          });
        }
      });
    });


    document.querySelectorAll('input[name="when-type"]').forEach(function (r) {
      r.addEventListener('change', function () {
        checkoutError('');
        toggle('co-schedule-fields', whenType() !== 'scheduled');
      });
    });
    on('co-schedule-date', 'change', populateScheduleTimes);
    var form = document.getElementById('checkout-form');
    if (form) form.addEventListener('submit', handleCheckoutSubmit);

    // Escape backs out one layer at a time: success → customizer → checkout → cart → page.
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var sOv = document.getElementById('success-overlay');
      var czOv = document.getElementById('customizer-overlay');
      var co = document.getElementById('checkout-overlay');
      if (sOv && !sOv.hidden) closeSuccess();
      else if (czOv && !czOv.hidden) closeCustomizer();
      else if (co && !co.hidden) closeCheckout();
      else closeCart();
    });
  });

  function on(id, evt, fn) { var e = document.getElementById(id); if (e) e.addEventListener(evt, fn); }
})();
