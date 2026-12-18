/**
 * SuperChat Manager 2.0 — side panel UI (ES module, no framework).
 *
 * Renders the Feed / Super Chats / Memberships / Stats / Settings views from
 * state kept by the service worker. Listens for live "scm:new-events" pushes
 * and polls get-state every few seconds to keep the connection dot and unread
 * counts honest.
 */

import {
  EVENT_TYPES, ACTIONABLE_TYPES, SUPERCHAT_TAB_TYPES, MEMBERSHIP_TAB_TYPES,
  PAID_TYPES, STORAGE, DEFAULT_SETTINGS,
  formatMoney, sumByCurrency, primaryCurrency, sortSupporters, normalizeName,
} from './shared/constants.js';
import {
  generateRecapImage, generateRecapText,
  downloadDataUrl, downloadText,
} from './recap.js';

/* ------------------------------------------------------------------ *
 * Tiny plumbing
 * ------------------------------------------------------------------ */

const $ = (sel) => document.querySelector(sel);

// Avatar fallback: inline onerror handlers are blocked by MV3 CSP and the
// initial letter is untrusted chat data, so swap broken avatars for their
// initial via a delegated (capturing) error listener instead.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.dataset.initial !== undefined) {
    img.replaceWith(document.createTextNode(img.dataset.initial));
  }
}, true);

function send(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false }));
    } catch (_) {
      resolve({ ok: false, error: 'extension context invalid' });
    }
  });
}

const state = {
  sessions: [],        // summaries (no events)
  currentSessionId: null,
  connected: false,
  settings: { ...DEFAULT_SETTINGS },
  ui: {},
  donors: {},
  version: '',
};

let session = null;    // full selected session { ..., events: [] }
let ui = { tab: 'feed', feedMode: 'highlights', feedType: 'all', feedSearch: '', scSort: 'time', scRead: 'all', scSearch: '', memType: 'all', memSearch: '', statsScope: 'session' };

/* ------------------------------------------------------------------ *
 * State loading
 * ------------------------------------------------------------------ */

async function reloadSelectedSession() {
  const id = ui.selectedSessionId || state.currentSessionId;
  if (!id) { session = null; return; }
  try {
    const raw = await chrome.storage.local.get(STORAGE.sessions);
    const all = raw[STORAGE.sessions] || [];
    session = all.find((s) => s.id === id) || null;
  } catch (_) { session = null; }
}

async function refreshState() {
  const s = await send({ type: 'scm:get-state' });
  if (!s || s.ok === false) { setConn(false); return; }

  state.sessions = s.sessions || [];
  state.currentSessionId = s.currentSessionId || null;
  state.connected = !!s.connected;
  state.chatAttached = !!s.chatAttached;
  state.settings = Object.assign({}, DEFAULT_SETTINGS, s.settings || {});
  state.donors = s.donors || {};
  state.version = s.version || '';

  // Merge persisted UI prefs.
  if (s.ui && Object.keys(s.ui).length) ui = Object.assign(ui, s.ui);

  // Session picker default: selected session, else live session.
  if (ui.selectedSessionId && state.sessions.some((x) => x.id === ui.selectedSessionId)) {
    // keep
  } else {
    ui.selectedSessionId = state.currentSessionId || (state.sessions[0] && state.sessions[0].id) || null;
  }

  await reloadSelectedSession();
  renderAll();
}

function setConn(on) {
  const el = $('#connDot');
  const isDemo = !!(session && (session.videoId === 'demo-stream' || session.isDemo));
  el.classList.toggle('on', on || isDemo);
  el.classList.toggle('off', !on && !isDemo);
  let label;
  if (isDemo) label = 'demo mode';
  else if (!on) label = 'not connected';
  else if (!state.chatAttached) label = 'connected · no chat';
  else label = session?.live ? 'live' : 'connected';
  $('#connLabel').textContent = label;
}

/* ------------------------------------------------------------------ *
 * Render dispatcher
 * ------------------------------------------------------------------ */

function renderAll() {
  setConn(state.connected);
  renderConnBanner();
  renderPicker();
  renderFeed();
  renderSuperchats();
  renderMemberships();
  renderStats();
  renderSettings();
  renderFooter();
}

/* ------------------------------------------------------------------ *
 * Connection banner (diagnostics + one-click reconnect)
 * ------------------------------------------------------------------ */

