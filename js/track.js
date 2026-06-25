/* ============================================================
   PRIMEBUNDLE — track.js
   Handles: OTP send, OTP verify, order status display
   Rules: 5-min OTP, 60s resend cooldown, max 3 resends, max 5 verify attempts
   ============================================================ */

'use strict';

/* ============================================================
   STATE
   ============================================================ */
const trackState = {
  orderId:       '',
  phone:         '',
  maskedPhone:   '',
  resendCount:   0,
  verifyAttempts:0,
  timerInterval: null,
  resendTimeout: null,
  sessionToken:  null    // stored in httpOnly cookie by server; tracked here for flow
};

const MAX_RESENDS        = 3;
const MAX_VERIFY_ATTEMPTS = 5;
const OTP_VALID_MS       = 5 * 60 * 1000;   // 5 minutes
const RESEND_COOLDOWN_S  = 60;               // 60 seconds

/* ============================================================
   DOM ELEMENTS
   ============================================================ */
const step1    = document.getElementById('track-step-1');
const step2    = document.getElementById('track-step-2');
const step3    = document.getElementById('track-step-3');

const form1    = document.getElementById('track-form-1');
const form2    = document.getElementById('track-form-2');

const orderIdInput  = document.getElementById('order-id');
const phoneInput    = document.getElementById('track-phone');
const step1Error    = document.getElementById('track-step1-error');

const maskedPhoneEl = document.getElementById('display-masked-phone');
const otpDigits     = document.querySelectorAll('.otp-digit');
const otpTimerEl    = document.getElementById('otp-timer');
const resendBtn     = document.getElementById('resend-otp-btn');
const step2Error    = document.getElementById('track-step2-error');
const verifyBtn     = document.getElementById('verify-otp-btn');
const backBtn       = document.getElementById('back-to-step1');

/* ============================================================
   STEP 1: SEND OTP
   ============================================================ */
form1 && form1.addEventListener('submit', async function (e) {
  e.preventDefault();
  hideError(step1Error);

  const orderId = orderIdInput.value.trim().toUpperCase();
  const phone   = phoneInput.value.trim().replace(/\s/g, '');

  // Validate
  if (!orderId) { return showFieldError(orderIdInput, document.getElementById('order-id-error'), 'Order ID is required.'); }
  if (!phone || !/^[0-9]{9}$/.test(phone)) {
    return showFieldError(phoneInput, document.getElementById('track-phone-error'), 'Enter a valid 9-digit Ghana phone number.');
  }

  trackState.orderId = orderId;
  trackState.phone   = '0' + phone;

  const sendBtn = document.getElementById('send-otp-btn');
  setButtonLoading(sendBtn, true, 'Send Verification Code');

  try {
    const data = await apiRequest('/api/tracking/send-otp', {
      method: 'POST',
      body: { orderId: trackState.orderId, phone: trackState.phone }
    });

    trackState.maskedPhone = data.maskedPhone || maskPhone(trackState.phone);
    trackState.resendCount = 0;
    trackState.verifyAttempts = 0;

    // Move to step 2
    goToStep(2);
    startOtpTimer(OTP_VALID_MS / 1000);
    startResendCooldown(RESEND_COOLDOWN_S);

  } catch (err) {
    showError(step1Error, err.message || 'Could not send verification code. Please check your Order ID and phone number.');
  } finally {
    setButtonLoading(sendBtn, false, 'Send Verification Code');
  }
});

/* ============================================================
   OTP DIGIT INPUT BEHAVIOR
   ============================================================ */
otpDigits.forEach(function (input, index) {
  input.addEventListener('input', function () {
    // Only allow digits
    this.value = this.value.replace(/[^0-9]/g, '').slice(-1);

    // Auto-advance to next input
    if (this.value && index < otpDigits.length - 1) {
      otpDigits[index + 1].focus();
    }

    // Check if all filled → enable verify
    checkOtpComplete();
  });

  input.addEventListener('keydown', function (e) {
    // Backspace → go to previous input
    if (e.key === 'Backspace' && !this.value && index > 0) {
      otpDigits[index - 1].focus();
    }
    // Arrow keys
    if (e.key === 'ArrowLeft' && index > 0) otpDigits[index - 1].focus();
    if (e.key === 'ArrowRight' && index < otpDigits.length - 1) otpDigits[index + 1].focus();
  });

  // Handle paste on first digit
  input.addEventListener('paste', function (e) {
    e.preventDefault();
    const pasted = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '');
    pasted.split('').slice(0, 6).forEach(function (char, i) {
      if (otpDigits[i]) { otpDigits[i].value = char; }
    });
    // Focus last filled or last digit
    const lastFilled = Math.min(pasted.length, 6) - 1;
    if (otpDigits[lastFilled]) otpDigits[lastFilled].focus();
    checkOtpComplete();
  });
});

function getOtpValue() {
  return Array.from(otpDigits).map(function (d) { return d.value; }).join('');
}

