/* ============================================================
   PRIMEBUNDLE — buy.js
   Handles: network selection, bundle listing, order form,
            Paystack payment initialization
   ============================================================ */

'use strict';

/* ============================================================
   BUNDLE DATA — 1 GB = GHS 4.10, no expiry
   ============================================================ */
const RATE_PER_GB = 4.10;
const GB_SIZES = [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,30,50,70,85,100];

function makeBundles(prefix) {
  return GB_SIZES.map(function(gb) {
    return {
      id:      prefix + '-' + gb + 'gb',
      data:    String(gb),
      unit:    'GB',
      price:   Math.round(gb * RATE_PER_GB * 100) / 100,
      popular: [1, 5, 10, 20].includes(gb)
    };
  });
}

const BUNDLES = {
  mtn:       makeBundles('mtn'),
  telecel:   makeBundles('tel'),
  airteltigo: makeBundles('at')
};

/* ============================================================
   STATE
   ============================================================ */
let state = {
  selectedNetwork: null,
  selectedBundle:  null,
  searchQuery:     ''
};

/* ============================================================
   DOM ELEMENTS
   ============================================================ */
const networkCards  = document.querySelectorAll('[data-network]');
const bundlesGrid   = document.getElementById('bundles-grid');
const networkLabel  = document.getElementById('selected-network-label');
const orderForm     = document.getElementById('order-form');
const payBtn        = document.getElementById('pay-btn');
const phoneInput    = document.getElementById('recipient-phone');
const phoneError    = document.getElementById('phone-error');
const bundleSearch  = document.getElementById('bundle-search');

// Summary elements
const summaryNetwork  = document.getElementById('summary-network');
const summaryBundle   = document.getElementById('summary-bundle');
const summaryPrice    = document.getElementById('summary-price');

// Hidden inputs
const inputNetwork  = document.getElementById('input-network');
const inputBundleId = document.getElementById('input-bundle-id');
const inputPrice    = document.getElementById('input-price');

/* ============================================================
   INIT — read URL params
   ============================================================ */
document.addEventListener('DOMContentLoaded', function () {
  const networkParam = getParam('network');
  if (networkParam && BUNDLES[networkParam]) {
    selectNetwork(networkParam);
  }
  if (bundleSearch) {
    bundleSearch.addEventListener('input', function () {
      state.searchQuery = this.value.trim().toLowerCase();
      renderBundles();
    });
  }
});

/* ============================================================
   NETWORK SELECTION
   ============================================================ */
networkCards.forEach(function (card) {
  card.addEventListener('click', function () {
    selectNetwork(card.dataset.network);
  });
  card.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectNetwork(card.dataset.network); }
  });
});