function renderConnBanner() {
  const banner = $('#connBanner');
  const demoBanner = $('#demoBanner');
  if (!banner) return;

  const isDemo = !!(session && (session.videoId === 'demo-stream' || session.isDemo));
  if (demoBanner) demoBanner.hidden = !isDemo;

  if (isDemo) {
    banner.hidden = true;
    return;
  }

  const setBanner = (kind, title, msg, btnsHtml) => {
    banner.hidden = false;
    banner.classList.toggle('error', kind === 'error');
    banner.classList.toggle('warn', kind === 'warn');
    $('#connBannerTitle').textContent = title;
    $('#connBannerMsg').textContent = msg;
    $('#connBannerBtns').innerHTML = btnsHtml || '';
  };

  if (!state.connected) {
    setBanner(
      'error',
      'Not connected',
      'The tracker runs inside the YouTube tab, and content scripts only load when a page loads. If a YouTube tab was already open when the extension was loaded or updated, refresh it. If no YouTube tab is open, open one or test with demo data.',
      '<button class="btn btn-small btn-primary" id="btnSimulateBanner">⚡ Try Demo Simulation</button>' +
      '<button class="btn btn-small" id="btnRefreshYt">↻ Refresh YouTube tab</button>' +
      '<button class="btn btn-small btn-ghost" id="btnOpenYt">Open YouTube</button>'
    );
    const simBtn = $('#btnSimulateBanner');
    if (simBtn) simBtn.addEventListener('click', async () => {
      await send({ type: 'scm:simulate-events' });
      await refreshState();
    });
    const refreshBtn = $('#btnRefreshYt');
    if (refreshBtn) refreshBtn.addEventListener('click', async () => {
      // Try non-disruptive injection first, then fall back to a reload.
      const inj = await send({ type: 'scm:inject-tabs' });
      if (inj && inj.tabs) {
        $('#connBannerMsg').textContent = `Injected the tracker into ${inj.tabs} open YouTube tab${inj.tabs === 1 ? '' : 's'} — it should connect within seconds.`;
        setTimeout(refreshState, 1500);
        return;
      }
      const r = await send({ type: 'scm:refresh-tabs' });
      $('#connBannerMsg').textContent = r && r.tabs
        ? `Refreshing ${r.tabs} YouTube tab${r.tabs === 1 ? '' : 's'} — events will start flowing once it reloads.`
        : 'No open YouTube tab found to refresh — open one first.';
      setTimeout(refreshState, 1800);
    });
    const openBtn = $('#btnOpenYt');
    if (openBtn) openBtn.addEventListener('click', async () => {
      try {
        await chrome.tabs.create({ url: 'https://www.youtube.com/' });
        $('#connBannerMsg').textContent = 'Opened YouTube — open the side panel from the toolbar while watching your stream.';
      } catch (_) {
        $('#connBannerMsg').textContent = 'Could not open automatically — open https://www.youtube.com manually.';
      }
    });
    return;
  }

  if (!state.chatAttached) {
    setBanner(
      'warn',
      'Connected — no live chat found',
      'The tracker reaches YouTube, but no live chat was detected on the page. Make sure you are on a watch page with the chat panel open, or YouTube may have changed its chat layout (check the YouTube tab\'s DevTools console for a [SCM] log line).'
    );
    return;
  }

  banner.hidden = true;
}

/* ------------------------------------------------------------------ *
 * Session picker
 * ------------------------------------------------------------------ */

function renderPicker() {
  const picker = $('#sessionPicker');
  const current = ui.selectedSessionId;
  const opts = state.sessions.map((s) => {
    const rev = totalLabel(s.revenue);
    const date = new Date(s.startedAt).toLocaleDateString();
    const live = s.live ? ' ● LIVE' : '';
    const count = s.eventCount || 0;
    const flag = count === 0 ? ' ⚠' : '';
    return `<option value="${escapeAttr(s.id)}" ${s.id === current ? 'selected' : ''}>${escapeHtml(shortTitle(s.title, 26))} — ${date} · ${count} evt${rev ? ' · ' + rev : ''}${live}${flag}</option>`;
  });
  picker.innerHTML = opts.join('') || '<option value="">No sessions yet</option>';
}

/* ------------------------------------------------------------------ *
 * Feed
 * ------------------------------------------------------------------ */

const FEED_MODES = { highlights: 'highlights', all: 'all', chat: 'chat' };

function feedEvents() {
  if (!session) return [];
  let list = [...session.events].reverse(); // newest first
  const mode = ui.feedMode || 'highlights';

  if (mode === 'highlights') list = list.filter((e) => ACTIONABLE_TYPES.includes(e.type));
  if (mode === 'chat') list = list.filter((e) => e.type === 'chat');

  const typeFilter = ui.feedType;
  if (typeFilter && typeFilter !== 'all') list = list.filter((e) => e.type === typeFilter);

  const q = (ui.feedSearch || '').toLowerCase();
  if (q) list = list.filter((e) => (e.name + ' ' + e.message).toLowerCase().includes(q));

  return list.slice(0, 300);
}

