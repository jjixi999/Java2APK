export let me = null;

export async function api(url, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${url}`, {
    method,
    headers: { ...(me ? { 'X-CSRF-Token': me.csrf } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { location.href = '/login.html'; }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

export async function loadMe() {
  me = await api('/auth/me');
  return me;
}
