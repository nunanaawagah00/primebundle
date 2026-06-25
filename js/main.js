/* ============================================================
   PRIMEBUNDLE — main.js
   Shared utilities used across all customer pages
   ============================================================ */

'use strict';

/* ---- Mobile Menu ---- */
document.addEventListener('DOMContentLoaded', function () {
  const menuToggle = document.querySelector('[data-menu-toggle]');
  const mobileMenu = document.getElementById('mobile-menu');

  if (menuToggle && mobileMenu) {
    menuToggle.addEventListener('click', function () {
      const isOpen = mobileMenu.classList.toggle('open');
      mobileMenu.hidden = !isOpen;
      menuToggle.classList.toggle('open', isOpen);
      menuToggle.setAttribute('aria-expanded', String(isOpen));
    });

    // Close menu on outside click
    document.addEventListener('click', function (e) {
      if (!menuToggle.contains(e.target) && !mobileMenu.contains(e.target)) {
        mobileMenu.classList.remove('open');
        mobileMenu.hidden = true;
        menuToggle.classList.remove('open');
        menuToggle.setAttribute('aria-expanded', 'false');
      }
    });

    // Close on Escape key
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !mobileMenu.hidden) {
        mobileMenu.classList.remove('open');
        mobileMenu.hidden = true;
        menuToggle.classList.remove('open');
        menuToggle.setAttribute('aria-expanded', 'false');
        menuToggle.focus();
      }
    });
  }

  /* ---- FAQ Accordion ---- */
  document.querySelectorAll('.faq-item').forEach(function (item) {
    const question = item.querySelector('.faq-question');
    if (!question) return;

    question.addEventListener('click', function () {
      const isOpen = item.classList.toggle('open');
      question.setAttribute('aria-expanded', String(isOpen));
    });

    // Keyboard support
    question.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        question.click();
      }
    });
  });

  /* ---- Modal Close on Overlay Click ---- */
  document.querySelectorAll('.modal-overlay').forEach(function (overlay) {
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) {
        overlay.classList.remove('active');
        overlay.hidden = true;
      }
    });
  });
});

/* ============================================================
   TOAST NOTIFICATIONS
   Usage: showToast('Your message', 'success' | 'error' | 'warning')
   ============================================================ */
function showToast(message, type) {
  type = type || 'success';
  const container = document.getElementById('toast-container');
  if (!container) return;

  const icons = { success: '✓', error: '✕', warning: '!' };

  const toast = document.createElement('div');
  toast.className = 'toast toast-' + type;
  toast.setAttribute('role', 'status');
  toast.innerHTML = '<span>' + (icons[type] || '') + '</span><span>' + escapeHtml(message) + '</span>';

  container.appendChild(toast);

  // Auto remove after 4 seconds
  setTimeout(function () {
    toast.classList.add('out');
    setTimeout(function () { toast.remove(); }, 350);
  }, 4000);
}

/* ============================================================
   UTILITIES
   ============================================================ */

// Mask phone number: 0241234789 → 024****789
function maskPhone(phone) {
  if (!phone) return '—';
  const str = String(phone).replace(/\s/g, '');
  if (str.length < 7) return str;
  return str.slice(0, 3) + '****' + str.slice(-3);
}

// Format currency
function formatCurrency(amount) {
  return 'GHS ' + parseFloat(amount).toFixed(2);
}

// Format date
function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  return d.toLocaleString('en-GH', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
}

// Escape HTML to prevent XSS
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// Get URL query param
function getParam(key) {
  return new URLSearchParams(window.location.search).get(key);
}

// Show/hide loading state on a button
function setButtonLoading(btn, loading, defaultText) {
  const text = btn.querySelector('.btn-text');
  const spinner = btn.querySelector('.spinner');
  btn.disabled = loading;
  if (text) text.textContent = loading ? 'Please wait…' : defaultText;
  if (spinner) spinner.style.display = loading ? 'inline-block' : 'none';
}

// API helper — all requests go through this
async function apiRequest(path, options) {
  options = options || {};
  const defaults = {
    credentials: 'include',
    headers: Object.assign({ 'Content-Type': 'application/json' }, options.headers || {})
  };
  const config = Object.assign({}, defaults, options);
  if (config.body && typeof config.body === 'object') {
    config.body = JSON.stringify(config.body);
  }

  // Timeout after 15 seconds to prevent infinite loading spinners
  const controller = new AbortController();
  const timeoutId = setTimeout(function () { controller.abort(); }, 15000);
  config.signal = controller.signal;

  let res;
  try {
    res = await fetch(path, config);
  } catch (fetchErr) {
    clearTimeout(timeoutId);
    if (fetchErr.name === 'AbortError') {
      const err = new Error('Request timed out. Please check your connection and try again.');
      err.status = 408;
      throw err;
    }
    throw fetchErr;
  }
  clearTimeout(timeoutId);

  const data = await res.json();

  if (!res.ok) {
    // Only auto-redirect on 401 for session-critical endpoints
    if (res.status === 401 && !path.includes('pending-count')) {
      // Let callers handle 401 — don't auto-redirect here
    }
    const err = new Error(data.message || 'Something went wrong. Please try again.');
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}