function renderFeed() {
  const seg = $('#feedModeSeg');
  seg.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === ui.feedMode));

  const totalCount = session?.events?.length || 0;
  const hlCount = session ? session.events.filter((e) => ACTIONABLE_TYPES.includes(e.type)).length : 0;
  const chatCount = session ? session.events.filter((e) => e.type === 'chat').length : 0;

  const btnHl = seg.querySelector('[data-mode="highlights"]');
  const btnAll = seg.querySelector('[data-mode="all"]');
  const btnChat = seg.querySelector('[data-mode="chat"]');
  if (btnHl) btnHl.textContent = `Highlights (${hlCount})`;
  if (btnAll) btnAll.textContent = `All (${totalCount})`;
  if (btnChat) btnChat.textContent = `Chat (${chatCount})`;

  renderTypeChips();
  $('#feedSearch').value = ui.feedSearch || '';

  const unread = session ? session.events.filter((e) => e.unread).length : 0;
  $('#feedUnread').textContent = unread ? `${unread} unread` : '';

  const list = feedEvents();
  const container = $('#feedList');
  const emptyNoEvents = $('#feedEmpty');
  const emptyWaiting = $('#feedEmptyWaiting');
  const emptyFilter = $('#feedEmptyFilter');

  if (!list.length) {
    container.innerHTML = '';
    const hasAnyEvents = session && session.events && session.events.length > 0;
    if (!hasAnyEvents) {
      if (emptyNoEvents) emptyNoEvents.hidden = false;
      if (emptyWaiting) emptyWaiting.hidden = true;
      if (emptyFilter) emptyFilter.hidden = true;
    } else if (ui.feedMode === 'highlights') {
      if (emptyNoEvents) emptyNoEvents.hidden = true;
      if (emptyWaiting) {
        emptyWaiting.hidden = false;
        const descEl = $('#feedEmptyWaitingDesc');
        if (descEl) {
          descEl.innerHTML = `<b>${totalCount}</b> chat message${totalCount === 1 ? '' : 's'} received from this stream so far. Paid Super Chats, Stickers, and Memberships will automatically appear here as soon as viewers send them.`;
        }
        const btnView = $('#btnSwitchToChat');
        if (btnView) btnView.textContent = `💬 View Live Chat Feed (${chatCount})`;
      }
      if (emptyFilter) emptyFilter.hidden = true;
    } else {
      if (emptyNoEvents) emptyNoEvents.hidden = true;
      if (emptyWaiting) emptyWaiting.hidden = true;
      if (emptyFilter) {
        emptyFilter.hidden = false;
        const q = (ui.feedSearch || '').trim();
        const iconEl = $('#feedEmptyFilterIcon');
        const titleEl = $('#feedEmptyFilterTitle');
        const descEl = $('#feedEmptyFilterDesc');
        if (ui.feedMode === 'chat') {
          if (iconEl) iconEl.textContent = '💬';
          if (titleEl) titleEl.textContent = q ? 'No matching chat messages' : 'Waiting for chat';
          if (descEl) descEl.textContent = q ? `No chat messages found matching "${escapeHtml(q)}"` : 'Listening to live stream chat...';
        } else {
          if (iconEl) iconEl.textContent = '🔍';
          if (titleEl) titleEl.textContent = 'No events match filters';
          if (descEl) descEl.textContent = q ? `No events found matching "${escapeHtml(q)}"` : 'No events match the selected filters.';
        }
      }
    }
    return;
  }
  if (emptyNoEvents) emptyNoEvents.hidden = true;
  if (emptyWaiting) emptyWaiting.hidden = true;
  if (emptyFilter) emptyFilter.hidden = true;
  container.innerHTML = list.map(cardHtml).join('');
}

function renderTypeChips() {
  const wrap = $('#typeChips');
  const mode = ui.feedMode || 'highlights';
  const types = mode === 'chat'
    ? ['chat']
    : (mode === 'all' ? Object.keys(EVENT_TYPES) : ACTIONABLE_TYPES);
  const chips = ['<button class="chip ' + (ui.feedType === 'all' ? 'active' : '') + '" data-type="all">All</button>']
    .concat(types.map((t) =>
      `<button class="chip ${ui.feedType === t ? 'active' : ''}" data-type="${t}" style="border-left-color:${EVENT_TYPES[t].color}">${EVENT_TYPES[t].icon} ${EVENT_TYPES[t].label}</button>`
    ));
  wrap.innerHTML = chips.join('');
}

