/**
 * SuperChat Manager 2.0 — OBS overlay.
 *
 * Shows animated alert cards for new paid events. Works with OBS via
 * Window Capture + a Chroma Key filter (see the note in Settings / README —
 * Browser Source cannot load chrome-extension:// URLs).
 *
 * The background is set to the chroma key color from Settings (default
 * #0000ff). The overlay listens for the service worker's "scm:new-events"
 * broadcasts, replays unread events from the live session on open, and can
 * run in demo mode (?demo=1) for quick testing.
 */

import {
  EVENT_TYPES, ACTIONABLE_TYPES, STORAGE, DEFAULT_SETTINGS,
  formatMoney,
} from './shared/constants.js';

// Auto demo mode when not running inside the extension (plain browser /
// preview) so the overlay is always presentable.
const IN_EXTENSION = typeof chrome !== 'undefined' && !!chrome?.runtime?.id;
const DEMO = new URLSearchParams(location.search).has('demo') || !IN_EXTENSION;

const settings = { ...DEFAULT_SETTINGS };

// Dedupe guard: a new paid event reaches the overlay twice — once via the
// scm:new-events broadcast AND again via the scm.latestEvent storage fallback
// (background.js writes scm.latestEvent on every accepted paid event). Without
// this guard every paid event paints two cards. Keyed by event id with a short
// TTL so a genuine later repeat (same id re-sent) still shows. The storage
// fallback keeps its real purpose: if the broadcast was missed (overlay briefly
// disconnected) the id won't be in this set yet, so it still paints.
const shownIds = new Set();

// Avatar fallback without inline handlers (blocked by MV3 CSP); the initial
// letter is untrusted chat data.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.dataset.initial !== undefined) {
    img.replaceWith(document.createTextNode(img.dataset.initial));
  }
}, true);

const stage = document.getElementById('stage');
const flash = document.getElementById('flash');
if (DEMO) document.getElementById('demoHint').hidden = false;

/* ------------------------------------------------------------------ *
 * Settings + chroma background
 * ------------------------------------------------------------------ */

async function loadSettings() {
  try {
    const raw = await chrome.storage.local.get(STORAGE.settings);
    Object.assign(settings, raw[STORAGE.settings] || {});
  } catch (_) { /* not running inside the extension (demo) */ }
  document.documentElement.style.setProperty('--chroma', settings.chromaColor || '#0000ff');
}

chrome?.runtime?.onMessage?.addListener?.((msg) => {
  if (msg && msg.type === 'scm:settings') {
    Object.assign(settings, msg.settings || {});
    document.documentElement.style.setProperty('--chroma', settings.chromaColor || '#0000ff');
  }
});

/* ------------------------------------------------------------------ *
 * Cards
 * ------------------------------------------------------------------ */

