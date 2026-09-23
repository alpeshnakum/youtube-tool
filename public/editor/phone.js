const PREFS_KEY = 'editor:phone';

// Where each app's UI covers a 1080×1920 video, as fractions of the screen. Approximations of the
// platforms' published safe-zone guidance, sized to match the overlay drawn below.
const APPS = {
  tiktok: { label: 'TikTok', safe: { top: 0.08, right: 0.14, bottom: 0.25, left: 0.06 } },
  reels: { label: 'Instagram Reels', safe: { top: 0.14, right: 0.14, bottom: 0.35, left: 0.06 } },
  shorts: { label: 'YouTube Shorts', safe: { top: 0.1, right: 0.15, bottom: 0.28, left: 0.05 } },
};

const fill = (d) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${d}" /></svg>`;
const line = (d) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}" /></svg>`;

const BUBBLE = 'M12 3.5c5 0 9 3.4 9 7.6s-4 7.6-9 7.6c-1 0-2-.1-2.9-.4L4.5 20.5l1.2-3.9C4 15.2 3 13.3 3 11.1 3 6.9 7 3.5 12 3.5z';
const THUMB = 'M7 10H4v10h3M7 10l3.5-7a2 2 0 0 1 2.6 2.3L12.4 9H19a2 2 0 0 1 2 2.4l-1.4 6.8A2.2 2.2 0 0 1 17.4 20H7z';
const SQUARE = 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z';

const ICON = {
  heart: fill('M12 21s-7.5-4.6-9.6-9.1C.9 8.4 3 4.5 6.8 4.5c2.1 0 3.6 1.1 5.2 3 1.6-1.9 3.1-3 5.2-3 3.8 0 5.9 3.9 4.4 7.4C19.5 16.4 12 21 12 21z'),
  comment: fill(BUBBLE),
  bookmark: fill('M6.5 3h11a1 1 0 0 1 1 1v17L12 16.5 5.5 21V4a1 1 0 0 1 1-1z'),
  share: fill('M13.5 4.5l8 7.5-8 7.5v-4.4c-5 0-8.4 1.5-11 5.1.9-5.3 4-9.6 11-10.6z'),
  send: line('M21 3L10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5z'),
  dots: fill('M5 10.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4zm7 0a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4zm7 0a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4z'),
  dotsV: fill('M12 3.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4zm0 7a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4zm0 7a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4z'),
  like: line(THUMB),
  dislike: `<span class="pu-flip">${line(THUMB)}</span>`,
  remix: line('M4 11a8 8 0 0 1 14-4.9L20 8M20 3.5V8h-4.5M20 13a8 8 0 0 1-14 4.9L4 16M4 20.5V16h4.5'),
  music: line('M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'),
  home: fill('M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z'),
  search: line('M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-5-5'),
  plus: line('M12 5v14M5 12h14'),
  plusSquare: line(`${SQUARE}M12 8v8M8 12h8`),
  plusCircle: line('M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8v8M8 12h8'),
  inbox: line(BUBBLE),
  person: line('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0'),
  people: line('M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14a6.5 6.5 0 0 1 3.5 6'),
  camera: line('M3 8a2 2 0 0 1 2-2h2.5L9 4h6l1.5 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z'),
  playSquare: line(`${SQUARE}M10 8.5v7l6-3.5z`),
  stack: line('M4 9h16v11H4zM6 6h12M8 3h8M10.5 12v5l4-2.5z'),
  chevron: line('M6 9l6 6 6-6'),
  safe: line('M4 4h16v16H4zM8 8h8v8H8z'),
};

const STATUS = `
  <div class="pu-status">
    <span class="pu-time">9:41</span>
    <span class="pu-island"></span>
    <span class="pu-sys">
      <svg viewBox="0 0 18 12" fill="currentColor" aria-hidden="true"><rect y="8" width="3" height="4" rx=".8" /><rect x="5" y="5.5" width="3" height="6.5" rx=".8" /><rect x="10" y="3" width="3" height="9" rx=".8" /><rect x="15" width="3" height="12" rx=".8" /></svg>
      <svg viewBox="0 0 16 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M1.5 4.5a9.5 9.5 0 0 1 13 0M4 7.3a6 6 0 0 1 8 0" /><circle cx="8" cy="10.2" r="1.1" fill="currentColor" stroke="none" /></svg>
      <svg viewBox="0 0 26 12" aria-hidden="true"><rect x=".75" y=".75" width="21.5" height="10.5" rx="3" fill="none" stroke="currentColor" stroke-opacity=".45" stroke-width="1.5" /><rect x="2.5" y="2.5" width="15" height="7" rx="1.6" fill="currentColor" /><path d="M24 4v4" stroke="currentColor" stroke-opacity=".45" stroke-width="1.6" stroke-linecap="round" /></svg>
    </span>
  </div>`;