/* ------------------------------------------------------------------ *
 * Super Chats tab
 * ------------------------------------------------------------------ */

function scEvents() {
  if (!session) return [];
  let list = session.events.filter((e) => SUPERCHAT_TAB_TYPES.includes(e.type));

  const read = ui.scRead;
  if (read === 'unread') list = list.filter((e) => e.unread);
  if (read === 'read') list = list.filter((e) => !e.unread);

  const q = (ui.scSearch || '').toLowerCase();
  if (q) list = list.filter((e) => (e.name + ' ' + e.message).toLowerCase().includes(q));

  if (ui.scSort === 'amount') {
    list = [...list].sort((a, b) => (b.amount?.value || 0) - (a.amount?.value || 0));
  } else {
    list = [...list].reverse();
  }
  return list.slice(0, 300);
}

function renderSuperchats() {
  $('#scSortSeg').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.sort === ui.scSort));
  $('#scReadSeg').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.read === ui.scRead));
  $('#scSearch').value = ui.scSearch || '';

  // Running totals per currency.
  const scAmounts = session ? session.events.filter((e) => SUPERCHAT_TAB_TYPES.includes(e.type) && e.amount).map((e) => e.amount) : [];
  const totals = sumByCurrency(scAmounts);
  $('#scTotals').innerHTML = Object.entries(totals).length
    ? Object.entries(totals).map(([code, val]) =>
        `<div class="stat-pill"><div class="stat-value">${escapeHtml(formatMoney(val, code))}</div><div class="stat-label">${code}</div></div>`).join('')
    : '<div class="muted">No paid messages yet.</div>';

  const list = scEvents();
  const container = $('#scList');
  if (!list.length) { container.innerHTML = ''; $('#scEmpty').hidden = false; return; }
  $('#scEmpty').hidden = true;
  container.innerHTML = list.map(cardHtml).join('');
}

/* ------------------------------------------------------------------ *
 * Memberships tab
 * ------------------------------------------------------------------ */

function memEvents() {
  if (!session) return [];
  let list = session.events.filter((e) => MEMBERSHIP_TAB_TYPES.includes(e.type));
  if (ui.memType && ui.memType !== 'all') list = list.filter((e) => e.type === ui.memType);
  const q = (ui.memSearch || '').toLowerCase();
  if (q) list = list.filter((e) => (e.name + ' ' + e.message).toLowerCase().includes(q));
  return [...list].reverse().slice(0, 300);
}

function renderMemberships() {
  $('#memTypeSeg').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.memtype === ui.memType));
  $('#memSearch').value = ui.memSearch || '';

  const counts = {};
  for (const e of (session?.events || [])) {
    if (MEMBERSHIP_TAB_TYPES.includes(e.type)) counts[e.type] = (counts[e.type] || 0) + 1;
  }
  const chips = [
    ['membership', 'New members'],
    ['gift', 'Gifts'],
    ['giftredemption', 'Redemptions'],
  ].map(([t, label]) => `<div class="stat-pill"><div class="stat-value">${counts[t] || 0}</div><div class="stat-label">${label}</div></div>`).join('');
  $('#memTotals').innerHTML = chips;

  const list = memEvents();
  const container = $('#memList');
  if (!list.length) { container.innerHTML = ''; $('#memEmpty').hidden = false; return; }
  $('#memEmpty').hidden = true;
  container.innerHTML = list.map(cardHtml).join('');
}

/* ------------------------------------------------------------------ *
 * Event card template
 * ------------------------------------------------------------------ */

