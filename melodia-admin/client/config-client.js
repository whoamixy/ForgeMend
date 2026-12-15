// Drop into the music app or the bot. Serves the last good value if the panel is unreachable.
export function createConfigClient({ url, scope = 'app', ttlMs = 5000, fetchImpl = fetch, timeoutMs = 3000 }) {
  let data = null, etag = null, at = 0, inflight = null;
  async function load() {
    try {
      const res = await fetchImpl(`${url}?scope=${scope}`, { headers: etag ? { 'If-None-Match': etag } : {}, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 200) { data = await res.json(); etag = res.headers.get('etag'); }
    } catch { /* keep the last good copy */ }
    at = Date.now();
    return data;
  }
  const refresh = () => (inflight ??= load().finally(() => { inflight = null; }));
  const current = () => (data && Date.now() - at < ttlMs ? data : refresh());
  return {
    async get(key, fallback) { const d = await current(); return d?.flags?.[key] ?? fallback; },
    async text(key, fallback) { const d = await current(); return d?.content?.[key] ?? fallback; },
    invalidate() { at = 0; },
  };
}