function clearOtpInputs() {
  otpDigits.forEach(function (d) { d.value = ''; });
  if (otpDigits[0]) otpDigits[0].focus();
}

function checkOtpComplete() {
  const complete = getOtpValue().length === 6;
  if (verifyBtn) verifyBtn.disabled = !complete;
}

/* ============================================================
   STEP 2: VERIFY OTP
   ============================================================ */
form2 && form2.addEventListener('submit', async function (e) {
  e.preventDefault();
  hideError(step2Error);

  const otp = getOtpValue();
  if (otp.length !== 6) return;

  if (trackState.verifyAttempts >= MAX_VERIFY_ATTEMPTS) {
    showError(step2Error, 'Too many failed attempts. Please start over and request a new code.');
    return;
  }

  setButtonLoading(verifyBtn, true, 'Verify & Track Order');

  try {
    const data = await apiRequest('/api/tracking/verify-otp', {
      method: 'POST',
      body: {
        orderId: trackState.orderId,
        phone:   trackState.phone,
        otp:     otp
      }
    });

    // OTP verified — session cookie set by server
    clearInterval(trackState.timerInterval);
    clearTimeout(trackState.resendTimeout);

    // Display order status
    displayOrderStatus(data.order);
    goToStep(3);

  } catch (err) {
    trackState.verifyAttempts++;
    clearOtpInputs();

    const remaining = MAX_VERIFY_ATTEMPTS - trackState.verifyAttempts;

    if (remaining <= 0) {
      showError(step2Error, 'Maximum attempts reached. Please go back and try again with a new code.');
      if (verifyBtn) verifyBtn.disabled = true;
    } else {
      showError(step2Error, (err.message || 'Invalid code.') + ' ' + remaining + ' attempt' + (remaining === 1 ? '' : 's') + ' remaining.');
    }
  } finally {
    setButtonLoading(verifyBtn, false, 'Verify & Track Order');
  }
});

/* ============================================================
   RESEND OTP
   ============================================================ */
resendBtn && resendBtn.addEventListener('click', async function () {
  if (trackState.resendCount >= MAX_RESENDS) {
    showError(step2Error, 'Maximum resend limit reached. Please go back and try again.');
    return;
  }

  resendBtn.disabled = true;

  try {
    await apiRequest('/api/tracking/send-otp', {
      method: 'POST',
      body: { orderId: trackState.orderId, phone: trackState.phone, resend: true }
    });

    trackState.resendCount++;
    clearOtpInputs();
    hideError(step2Error);
    showToast('New code sent to ' + trackState.maskedPhone, 'success');
    startOtpTimer(OTP_VALID_MS / 1000);
    startResendCooldown(RESEND_COOLDOWN_S);

    const remaining = MAX_RESENDS - trackState.resendCount;
    if (remaining === 0) {
      resendBtn.textContent = 'No more resends';
    }

  } catch (err) {
    showToast(err.message || 'Could not resend code. Try again.', 'error');
    resendBtn.disabled = false;
  }
});

/* ============================================================
   BACK BUTTON
   ============================================================ */
backBtn && backBtn.addEventListener('click', function () {
  clearInterval(trackState.timerInterval);
  clearTimeout(trackState.resendTimeout);
  clearOtpInputs();
  hideError(step2Error);
  goToStep(1);
});

/* ============================================================
   OTP TIMER
   ============================================================ */
function startOtpTimer(totalSeconds) {
  clearInterval(trackState.timerInterval);
  let remaining = totalSeconds;

  updateTimerDisplay(remaining);

  trackState.timerInterval = setInterval(function () {
    remaining--;
    updateTimerDisplay(remaining);

    if (remaining <= 0) {
      clearInterval(trackState.timerInterval);
      showError(step2Error, 'Your verification code has expired. Please request a new one.');
      if (verifyBtn) verifyBtn.disabled = true;
    }
  }, 1000);
}

function updateTimerDisplay(seconds) {
  if (!otpTimerEl) return;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  const display = m + ':' + String(s).padStart(2, '0');
  otpTimerEl.innerHTML = 'Code expires in <strong>' + display + '</strong>';
}

/* ============================================================
   RESEND COOLDOWN
   ============================================================ */
function startResendCooldown(seconds) {
  if (!resendBtn) return;
  resendBtn.disabled = true;

  let remaining = seconds;
  resendBtn.textContent = 'Resend in ' + remaining + 's';

  clearTimeout(trackState.resendTimeout);

  function tick() {
    remaining--;
    if (remaining <= 0) {
      if (trackState.resendCount < MAX_RESENDS) {
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend Code';
      } else {
        resendBtn.textContent = 'Max resends reached';
      }
    } else {
      resendBtn.textContent = 'Resend in ' + remaining + 's';
      trackState.resendTimeout = setTimeout(tick, 1000);
    }
  }

  trackState.resendTimeout = setTimeout(tick, 1000);
}

/* ============================================================
   STEP NAVIGATION
   ============================================================ */
