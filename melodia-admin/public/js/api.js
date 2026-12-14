let csrf = '';
let transport = async (method, path, body, { signal, idempotencyKey } = {}) => {
  const timeout = AbortSignal.timeout(path === 'releases' ? 60000 : 10000);
  const res = await fetch(`/api/admin/${path}`, {
    method, body: body && JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }) },
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
export const setTransport = (t) => { transport = t; };
export class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }

export async function api(method, path, body, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try { res = await transport(method, path, body, opts); }
    catch (e) {
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      res = { status: 0, body: { error: 'Cannot reach the server. Check your connection.' } };
    }
    if (res.status < 300 && res.status >= 200) return res.body;
    if (method === 'GET' && attempt < 2 && (res.status === 0 || res.status >= 500)) { await new Promise((r) => setTimeout(r, 400 * 2 ** attempt)); continue; }
    throw new ApiError(res.status, res.body.error || 'Something went wrong');
  }
}
export async function loadCsrf() { csrf = (await api('GET', 'csrf')).csrf; }
export async function login(password) {
  const res = await fetch('/api/admin/login', { method: 'POST', body: JSON.stringify({ password }) });
  const body = await res.json();
  if (!res.ok) throw new ApiError(res.status, body.error);
  csrf = body.csrf;
}
