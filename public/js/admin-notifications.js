(function () {
  'use strict';

  const SEEN_STORAGE_KEY = 'hlj_seen_delivery_req_ids';
  let knownPendingIds = new Set();
  let activeRequestsMap = new Map();
  let isPolling = false;
  let rejectTargetId = null;

  try {
    const saved = JSON.parse(sessionStorage.getItem(SEEN_STORAGE_KEY) || '[]');
    if (Array.isArray(saved)) saved.forEach((id) => knownPendingIds.add(id));
  } catch (_) {}

  function saveSeenIds() {
    try {
      sessionStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(Array.from(knownPendingIds).slice(-50)));
    } catch (_) {}
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function playAlertTone() {
    if (localStorage.getItem('kitchenMuted') === 'true') return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      [0, 0.22].forEach((offset, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = 'sine';
        osc.frequency.value = idx === 0 ? 784 : 1046.5;
        gain.gain.setValueAtTime(0.22, ctx.currentTime + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.2);
        osc.start(ctx.currentTime + offset);
        osc.stop(ctx.currentTime + offset + 0.2);
      });
    } catch (_) {}
  }

  function ensureNotificationContainers() {
    if (!document.getElementById('adminLiveNotifHost')) {
      const host = document.createElement('div');
      host.id = 'adminLiveNotifHost';
      host.style.cssText =
        'position:fixed; top:16px; right:16px; z-index:9998; display:flex; flex-direction:column; gap:12px; max-width:410px; width:calc(100% - 32px); pointer-events:none;';
      document.body.appendChild(host);
    }

    if (!document.getElementById('adminGlobalRejectModal')) {
      const modal = document.createElement('div');
      modal.id = 'adminGlobalRejectModal';
      modal.className = 'admin-modal-overlay';
      modal.innerHTML = `
        <div class="admin-modal-box" style="max-width:460px;">
          <button type="button" class="admin-modal-close" id="closeGlobalRejectBtn">&times;</button>
          <h3 class="section-title" style="color:#e67373;"><span>✗</span> Reject Delivery Request</h3>
          <p style="font-size:0.86rem; color:var(--admin-muted); margin-bottom:12px;">
            Enter a clear reason for declining this delivery request. The customer will see this exact message.
          </p>
          <div class="field">
            <label for="globalRejectReasonInput">Rejection Reason *</label>
            <textarea id="globalRejectReasonInput" rows="3" placeholder="e.g. Delivery is currently closed for this area / Out of delivery hours" style="width:100%; padding:10px 12px; border-radius:8px; background:#120e0b; border:1px solid var(--admin-border); color:#fff; font-family:inherit; box-sizing:border-box;"></textarea>
          </div>
          <div style="display:flex; gap:10px; justify-content:flex-end; margin-top:14px;">
            <button type="button" class="btn btn-outline btn-sm" id="cancelGlobalRejectBtn">Cancel</button>
            <button type="button" class="btn btn-danger btn-sm" id="confirmGlobalRejectBtn">Confirm Reject</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      const closeModal = () => {
        modal.classList.remove('active');
        rejectTargetId = null;
      };
      document.getElementById('closeGlobalRejectBtn').addEventListener('click', closeModal);
      document.getElementById('cancelGlobalRejectBtn').addEventListener('click', closeModal);
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
      });

      document.getElementById('confirmGlobalRejectBtn').addEventListener('click', async () => {
        if (!rejectTargetId) return;
        const reasonEl = document.getElementById('globalRejectReasonInput');
        const reason = (reasonEl.value || '').trim();
        if (reason.length < 3) {
          if (typeof showToast === 'function') showToast('Please enter a valid rejection reason (min 3 characters).', 'error');
          else alert('Please enter a valid rejection reason.');
          reasonEl.focus();
          return;
        }
        const btn = document.getElementById('confirmGlobalRejectBtn');
        btn.disabled = true;
        btn.textContent = 'Rejecting...';
        try {
          await apiPatch(`/api/admin/delivery-requests/${rejectTargetId}/reject`, { reason });
          if (typeof showToast === 'function') showToast('Delivery request rejected.', 'default');
          const popupCard = document.getElementById('notif-req-' + rejectTargetId);
          if (popupCard) popupCard.remove();
          closeModal();
          if (window.location.pathname.startsWith('/admin/delivery-requests') || window.location.pathname === '/admin') {
            setTimeout(() => window.location.reload(), 600);
          } else {
            pollPendingRequests();
          }
        } catch (err) {
          if (typeof showToast === 'function') showToast(err.message, 'error');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Confirm Reject';
        }
      });
    }
  }

  window.openAdminRejectRequestModal = function (requestId) {
    ensureNotificationContainers();
    rejectTargetId = requestId;
    const input = document.getElementById('globalRejectReasonInput');
    if (input) input.value = '';
    document.getElementById('adminGlobalRejectModal').classList.add('active');
    if (input) setTimeout(() => input.focus(), 80);
  };

  window.adminApproveDeliveryRequest = async function (requestId, btnEl) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = 'Approving...';
    }
    try {
      const res = await apiPatch(`/api/admin/delivery-requests/${requestId}/approve`, {});
      if (typeof showToast === 'function') showToast(res.message || 'Delivery request approved!', 'success');
      const popupCard = document.getElementById('notif-req-' + requestId);
      if (popupCard) popupCard.remove();
      if (window.location.pathname.startsWith('/admin/delivery-requests') || window.location.pathname === '/admin') {
        setTimeout(() => window.location.reload(), 600);
      } else {
        pollPendingRequests();
      }
    } catch (err) {
      if (typeof showToast === 'function') showToast(err.message, 'error');
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = 'ACCEPT DELIVERY';
      }
    }
  };

  function showRequestNotificationCard(reqItem) {
    ensureNotificationContainers();
    const host = document.getElementById('adminLiveNotifHost');
    if (!host || document.getElementById('notif-req-' + reqItem.id)) return;

    const addr = reqItem.deliveryAddress || {};
    const cust = reqItem.customer || {};
    const itemsText = (reqItem.items || []).map((i) => `${escapeHtml(i.name)} × ${i.quantity}`).join(', ');
    const timeStr = new Date(reqItem.createdAt).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' });

    const card = document.createElement('div');
    card.id = 'notif-req-' + reqItem.id;
    card.style.cssText =
      'pointer-events:auto; background:#17130f; border:1.5px solid #c9a24b; border-radius:14px; padding:16px; color:#f6f1e7; box-shadow:0 18px 46px rgba(0,0,0,0.65); font-size:0.84rem;';

    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; margin-bottom:8px;">
        <div>
          <div style="color:#e8cd86; font-weight:800; font-size:0.78rem; letter-spacing:0.06em;">🔔 NEW DELIVERY ELIGIBILITY REQUEST!</div>
          <div style="font-weight:700; color:#fff; margin-top:2px;">#${escapeHtml(reqItem.requestCode)} · ₹${Number(reqItem.totalAmount).toFixed(2)}</div>
        </div>
        <button type="button" onclick="this.closest('#notif-req-${escapeHtml(reqItem.id)}').remove()" style="background:none; border:none; color:#9e917d; cursor:pointer; font-size:1.1rem; line-height:1;">&times;</button>
      </div>
      <div style="background:rgba(255,255,255,0.04); border-radius:8px; padding:8px 10px; margin-bottom:10px; line-height:1.45;">
        <div><strong>Customer:</strong> ${escapeHtml(cust.username)} (${escapeHtml(cust.phone || '-')})</div>
        <div><strong>Address:</strong> ${escapeHtml(addr.address)}, ${escapeHtml(addr.village)}, ${escapeHtml(addr.district)} — <strong>${escapeHtml(addr.pincode)}</strong></div>
        <div><strong>Items:</strong> ${itemsText}</div>
        <div style="color:#b8aa94; font-size:0.78rem; margin-top:3px;">
          Subtotal: ₹${Number(reqItem.subtotal).toFixed(2)} + Delivery: ₹${Number(reqItem.deliveryCharge || 0).toFixed(2)} · Payment: ${escapeHtml((reqItem.preferredPaymentMethod || 'upi').toUpperCase())} · ${escapeHtml(timeStr)}
        </div>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-gold" style="flex:1;" onclick="adminApproveDeliveryRequest('${escapeHtml(reqItem.id)}', this)">ACCEPT DELIVERY</button>
        <button type="button" class="btn btn-sm btn-danger" style="flex:1;" onclick="openAdminRejectRequestModal('${escapeHtml(reqItem.id)}')">REJECT DELIVERY</button>
      </div>
    `;
    host.prepend(card);
  }

  function updateSidebarBadge(count) {
    const badge = document.getElementById('sidebarPendingReqBadge');
    if (badge) {
      badge.textContent = count;
      badge.style.display = count > 0 ? 'inline-block' : 'none';
    }
    const dashCount = document.getElementById('dashPendingReqCount');
    if (dashCount) {
      dashCount.textContent = count;
    }
  }

  async function pollPendingRequests() {
    if (isPolling) return;
    isPolling = true;
    try {
      const res = await fetch('/api/admin/delivery-requests/pending-summary', {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (!data.success) return;

      updateSidebarBadge(data.pendingCount || 0);

      let hasBrandNew = false;
      (data.requests || []).forEach((item) => {
        activeRequestsMap.set(item.id, item);
        if (!knownPendingIds.has(item.id)) {
          knownPendingIds.add(item.id);
          hasBrandNew = true;
          showRequestNotificationCard(item);
        }
      });

      if (hasBrandNew) {
        saveSeenIds();
        playAlertTone();
      }
    } catch (_) {
      // ignore transient network errors
    } finally {
      isPolling = false;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      pollPendingRequests();
      setInterval(pollPendingRequests, 5000);
    });
  } else {
    pollPendingRequests();
    setInterval(pollPendingRequests, 5000);
  }
})();
