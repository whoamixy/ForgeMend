// Persistent JSON-file store implementing the MemoryStore async interface from core/store.js.
//
// The repo (ForgeMend) has NO database — config lives in a JSON file on the volume. So we back the
// admin panel with a file store instead of PostgreSQL. This class is the single source of truth that
// BOTH the Node admin server and the Python bot (services/admin_config.py) read from, so publishing
// from the panel is visible to the bot without any extra adapter plumbing.
//
// Every async method mirrors MemoryStore's contract:
//   get, all, page, insertIfAbsent, patch, increment, update, remove, once
// `page` does keyset pagination on the numeric `seq` field, newest first.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

export class JsonStore {
  constructor(file, seed = {}, { now = () => Date.now() } = {}) {
    this.file = file;
    this.seed = seed;
    this.now = now;
    this.data = new Map();          // coll -> Map(id -> row)
    this.lastSeq = 0;
    this._mu = Promise.resolve();   // serialization chain for writers
  }

  async init() {
    let raw = null;
    try { raw = JSON.parse(await readFile(this.file, 'utf8')); } catch { /* fresh store */ }
    if (raw && raw.collections) {
      for (const [c, rows] of Object.entries(raw.collections))
        this.data.set(c, new Map(Object.entries(rows).map(([id, r]) => [id, r])));
      this.lastSeq = raw.seq || 0;
    } else if (Object.keys(this.seed).length) {
      for (const [c, rows] of Object.entries(this.seed))
        this.data.set(c, new Map(rows.map((r) => [String(r.id), clone(r)])));
      await this._persist();
    } else {
      await this._persist(); // create an empty store so the bot can read it
    }
    return this;
  }

  // Serialize mutating ops. Errors never break the chain for later callers.
  _lock(fn) {
    const result = this._mu.then(fn, fn);
    this._mu = result.then(() => {}, () => {});
    return result;
  }

  async _persist() {
    const dir = path.dirname(this.file);
    await mkdir(dir, { recursive: true });
    const obj = { version: 1, seq: this.lastSeq, collections: {} };
    for (const [c, m] of this.data) obj.collections[c] = Object.fromEntries(m);
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(obj));
    await rename(tmp, this.file); // atomic replace; readers always see a complete file
  }

  _table(c) { if (!this.data.has(c)) this.data.set(c, new Map()); return this.data.get(c); }

  async get(c, id) { return clone(this._table(c).get(String(id))); }
  async all(c) { return [...this._table(c).values()].map(clone); }

  async page(c, { where = {}, q = '', fields = [], cursor = null, limit = 25 } = {}) {
    const needle = String(q || '').trim().toLowerCase();
    const rows = [...this._table(c).values()]
      .filter((r) => Object.entries(where).every(([k, v]) => r[k] === v))
      .filter((r) => !needle || fields.some((f) => String(r[f] ?? '').toLowerCase().includes(needle)))
      .sort((a, b) => (b.seq || 0) - (a.seq || 0));
    const items = rows.filter((r) => cursor === null || (r.seq || 0) < cursor).slice(0, limit + 1);
    const more = items.length > limit;
    if (more) items.pop();
    return { items: items.map(clone), next: more ? items.at(-1).seq : null, total: rows.length };
  }

  async insertIfAbsent(c, id, row) {
    return this._lock(async () => {
      if (this._table(c).has(String(id))) return false;
      this._table(c).set(String(id), clone(row));
      await this._persist();
      return true;
    });
  }

  async patch(c, id, changes) {
    return this._lock(async () => {
      const r = this._table(c).get(String(id));
      if (!r) return undefined;
      Object.assign(r, clone(changes));
      await this._persist();
      return clone(r);
    });
  }

  async increment(c, id, field) {
    return this._lock(async () => {
      const r = this._table(c).get(String(id));
      if (r) { r[field] = (r[field] || 0) + 1; await this._persist(); }
    });
  }

  // Compare-and-swap on `version`. Returns null on conflict.
  async update(c, id, version, changes) {
    return this._lock(async () => {
      const r = this._table(c).get(String(id));
      if (!r || r.version !== version) return null;
      Object.assign(r, clone(changes), { version: version + 1 });
      await this._persist();
      return clone(r);
    });
  }

  async remove(c, id) {
    return this._lock(async () => {
      const had = this._table(c).delete(String(id));
      if (had) await this._persist();
      return had;
    });
  }

  // Idempotency backed by the persisted `admin_idempotency` collection, so it is safe across
  // instances (any instance reading the same file sees the recorded result).
  async once(key, fingerprint, work) {
    const hit = this._table('admin_idempotency').get(String(key));
    if (hit) {
      if (hit.fingerprint !== fingerprint)
        return { status: 422, body: { error: 'This request key was already used for something else' } };
      return hit.result;
    }
    const result = await work();
    if (result && result.status >= 400) return result; // do not remember failures
    await this.insertIfAbsent('admin_idempotency', String(key), { id: String(key), fingerprint, result });
    return result;
  }
}
