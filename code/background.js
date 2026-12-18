/**
 * SuperChat Manager 2.0 — background service worker (MV3, ES module).
 *
 * Owns all extension state in chrome.storage.local:
 *   - session lifecycle (create / resume / end / prune to last 25)
 *   - event ingestion: dedupe, append, budgets, per-type counts & revenue
 *   - the all-time donor ledger (independent of per-session data)
 *   - unread tracking -> toolbar badge (count or $ mode)
 *   - desktop notifications + sound chime (via the offscreen document)
 *   - broadcasting live updates to the side panel and OBS overlay
 */

import {
  EVENT_TYPES, ACTIONABLE_TYPES, PAID_TYPES,
  STORAGE, LIMITS, DEFAULT_SETTINGS,
  formatMoney, primaryCurrency, normalizeName,
} from './shared/constants.js';

/* ------------------------------------------------------------------ *
 * Cached storage helpers (the SW is the only writer of these keys)
 * ------------------------------------------------------------------ */

const cache = {
  sessions: null,   // array, newest first
  current: null,    // { sessionId, videoId, chatMode, tabId, lastHeartbeat, title }
  donors: null,     // { [nameKey]: donor }
  settings: null,
  meta: null,
};

const store = {
  async get(key) {
    if (cache[key] !== null && cache[key] !== undefined) return cache[key];
    const raw = await chrome.storage.local.get(STORAGE[key]);
    cache[key] = raw[STORAGE[key]] ?? null;
    return cache[key];
  },
  async set(key, value) {
    cache[key] = value;
    await chrome.storage.local.set({ [STORAGE[key]]: value });
  },
  async patch(key, value) {
    const merged = Object.assign({}, (await store.get(key)) || {}, value);
    await store.set(key, merged);
    return merged;
  },
};

/* ------------------------------------------------------------------ *
 * Serialized task queue
 *
 * Chrome's storage read-modify-write is not atomic across concurrent
 * message handlers: two batches from the same (or different) chats can
 * both read the "before" session, each append to their own copy, and the
 * last save silently overwrites the other — dropping events. runQueued
 * serializes tasks per key (per video for sessions, one shared key for
 * the donor ledger). A failed task still lets the queue advance so one
 * bad batch can't wedge everything behind it.
 * ------------------------------------------------------------------ */

const queues = {};

function runQueued(key, task) {
  const prev = queues[key] || Promise.resolve();
  const run = prev.then(
    () => task(),
    () => task()
  );
  queues[key] = run.catch(() => { /* keep the chain alive */ });
  return run;
}

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

function getVersion() {
  try { return chrome.runtime.getManifest().version; } catch (_) { return ''; }
}

chrome.runtime.onInstalled.addListener((details) => {
  boot().catch(console.error);
});

chrome.runtime.onStartup.addListener(() => {
  boot().catch(console.error);
});

async function boot() {
  if (!(await store.get('settings'))) await store.set('settings', { ...DEFAULT_SETTINGS });
  if (!(await store.get('meta'))) {
    await store.set('meta', { installedAt: Date.now(), version: getVersion() });
  }
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (_) { /* older Chrome — user can open the panel from the context menu */ }
  try {
    await chrome.alarms.create('scm.cleanup', { periodInMinutes: 1 });
  } catch (_) { /* alarms unavailable — cleanup() still runs below immediately */ }
  await injectIntoOpenTabs();
  await cleanup();
  await refreshBadge();
}

/** Inject content.js into YouTube tabs that were open before load/reload —
 *  content scripts only auto-inject on NEW navigations (MV3 limitation). */
async function injectIntoOpenTabs() {
  if (!chrome.scripting) return 0;
  try {
    const tabs = await chrome.tabs.query({
      url: ['https://www.youtube.com/watch*', 'https://www.youtube.com/live_chat*', 'https://m.youtube.com/watch*', 'https://m.youtube.com/live_chat*'],
    });
    let injected = 0;
    for (const t of tabs) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] });
        injected++;
      } catch (_) { /* tab not injectable (chrome://, closing, etc.) */ }
    }
    if (injected) console.log('[SCM] injected content script into', injected, 'open YouTube tab(s)');
    return injected;
  } catch (_) {
    return 0;
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'scm.cleanup') {
    cleanup().then(refreshBadge).catch(console.error);
  }
});