function cardHtml(e) {
  const type = EVENT_TYPES[e.type] || EVENT_TYPES.chat;
  const borderColor = e.color && e.color !== 'rgba(0, 0, 0, 0)' ? e.color : type.color;
  const amount = e.amount
    ? `<span class="card-amount" style="background:${type.color}">${escapeHtml(formatMoney(e.amount.value, e.amount.currency))}</span>`
    : '';
  const initial = (e.name || '?').charAt(0).toUpperCase();
  const avatar = e.avatar
    ? `<img loading="lazy" src="${escapeAttr(e.avatar)}" data-initial="${escapeAttr(initial)}" alt="">`
    : escapeHtml(initial);

  return `<div class="card ${e.unread ? 'unread' : ''}" data-id="${escapeAttr(e.id)}" style="border-left-color:${escapeAttr(borderColor)}">
    <div class="avatar">${avatar}</div>
    <div class="card-body">
      <div class="card-top">
        <span class="card-name">${escapeHtml(e.name || 'Unknown')}</span>
        <span class="card-type" style="background:${type.color}">${type.label}${e.chatMode === 'replay' ? ' · replay' : ''}</span>
        ${amount}
      </div>
      ${e.message ? `<div class="card-msg">${escapeHtml(e.message)}</div>` : ''}
      <div class="card-time">${fmtTime(e.ts)}${e.tsText ? ' · ' + escapeHtml(e.tsText) : ''}</div>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ *
 * Stats
 * ------------------------------------------------------------------ */

function statsData() {
  const scope = ui.statsScope || 'session';
  if (scope === 'alltime') {
    const entries = Object.values(state.donors);
    const totals = {};
    const counts = {};
    for (const d of entries) {
      for (const [code, val] of Object.entries(d.totals)) totals[code] = (totals[code] || 0) + val;
      for (const [t, n] of Object.entries(d.counts)) counts[t] = (counts[t] || 0) + n;
    }
    const supporters = sortSupporters(entries, totals).map((d) => ({
      name: d.name, avatar: d.avatar, totals: d.totals, counts: d.counts,
    }));
    return { title: 'All time', totals, counts, supporters, eventCount: Object.values(counts).reduce((a, b) => a + b, 0), startedAt: null };
  }

  const events = session?.events || [];
  const totals = sumByCurrency(events.filter((e) => e.amount && PAID_TYPES.includes(e.type)).map((e) => e.amount));
  const counts = {};
  for (const e of events) counts[e.type] = (counts[e.type] || 0) + 1;

  const byName = {};
  for (const e of events) {
    if (!PAID_TYPES.includes(e.type) || !e.amount || !e.name) continue;
    const key = normalizeName(e.name);
    if (!byName[key]) byName[key] = { name: e.name, avatar: e.avatar || '', totals: {}, counts: {} };
    const d = byName[key];
    d.totals[e.amount.currency || 'USD'] = (d.totals[e.amount.currency || 'USD'] || 0) + e.amount.value;
    d.counts[e.type] = (d.counts[e.type] || 0) + 1;
  }
  const supporters = sortSupporters(Object.values(byName), totals);
  return { title: session?.title || 'This stream', totals, counts, supporters, eventCount: events.length, startedAt: session?.startedAt };
}

function renderStats() {
  $('#statsScopeSeg').querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.scope === ui.statsScope));
  const data = statsData();

  // Revenue cards.
  const revenueEl = $('#statsRevenue');
  if (Object.keys(data.totals).length) {
    revenueEl.innerHTML = Object.entries(data.totals).map(([code, val]) =>
      `<div class="stat-pill"><div class="stat-value">${escapeHtml(formatMoney(val, code))}</div><div class="stat-label">Revenue · ${code}</div></div>`).join('');
  } else {
    revenueEl.innerHTML = '<div class="muted">No paid revenue tracked yet.</div>';
  }

  // Count chips.
  const chips = Object.entries(EVENT_TYPES)
    .filter(([t]) => (data.counts[t] || 0) > 0)
    .map(([t, meta]) => `<span class="count-chip" style="border-left:3px solid ${meta.color}"><b>${data.counts[t]}</b> ${meta.label}</span>`)
    .join('');
  $('#statsCounts').innerHTML = chips || '<span class="muted">No events yet.</span>';

  // Leaderboard.
  const top = data.supporters.slice(0, 10);
  $('#statsLeaderboard').innerHTML = top.length
    ? top.map((d, i) => {
        const total = totalLabel(d.totals);
        const count = Object.values(d.counts).reduce((a, b) => a + b, 0);
        const initial = d.name.charAt(0).toUpperCase();
        const avatar = d.avatar
          ? `<img loading="lazy" src="${escapeAttr(d.avatar)}" data-initial="${escapeAttr(initial)}" alt="">`
          : escapeHtml(initial);
        return `<div class="lb-row">
          <div class="lb-rank">${i + 1}</div>
          <div class="lb-avatar">${avatar}</div>
          <div class="lb-name">${escapeHtml(d.name)}<div class="lb-detail">${count} event${count === 1 ? '' : 's'}</div></div>
          <div class="lb-amount">${escapeHtml(total)}</div>
        </div>`;
      }).join('')
    : '<div class="muted">No supporters yet.</div>';
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

function renderSettings() {
  const s = state.settings;
  $('#setSoundEnabled').checked = !!s.soundEnabled;
  $('#setSoundVolume').value = Math.round((s.soundVolume || 0) * 100);
  $('#setVolumeVal').textContent = Math.round((s.soundVolume || 0) * 100) + '%';
  $('#setSoundMin').value = s.soundMinAmount || 0;
  $('#setNotifyEnabled').checked = !!s.notifyEnabled;
  $('#setNotifyMin').value = s.notifyMinAmount || 0;
  $('#setBadgeMode').value = s.badgeMode || 'count';
  $('#setChromaColor').value = s.chromaColor || '#0000ff';
  $('#setOverlayDuration').value = Math.round((s.overlayDuration || 8000) / 1000);
  $('#setOverlayDurVal').textContent = Math.round((s.overlayDuration || 8000) / 1000);

  renderTypeBoxes('#soundTypeBoxes', 'soundTypes', s.soundTypes);
  renderTypeBoxes('#notifyTypeBoxes', 'notifyTypes', s.notifyTypes);
}

function renderTypeBoxes(sel, field, values) {
  const wrap = $(sel);
  wrap.innerHTML = ACTIONABLE_TYPES.map((t) =>
    `<label><input type="checkbox" data-field="${field}" data-type="${t}" ${values && values[t] ? 'checked' : ''}> ${EVENT_TYPES[t].label}</label>`).join('');
  wrap.querySelectorAll('input').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const key = 'scm:set-settings';
      const patch = { [field]: { ...state.settings[field], [inp.dataset.type]: inp.checked } };
      await send({ type: key, settings: patch });
    });
  });
}

async function setSetting(patch) {
  await send({ type: 'scm:set-settings', settings: patch });
  state.settings = Object.assign(state.settings, patch);
}

/* ------------------------------------------------------------------ *
 * Recap
 * ------------------------------------------------------------------ */

async function buildRecapInputs() {
  const data = statsData();
  const scope = ui.statsScope || 'session';
  const title = scope === 'alltime' ? 'All-Time Supporters' : (data.title || 'Stream Recap');
  const dateLabel = data.startedAt ? new Date(data.startedAt).toLocaleString() : 'All tracked streams';
  const totals = Object.keys(data.totals).length ? data.totals : { USD: 0 };
  const primary = primaryCurrency(totals);
  return {
    title,
    dateLabel,
    totalLabel: formatMoney(totals[primary], primary),
    totals,
    counts: data.counts,
    supporters: data.supporters.slice(0, 5).map((d) => ({ ...d })),
    footer: 'SuperChat Manager 2.0',
  };
}

async function onRecapImage() {
  const status = $('#recapStatus');
  status.textContent = 'Rendering…';
  try {
    const inputs = await buildRecapInputs();
    const dataUrl = await generateRecapImage(inputs);
    $('#recapPreviewImg').src = dataUrl;
    $('#recapPreview').hidden = false;
    status.textContent = 'Done. Download the PNG or screenshot the preview for a community post.';
    window.__recapDataUrl = dataUrl;
  } catch (err) {
    status.textContent = 'Recap failed: ' + err.message;
  }
}

async function onRecapText() {
  const inputs = await buildRecapInputs();
  const text = generateRecapText(inputs);
  try {
    await navigator.clipboard.writeText(text);
    $('#recapStatus').textContent = 'Summary copied to clipboard.';
  } catch (_) {
    downloadText(text, 'stream-recap.txt');
    $('#recapStatus').textContent = 'Clipboard blocked — downloaded recap.txt instead.';
  }
}

/* ------------------------------------------------------------------ *
 * Exports
 * ------------------------------------------------------------------ */

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportSessionCsv() {
  if (!session) return alert('No session selected.');
  const rows = [['timestamp', 'type', 'name', 'message', 'amount', 'currency', 'value', 'unread', 'source']];
  for (const e of [...session.events].reverse()) {
    rows.push([
      new Date(e.ts).toISOString(),
      e.type,
      e.name || '',
      e.message || '',
      e.amount ? e.amount.raw : '',
      e.amount ? e.amount.currency : '',
      e.amount ? e.amount.value : '',
      e.unread ? 1 : 0,
      e.chatMode || 'live',
    ].map(csvEscape));
  }
  const csv = '\uFEFF' + rows.map((r) => r.join(',')).join('\n');
  downloadText(csv, `superchat-manager-${session.videoId || 'session'}.csv`);
}

function exportSessionJson() {
  if (!session) return alert('No session selected.');
  downloadText(JSON.stringify({ exportedAt: new Date().toISOString(), session }, null, 2), `superchat-manager-${session.videoId || 'session'}.json`);
}

async function exportAllJson() {
  try {
    const raw = await chrome.storage.local.get(null);
    downloadText(JSON.stringify(raw, null, 2), 'superchat-manager-all-data.json');
  } catch (_) { /* storage unavailable */ }
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

function totalLabel(totals) {
  if (!totals || !Object.keys(totals).length) return '';
  const primary = primaryCurrency(totals);
  return formatMoney(totals[primary], primary);
}

function fmtTime(ts) {
  const diff = Date.now() - ts;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const time = `${hh}:${mm}`;
  if (diff < 60_000) return `${Math.max(0, Math.floor(diff / 1000))}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return d.toLocaleDateString() + ' ' + time;
}