const act = (icon, text = '') => `<span class="pu-act">${icon}${text ? `<b>${text}</b>` : ''}</span>`;
const placeholder = (width) => `<i class="pu-line" style="width:${width}%"></i>`;
const tab = (icon, text = '') => `<span class="pu-tab">${icon}${text ? `<small>${text}</small>` : ''}</span>`;

const LAYOUTS = {
  tiktok: `
    <div class="pu-top"><span class="pu-tabs"><span>Following</span><span class="is-on">For You</span></span><span class="pu-top__end">${ICON.search}</span></div>
    <div class="pu-side">
      <span class="pu-avatar"><i>${ICON.plus}</i></span>
      ${act(ICON.heart, '24.1K')}${act(ICON.comment, '318')}${act(ICON.bookmark, '1,204')}${act(ICON.share, '562')}
      <span class="pu-disc"></span>
    </div>
    <div class="pu-meta"><b class="pu-user">@username</b>${placeholder(82)}${placeholder(56)}<span class="pu-sound">${ICON.music}${placeholder(46)}</span></div>
    <nav class="pu-nav">${tab(ICON.home, 'Home')}${tab(ICON.people, 'Friends')}<span class="pu-tab"><span class="pu-create">${ICON.plus}</span></span>${tab(ICON.inbox, 'Inbox')}${tab(ICON.person, 'Profile')}</nav>`,
  reels: `
    <div class="pu-top"><span class="pu-title">Reels ${ICON.chevron}</span><span class="pu-top__end">${ICON.camera}</span></div>
    <div class="pu-side">
      ${act(ICON.heart, '24.1K')}${act(ICON.comment, '318')}${act(ICON.send, '562')}${act(ICON.dots)}
      <span class="pu-cover"></span>
    </div>
    <div class="pu-meta"><span class="pu-row"><span class="pu-avatar"></span><b class="pu-user">username</b><span class="pu-pill">Follow</span></span>${placeholder(80)}<span class="pu-sound">${ICON.music}${placeholder(40)}</span></div>
    <nav class="pu-nav">${tab(ICON.home)}${tab(ICON.search)}${tab(ICON.plusSquare)}${tab(ICON.playSquare)}<span class="pu-tab"><span class="pu-me"></span></span></nav>`,
  shorts: `
    <div class="pu-top"><span class="pu-top__end">${ICON.search}${ICON.dotsV}</span></div>
    <div class="pu-side">
      ${act(ICON.like, '12K')}${act(ICON.dislike, 'Dislike')}${act(ICON.comment, '318')}${act(ICON.share, 'Share')}${act(ICON.remix, 'Remix')}
      <span class="pu-cover"></span>
    </div>
    <div class="pu-meta"><span class="pu-row"><span class="pu-avatar"></span><b class="pu-user">@channel</b><span class="pu-pill">Subscribe</span></span>${placeholder(86)}${placeholder(58)}</div>
    <nav class="pu-nav">${tab(ICON.home, 'Home')}${tab(ICON.playSquare, 'Shorts')}${tab(ICON.plusCircle)}${tab(ICON.stack, 'Subscriptions')}${tab(ICON.person, 'You')}</nav>`,
};

const ART_PHONE = `<svg viewBox="0 0 56 44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><rect x="18" y="2.5" width="20" height="39" rx="4.5" /><path d="M25 5.5h6" /><circle cx="33.5" cy="20" r="1.3" fill="currentColor" stroke="none" /><circle cx="33.5" cy="25" r="1.3" fill="currentColor" stroke="none" /><circle cx="33.5" cy="30" r="1.3" fill="currentColor" stroke="none" /><path d="M21.5 31.5h7M21.5 35h4.5" /></svg>`;
const ART_BASIC = `<svg viewBox="0 0 56 44" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="18" y="2.5" width="20" height="39" rx="1.5" fill="currentColor" fill-opacity=".14" /><path d="M25.5 18.5v7l6-3.5z" fill="currentColor" stroke="none" /></svg>`;

function readPrefs() {
  try {
    return { dim: false, safe: false, ...JSON.parse(localStorage.getItem(PREFS_KEY)) };
  } catch {
    return { dim: false, safe: false };
  }
}

