/* ============================================================
   PRIMEBUNDLE — admin.js
   Handles: sidebar, dashboard stats, orders table,
            order detail modal, reveal phone (Owner only)
   ============================================================ */

'use strict';

/* ============================================================
   SIDEBAR TOGGLE (Mobile)
   ============================================================ */
document.addEventListener('DOMContentLoaded', function () {
  const sidebarToggle  = document.getElementById('sidebar-toggle');
  const sidebar        = document.getElementById('admin-sidebar');
  const overlay        = document.getElementById('sidebar-overlay');

  if (sidebarToggle && sidebar) {
    sidebarToggle.addEventListener('click', function () {
      const isOpen = sidebar.classList.toggle('open');
      sidebarToggle.setAttribute('aria-expanded', String(isOpen));
      if (overlay) { overlay.classList.toggle('active', isOpen); overlay.setAttribute('aria-hidden', String(!isOpen)); }
    });
  }

  if (overlay) {
    overlay.addEventListener('click', function () {
      sidebar && sidebar.classList.remove('open');
      overlay.classList.remove('active');
      overlay.setAttribute('aria-hidden', 'true');
      sidebarToggle && sidebarToggle.setAttribute('aria-expanded', 'false');
    });
  }

  /* ---- User dropdown ---- */
  const sidebarUser  = document.getElementById('sidebar-user');
  const userDropdown = document.getElementById('user-dropdown');

  if (sidebarUser && userDropdown) {
    sidebarUser.addEventListener('click', function () {
      userDropdown.classList.toggle('open');
    });
    sidebarUser.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); userDropdown.classList.toggle('open'); }
    });
    document.addEventListener('click', function (e) {
      if (!sidebarUser.contains(e.target)) userDropdown.classList.remove('open');
    });
  }

  /* ---- Logout ---- */
  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async function () {
      try {
        await fetch('/api/admin/auth/logout', { method: 'POST', credentials: 'include' });
      } catch (_) {}
      window.location.href = '/admin/login.html';
    });
  }

  /* ---- Load dashboard ---- */
  initDashboard();
});

/* ============================================================
   ADMIN STATE
   ============================================================ */
let adminState = {
  user:         null,
  orders:       [],
  currentPage:  1,
  totalPages:   1,
  searchQuery:  '',
  statusFilter: '',
  selectedOrderId: null
};

/* ============================================================
   INIT DASHBOARD
   ============================================================ */
async function initDashboard() {
  // Wire up UI controls regardless of auth state
  const refreshBtn = document.getElementById('refresh-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function () {
      loadStats();
      loadOrders();
      showToast('Dashboard refreshed', 'success');
    });
  }

  const searchInput = document.getElementById('order-search');
  if (searchInput) {
    let searchDebounce;
    searchInput.addEventListener('input', function () {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(function () {
        adminState.searchQuery = searchInput.value.trim();
        adminState.currentPage = 1;
        loadOrders();
      }, 400);
    });
  }

  const statusFilter = document.getElementById('status-filter');
  if (statusFilter) {
    statusFilter.addEventListener('change', function () {
      adminState.statusFilter = statusFilter.value;
      adminState.currentPage = 1;
      loadOrders();
    });
  }

  const closeModal = document.getElementById('close-order-modal');
  if (closeModal) {
    closeModal.addEventListener('click', function () {
      closeOrderModal();
    });
  }

  // Fetch current admin user
  try {
    const userData = await apiRequest('/api/admin/me');
    adminState.user = userData.admin;
    renderUserInfo(userData.admin);
  } catch (err) {
    if (err.status === 401) {
      window.location.href = '/admin/login.html';
      return;
    }
    // Auth failed for another reason — clear the hardcoded spinner and show error
    const tbody = document.getElementById('orders-tbody');
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: var(--space-8); color: var(--error);">⚠️ Could not connect to server. <button onclick="location.reload()" style="color: var(--green-500); background:none; border:none; cursor:pointer; font-weight:700;">Retry</button></td></tr>';
    }
    showToast(err.message || 'Failed to connect. Please refresh.', 'error');
    console.error('[initDashboard]', err);
    return;
  }

  // Load data
  loadStats();
  loadOrders();
  // If owner, show pending-approval badge on the Admin Users nav link
  if (adminState.user && adminState.user.role === 'owner') {
    loadPendingAdminCount();
  }
}

/* ============================================================
   PENDING ADMIN COUNT (Owner only)
   Polls /api/admin/pending-count and updates the sidebar badge
   on the Admin Users nav link on every dashboard page.
   ============================================================ */