/* ------------------------------------------------------------------ *
 * Session lifecycle
 * ------------------------------------------------------------------ */

async function sessions() { return (await store.get('sessions')) || []; }
async function current() { return (await store.get('current')) || null; }

/**
 * Find or create the session for a video. Reuses the live session when the
 * same video+mode is being watched (page refresh, brief tab switch), starts
 * a new one when the user moves to a different video.
 */
async function ensureSession(video, chatMode, senderTabId) {
  const now = Date.now();
  const all = await sessions();
  const id = video.id || 'unknown';
  const mode = chatMode || 'live';

  let match = all.find((s) =>
    s.videoId === id &&
    s.chatMode === mode &&
    (s.live || now - (s.lastHeartbeatAt || s.startedAt) < 60 * 60 * 1000)
  );

  let session;
  if (match) {
    session = match;
    session.live = true;
    session.lastHeartbeatAt = now;
    if (video.title) session.title = video.title;
    if (video.url) session.url = video.url;
  } else {
    session = {
      id: `${id}_${now}`,
      videoId: id,
      title: video.title || 'YouTube Stream',
      url: video.url || '',
      chatMode: mode,
      live: true,
      startedAt: now,
      endedAt: null,
      lastHeartbeatAt: now,
      counts: {},
      revenue: {},
      events: [],
    };
    all.unshift(session);
    // New session arrived -> any other live session for a different video is over.
    for (const s of all) {
      if (s !== session && s.live && s.videoId !== id) {
        s.live = false;
        s.endedAt = s.endedAt || now;
      }
    }
  }

  await store.set('sessions', all);

  // Merge into the existing `current` object instead of replacing it —
  // replacing wipes chatAttachedAt/hasChat/lastEventAt, which made the
  // panel's "chat attached" health signal flicker false even while events
  // were actively flowing (the every-batch wipe).
  const existing = (await store.get('current')) || {};
  await store.set('current', {
    ...existing,
    sessionId: session.id,
    videoId: id,
    chatMode: mode,
    tabId: senderTabId ?? null,
    lastHeartbeat: now,
    title: session.title,
    isDemo: id === 'demo-stream',
  });
  return session;
}

/** Mark sessions ended when their tab went quiet, prune old sessions & events. */
async function cleanup() {
  const now = Date.now();
  const all = await sessions();
  let changed = false;

  for (const s of all) {
    if (s.live && now - (s.lastHeartbeatAt || s.startedAt) > LIMITS.sessionStaleMs) {
      s.live = false;
      s.endedAt = s.endedAt || now;
      changed = true;
    }
  }

  // Prune junk sessions: non-live sessions with zero captured events that
  // are either old (>24h) or were never tied to a real videoId. These are
  // the leftover "Sickick / Phil Collins" style entries from tabs that were
  // open before the chat-gate existed — they waste picker slots and storage.
  {
    const JUNK_AGE_MS = 24 * 60 * 60 * 1000;
    const kept = all.filter((s) => {
      if (s.live || (s.events && s.events.length > 0)) return true;
      const age = now - (s.endedAt || s.startedAt || now);
      if (s.videoId === 'unknown' || !s.videoId) return false;
      return age <= JUNK_AGE_MS;
    });
    if (kept.length !== all.length) {
      all.length = 0;
      all.push(...kept);
      changed = true;
    }
  }

  // Budget: plain chat cap + paid cap per session + hard global cap.
  for (const s of all) {
    changed = trimSession(s) || changed;
  }
  let total = all.reduce((n, s) => n + s.events.length, 0);
  while (total > LIMITS.totalEvents && all.length) {
    const oldest = all[all.length - 1];
    const before = oldest.events.length;
    oldest.events.splice(0, Math.min(before, total - LIMITS.totalEvents));
    total = all.reduce((n, s) => n + s.events.length, 0);
    changed = true;
    if (oldest.events.length === 0) all.pop();
  }

  // Keep only the last N sessions.
  while (all.length > LIMITS.sessions) {
    all.pop();
    changed = true;
  }

  if (changed) await store.set('sessions', all);
  return changed;
}