function selectNetwork(network) {
  state.selectedNetwork = network;
  state.selectedBundle  = null;
  state.searchQuery     = '';
  if (bundleSearch) bundleSearch.value = '';

  networkCards.forEach(function (c) {
    const isSelected = c.dataset.network === network;
    c.classList.toggle('selected', isSelected);
    c.setAttribute('aria-pressed', String(isSelected));
  });

  const labels = { mtn: 'MTN', telecel: 'Telecel', airteltigo: 'AirtelTigo' };
  if (networkLabel) networkLabel.textContent = '— ' + (labels[network] || network);

  renderBundles();
  updateOrderSummary();
  updatePayButton();
  bundlesGrid.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* ============================================================
   BUNDLE RENDERING
   ============================================================ */
function renderBundles() {
  if (!state.selectedNetwork) return;

  let bundles = BUNDLES[state.selectedNetwork] || [];

  // Search filter
  if (state.searchQuery) {
    const q = state.searchQuery.replace('gb','').trim();
    const num = parseFloat(q);
    if (!isNaN(num)) {
      bundles = bundles.filter(function(b) { return parseFloat(b.data) === num; });
    } else {
      bundles = bundles.filter(function(b) {
        return b.data.toLowerCase().includes(state.searchQuery) ||
               String(b.price).includes(state.searchQuery);
      });
    }
  }

  if (bundles.length === 0) {
    bundlesGrid.innerHTML = '<div class="card card-sm text-center" style="grid-column:1/-1; padding: var(--space-8);"><p>No bundles match your search.</p></div>';
    return;
  }

  bundlesGrid.innerHTML = bundles.map(function (bundle) {
    const isSelected = state.selectedBundle && state.selectedBundle.id === bundle.id;
    return `
      <button
        class="bundle-card ${bundle.popular ? 'popular' : ''} ${isSelected ? 'selected' : ''}"
        data-bundle-id="${bundle.id}"
        aria-pressed="${isSelected}"
        type="button"
      >
        <div class="bundle-data">${escapeHtml(bundle.data)}</div>
        <div class="bundle-unit">${escapeHtml(bundle.unit)}</div>
        <div class="bundle-price">${formatCurrency(bundle.price)}</div>
      </button>
    `;
  }).join('');

  bundlesGrid.querySelectorAll('.bundle-card').forEach(function (card) {
    card.addEventListener('click', function () {
      const bundleId = card.dataset.bundleId;
      const all = BUNDLES[state.selectedNetwork] || [];
      const found = all.find(function (b) { return b.id === bundleId; });
      if (found) selectBundle(found);
    });
  });
}

function selectBundle(bundle) {
  state.selectedBundle = bundle;
  bundlesGrid.querySelectorAll('.bundle-card').forEach(function (card) {
    const isSelected = card.dataset.bundleId === bundle.id;
    card.classList.toggle('selected', isSelected);
    card.setAttribute('aria-pressed', String(isSelected));
  });
  updateOrderSummary();
  updatePayButton();
  if (window.innerWidth < 768) {
    document.getElementById('step-order').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

/* ============================================================
   ORDER SUMMARY UPDATE
   ============================================================ */
function updateOrderSummary() {
  const networkNames = { mtn: 'MTN', telecel: 'Telecel', airteltigo: 'AirtelTigo' };
  if (summaryNetwork) summaryNetwork.textContent = state.selectedNetwork ? networkNames[state.selectedNetwork] : '—';
  if (summaryBundle)  summaryBundle.textContent  = state.selectedBundle ? state.selectedBundle.data + state.selectedBundle.unit : '—';
  if (summaryPrice)   summaryPrice.textContent   = state.selectedBundle ? formatCurrency(state.selectedBundle.price) : 'GHS 0.00';
  if (inputNetwork)  inputNetwork.value  = state.selectedNetwork || '';
  if (inputBundleId) inputBundleId.value = state.selectedBundle ? state.selectedBundle.id : '';
  if (inputPrice)    inputPrice.value    = state.selectedBundle ? state.selectedBundle.price : '';
}

/* ============================================================
   PAY BUTTON STATE
   ============================================================ */
function updatePayButton() {
  if (!payBtn) return;
  payBtn.disabled = !(state.selectedNetwork && state.selectedBundle);
}

/* ============================================================
   PHONE VALIDATION
   ============================================================ */
function validatePhone(value) {
  const cleaned = value.replace(/\s/g, '');
  if (!cleaned) return 'Phone number is required.';
  if (!/^[0-9]{9}$/.test(cleaned)) return 'Enter a valid 9-digit phone number (without leading 0 or country code).';
  const validPrefixes = ['20','24','25','26','27','28','29','50','54','55','56','57','59'];
  if (!validPrefixes.includes(cleaned.slice(0, 2))) return 'Enter a valid Ghana mobile number.';
  return null;
}

phoneInput && phoneInput.addEventListener('input', function () {
  this.value = this.value.replace(/[^0-9]/g, '');
  if (phoneError) phoneError.hidden = true;
  this.classList.remove('error');
  updatePayButton();
});

/* ============================================================
   FORM SUBMISSION → PAYSTACK
   ============================================================ */
orderForm && orderForm.addEventListener('submit', async function (e) {
  e.preventDefault();

  if (!state.selectedNetwork || !state.selectedBundle) {
    showToast('Please select a network and bundle first.', 'error');
    return;
  }

  const phoneVal = phoneInput.value.trim();
  const phoneErr = validatePhone(phoneVal);
  if (phoneErr) {
    phoneError.textContent = phoneErr;
    phoneError.hidden = false;
    phoneInput.classList.add('error');
    phoneInput.focus();
    return;
  }

  setButtonLoading(payBtn, true, 'Pay Securely with Paystack');

  try {
    const orderData = await apiRequest('/api/orders', {
      method: 'POST',
      body: {
        network:  state.selectedNetwork,
        bundleId: state.selectedBundle.id,
        phone:    '0' + phoneVal
      }
    });

    const paystackData = await apiRequest('/api/payments/initialize', {
      method: 'POST',
      body: { orderId: orderData.orderId }
    });

    showSuccessModal(orderData, paystackData);

    if (paystackData.authorizationUrl) {
      window.open(paystackData.authorizationUrl, '_blank', 'noopener,noreferrer');
    }

  } catch (err) {
    showToast(err.message || 'Could not process your order. Please try again.', 'error');
  } finally {
    setButtonLoading(payBtn, false, 'Pay Securely with Paystack');
  }
});

/* ============================================================
   SUCCESS MODAL
   ============================================================ */
function showSuccessModal(orderData, paystackData) {
  const modal = document.getElementById('success-modal');
  if (!modal) return;
  document.getElementById('modal-order-id').textContent     = orderData.orderId;
  document.getElementById('modal-phone-masked').textContent = maskPhone(orderData.phone);
  document.getElementById('modal-bundle').textContent       = orderData.bundleLabel || (state.selectedBundle.data + state.selectedBundle.unit);
  modal.hidden = false;
  modal.classList.add('active');
  modal.querySelector('.modal').focus();
}