function shortTitle(title, n) {
  return (title || 'Untitled').length > n ? (title || 'Untitled').slice(0, n - 1) + '…' : (title || 'Untitled');
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function escapeAttr(s) {
  return escapeHtml(s);
}

/* ------------------------------------------------------------------ *
 * Events: clicks, inputs, broadcasts, poll
 * ------------------------------------------------------------------ */

function bindStatic() {
  // Tabs
  $('#tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    ui.tab = btn.dataset.tab;
    persistUi();
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    btn.classList.add('active');
    $('#view-' + ui.tab).classList.add('active');
  });

  // Session picker
  $('#sessionPicker').addEventListener('change', (e) => {
    ui.selectedSessionId = e.target.value || null;
    persistUi();
    reloadSelectedSession().then(renderAll);
  });

  $('#btnRefresh').addEventListener('click', refreshState);

  // Feed
  $('#feedModeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    ui.feedMode = btn.dataset.mode;
    ui.feedType = 'all';
    persistUi();
    renderAll();
  });
  $('#typeChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    ui.feedType = chip.dataset.type;
    persistUi();
    renderAll();
  });
  $('#feedSearch').addEventListener('input', (e) => { ui.feedSearch = e.target.value; persistUi(); renderFeed(); });

  // Mark read via card click
  const markRead = async (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    const id = card.dataset.id;
    const ev = session?.events.find((x) => x.id === id);
    if (ev && ev.unread) {
      await send({ type: 'scm:mark-read', ids: [id] });
      ev.unread = false;
      card.classList.remove('unread');
      renderFeed();
      renderSuperchats();
    }
  };
  $('#feedList').addEventListener('click', markRead);
  $('#scList').addEventListener('click', markRead);

  $('#btnMarkAllRead').addEventListener('click', async () => {
    await send({ type: 'scm:mark-all-read' });
    if (session) for (const e of session.events) e.unread = false;
    renderAll();
  });

  // Super Chats
  $('#scSortSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    ui.scSort = btn.dataset.sort;
    persistUi();
    renderSuperchats();
  });
  $('#scReadSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    ui.scRead = btn.dataset.read;
    persistUi();
    renderSuperchats();
  });
  $('#scSearch').addEventListener('input', (e) => { ui.scSearch = e.target.value; persistUi(); renderSuperchats(); });

  // Memberships
  $('#memTypeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    ui.memType = btn.dataset.memtype;
    persistUi();
    renderMemberships();
  });
  $('#memSearch').addEventListener('input', (e) => { ui.memSearch = e.target.value; persistUi(); renderMemberships(); });

  // Stats scope
  $('#statsScopeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    ui.statsScope = btn.dataset.scope;
    persistUi();
    renderStats();
  });

  // Recap
  $('#btnRecapImage').addEventListener('click', onRecapImage);
  $('#btnRecapText').addEventListener('click', onRecapText);
  $('#btnRecapDownload').addEventListener('click', () => {
    if (window.__recapDataUrl) downloadDataUrl(window.__recapDataUrl, 'stream-recap.png');
  });
  $('#btnRecapClose').addEventListener('click', () => { $('#recapPreview').hidden = true; });

  // Settings
  $('#setSoundEnabled').addEventListener('change', (e) => setSetting({ soundEnabled: e.target.checked }));
  $('#setSoundVolume').addEventListener('input', (e) => {
    const v = +e.target.value / 100;
    $('#setVolumeVal').textContent = e.target.value + '%';
    setSetting({ soundVolume: v });
  });
  $('#setSoundMin').addEventListener('change', (e) => setSetting({ soundMinAmount: Math.max(0, +e.target.value || 0) }));
  $('#setNotifyEnabled').addEventListener('change', (e) => setSetting({ notifyEnabled: e.target.checked }));
  $('#setNotifyMin').addEventListener('change', (e) => setSetting({ notifyMinAmount: Math.max(0, +e.target.value || 0) }));
  $('#setBadgeMode').addEventListener('change', (e) => setSetting({ badgeMode: e.target.value }));
  $('#setChromaColor').addEventListener('input', (e) => setSetting({ chromaColor: e.target.value }));
  $('#setOverlayDuration').addEventListener('input', (e) => {
    $('#setOverlayDurVal').textContent = e.target.value;
    setSetting({ overlayDuration: +e.target.value * 1000 });
  });

  // Simulation & Empty State actions
  const onSimulate = async () => {
    await send({ type: 'scm:simulate-events' });
    await refreshState();
  };
  const onSimulateOne = async (eventType) => {
    await send({ type: 'scm:simulate-one', eventType });
    await refreshState();
  };
  const onClearDemo = async () => {
    await send({ type: 'scm:clear-demo' });
    await refreshState();
  };
  const onOpenOverlay = () => {
    window.open('obs-source.html', 'scm-overlay', 'width=480,height=860,popup=yes');
  };

  $('#btnSimulateEmpty')?.addEventListener('click', onSimulate);
  $('#btnSimulateScEmpty')?.addEventListener('click', () => onSimulateOne('superchat'));
  $('#btnSimulateMemEmpty')?.addEventListener('click', () => onSimulateOne('membership'));
  $('#btnOpenOverlayEmpty')?.addEventListener('click', onOpenOverlay);
  $('#btnAddDemoEvent')?.addEventListener('click', () => onSimulateOne());
  $('#btnClearDemoData')?.addEventListener('click', onClearDemo);
  $('#btnSwitchToChat')?.addEventListener('click', () => {
    ui.feedMode = 'chat';
    ui.feedType = 'all';
    persistUi();
    renderAll();
  });
  $('#btnSimulateWaiting')?.addEventListener('click', () => onSimulateOne('superchat'));

  $('#btnOpenOverlay').addEventListener('click', onOpenOverlay);
  $('#btnTestCard').addEventListener('click', async () => {
    await send({ type: 'scm:test-card' });
    await refreshState();
  });

  $('#btnExportCsv').addEventListener('click', exportSessionCsv);
  $('#btnExportJson').addEventListener('click', exportSessionJson);
  $('#btnExportAll').addEventListener('click', exportAllJson);

  $('#btnClearSession').addEventListener('click', async () => {
    if (!session) return alert('No session to clear.');
    if (!confirm(`Clear the session "${session.title}"?`)) return;
    await send({ type: 'scm:clear-session', sessionId: session.id });
    await refreshState();
  });

  $('#btnClearAll').addEventListener('click', async () => {
    if (!confirm('Delete ALL sessions, donors and history? This cannot be undone.')) return;
    await send({ type: 'scm:clear-all' });
    await refreshState();
  });
}

