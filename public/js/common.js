function showToast(message, type = 'default') {
  const root = document.getElementById('toast-root');
  if (!root) { alert(message); return; }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

async function parseApiResponse(res) {
  const contentType = res.headers.get('content-type') || '';
  let data = {};
  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => ({}));
  } else {
    const text = await res.text().catch(() => '');
    if (text && text.trim().startsWith('{')) {
      try {
        data = JSON.parse(text);
      } catch (_) {}
    }
  }
  if (!res.ok) {
    const fallback =
      res.status === 401
        ? 'Please log in to continue.'
        : res.status === 403
          ? 'You do not have permission to perform this action.'
          : res.status === 404
            ? 'Requested service endpoint was not found.'
            : `Request failed (HTTP ${res.status}). Please try again.`;
    const err = new Error(data.message || fallback);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function apiGet(url) {
  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  return parseApiResponse(res);
}

async function apiPost(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return parseApiResponse(res);
}

async function apiPatch(url, body) {
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return parseApiResponse(res);
}

async function apiDelete(url) {
  const res = await fetch(url, {
    method: 'DELETE',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  });
  return parseApiResponse(res);
}

async function logoutUser(e) {
  if (e) e.preventDefault();
  try {
    const data = await apiPost('/api/auth/logout');
    window.location.href = data.redirect || '/login';
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function logoutAdmin(e) {
  if (e) e.preventDefault();
  try {
    const data = await apiPost('/api/admin/logout');
    window.location.href = data.redirect || '/admin/login';
  } catch (err) {
    showToast(err.message, 'error');
  }
}