export function mountPhone({ store, preview, root }) {
  const frame = preview.phoneFrame;
  const box = frame.querySelector('.ed-box');
  const seg = root.querySelector('.ed-seg');
  const bar = root.querySelector('.ed-preview__bar');
  const tools = root.querySelector('.ed-preview__tools');
  let prefs = readPrefs();

  const ui = document.createElement('div');
  ui.className = 'phone-ui';
  ui.innerHTML = '<div class="phone-ui__screen"><div class="pu-safe"><i class="pu-safe__zone pu-safe__zone--top"></i><i class="pu-safe__zone pu-safe__zone--right"></i><i class="pu-safe__zone pu-safe__zone--bottom"></i><i class="pu-safe__zone pu-safe__zone--left"></i><span class="pu-safe__area"><em>Safe zone</em></span></div><div class="pu-app"></div></div>';
  frame.append(ui);
  const screen = ui.firstElementChild;
  const safe = ui.querySelector('.pu-safe');
  const app = ui.querySelector('.pu-app');

  const safeBtn = document.createElement('button');
  safeBtn.className = 'ed-toggle';
  safeBtn.type = 'button';
  safeBtn.title = 'Tint the areas the app UI covers';
  safeBtn.setAttribute('aria-label', 'Safe zone');
  safeBtn.innerHTML = `${ICON.safe}<span>Safe zone</span>`;
  tools.prepend(safeBtn);

  const pop = document.createElement('div');
  pop.className = 'ph-pop';
  pop.id = 'phone-popover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Preview mode');
  pop.hidden = true;
  pop.innerHTML = `
    <div class="ph-modes">
      <button class="ph-card" type="button" data-pick="phone">
        <span class="ph-card__art">${ART_PHONE}</span>
        <strong>Phone mode</strong>
        <small>Use app preview</small>
      </button>
      <button class="ph-card" type="button" data-pick="basic">
        <span class="ph-card__art">${ART_BASIC}</span>
        <strong>Basic mode</strong>
        <small>Use full video preview</small>
      </button>
    </div>
    <label class="field ph-app"><span>App</span><select>${Object.entries(APPS)
      .map(([id, { label }]) => `<option value="${id}">${label}</option>`)
      .join('')}</select></label>
    <div class="ph-switch">
      <span><strong>Apply opacity</strong><small>Dim the app overlay</small></span>
      <button class="ed-switch" type="button" role="switch" aria-checked="false" aria-label="Apply opacity"></button>
    </div>`;
  bar.append(pop);
  const cards = [...pop.querySelectorAll('[data-pick]')];
  const appSelect = pop.querySelector('select');
  const dimRow = pop.querySelector('.ph-switch');
  const dimBtn = dimRow.querySelector('.ed-switch');

  for (const button of seg.querySelectorAll('button')) {
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', pop.id);
  }

  function savePrefs(patch) {
    prefs = { ...prefs, ...patch };
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
    sync();
  }

  function renderApp() {
    const { phoneUi } = store.get();
    const id = APPS[phoneUi] ? phoneUi : 'tiktok';
    app.dataset.app = id;
    app.innerHTML = STATUS + LAYOUTS[id];
    const { top, right, bottom, left } = APPS[id].safe;
    safe.style.cssText = `--t:${top * 100}%;--r:${right * 100}%;--b:${bottom * 100}%;--l:${left * 100}%`;
  }

  // Basic mode: the guides sit on the 9:16 screen the output would be letterboxed into, clipped
  // to the picture, so a 16:9 output shows only the side column over it.
  function place() {
    const phone = frame.classList.contains('is-phone');
    ui.hidden = !preview.isOutputView() || (!phone && !prefs.safe);
    app.hidden = !phone;
    safe.hidden = !prefs.safe;
    if (phone || ui.hidden) {
      screen.removeAttribute('style');
      return;
    }
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const sw = Math.max(w, (h * 9) / 16);
    const sh = (sw * 16) / 9;
    screen.style.cssText = `left:${(w - sw) / 2}px;top:${(h - sh) / 2}px;width:${sw}px;height:${sh}px`;
  }

  function sync() {
    const { view, phoneUi } = store.get();
    for (const card of cards) card.setAttribute('aria-pressed', String(card.dataset.pick === view));
    appSelect.value = APPS[phoneUi] ? phoneUi : 'tiktok';
    dimBtn.setAttribute('aria-checked', String(prefs.dim));
    dimBtn.disabled = view !== 'phone';
    dimRow.classList.toggle('is-off', view !== 'phone');
    safeBtn.setAttribute('aria-pressed', String(prefs.safe));
    app.classList.toggle('is-dim', prefs.dim);
    place();
  }

  function setOpen(open) {
    pop.hidden = !open;
    seg.classList.toggle('is-open', open);
  }

  // preview.js switches the view on these buttons; here they also open the options.
  seg.addEventListener('click', (event) => {
    if (event.target.closest('button')) setOpen(pop.hidden);
  });
  for (const card of cards) {
    card.addEventListener('click', () => store.set({ view: card.dataset.pick }, { history: false }));
  }
  appSelect.addEventListener('change', () => store.set({ phoneUi: appSelect.value }, { history: false }));
  dimBtn.addEventListener('click', () => savePrefs({ dim: !prefs.dim }));
  safeBtn.addEventListener('click', () => savePrefs({ safe: !prefs.safe }));

  document.addEventListener('pointerdown', (event) => {
    if (!pop.hidden && !pop.contains(event.target) && !seg.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !pop.hidden) {
      setOpen(false);
      seg.querySelector('[aria-pressed="true"]')?.focus();
    }
  });

  store.subscribe((next, prev) => {
    if (next.phoneUi !== prev.phoneUi) renderApp();
    if (next.view !== prev.view || next.phoneUi !== prev.phoneUi) sync();
  });
  preview.onLayout(place);

  renderApp();
  sync();
}