/** Enforce the per-session plain-chat and paid-event budgets. */
function trimSession(session) {
  const events = session.events;
  let changed = false;

  // Plain chat: keep the newest LIMITS.chatPerSession.
  let chatCount = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === 'chat') {
      chatCount++;
      if (chatCount > LIMITS.chatPerSession) { events.splice(i, 1); changed = true; }
    }
  }
  // Paid/actionable: keep the newest LIMITS.paidPerSession.
  let paidCount = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type !== 'chat') {
      paidCount++;
      if (paidCount > LIMITS.paidPerSession) { events.splice(i, 1); changed = true; }
    }
  }
  return changed;
}

/* ------------------------------------------------------------------ *
 * Dedupe (ring buffer in chrome.storage.session — cleared on restart)
 * ------------------------------------------------------------------ */

async function isDuplicate(key) {
  try {
    const data = await chrome.storage.session.get(STORAGE.seenKeys);
    let keys = data[STORAGE.seenKeys] || [];
    const now = Date.now();
    keys = keys.filter((k) => now - k.at < LIMITS.seenKeyTtlMs);
    const seen = keys.some((k) => k.key === key);
    keys.push({ key, at: now });
    if (keys.length > LIMITS.seenKeysMax) keys = keys.slice(-LIMITS.seenKeysMax);
    await chrome.storage.session.set({ [STORAGE.seenKeys]: keys });
    return seen;
  } catch (_) {
    // Dedupe unavailable (storage.session blocked?) — accept rather than lose events.
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * Ingestion
 * ------------------------------------------------------------------ */

async function ingest(events, sender) {
  if (!Array.isArray(events) || !events.length) return null;
  const video = (events[0] && events[0]._video) || {};
  const key = video.id || 'unknown';

  // Serialize per video: read-modify-write on the session is not atomic
  // across concurrent batches (two frames / rapid flushes would drop events).
  return runQueued('session:' + key, async () => {
    const now = Date.now();
    const chatMode = events[0]?.chatMode || video.chatMode || 'live';
    const tabId = sender?.tab?.id ?? null;

    const session = await ensureSession(
      { id: video.id, title: video.title, url: video.url },
      chatMode,
      tabId
    );

    const accepted = [];
    const donorDeltas = []; // applied under the shared donors queue key
    for (const raw of events) {
      const ev = { ...raw };
      delete ev._video;
      if (ev.type === 'chat' && !ev.message) continue;
      if (!ev.id) continue;
      if (ev.dedupeKey && (await isDuplicate(ev.dedupeKey))) continue;
      ev.unread = ACTIONABLE_TYPES.includes(ev.type); // chat is never "unread"
      session.events.push(ev);
      accepted.push(ev);

      // Per-type counts + revenue.
      session.counts[ev.type] = (session.counts[ev.type] || 0) + 1;
      if (ev.amount && PAID_TYPES.includes(ev.type)) {
        const code = ev.amount.currency || 'USD';
        session.revenue[code] = (session.revenue[code] || 0) + ev.amount.value;
      }

      if (EVENT_TYPES[ev.type] && EVENT_TYPES[ev.type].kind !== 'chat') {
        donorDeltas.push(ev);
      }
    }

    if (!accepted.length) {
      await store.set('sessions', await sessions()); // counts may have changed
      return null;
    }

    session.lastHeartbeatAt = now;
    session.live = true;
    session.lastEventAt = now;
    trimSession(session);
    await store.set('sessions', await sessions());

    // Events flowing proves the chat is attached and the page is alive —
    // stamp both so the panel's health signals can't go stale even if a
    // heartbeat is missed (this is what kept the "no live chat found" banner
    // lying while the feed was filling up).
    await store.patch('current', { lastEventAt: now, chatAttachedAt: now, lastHeartbeat: now });

    // Donor ledger is shared across all chats — one queue key for it.
    await runQueued('__donors__', async () => {
      for (const ev of donorDeltas) await updateDonor(ev);
    });

    await refreshBadge();

    // Alerts (notifications + chime) — skip for replay: replaying a full VOD
    // would otherwise fire hundreds of alerts.
    if (chatMode !== 'replay') {
      for (const ev of accepted) {
        await maybeNotify(ev);
        await maybeChime(ev);
      }
    }

    // OBS overlay fallback channel: the last monetized event, via storage.
    const overlayEvent = [...accepted].reverse().find((e) => ACTIONABLE_TYPES.includes(e.type));
    if (overlayEvent) {
      try { await store.set('latestEvent', overlayEvent); } catch (_) {}
    }

    // Push to the side panel and OBS overlay.
    try {
      await chrome.runtime.sendMessage({
        type: 'scm:new-events',
        sessionId: session.id,
        events: accepted.map((e) => ({ ...e, _video: undefined })),
      });
    } catch (_) { /* no receivers */ }

    return { sessionId: session.id, accepted: accepted.length };
  });
}

/* ------------------------------------------------------------------ *
 * Donor ledger (all-time, keyed by display name)
 * ------------------------------------------------------------------ */

async function updateDonor(ev) {
  if (!ev.name) return;
  const donors = (await store.get('donors')) || {};
  // Donor merge key: normalize case/whitespace/punctuation so variants merge.
  const key = normalizeName(ev.name);
  if (!key) return;

  let d = donors[key];
  if (!d) {
    d = { name: ev.name, avatar: ev.avatar || '', firstSeen: ev.ts, lastSeen: ev.ts, totals: {}, counts: {} };
    donors[key] = d;
  }
  d.name = ev.name;
  if (ev.avatar) d.avatar = ev.avatar;
  d.lastSeen = Math.max(d.lastSeen, ev.ts);

  if (ev.amount && PAID_TYPES.includes(ev.type)) {
    const code = ev.amount.currency || 'USD';
    d.totals[code] = (d.totals[code] || 0) + ev.amount.value;
  }
  d.counts[ev.type] = (d.counts[ev.type] || 0) + 1;
  await store.set('donors', donors);
}

/* ------------------------------------------------------------------ *
 * Badge refresh on storage change (belt-and-braces alongside the direct
 * refreshBadge calls in the ingest path).
 * ------------------------------------------------------------------ */

let badgeTimer = null;
if (chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[STORAGE.sessions] || changes[STORAGE.current]) {
      clearTimeout(badgeTimer);
      badgeTimer = setTimeout(() => refreshBadge().catch(() => {}), 300);
    }
  });
}