function goToStep(n) {
  step1.style.display = n === 1 ? 'block' : 'none';
  step2.style.display = n === 2 ? 'block' : 'none';
  step3.style.display = n === 3 ? 'block' : 'none';

  if (n === 2 && maskedPhoneEl) {
    maskedPhoneEl.textContent = trackState.maskedPhone;
    otpDigits[0] && otpDigits[0].focus();
  }
}

/* ============================================================
   DISPLAY ORDER STATUS
   ============================================================ */
function displayOrderStatus(order) {
  if (!order) return;

  const statusConfig = {
    delivered: { icon: '✅', title: 'Order Delivered',    subtitle: 'Your data bundle has been delivered successfully.', badgeClass: 'badge-success', badge: 'Delivered'       },
    paid:      { icon: '💳', title: 'Payment Confirmed',  subtitle: 'Your payment was confirmed. Delivery is in progress.', badgeClass: 'badge-info',    badge: 'Delivering'    },
    pending:   { icon: '⏳', title: 'Payment Pending',    subtitle: 'Awaiting payment confirmation from Paystack.',         badgeClass: 'badge-warning', badge: 'Pending Payment'},
    failed:    { icon: '❌', title: 'Delivery Failed',    subtitle: 'There was a problem delivering your bundle. Contact support.', badgeClass: 'badge-error', badge: 'Failed'  },
    refunded:  { icon: '💸', title: 'Order Refunded',     subtitle: 'This order has been refunded by our team.',            badgeClass: 'badge-gray',    badge: 'Refunded'      }
  };

  const cfg = statusConfig[order.status] || statusConfig.pending;

  // Status icon and texts
  const statusIcon   = document.getElementById('status-icon');
  const statusTitle  = document.getElementById('status-title');
  const statusSub    = document.getElementById('status-subtitle');
  const statusBadge  = document.getElementById('status-badge');

  if (statusIcon)  { statusIcon.textContent = cfg.icon; statusIcon.className = 'status-icon-lg ' + (order.status === 'delivered' ? 'success' : order.status === 'failed' ? 'failed' : 'pending'); }
  if (statusTitle)  statusTitle.textContent  = cfg.title;
  if (statusSub)    statusSub.textContent    = cfg.subtitle;
  if (statusBadge) { statusBadge.textContent = cfg.badge; statusBadge.className = 'badge ' + cfg.badgeClass; }

  // Order fields — always masked phone
  setText('result-order-id', order.orderId || '—');
  setText('result-phone',    maskPhone(order.phone));
  setText('result-network',  order.network || '—');
  setText('result-bundle',   order.bundleLabel || '—');
  setText('result-amount',   order.amount ? formatCurrency(order.amount) : '—');
  setText('result-date',     order.createdAt ? formatDate(order.createdAt) : '—');

  // Timeline
  const dotPaid     = document.getElementById('tl-dot-paid');
  const tlPaid      = document.getElementById('tl-paid');
  const dotDelivery = document.getElementById('tl-dot-delivery');
  const tlDelivered = document.getElementById('tl-delivered');
  const tlPlaced    = document.getElementById('tl-placed');

  if (tlPlaced) tlPlaced.textContent = order.createdAt ? formatDate(order.createdAt) : '—';

  if (['paid','delivered','refunded'].includes(order.status)) {
    if (dotPaid) { dotPaid.className = 'timeline-dot done'; dotPaid.textContent = '✓'; }
    if (tlPaid)    tlPaid.textContent = order.paidAt ? formatDate(order.paidAt) : 'Confirmed';
  }

  if (order.status === 'delivered') {
    if (dotDelivery) { dotDelivery.className = 'timeline-dot done'; dotDelivery.textContent = '✓'; }
    if (tlDelivered)   tlDelivered.textContent = order.deliveredAt ? formatDate(order.deliveredAt) : 'Delivered';
  } else if (order.status === 'failed') {
    if (dotDelivery) { dotDelivery.className = 'timeline-dot'; dotDelivery.style.background = 'var(--error-bg)'; dotDelivery.textContent = '✗'; }
    if (tlDelivered)   tlDelivered.textContent = 'Delivery failed. Contact support.';
  }
}

/* ============================================================
   HELPERS
   ============================================================ */
function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function showError(el, msg) {
  if (!el) return;
  el.textContent = msg;
  el.style.display = 'flex';
}

function hideError(el) {
  if (!el) return;
  el.style.display = 'none';
}

function showFieldError(input, errorEl, msg) {
  if (input) input.classList.add('error');
  if (errorEl) { errorEl.textContent = msg; errorEl.hidden = false; }
  if (input) input.focus();
}

/* ============================================================
   INIT — auto-fill from URL params (e.g., from buy success modal)
   ============================================================ */
document.addEventListener('DOMContentLoaded', function () {
  const orderId = getParam('orderId');
  if (orderId && orderIdInput) {
    orderIdInput.value = orderId;
  }
  // Verify button starts disabled
  if (verifyBtn) verifyBtn.disabled = true;
});
