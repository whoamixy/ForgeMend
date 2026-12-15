// DEMO DATA ONLY, mirroring the reference screens. Never load this into production.
const DAY = 86400000;
const doc = (id, kind, label, value) => ({ id, kind, label, draft: value, published: value, version: 1, history: [] });
const flag = (key, type, def, description, scope) => ({ id: key, key, type, default: def, value: def, description, scope, version: 1 });
export function demoSeed(now = Date.now()) {
  const iso = (d) => new Date(now - d * DAY).toISOString();
  const user = (seq, id, name, plan, premiumUntil) => ({ id, seq, telegramId: id, name, plan, premiumUntil, restricted: false, customDailyLimit: null, languageCode: 'en', lastActive: iso(0), history: [{ at: iso(2), text: 'Joined the bot' }], version: 1 });
  const texts = {
    welcome: '<b>Hi {name}!</b> Welcome to <b>{brand}</b>.\n\nFind and download <b>open-licensed music</b>…',
    help: '<b>How it works</b>\nSend a song name or a link.', about: '<b>{brand}</b>\n{tagline}',
    privacy: '<b>Privacy</b>\nWe store only what the service needs.', terms: '<b>Terms</b>\nUse the service lawfully.',
    donate: 'Support <b>{brand}</b> with Stars.', premium_intro: '<b>Premium</b> gives you higher limits.',
  };
  return {
    users: [user(3, '100000404', '404', 'premium', '2027-01-14T00:00:00.000Z'), user(2, '100000002', 'User', 'free', null), user(1, '100000001', 'User', 'free', null)],
    content: [
      ...Object.entries(texts).map(([k, v]) => doc(`text.${k}`, 'text', k, v)),
      doc('buttons.main', 'buttons', 'Main menu', [
        { label: 'Search music', type: 'inline_query', value: '', row: 1, style: 'primary' },
        { label: 'Premium', type: 'callback', value: 'premium', row: 2, style: 'success' },
        { label: 'Help', type: 'callback', value: 'help', row: 2, style: 'default' }]),
      doc('emoji.registry', 'emoji', 'Emoji registry', [{ name: 'music', id: '', fallback: '🎵' }, { name: 'star', id: '', fallback: '⭐' }]),
      doc('quality.options', 'quality', 'Audio quality', [{ service: 'default', id: '128', label: 'MP3 128 kbps', enabled: true }, { service: 'default', id: '320', label: 'MP3 320 kbps', enabled: true }]),
    ],
    config: [
      flag('features.search', 'boolean', true, 'Search in the music app', 'app'),
      flag('features.downloads', 'boolean', true, 'Allow downloads', 'both'),
      flag('maintenance.enabled', 'boolean', false, 'Maintenance mode', 'both'),
      flag('maintenance.message', 'string', 'We are doing a short maintenance. Please try again soon.', 'Shown during maintenance', 'both'),
      flag('announcement.enabled', 'boolean', false, 'Show the announcement banner', 'app'),
      flag('announcement.text', 'string', '', 'Announcement banner text', 'app'),
      flag('home.sections', 'json', [{ id: 'trending', title: 'Trending', visible: true }, { id: 'new', title: 'New releases', visible: true }, { id: 'recent', title: 'Recently played', visible: true }], 'Home sections order and visibility', 'app'),
      flag('sources.enabled', 'json', { default: true }, 'Enabled sources and services', 'both'),
      flag('quality.default', 'string', '320', 'Default audio quality', 'both'),
      flag('limits.free.daily', 'number', 10, 'Daily downloads for free users', 'both'),
      flag('limits.premium.daily', 'number', 200, 'Daily downloads for premium users', 'both'),
      flag('app.min_version', 'string', '1.0.0', 'Older app versions must update', 'app'),
      flag('search.default_sort', 'string', 'relevance', 'Default search order', 'app'),
    ],
    plans: [{ id: 'p1', name: 'Monthly (sample)', stars: 100, days: 30, perks: 'Higher daily limit', active: true, version: 1 }],
    payments: [], broadcasts: [], deliveries: [],
    releases: [
      { id: 'r1', seq: 1, name: 'Release 1', author: 'Owner', at: iso(9), status: 'superseded', files: [] },
      { id: 'r2', seq: 2, name: 'Release 2', author: 'Owner', at: iso(1), status: 'superseded', files: [] },
      { id: 'r3', seq: 3, name: 'Release 3', author: 'Owner', at: iso(0), status: 'live', files: [] }],
    workers: Array.from({ length: 10 }, (_, i) => ({ id: `w${i + 1}`, name: `worker-${i + 1}`, alive: i === 0, lastSeen: iso(i === 0 ? 0 : 1) })),
    jobs: [1, 2, 3, 4].map((n) => ({ id: `j${n}`, seq: n, track: `Sample track ${n}`, status: n === 1 ? 'done' : 'failed', error: n === 1 ? null : 'Source timed out', at: iso(n / 4) })),
    errors: [{ id: 'e1', seq: 1, at: iso(0), source: 'worker-1', message: 'Source timed out' }],
    audit: [], sessions: [],
    admins: [{ id: 'owner', name: 'Owner', role: 'Owner', version: 1 }],
    settings: [{ id: 'main', brand: 'Melodia', tagline: 'Open-licensed music', support: '', privacyUpdated: '2026-12-01', language: 'en', version: 1 }],
    stats: [{ id: 'main', downloads14: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 1], failed14: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1], starsPaid: 0, starsDonated: 0 }],
  };
}