/* ------------------------------------------------------------------ *
 * Badge
 * ------------------------------------------------------------------ */

async function refreshBadge() {
  try {
    const settings = (await store.get('settings')) || DEFAULT_SETTINGS;
    const cur = await current();
    const all = await sessions();
    const session = all.find((s) => s.id === cur?.sessionId);
    let text = '';
    let color = '#ff1744';

    if (session && settings) {
      if (settings.badgeMode === 'amount') {
        const unreadPaid = session.events.filter((e) => e.unread && e.amount);
        const total = unreadPaid.reduce((n, e) => n + e.amount.value, 0);
        if (total > 0) {
          const primary = primaryCurrency(unreadPaid.reduce((m, e) => {
            m[e.amount.currency || 'USD'] = (m[e.amount.currency || 'USD'] || 0) + e.amount.value;
            return m;
          }, {}));
          text = formatMoney(total, primary);
          color = '#00e5ff';
        }
      } else {
        const n = session.events.filter((e) => e.unread).length;
        if (n > 0) text = n > 999 ? '999+' : String(n);
      }
    }

    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text });
  } catch (_) { /* badge unavailable */ }
}

/* ------------------------------------------------------------------ *
 * Notifications
 * ------------------------------------------------------------------ */

async function maybeNotify(ev) {
  const settings = (await store.get('settings')) || DEFAULT_SETTINGS;
  if (!settings.notifyEnabled) return;
  if (!settings.notifyTypes[ev.type]) return;
  if (ev.amount && ev.amount.value < settings.notifyMinAmount) return;
  if (ev.type === 'chat') return;

  const money = ev.amount ? formatMoney(ev.amount.value, ev.amount.currency) : '';
  const title = ev.type === 'chat' ? 'Chat'
    : `${EVENT_TYPES[ev.type]?.label || 'Event'}${money ? ' — ' + money : ''}`;
  const body = `${ev.name}${ev.message ? ': ' + ev.message : ''}`.slice(0, 240);

  try {
    await chrome.notifications.create(`scm-${ev.id}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message: body || ' ',
      priority: 2,
    });
  } catch (_) { /* notifications unavailable */ }
}

chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
});

/* ------------------------------------------------------------------ *
 * Chime (offscreen document)
 * ------------------------------------------------------------------ */

let offscreenPromise = null;

async function ensureOffscreen() {
  if (offscreenPromise) return offscreenPromise;
  offscreenPromise = (async () => {
    try {
      const has = await chrome.offscreen.hasDocument();
      if (!has) {
        await chrome.offscreen.createDocument({
          url: 'offscreen.html',
          reasons: ['AUDIO_PLAYBACK'],
          justification: 'Play the alert chime when a Super Chat arrives',
        });
      }
    } finally {
      offscreenPromise = null;
    }
  })();
  return offscreenPromise;
}

async function maybeChime(ev) {
  const settings = (await store.get('settings')) || DEFAULT_SETTINGS;
  if (!settings.soundEnabled) return;
  if (!settings.soundTypes[ev.type]) return;
  if (ev.amount && ev.amount.value < settings.soundMinAmount) return;
  if (ev.type === 'chat') return;

  try {
    await ensureOffscreen();
    await chrome.runtime.sendMessage({
      type: 'scm:play-chime',
      volume: settings.soundVolume,
      kind: ev.type,
    });
  } catch (_) { /* no offscreen available */ }
}

/* ------------------------------------------------------------------ *
 * Message routing
 * ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'scm:heartbeat': {
        const video = msg.video || {};
        const key = video.id || 'unknown';
        const hasChat = !!msg.hasChat;
        const chatAttached = !!msg.chatAttached;
        const now = Date.now();

        // Metadata-only heartbeat (top watch page): enrich the current
        // session's title/channel, but NEVER create a session (sessions are
        // owned by the chat iframe — it's the only frame that knows live vs
        // replay), and only keep the connection alive when this tab is the
        // one owning the current stream — background tabs (music, other
        // videos) must not fake liveness for the stream being watched.
        if (msg.metaOnly) {
          return runQueued('session:' + key, async () => {
            const cur = await store.get('current');
            if (!cur) return { ok: true };
            const all = await sessions();
            const s = all.find((x) => x.id === cur.sessionId);
            if (s) {
              if (video.title) s.title = video.title;
              if (video.channel) s.channelName = video.channel;
              if (video.url) s.url = video.url;
              s.lastHeartbeatAt = now;
              await store.set('sessions', all);
            }
            if (cur.videoId === key) {
              const patch = { lastHeartbeat: now };
              if (typeof msg.hasChat === 'boolean') patch.hasChat = msg.hasChat;
              await store.patch('current', patch);
            }
            return { ok: true };
          });
        }

        // Scraper heartbeat (chat iframe). Only create a session when chat is
        // actually present on the page — a bare iframe must not mint junk
        // sessions for videos that have no chat.
        return runQueued('session:' + key, async () => {
          const all = await sessions();
          let session = all.find((s) =>
            s.videoId === key &&
            s.chatMode === (video.chatMode || 'live') &&
            (s.live || now - (s.lastHeartbeatAt || s.startedAt) < 60 * 60 * 1000)
          );
          if (!session && (hasChat || chatAttached)) {
            session = {
              id: `${key}_${now}`,
              videoId: key,
              title: video.title || 'YouTube Stream',
              url: video.url || '',
              chatMode: video.chatMode || 'live',
              live: true,
              startedAt: now,
              endedAt: null,
              lastHeartbeatAt: now,
              counts: {},
              revenue: {},
              events: [],
            };
            all.unshift(session);
            for (const s of all) {
              if (s !== session && s.live && s.videoId !== key) {
                s.live = false;
                s.endedAt = s.endedAt || now;
              }
            }
            await store.set('sessions', all);
          }
          if (!session) return { ok: true };

          session.live = true;
          session.lastHeartbeatAt = now;
          if (video.title) session.title = video.title;
          if (video.url) session.url = video.url;
          await store.set('sessions', all);

          const patch = {
            sessionId: session.id,
            videoId: session.videoId,
            chatMode: session.chatMode,
            tabId: sender.tab?.id ?? null,
            lastHeartbeat: now,
            title: session.title,
            hasChat,
            isDemo: session.videoId === 'demo-stream',
          };
          // "Chat attached" is sticky: any heartbeat reporting a working
          // item list marks it, and it only expires after a quiet period, so
          // top-frame vs chatframe heartbeats can't flicker the indicator.
          if (chatAttached) patch.chatAttachedAt = now;
          await store.patch('current', patch);
          return { ok: true, sessionId: session.id };
        });
      }

      case 'scm:events': {
        const events = msg.events.map((e) => ({ ...e, _video: msg.video }));
        const result = await ingest(events, sender);
        return result ? { ok: true, ...result } : { ok: true, accepted: 0 };
      }

      case 'scm:inject-tabs': {
        const injected = await injectIntoOpenTabs();
        return { ok: true, tabs: injected };
      }

      case 'scm:get-state':
        return await buildState();

      case 'scm:get-settings':
        return (await store.get('settings')) || DEFAULT_SETTINGS;

      case 'scm:set-settings': {
        const merged = Object.assign({}, (await store.get('settings')) || DEFAULT_SETTINGS, msg.settings);
        await store.set('settings', merged);
        try { await chrome.runtime.sendMessage({ type: 'scm:settings', settings: merged }); } catch (_) {}
        await refreshBadge();
        return merged;
      }

      case 'scm:mark-read': {
        const all = await sessions();
        const ids = new Set(msg.ids || []);
        for (const s of all) {
          for (const e of s.events) {
            if (ids.has(e.id)) e.unread = false;
          }
        }
        await store.set('sessions', all);
        await refreshBadge();
        return { ok: true };
      }

      case 'scm:mark-all-read': {
        const all = await sessions();
        const cur = await current();
        for (const s of all) {
          if (cur && s.id === cur.sessionId) {
            for (const e of s.events) {
              if (msg.typeFilter ? e.type === msg.typeFilter : ACTIONABLE_TYPES.includes(e.type)) {
                e.unread = false;
              }
            }
          }
        }
        await store.set('sessions', all);
        await refreshBadge();
        return { ok: true };
      }

      case 'scm:clear-session': {
        const all = await sessions();
        const idx = all.findIndex((s) => s.id === msg.sessionId);
        if (idx >= 0) all.splice(idx, 1);
        await store.set('sessions', all);
        const cur = await current();
        if (cur?.sessionId === msg.sessionId) await store.set('current', null);
        await refreshBadge();
        return { ok: true };
      }

      case 'scm:clear-all':
        await store.set('sessions', []);
        await store.set('current', null);
        await store.set('donors', {});
        await refreshBadge();
        return { ok: true };

      case 'scm:ping-tabs': {
        // Nudge the content script in any open YouTube tab to send a
        // heartbeat immediately (side panel uses this to light up fast).
        const tabs = await youtubeTabs();
        for (const t of tabs) {
          try { await chrome.tabs.sendMessage(t.id, { type: 'scm:ping' }); } catch (_) {}
        }
        return { ok: true, tabs: tabs.length };
      }

      case 'scm:scraper-stuck': {
        // The scraper couldn't find YouTube's chat item list for ~15s — the
        // classic DOM-drift symptom. Raise a desktop notification so the
        // tracker doesn't fail silently (decisions.md 2026-08-21).
        try {
          await chrome.notifications.create('scm-scraper-stuck', {
            type: 'basic',
            iconUrl: chrome.runtime.getURL('icons/icon128.png'),
            title: 'SuperChat Manager — chat layout changed?',
            message: "The live-chat tracker could not find YouTube's chat list for ~15s. If scraping has stopped, YouTube may have changed its layout. Check the YouTube tab console for [SCM] lines, then update the selectors at the top of content.js.",
            priority: 2,
          });
        } catch (_) { /* notifications unavailable */ }
        return { ok: true };
      }

      case 'scm:scraper-recovered': {
        // Scraper re-attached after a stuck episode — clear the alert.
        try { await chrome.notifications.clear('scm-scraper-stuck'); } catch (_) {}
        return { ok: true };
      }

      case 'scm:refresh-tabs': {
        // Content scripts only load at page load — if the extension was
        // loaded/updated while YouTube was already open, refresh fixes it.
        const tabs = await youtubeTabs();
        for (const t of tabs) {
          try { await chrome.tabs.reload(t.id); } catch (_) {}
        }
        return { ok: true, tabs: tabs.length };
      }

      case 'scm:simulate-events': {
        const video = {
          id: 'demo-stream',
          title: 'Demo Stream (Simulation)',
          url: 'https://youtube.com/live/demo',
        };
        const pool = [
          {
            type: 'superchat',
            name: 'Sarah M.',
            message: 'Love the stream! Keep up the amazing work! 🚀',
            amount: { value: 20, currency: 'USD', symbol: '$', raw: '$20.00' },
            color: '#00e5ff',
            chatMode: 'live',
          },
          {
            type: 'supersticker',
            name: 'Alex_K',
            message: 'Super Sticker',
            amount: { value: 4.99, currency: 'USD', symbol: '$', raw: '$4.99' },
            color: '#ff00ff',
            chatMode: 'live',
          },
          {
            type: 'membership',
            name: 'Liam P.',
            message: 'Welcome to Tier 1 Supporter!',
            chatMode: 'live',
            color: '#00ff9d',
          },
          {
            type: 'superchat',
            name: 'CryptoWhale',
            message: 'Huge fan since day one, here is something for the setup upgrade! 🏆',
            amount: { value: 100, currency: 'USD', symbol: '$', raw: '$100.00' },
            color: '#ffd60a',
            chatMode: 'live',
          },
        ];
        const events = pool.map((e, idx) => ({
          ...e,
          id: `demo-${Date.now()}-${idx}`,
          ts: Date.now() - (4 - idx) * 12000,
          tsText: '',
          avatar: '',
          demo: true,
        }));
        const res = await ingestBatch(video, events, null);
        const cur = await current();
        if (cur) {
          cur.isDemo = true;
          cur.lastHeartbeat = Date.now();
          cur.chatAttachedAt = Date.now();
          await store.set('current', cur);
        }
        return { ok: true, sessionId: res?.sessionId, count: events.length };
      }

      case 'scm:simulate-one': {
        const video = {
          id: 'demo-stream',
          title: 'Demo Stream (Simulation)',
          url: 'https://youtube.com/live/demo',
        };
        const pool = [
          {
            type: 'superchat',
            name: 'Sarah M.',
            message: 'Love the stream! Keep up the amazing work! 🚀',
            amount: { value: 20, currency: 'USD', symbol: '$', raw: '$20.00' },
            color: '#00e5ff',
            chatMode: 'live',
          },
          {
            type: 'supersticker',
            name: 'Alex_K',
            message: 'Super Sticker',
            amount: { value: 4.99, currency: 'USD', symbol: '$', raw: '$4.99' },
            color: '#ff00ff',
            chatMode: 'live',
          },
          {
            type: 'membership',
            name: 'Liam P.',
            message: 'Welcome to Tier 1 Supporter!',
            chatMode: 'live',
            color: '#00ff9d',
          },
          {
            type: 'superchat',
            name: 'CryptoWhale',
            message: 'Huge fan since day one, here is something for the setup upgrade! 🏆',
            amount: { value: 100, currency: 'USD', symbol: '$', raw: '$100.00' },
            color: '#ffd60a',
            chatMode: 'live',
          },
          {
            type: 'superchat',
            name: 'Elena Rostova',
            message: 'Greetings from Melbourne! Great insights on today\'s stream ⚽',
            amount: { value: 15, currency: 'AUD', symbol: 'A$', raw: 'A$15.00' },
            color: '#00e5ff',
            chatMode: 'live',
          },
          {
            type: 'gift',
            name: 'CaptainKop',
            message: 'Gifted 5 Tier 1 Memberships!',
            amount: { value: 24.95, currency: 'USD', symbol: '$', raw: '$24.95' },
            color: '#ff5c00',
            chatMode: 'live',
          },
        ];
        const matchType = msg?.eventType;
        const candidates = matchType ? pool.filter((p) => p.type === matchType) : pool;
        const chosen = candidates[Math.floor(Math.random() * candidates.length)] || pool[0];
        const fake = {
          ...chosen,
          id: `demo-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          ts: Date.now(),
          tsText: '',
          avatar: '',
          demo: true,
        };
        const res = await ingestBatch(video, [fake], null);
        const cur = await current();
        if (cur) {
          cur.isDemo = true;
          cur.lastHeartbeat = Date.now();
          cur.chatAttachedAt = Date.now();
          await store.set('current', cur);
        }
        return { ok: true, sessionId: res?.sessionId, event: fake };
      }

      case 'scm:clear-demo': {
        const all = await sessions();
        const kept = all.filter((s) => !s.id.startsWith('demo-stream') && s.videoId !== 'demo-stream');
        await store.set('sessions', kept);
        const cur = await current();
        if (cur?.isDemo || cur?.videoId === 'demo-stream') {
          const latestReal = kept.find((s) => s.videoId !== 'demo-stream') || null;
          if (latestReal) {
            await store.set('current', {
              sessionId: latestReal.id,
              videoId: latestReal.videoId,
              chatMode: latestReal.chatMode,
              tabId: null,
              lastHeartbeat: latestReal.lastHeartbeatAt || Date.now(),
              title: latestReal.title,
              isDemo: false,
            });
          } else {
            await store.set('current', null);
          }
        }
        await refreshBadge();
        return { ok: true };
      }

      case 'scm:test-card': {
        // Full pipeline exercise — visible in overlay + notification + chime,
        // and also persisted to the demo session so side panel renders it.
        const video = {
          id: 'demo-stream',
          title: 'Demo Stream (Simulation)',
          url: 'https://youtube.com/live/demo',
        };
        const fake = {
          id: 'test-' + Date.now(),
          ts: Date.now(),
          tsText: '',
          type: 'superchat',
          name: 'Test Supporter',
          message: 'This is a test card — check your OBS overlay & notifications.',
          avatar: '',
          amount: { value: 5, currency: 'USD', symbol: '$', raw: '$5.00' },
          color: '#00e5ff',
          chatMode: 'live',
          demo: true,
        };
        await ingestBatch(video, [fake], null);
        const cur = await current();
        if (cur) {
          cur.isDemo = true;
          cur.lastHeartbeat = Date.now();
          cur.chatAttachedAt = Date.now();
          await store.set('current', cur);
        }
        return { ok: true };
      }

      case 'scm:chime-done': {
        try { await chrome.offscreen.closeDocument(); } catch (_) {}
        return { ok: true };
      }

      default:
        return { ok: false, error: 'unknown message type' };
    }
  })().then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err) }));
  return true; // async response
});