async function loadPendingAdminCount() {
  try {
    const data = await apiRequest('/api/admin/pending-count');
    const count = data.count || 0;
    // The Admin Users nav link may have a badge next to it, or we create one
    const navUsers = document.getElementById('nav-admin-users');
    if (!navUsers) return;
    let badge = navUsers.querySelector('.pending-admin-badge');
    if (count > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'nav-badge pending-admin-badge';
        navUsers.appendChild(badge);
      }
      badge.textContent = count;
      badge.style.display = '';
    } else if (badge) {
      badge.style.display = 'none';
    }
  } catch (_) {
    // Non-critical — silently ignore if endpoint unavailable
  }
}

/* ============================================================
   RENDER USER INFO
   ============================================================ */
function renderUserInfo(admin) {
  if (!admin) return;

  const name   = admin.name || admin.email || 'Admin';
  const role   = admin.role === 'owner' ? 'Ultimate Admin' : 'Admin';
  const initials = name.charAt(0).toUpperCase();

  setText('user-name', name);
  setText('user-role', role);
  setText('topbar-name', name.split(' ')[0]);

  // Store avatar per-admin so different admins on same browser don't share it
  var avatarKey = 'pb_avatar_' + (admin._id || admin.email);

  // Save to per-admin localStorage key when server returns it
  if (admin.avatarBase64) {
    try { localStorage.setItem(avatarKey, admin.avatarBase64); } catch(e) {}
  }

  const pic = admin.avatarBase64 || (() => { try { return localStorage.getItem(avatarKey); } catch(e) { return null; } })();

  // Apply to ALL avatar elements — use img tag to fully replace the letter
  document.querySelectorAll('.user-avatar, #user-avatar, #profile-avatar').forEach(function(el) {
    if (pic) {
      el.innerHTML = '';  // clear letter first
      el.style.backgroundImage = 'url(' + pic + ')';
      el.style.backgroundSize = 'cover';
      el.style.backgroundPosition = 'center';
      el.style.borderRadius = '50%';
      el.style.color = 'transparent';
    } else {
      el.innerHTML = '';
      el.style.backgroundImage = '';
      el.style.color = '';
      el.textContent = initials;
    }
  });

  // Hide owner-only nav if restricted admin
  if (admin.role !== 'owner') {
    const ownerLabel  = document.getElementById('owner-nav-label');
    const navUsers    = document.getElementById('nav-admin-users');
    const navSettings = document.getElementById('nav-settings');
    if (ownerLabel)  ownerLabel.style.display  = 'none';
    if (navUsers)    navUsers.style.display    = 'none';
    if (navSettings) navSettings.style.display = 'none';
  }
}

/* ============================================================
   LOAD STATS
   ============================================================ */
async function loadStats() {
  try {
    const data = await apiRequest('/api/admin/stats');

    setText('stat-total-orders',   data.totalOrders   ?? '—');
    setText('stat-revenue',        data.totalRevenue   ? 'GHS ' + parseFloat(data.totalRevenue).toLocaleString('en-GH', { minimumFractionDigits: 2 }) : '—');
    setText('stat-delivered',      data.delivered      ?? '—');
    setText('stat-failed',         (data.failed + data.pending) ?? '—');

    const pct = data.totalOrders > 0 ? Math.round((data.delivered / data.totalOrders) * 100) : 0;
    setText('stat-delivered-pct', pct + '% success rate');
    setText('stat-orders-change', '↑ ' + (data.todayOrders ?? 0) + ' today');
    setText('stat-revenue-change', '↑ This month');

    // Pending orders count in nav
    const pendingCount = document.getElementById('pending-orders-count');
    if (pendingCount) {
      const n = (data.failed || 0) + (data.pending || 0);
      pendingCount.textContent = n;
      pendingCount.style.display = n > 0 ? '' : 'none';
    }

    // Reconciliation alert
    if (data.reconMismatches > 0) {
      const reconAlert = document.getElementById('recon-alert');
      const reconText  = document.getElementById('recon-alert-text');
      if (reconAlert) reconAlert.style.display = 'flex';
      if (reconText)  reconText.innerHTML = data.reconMismatches + ' reconciliation mismatch' + (data.reconMismatches === 1 ? '' : 'es') + ' found. <a href="reconciliation.html" style="color:inherit;font-weight:700;text-decoration:underline;">Review now →</a>';
    }

  } catch (err) {
    // Stats failed silently — not critical
    console.error('Stats error:', err.message);
  }
}

