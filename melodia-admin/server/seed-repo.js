// Production seed built from the REAL ForgeMend source (not invented demo data).
//
// Sources (verified by reading the repo):
//   bot/strings.py   -> APP_NAME, TAGLINE, button labels, screen titles/descriptions
//   bot/ui.py        -> I_* icon emojis (used as emoji fallback; NO numeric emoji IDs exist in the repo,
//                       so every id is "" — we never invent Telegram emoji IDs)
//   bot/menus.py     -> main_menu() buttons and their callback data
//   config.py        -> ADMIN_CHAT_ID (used to seed the Owner admin)
//
// The demo seed (core/seed.js) is for the browser preview only and must NOT be loaded in production.
import { randomUUID } from 'node:crypto';

let SEQ = 0;
const seq = () => ++SEQ;
const doc = (id, kind, label, value) => ({ id, kind, label, draft: value, published: value, version: 1, history: [], seq: seq() });
const flag = (key, type, def, description, scope) => ({ id: key, key, type, default: def, value: def, description, scope, version: 1 });

export function seedRepo() {
  SEQ = 0;
  const adminChatId = /^\d{5,20}$/.test((process.env.ADMIN_CHAT_ID || '').trim()) ? process.env.ADMIN_CHAT_ID.trim() : 'owner';
  if (adminChatId === 'owner')
    console.warn('[seed] ADMIN_CHAT_ID not set — seeded a placeholder Owner admin (id "owner"). Set ADMIN_CHAT_ID to your Telegram id.');

  // Buttons mirror bot/menus.py main_menu(): (icon, label, callback data)
  const mainButtons = [
    ['⚡', 'Code Generator', 'menu:codegen'],
    ['🔑', 'Keys & GitHub', 'menu:keys'],
    ['📦', 'APK Workflow', 'menu:apk'],
    ['📊', 'Status', 'menu:status'],
    ['❓', 'Help', 'menu:help'],
  ].map(([icon, label, value], i) => ({ label: `${icon} ${label}`, type: 'callback', value, row: Math.floor(i / 2) + 1, style: 'default' }));

  // Emoji registry from bot/ui.py I_* constants. ids are "" because the repo has no numeric emoji IDs.
  const emoji = [
    ['wait', '⏳'], ['gear', '⚙️'], ['spark', '✨'], ['ok', '✅'], ['err', '❌'], ['warn', '⚠️'],
    ['fast', '⚡'], ['key', '🔑'], ['pkg', '📦'], ['stat', '📊'], ['help', '❓'], ['back', '◀'],
    ['home', '🏠'], ['new', '🆕'], ['list', '📋'], ['build', '🏗'], ['sign', '🔏'], ['send', '📤'],
    ['refresh', '🔄'], ['cache', '♻️'],
  ].map(([name, fallback]) => ({ name, id: '', fallback }));

  return {
    users: [],            // [UNVERIFIED] ForgeMend has no user table; the panel shows an empty audience
    content: [
      doc('text.welcome', 'text', 'Welcome', '<b>{name}</b>, welcome to <b>{brand}</b> — {tagline}.'),
      doc('text.help', 'text', 'Help',
        '/start or /menu - main menu\n/ai &lt;prompt&gt; - generate code\n/build - make an APK\n/settings - app options\n/myid - your Telegram id'),
      doc('text.status_denied', 'text', 'Status denied', 'This command is for the bot admin only.'),
      doc('text.keys_denied', 'text', 'Keys denied', 'This section is for the bot admin only.'),
      doc('text.maintenance', 'text', 'Maintenance message', 'We are doing a short maintenance. Please try again soon.'),
      doc('buttons.main', 'buttons', 'Main menu', mainButtons),
      doc('emoji.registry', 'emoji', 'Emoji registry', emoji),
      doc('quality.options', 'quality', 'Audio quality', []), // [UNVERIFIED] ForgeMend has no audio quality concept
    ],
    config: [
      flag('maintenance.enabled', 'boolean', false, 'Maintenance mode (blocks non-admin users)', 'both'),
      flag('brand.tagline', 'string', 'Build Android APKs with AI', 'Tagline shown in the welcome message', 'both'),
      flag('features.apk_build', 'boolean', true, 'Allow /build (APK builds)', 'both'),
      flag('features.codegen', 'boolean', true, 'Allow /ai code generation', 'both'),
      flag('limits.free.daily', 'number', 10, 'Daily downloads for free users', 'both'), // [UNVERIFIED] not enforced by the bot yet
    ],
    plans: [],            // ForgeMend is currently free; no plans
    payments: [], broadcasts: [], deliveries: [], releases: [],
    workers: [], jobs: [], errors: [], audit: [], sessions: [],
    admins: [{ id: adminChatId, name: 'Owner', role: 'Owner', version: 1 }],
    settings: [{ id: 'main', brand: 'ForgeMend', tagline: 'Build Android APKs with AI', support: '', privacyUpdated: '2026-12-01', language: 'en', version: 1 }],
    stats: [{ id: 'main', downloads14: new Array(14).fill(0), failed14: new Array(14).fill(0), starsPaid: 0, starsDonated: 0, seq: seq() }],
  };
}
