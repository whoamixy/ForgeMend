// Adapters connect the admin API to the real ForgeMend systems.
//
// The AGENT.md was written for a different product (a TypeScript/Next.js music app with PostgreSQL and a
// users/payments/jobs tables). ForgeMend is a Python (aiogram) Telegram bot with a JSON-file config store
// and no database or user table, so we implement only the adapters whose backing exists here and honestly
// leave the rest undefined — the panel reports a missing adapter rather than fake data.
//
//   Implemented (real):
//     send            -> Telegram Bot API sendMessage (env BOT_TOKEN)
//     onPublish       -> no-op hook (the bot reads the store file directly; documented below)
//     onSettings      -> no-op hook (settings live in the store the bot reads)
//     botStatus       -> GET /health of the bot process
//     createRelease   -> GitHub branch + PR for code files (fine-scoped token from env)
//     rollback        -> best-effort merge of the release PR
//     supportsCode    -> true only when GITHUB_TOKEN + GITHUB_REPO are set
//     sleep           -> used by the broadcast sender
//
//   Not available in this repo [UNVERIFIED] — intentionally undefined so the panel shows "not connected":
//     homeStats / audience  -> there is no users table to count; the panel falls back to an empty audience
//     restartWorker / enqueue / onError -> the bot has no worker pool
//
// Why onPublish/onSettings are no-ops: ForgeMend's "getSetting()" equivalent is services/admin_config.py,
// which reads the admin store file (melodia_admin.json) live on every request. Because the store IS the
// source of truth and the bot re-reads it, publishing a text or toggling a flag is visible to the bot
// without copying data anywhere else.
import { storeFile, adminPanelUrl } from './paths.js';

const TELEGRAM_API = 'https://api.telegram.org';

export function createAdapters({ store, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const token = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '';
  const ghToken = process.env.GITHUB_TOKEN || '';
  const ghRepo = (process.env.GITHUB_REPO || '').trim();
  const ghRef = process.env.GITHUB_REF || process.env.GITHUB_REF_NAME || 'main';
  const botHealth = process.env.BOT_HEALTH_URL || `http://127.0.0.1:${process.env.PORT || 8080}/health`;

  const send = async (userId, msg) => {
    const token = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '';
    if (!token) throw Object.assign(new Error('BOT_TOKEN is not set'), { blocked: true });
    const body = { chat_id: userId, parse_mode: 'HTML', text: msg.text };
    if (msg.button?.url) body.reply_markup = { inline_keyboard: [[{ text: msg.button.label, url: msg.button.url }]] };
    const res = await fetchImpl(`${TELEGRAM_API}/bot/${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 429) { const j = await res.json().catch(() => ({})); throw { retryAfter: j.parameters?.retry_after || 30 }; }
    if (res.status === 403) throw { blocked: true };
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.description || `Telegram ${res.status}`); }
    return res.json();
  };

  const botStatus = async () => {
    try { const r = await fetchImpl(botHealth, { method: 'GET' }); return r.ok; } catch { return null; }
  };

  // ---- GitHub: code releases go ONLY through a branch + PR; never write the running server ----
  const gh = (method, p, body) => fetchImpl(`https://api.github.com/repos/${ghRepo}${p}`, {
    method, headers: {
      Authorization: `Bearer ${ghToken}`, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json',
    }, body: body ? JSON.stringify(body) : undefined,
  });

  const createRelease = async (row, files) => {
    const codeFiles = files.filter((f) => f.cls === 'code');
    if (!codeFiles.length) return { status: 'recorded' };          // content-only: nothing to deploy
    if (!ghToken || !ghRepo) throw new Error('GitHub is not configured (need GITHUB_TOKEN and GITHUB_REPO).');
    const branch = `admin/release-${row.id}`;
    const base = await (await gh('GET', `/git/ref/heads/${ghRef}`)).json();
    await gh('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: base.object.sha });
    for (const f of codeFiles) {
      const content = Buffer.from(f.data, 'base64').toString('base64');
      let sha;
      const existing = await gh('GET', `/contents/${f.path}?ref=${branch}`);
      if (existing.ok) sha = (await existing.json()).sha;
      await gh('PUT', `/contents/${f.path}`, { message: `Admin release ${row.name}`, content, branch, ...(sha ? { sha } : {}) });
    }
    const pr = await (await gh('POST', '/pulls', { title: row.name, head: branch, base: ghRef, body: 'Created from the Melodia admin panel.' })).json();
    return { status: 'pending', branch, pull_url: pr.html_url, pull_number: pr.number };
  };

  const rollback = async (release) => {
    if (!ghToken || !ghRepo) throw new Error('GitHub is not configured.');
    if (release.pull_number) {
      const res = await gh('POST', `/pulls/${release.pull_number}/merge`, { merge_method: 'merge' });
      if (!res.ok) throw new Error('Could not re-merge the release PR.');
    }
    return { status: 'rolled back', branch: release.branch };
  };

  return {
    send,
    onPublish: async () => {},          // bot reads the store file directly (see services/admin_config.py)
    onSettings: async () => {},
    botStatus,
    createRelease,
    rollback,
    supportsCode: Boolean(ghToken && ghRepo),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    // exposed for diagnostics / tests
    _meta: { hasBotToken: Boolean(token), github: Boolean(ghToken && ghRepo), storeFile: storeFile(), panelUrl: adminPanelUrl() },
  };
}