/* ============================================================
   LOAD ORDERS TABLE
   ============================================================ */
async function loadOrders() {
  const tbody = document.getElementById('orders-tbody');
  if (!tbody) return;

  tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: var(--space-8); color: var(--text-muted);"><div class="spinner spinner-dark" style="margin: 0 auto var(--space-3);"></div>Loading…</td></tr>';

  try {
    const params = new URLSearchParams({
      page:   adminState.currentPage,
      limit:  10,
      search: adminState.searchQuery,
      status: adminState.statusFilter
    });

    const data = await apiRequest('/api/admin/orders?' + params.toString());

    adminState.orders     = data.orders || [];
    adminState.totalPages = data.totalPages || 1;

    renderOrdersTable(adminState.orders);
    renderPagination();

    const count = document.getElementById('orders-count');
    if (count) count.textContent = 'Showing ' + adminState.orders.length + ' of ' + (data.total || 0) + ' orders';

  } catch (err) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: var(--space-8); color: var(--error);">Failed to load orders. <button onclick="loadOrders()" style="color: var(--green-500); background:none; border:none; cursor:pointer; font-weight:700;">Retry</button></td></tr>';
  }
}

/* ============================================================
   RENDER ORDERS TABLE
   ============================================================ */
function renderOrdersTable(orders) {
  const tbody = document.getElementById('orders-tbody');
  if (!tbody) return;

  if (!orders || orders.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center; padding: var(--space-10); color: var(--text-muted);">No orders found.</td></tr>';
    return;
  }

  const networkNames = { mtn: 'MTN', telecel: 'Telecel', airteltigo: 'AirtelTigo' };

  const statusBadge = {
    pending:   '<span class="badge badge-warning">Pending</span>',
    paid:      '<span class="badge badge-info">Paid</span>',
    delivered: '<span class="badge badge-success">Delivered</span>',
    failed:    '<span class="badge badge-error">Failed</span>',
    refunded:  '<span class="badge badge-gray">Refunded</span>'
  };

  tbody.innerHTML = orders.map(function (order) {
    return `
      <tr>
        <td style="font-weight:600; font-size: var(--text-xs);">${escapeHtml(order.orderId)}</td>
        <td class="td-masked">${escapeHtml(maskPhone(order.phone))}</td>
        <td>${escapeHtml(networkNames[order.network] || order.network)}</td>
        <td>${escapeHtml(order.bundleLabel || order.bundleId)}</td>
        <td>${formatCurrency(order.amount)}</td>
        <td>${statusBadge[order.status] || '<span class="badge badge-gray">' + escapeHtml(order.status) + '</span>'}</td>
        <td class="td-muted">${formatDate(order.createdAt)}</td>
        <td>
          <div class="action-menu-wrapper">
            <button
              class="btn btn-ghost btn-sm"
              onclick="openOrderModal('${escapeHtml(order.orderId)}')"
              aria-label="View order ${escapeHtml(order.orderId)}"
            >View</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

/* ============================================================
   PAGINATION
   ============================================================ */
function renderPagination() {
  const container = document.getElementById('orders-pagination');
  if (!container) return;

  const { currentPage, totalPages } = adminState;
  let html = '';

  html += `<button class="page-btn" onclick="changePage(${currentPage - 1})" ${currentPage <= 1 ? 'disabled' : ''} aria-label="Previous page">‹</button>`;

  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || Math.abs(i - currentPage) <= 1) {
      html += `<button class="page-btn ${i === currentPage ? 'active' : ''}" onclick="changePage(${i})" aria-label="Page ${i}" ${i === currentPage ? 'aria-current="page"' : ''}>${i}</button>`;
    } else if (Math.abs(i - currentPage) === 2) {
      html += `<span class="page-btn" style="pointer-events:none;">…</span>`;
    }
  }

  html += `<button class="page-btn" onclick="changePage(${currentPage + 1})" ${currentPage >= totalPages ? 'disabled' : ''} aria-label="Next page">›</button>`;

  container.innerHTML = html;
}

function changePage(page) {
  if (page < 1 || page > adminState.totalPages) return;
  adminState.currentPage = page;
  loadOrders();
}

/* ============================================================
   ORDER DETAIL MODAL
   ============================================================ */
async function openOrderModal(orderId) {
  adminState.selectedOrderId = orderId;

  const modal   = document.getElementById('order-detail-modal');
  const content = document.getElementById('modal-order-content');

  if (!modal || !content) return;

  content.innerHTML = '<div style="text-align:center; padding: var(--space-8);"><div class="spinner spinner-dark" style="margin: 0 auto;"></div></div>';
  modal.hidden = false;
  modal.classList.add('active');

  try {
    const data = await apiRequest('/api/admin/orders/' + orderId);
    const order = data.order;

    renderOrderModalContent(order);

    // Show reveal phone for owners only
    const revealSection = document.getElementById('reveal-phone-section');
    if (revealSection && adminState.user && adminState.user.role === 'owner') {
      revealSection.style.display = 'block';
      wireRevealPhone(order);
    }

    // Retry button — show if failed
    const retryBtn = document.getElementById('modal-retry-btn');
    if (retryBtn) {
      retryBtn.style.display = order.status === 'failed' ? 'block' : 'none';
      retryBtn.onclick = function () { retryDelivery(order.orderId); };
    }

  } catch (err) {
    content.innerHTML = '<div class="alert alert-error">' + escapeHtml(err.message || 'Failed to load order details.') + '</div>';
  }
}

function renderOrderModalContent(order) {
  const content = document.getElementById('modal-order-content');
  if (!content) return;

  const networkNames = { mtn: 'MTN', telecel: 'Telecel', airteltigo: 'AirtelTigo' };
  const statusLabels = { pending: 'Pending', paid: 'Paid', delivered: 'Delivered', failed: 'Failed', refunded: 'Refunded' };

  content.innerHTML = `
    <div class="detail-section">
      <h4>Order Information</h4>
      <div class="detail-row"><span class="dl">Order ID</span><span class="dv">${escapeHtml(order.orderId)}</span></div>
      <div class="detail-row"><span class="dl">Status</span><span class="dv">${escapeHtml(statusLabels[order.status] || order.status)}</span></div>
      <div class="detail-row"><span class="dl">Phone</span><span class="dv td-masked">${escapeHtml(maskPhone(order.phone))}</span></div>
      <div class="detail-row"><span class="dl">Network</span><span class="dv">${escapeHtml(networkNames[order.network] || order.network)}</span></div>
      <div class="detail-row"><span class="dl">Bundle</span><span class="dv">${escapeHtml(order.bundleLabel || order.bundleId)}</span></div>
      <div class="detail-row"><span class="dl">Amount</span><span class="dv">${formatCurrency(order.amount)}</span></div>
      <div class="detail-row"><span class="dl">Placed</span><span class="dv">${formatDate(order.createdAt)}</span></div>
      ${order.paidAt ? `<div class="detail-row"><span class="dl">Paid At</span><span class="dv">${formatDate(order.paidAt)}</span></div>` : ''}
      ${order.deliveredAt ? `<div class="detail-row"><span class="dl">Delivered</span><span class="dv">${formatDate(order.deliveredAt)}</span></div>` : ''}
      ${order.paystackRef ? `<div class="detail-row"><span class="dl">Paystack Ref</span><span class="dv" style="font-size:var(--text-xs); font-family:monospace;">${escapeHtml(order.paystackRef)}</span></div>` : ''}
    </div>
  `;
}

function closeOrderModal() {
  const modal = document.getElementById('order-detail-modal');
  if (modal) { modal.classList.remove('active'); modal.hidden = true; }
  const revealSection = document.getElementById('reveal-phone-section');
  if (revealSection) { revealSection.style.display = 'none'; }
  const revealed = document.getElementById('revealed-number');
  if (revealed) { revealed.style.display = 'none'; revealed.textContent = ''; }
}

/* ============================================================
   REVEAL PHONE (OWNER ONLY)
   ============================================================ */
function wireRevealPhone(order) {
  const confirmBtn = document.getElementById('confirm-reveal-btn');
  const revealReason = document.getElementById('reveal-reason');
  const revealedNumber = document.getElementById('revealed-number');

  if (!confirmBtn) return;

  confirmBtn.onclick = async function () {
    const reason = revealReason ? revealReason.value : '';
    if (!reason) {
      showToast('Please select a reason before revealing the phone number.', 'error');
      return;
    }

    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Revealing…';

    try {
      const data = await apiRequest('/api/admin/orders/' + order.orderId + '/reveal-phone', {
        method: 'POST',
        body: { reason }
      });

      if (revealedNumber) {
        revealedNumber.textContent = data.phone;
        revealedNumber.style.display = 'block';
      }

      confirmBtn.style.display = 'none';
      showToast('Phone number revealed. This action has been logged.', 'warning');

    } catch (err) {
      showToast(err.message || 'Failed to reveal phone number.', 'error');
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Reveal Full Phone Number';
    }
  };
}

/* ============================================================
   RETRY DELIVERY (ADMIN)
   ============================================================ */
async function retryDelivery(orderId) {
  if (!confirm('Retry delivery for order ' + orderId + '? This will attempt to deliver the data bundle again.')) return;

  try {
    await apiRequest('/api/admin/orders/' + orderId + '/retry-delivery', { method: 'POST' });
    showToast('Delivery retry initiated for ' + orderId, 'success');
    closeOrderModal();
    loadOrders();
  } catch (err) {
    showToast(err.message || 'Retry failed. Please try again.', 'error');
  }
}

/* ============================================================
   HELPERS (extend from main.js — available globally)
   ============================================================ */
function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

/* ============================================================
   NOTIFICATION SYSTEM
   ============================================================ */
(function () {
  // In-memory notification store (resets on reload — replace with API calls if needed)
  var NOTIFS = [
    { id: 1, type: 'order',   icon: '📦', title: 'New Order Received',       desc: 'Order #PB-00142 from a customer',       time: '2m ago',  unread: true  },
    { id: 2, type: 'payment', icon: '💰', title: 'Payment Confirmed',         desc: 'GHS 450 payment for Order #PB-00141',   time: '18m ago', unread: true  },
    { id: 3, type: 'system',  icon: '⚙️', title: 'Delivery Status Updated',   desc: 'Order #PB-00139 marked as delivered',   time: '1h ago',  unread: false },
    { id: 4, type: 'order',   icon: '📦', title: 'Order Awaiting Approval',   desc: 'Order #PB-00140 pending review',        time: '3h ago',  unread: false },
  ];

  function countUnread() {
    return NOTIFS.filter(function(n){ return n.unread; }).length;
  }

  function renderNotifs() {
    var list = document.getElementById('notif-list');
    if (!list) return;
    if (!NOTIFS.length) {
      list.innerHTML = '<div class="notif-empty">You are all caught up!</div>';
      return;
    }
    list.innerHTML = NOTIFS.map(function(n) {
      return '<div class="notif-item' + (n.unread ? ' unread' : '') + '" data-nid="' + n.id + '">' +
        '<div class="notif-icon ' + n.type + '">' + n.icon + '</div>' +
        '<div class="notif-body">' +
          '<div class="notif-title">' + n.title + '</div>' +
          '<div class="notif-desc">' + n.desc + '</div>' +
          '<div class="notif-time">' + n.time + '</div>' +
        '</div>' +
      '</div>';
    }).join('');
    list.querySelectorAll('.notif-item').forEach(function(el) {
      el.addEventListener('click', function() {
        var id = +el.dataset.nid;
        var n = NOTIFS.find(function(x){ return x.id === id; });
        if (n) { n.unread = false; el.classList.remove('unread'); updateNotifDot(); }
      });
    });
  }

  function updateNotifDot() {
    var dot = document.getElementById('notif-dot');
    var count = countUnread();
    if (dot) dot.style.display = count ? 'block' : 'none';
  }

  function injectNotifDropdown() {
    var btn = document.getElementById('notif-btn');
    if (!btn) return;

    // Make btn's parent relative for positioning
    btn.style.position = 'relative';

    var dropdown = document.createElement('div');
    dropdown.className = 'notif-dropdown';
    dropdown.id = 'notif-dropdown';
    dropdown.innerHTML =
      '<div class="notif-dropdown-hdr">' +
        '<span>Notifications</span>' +
        '<button class="notif-mark-read" id="notif-mark-all">Mark all read</button>' +
      '</div>' +
      '<div class="notif-list" id="notif-list"></div>' +
      '<div class="notif-footer" id="notif-footer">View all notifications</div>';
    btn.appendChild(dropdown);

    renderNotifs();
    updateNotifDot();

    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      dropdown.classList.toggle('open');
    });

    document.addEventListener('click', function(e) {
      if (!btn.contains(e.target)) dropdown.classList.remove('open');
    });

    var markAll = document.getElementById('notif-mark-all');
    if (markAll) {
      markAll.addEventListener('click', function(e) {
        e.stopPropagation();
        NOTIFS.forEach(function(n){ n.unread = false; });
        renderNotifs();
        updateNotifDot();
      });
    }
  }

  document.addEventListener('DOMContentLoaded', injectNotifDropdown);
})();