/* ------------------------------------------------------------------ *
 * YouTube tab helpers (diagnostics / reconnect)
 * ------------------------------------------------------------------ */

async function youtubeTabs() {
  try {
    const tabs = await chrome.tabs.query({
      url: ['https://www.youtube.com/*', 'https://m.youtube.com/*'],
    });
    return tabs || [];
  } catch (_) {
    return [];
  }
}

/* ------------------------------------------------------------------ *
 * State snapshot for the side panel
 * ------------------------------------------------------------------ */

async function buildState() {
  const all = await sessions();
  const cur = await current();
  const donors = (await store.get('donors')) || {};
  const settings = (await store.get('settings')) || DEFAULT_SETTINGS;
  const ui = (await store.get('ui')) || {};
  const now = Date.now();

  const isDemo = !!(cur && (cur.isDemo || cur.videoId === 'demo-stream'));
  const connected = isDemo || !!(cur && now - cur.lastHeartbeat < LIMITS.heartbeatStaleMs);
  // Attached = either the scraper heartbeats say the item list is wired up,
  // OR events have been ingested very recently (the strongest possible proof).
  const chatAttached = isDemo || !!(cur && (
    (cur.chatAttachedAt && now - cur.chatAttachedAt < 45_000) ||
    (cur.lastEventAt && now - cur.lastEventAt < 20_000)
  ));

  const summaries = all.map((s) => {
    const unread = s.events.filter((e) => e.unread).length;
    return {
      id: s.id,
      videoId: s.videoId,
      title: s.title,
      url: s.url,
      chatMode: s.chatMode,
      live: s.live,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      counts: s.counts,
      revenue: s.revenue,
      eventCount: s.events.length,
      unread,
      isDemo: !!(s.isDemo || s.videoId === 'demo-stream'),
    };
  });

  return {
    connected,
    chatAttached,
    isDemo,
    currentSessionId: cur?.sessionId ?? null,
    sessions: summaries,
    donors,
    settings,
    ui,
    donorCount: Object.keys(donors).length,
    version: getVersion(),
  };
}
