// In-memory reference store. Replace with a database-backed class that has the same async methods.
const copy = (v) => (v === undefined ? undefined : structuredClone(v));
export class MemoryStore {
  constructor(seed = {}) {
    this.data = new Map(Object.entries(seed).map(([c, rows]) => [c, new Map(rows.map((r) => [String(r.id), copy(r)]))]));
    this.idem = new Map();
  }
  table(c) { if (!this.data.has(c)) this.data.set(c, new Map()); return this.data.get(c); }
  async get(c, id) { return copy(this.table(c).get(String(id))); }
  async all(c) { return [...this.table(c).values()].map(copy); }
  /** Newest first, keyset cursor on the numeric "seq" field. */
  async page(c, { where = {}, q = '', fields = [], cursor = null, limit = 25 } = {}) {
    const needle = q.trim().toLowerCase();
    const rows = [...this.table(c).values()]
      .filter((r) => Object.entries(where).every(([k, v]) => r[k] === v))
      .filter((r) => !needle || fields.some((f) => String(r[f] ?? '').toLowerCase().includes(needle)))
      .sort((a, b) => b.seq - a.seq);
    const items = rows.filter((r) => cursor === null || r.seq < cursor).slice(0, limit + 1);
    const more = items.length > limit;
    if (more) items.pop();
    return { items: copy(items), next: more ? items.at(-1).seq : null, total: rows.length };
  }
  async insertIfAbsent(c, id, row) {
    if (this.table(c).has(String(id))) return false;
    this.table(c).set(String(id), copy(row)); return true;
  }
  async patch(c, id, changes) { const r = this.table(c).get(String(id)); if (r) Object.assign(r, copy(changes)); return copy(r); }
  async increment(c, id, field) { const r = this.table(c).get(String(id)); r[field] = (r[field] || 0) + 1; }
  /** Compare-and-swap on "version". Returns null on conflict. In SQL: UPDATE ... WHERE id=? AND version=? */
  async update(c, id, version, changes) {
    const r = this.table(c).get(String(id));
    if (!r || r.version !== version) return null;
    Object.assign(r, copy(changes), { version: version + 1 }); return copy(r);
  }
  async remove(c, id) { return this.table(c).delete(String(id)); }
  /** Idempotency: the same key runs the work once; a failed run can be retried. */
  async once(key, fingerprint, work) {
    const hit = this.idem.get(key);
    if (hit) { if (hit.fingerprint !== fingerprint) return { status: 422, body: { error: 'This request key was already used for something else' } }; return hit.result; }
    const result = work();
    this.idem.set(key, { fingerprint, result });
    if (this.idem.size > 500) this.idem.delete(this.idem.keys().next().value);
    try { const out = await result; if (out.status >= 400) this.idem.delete(key); return out; }
    catch (e) { this.idem.delete(key); throw e; }
  }
}