function showCard(ev) {
  if (!settings.overlayEnabled) return;
  if (ev && ev.id && shownIds.has(ev.id)) return; // already painted (broadcast + storage double-delivery)
  if (ev && ev.id) {
    shownIds.add(ev.id);
    setTimeout(() => shownIds.delete(ev.id), 30000);
  }
  const type = EVENT_TYPES[ev.type] || EVENT_TYPES.superchat;
  const duration = settings.overlayDuration ?? 8000;

  const card = document.createElement('div');
  card.className = 'card';
  card.style.setProperty('--type-color', (ev.color && ev.color !== 'rgba(0, 0, 0, 0)') ? ev.color : type.color);

  const amount = ev.amount
    ? `<span class="card-amount">${escapeHtml(formatMoney(ev.amount.value, ev.amount.currency))}</span>`
    : '';
  const initial = (ev.name || '?').charAt(0).toUpperCase();
  const avatar = ev.avatar
    ? `<img src="${escapeAttr(ev.avatar)}" data-initial="${escapeAttr(initial)}" alt="">`
    : escapeHtml(initial);
  const time = new Date(ev.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  card.innerHTML = `
    <div class="card-top">
      <div class="card-avatar">${avatar}</div>
      <span class="card-name">${escapeHtml(ev.name || 'Unknown')}</span>
      <span class="card-type">${type.label}</span>
      ${amount}
    </div>
    ${ev.message ? `<div class="card-msg">${escapeHtml(ev.message)}</div>` : ''}
    <div class="card-time">${escapeHtml(time)}</div>
  `;

  stage.appendChild(card);

  // Animate in on the next frame so the transition applies.
  requestAnimationFrame(() => requestAnimationFrame(() => card.classList.add('show')));

  // Flash.
  flash.classList.remove('go');
  void flash.offsetWidth; // restart animation
  flash.classList.add('go');

  // Animate out + remove.
  setTimeout(() => {
    card.classList.add('leaving');
    setTimeout(() => card.remove(), 450);
  }, duration);
}

function handleNewEvents(events) {
  if (!Array.isArray(events)) return;
  for (const ev of events) {
    if (!ACTIONABLE_TYPES.includes(ev.type)) continue;
    // showCard() handles both live and test (scm:test-card) events the same
    // way — no need to branch on ev.test here.
    showCard(ev);
  }
}

/* ------------------------------------------------------------------ *
 * Live wiring
 * ------------------------------------------------------------------ */

chrome?.runtime?.onMessage?.addListener?.((msg) => {
  if (msg && msg.type === 'scm:new-events') handleNewEvents(msg.events);
});

// Fallback channel: if a broadcast was missed (e.g. overlay opened after the
// event), pick up the latest monetized event from storage.
chrome?.storage?.onChanged?.addListener?.((changes, area) => {
  if (area === 'local' && changes['scm.latestEvent'] && changes['scm.latestEvent'].newValue) {
    handleNewEvents([changes['scm.latestEvent'].newValue]);
  }
});

/** On open, replay unread paid events from the live session (nice for OBS). */
async function replayUnread() {
  if (!settings.overlayReplayOnOpen || DEMO) return;
  try {
    const raw = await chrome.storage.local.get(STORAGE.sessions);
    const all = raw[STORAGE.sessions] || [];
    const live = all.find((s) => s.live) || all[0];
    if (!live) return;
    const unread = live.events.filter((e) => e.unread && ACTIONABLE_TYPES.includes(e.type)).slice(-6);
    // Show them a touch apart so they cascade.
    unread.forEach((ev, i) => setTimeout(() => showCard(ev), i * 900));
  } catch (_) { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 * Demo mode — fake events for testing the overlay in a normal browser.
 * ------------------------------------------------------------------ */

const DEMO_EVENTS = [
  { type: 'superchat', name: 'Nova', message: 'GG stream!', amount: { value: 20, currency: 'USD', symbol: '$', raw: '$20.00' }, color: '#00e5ff' },
  { type: 'supersticker', name: 'Kaito', message: 'Super Sticker', amount: { value: 4.99, currency: 'USD', symbol: '$', raw: '$4.99' }, color: '#ff00ff' },
  { type: 'superthanks', name: 'Mira', message: 'Thanks for the great content ❤️', amount: { value: 10, currency: 'USD', symbol: '$', raw: '$10.00' }, color: '#ffd60a' },
  { type: 'membership', name: 'Rune', message: 'joined the channel', amount: null, color: '#00ff9d' },
  { type: 'gift', name: 'Lyra', message: 'gifted 3 memberships', amount: { value: 15, currency: 'USD', symbol: '$', raw: '$15.00' }, color: '#ff5c00' },
];

function demoLoop() {
  const base = DEMO_EVENTS[Math.floor(Math.random() * DEMO_EVENTS.length)];
  showCard({
    ...base,
    id: 'demo-' + Date.now(),
    ts: Date.now(),
    chatMode: 'live',
  });
  setTimeout(demoLoop, 2500 + Math.random() * 2500);
}

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

async function boot() {
  await loadSettings();
  if (DEMO) { demoLoop(); return; }
  replayUnread();
}

boot();

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }
