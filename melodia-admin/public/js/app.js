import { h, icon, btn, field, ask, toast } from './ui.js';
import { api, loadCsrf, login } from './api.js';
import { home, users } from './views/main.js';
import { content, broadcast } from './views/content.js';
import { updates, more, plans, payments, workers, logs, MODULES } from './views/ops.js';
import { config, admins, settings } from './views/control.js';

const routes = { home, users, content, updates, more, broadcast, plans, payments, workers, logs, config, admins, settings };
const TABS = [['home', 'Home'], ['users', 'Users'], ['content', 'Content'], ['updates', 'Updates'], ['more', 'More']];
const TAB_OF = { home: 'home', users: 'users', content: 'content', broadcast: 'content', updates: 'updates' };

export async function start() {
  const root = document.getElementById('root');
  const splash = h('button', { class: 'splash', 'aria-label': 'Skip intro', onclick: () => splash.remove() }, h('div', {}, 'Melodia', h('span', {}, '.')));
  document.body.append(splash); setTimeout(() => splash.remove(), 1150);
  let me;
  try { await loadCsrf().catch((e) => { if (e.status !== 404) throw e; }); me = await api('GET', 'me'); }
  catch (e) {
    splash.remove();
    if (e.status !== 401) return root.replaceChildren(h('main', {}, h('div', { class: 'card empty' }, e.message, btn('Retry', () => location.reload()))));
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    return root.replaceChildren(h('main', { style: 'max-width:420px;padding-top:18vh' }, h('form', { class: 'card', onsubmit: async (ev) => {
      ev.preventDefault();
      try { await login(pass.value); start(); } catch (err) { toast(err.message, true); }
    } }, h('h1', {}, 'Sign in'), field('Password', pass), h('button', { class: 'btn primary' }, 'Sign in'))));
  }

  const link = (path, label, ic) => h('a', { href: `#/${path}`, 'data-path': path, title: label }, icon(ic), h('span', {}, label));
  const side = h('nav', { class: 'side', 'aria-label': 'Modules' }, h('div', { class: 'brand' }, 'Melodia', h('span', { class: 'lime' }, '.')),
    [['Overview', [['home', 'Home', 'home'], ['users', 'Users', 'users'], ['updates', 'Updates', 'updates']]], ...MODULES].map(([group, items]) => [h('div', { class: 'label' }, group), items.map((i) => link(...i))]));
  const q = h('input', { type: 'search', placeholder: 'Search users…', 'aria-label': 'Search users' });
  const top = h('header', { class: 'top' }, h('form', { onsubmit: (e) => { e.preventDefault(); location.hash = `#/users?q=${encodeURIComponent(q.value)}`; } }, q),
    h('a', { class: 'btn icon account', href: '#/logs', 'aria-label': 'Alerts' }, icon('bell')), h('a', { class: 'btn', href: '#/admins' }, `${me.name} · ${me.role}`));
  const view = h('main', { id: 'view' });
  const tabs = h('nav', { class: 'tabs', 'aria-label': 'Main' }, TABS.map(([p, label]) => h('a', { href: `#/${p}`, 'data-tab': p }, icon(p), label)));
  const offline = h('div', { class: 'banner', role: 'alert', hidden: navigator.onLine }, 'You are offline. Changes cannot be saved.');
  addEventListener('online', () => { offline.hidden = true; }); addEventListener('offline', () => { offline.hidden = false; });
  root.replaceChildren(offline, me.demo ? h('div', { class: 'banner' }, 'DEMO · sample data, not your real users') : '', h('div', { class: 'shell' }, side, h('div', {}, top, view)), tabs);

  let abort, cleanups = [], guard = null, current = '';
  const tg = window.Telegram?.WebApp;
  tg?.BackButton.onClick(() => history.back());

  async function render() {
    const hash = location.hash || '#/home';
    if (guard?.() && hash !== current) {
      history.replaceState(null, '', current);
      if (await ask('Leave without saving?', { confirm: 'Leave', danger: true })) { guard = null; location.hash = hash; }
      return;
    }
    const scrollReset = hash.split(/[/?]/)[1] !== current.split(/[/?]/)[1];
    current = hash; guard = null;
    abort?.abort(); abort = new AbortController(); cleanups.forEach((f) => f()); cleanups = [];
    const [pathname, search] = hash.slice(2).split('?');
    const [name, ...params] = pathname.split('/');
    const page = routes[name] ? name : 'home';
    for (const a of side.querySelectorAll('a')) a.toggleAttribute('aria-current', a.dataset.path === pathname || a.dataset.path === page);
    for (const a of tabs.children) a.toggleAttribute('aria-current', a.dataset.tab === (TAB_OF[page] || 'more'));
    const isRoot = TABS.some(([p]) => p === page);
    tg?.BackButton[isRoot ? 'hide' : 'show']();
    const mine = abort;
    const box = h('div', { class: 'view' }, [1, 2, 3].map(() => h('div', { class: 'skeleton' })));
    view.replaceChildren(box);
    if (scrollReset) scrollTo(0, 0);
    const ctx = {
      me, params, query: new URLSearchParams(search), signal: mine.signal,
      can: (p) => me.permissions.includes(p),
      get: (path) => api('GET', path, undefined, { signal: mine.signal }),
      reload: render,
      onCleanup: (f) => cleanups.push(f),
      guard: (f) => { guard = f; },
      head: (title, sub, action) => h('header', { class: 'head' }, !isRoot && h('a', { class: 'btn icon', href: '#/more', 'aria-label': 'Back' }, icon('back')), h('div', {}, h('h1', {}, title), h('div', { class: 'muted' }, sub)), action),
    };
    try {
      const nodes = await routes[page](ctx);
      if (!mine.signal.aborted) box.replaceChildren(...[nodes].flat(9).filter(Boolean));
    } catch (e) {
      if (!mine.signal.aborted) box.replaceChildren(h('div', { class: 'card empty', role: 'alert' }, e.message, btn('Try again', render, 'primary')));
    }
  }
  addEventListener('hashchange', render);
  addEventListener('beforeunload', (e) => { if (guard?.()) e.preventDefault(); });
  render();
}