function persistUi() {
  try {
    chrome.storage.local.set({ [STORAGE.ui]: ui });
  } catch (_) { /* ignore */ }
}

function renderFooter() {
  const total = state.sessions.reduce((n, s) => n + s.eventCount, 0);
  const donors = state.donorCount ?? Object.keys(state.donors).length;
  $('#footerStatus').textContent =
    `${state.sessions.length} session${state.sessions.length === 1 ? '' : 's'} · ${total} events · ${donors} supporters · v${state.version || '2.0'}`;
}

/* ------------------------------------------------------------------ *
 * Live updates
 * ------------------------------------------------------------------ */

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'scm:new-events') {
      refreshState().catch(console.error);
    }
    if (msg && msg.type === 'scm:settings') {
      state.settings = Object.assign(state.settings, msg.settings || {});
      renderSettings();
    }
  });
}

let lastKey = '';
let pollCount = 0;
async function poll() {
  const s = await send({ type: 'scm:get-state' });
  if (!s || s.ok === false) return;
  const key = [
    s.currentSessionId,
    s.connected,
    s.chatAttached,
    s.sessions.map((x) => x.id + ':' + x.eventCount + ':' + x.unread).join(','),
    s.donorCount,
    s.settings?.badgeMode,
  ].join('|');
  if (key !== lastKey) {
    lastKey = key;
    await refreshState();
  } else {
    setConn(s.connected);
  }
  // When nothing is reporting, nudge any open YouTube tab to heartbeat, and
  // every so often force-inject the content script (tabs open before the
  // extension loaded won't have it — MV3 only injects on new navigations).
  if (!s.connected) {
    pollCount++;
    if (pollCount % 3 === 0) {
      await send({ type: 'scm:ping-tabs' });
      setTimeout(refreshState, 700);
    }
    if (pollCount % 9 === 0) {
      await send({ type: 'scm:inject-tabs' });
      setTimeout(refreshState, 1200);
    }
  }
}

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

bindStatic();
refreshState().catch(console.error);
setInterval(poll, 4000);
