/**
 * SuperChat Manager 2.0 — content script.
 *
 * Deliberately a plain, dependency-free script (no imports, no build step).
 * Runs in ALL frames of YouTube watch pages (`/watch*`) and live-chat pages
 * (`/live_chat*`) and plays one of two roles depending on its document:
 *
 *   - `/live_chat` document (the chat iframe): the SCRAPER. Finds the chat
 *     renderers in its OWN document, parses every paid event + plain chat
 *     message, and ships them to the service worker in debounced batches.
 *   - `/watch` document (top page): METADATA only. Resolves the stream title
 *     and channel and heartbeats so the panel can show a live title and
 *     "connected" status. It deliberately does NOT reach into the iframe.
 *
 * The scraper is resilient by design:
 *   - a MutationObserver on the item list for snappy capture, PLUS a periodic
 *     rescan so a replaced container / virtualized scroller can never blind it;
 *   - nodes are marked `data-scm-seen` (attribute, survives node recycling);
 *   - video ID is resolved via 3 fallback tiers (top URL -> meta tag -> regex
 *     over the page HTML) and refreshed on navigation / heartbeat;
 *   - membership/gift cards that populate their author chip asynchronously get
 *     a 300ms settle-retry before being dropped;
 *   - Super Thanks (which can render without a visible amount chip in the main
 *     list) are also caught from the top ticker strip.
 *
 * If YouTube ever changes its live-chat DOM, the selectors at the top of this
 * file are the thing to update.
 */

(() => {
  'use strict';

  // Idempotency guard: the extension may inject this script twice into the
  // same frame (manifest injection + boot-time executeScript). The isolated
  // world is shared per frame, so this prevents duplicate observers,
  // heartbeats and scrapes fighting over the same DOM.
  if (window.__SCM_CONTENT_ACTIVE__) return;
  window.__SCM_CONTENT_ACTIVE__ = true;

  const FRAME_TAG = window === window.top ? 'TOP ' : 'IFR ';
  const trace = (msg) => {
    try { console.log('[SCM] ' + FRAME_TAG + msg); } catch (_) { /* ignore */ }
  };

  /* ------------------------------------------------------------------ *
   * Selectors (the thing most likely to need updating)
   * ------------------------------------------------------------------ */

  const CHAT_APP_SELECTOR = 'yt-live-chat-app';
  const ITEM_LIST_SELECTOR = [
    'yt-live-chat-item-list-renderer #items',
    'yt-live-chat-replay-item-list-renderer #items',
    'yt-live-chat-replay-continuation-renderer #items',
    'yt-live-chat-item-list-renderer',
    'yt-live-chat-replay-item-list-renderer',
  ].join(', ');

  const RENDERER_SELECTORS = [
    'yt-live-chat-text-message-renderer',
    'yt-live-chat-paid-message-renderer',
    'yt-live-chat-paid-sticker-renderer',
    'yt-live-chat-membership-item-renderer',
    'yt-live-chat-sponsorships-gift-redemption-announcement-renderer',
    'yt-live-chat-sponsorships-gift-purchase-announcement-renderer',
    'yt-live-chat-legacy-paid-message-renderer',
  ].join(', ');

  // The ticker strip at the top of chat — used to catch Super Thanks whose
  // main-list renderer carries no amount chip.
  const TICKER_SELECTORS = [
    'yt-live-chat-ticker-paid-message-item-renderer',
    'yt-live-chat-ticker-renderer yt-live-chat-paid-message-item-renderer',
  ].join(', ');

  // Card types known to populate their author chip asynchronously.
  const SETTLE_RETRY_TYPES = new Set(['membership', 'gift', 'giftredemption']);
  const SETTLE_RETRY_MS = 300;

  const FLUSH_MS = 250;        // batch interval for DOM -> runtime messages
  const HEARTBEAT_MS = 10000;  // chat-frame heartbeat interval
  const RESCAN_MS = 4000;      // belt-and-braces full scan interval
  const RETRY_MS = 1500;      // how often to retry attach before chat loads
  const STUCK_MS = 15000;     // alert after the chat list stays unfound this long (DOM drift)

  /* ------------------------------------------------------------------ *
   * Tiny self-contained money helpers (duplicated from shared/constants.js
   * on purpose — this file must not import anything).
   * ------------------------------------------------------------------ */

  const CURRENCY_TOKENS = [
    ['US$', 'USD'], ['AU$', 'AUD'], ['A$', 'AUD'], ['CA$', 'CAD'], ['C$', 'CAD'],
    ['NZ$', 'NZD'], ['HK$', 'HKD'], ['S$', 'SGD'], ['MX$', 'MXN'], ['R$', 'BRL'],
    ['kr', 'SEK'],
    ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['₹', 'INR'],
    ['₩', 'KRW'], ['₺', 'TRY'], ['₽', 'RUB'], ['₱', 'PHP'], ['฿', 'THB'],
    ['₫', 'VND'], ['₪', 'ILS'], ['₦', 'NGN'], ['₴', 'UAH'],
  ];

  // Suffix-rendered currencies (Tier 2 of parseAmount) — e.g. Swedish "50 kr"
  // for SEK, or "DKK"/"NOK". Mirrors SUFFIX_TOKENS in shared/constants.js;
  // this file must stay build-free so it carries its own copy.
  const SUFFIX_TOKENS = [
    ['kr', 'SEK'], ['SEK', 'SEK'],
    ['DKK', 'DKK'], ['NOK', 'NOK'], ['PLN', 'PLN'], ['HUF', 'HUF'],
    ['CZK', 'CZK'], ['RON', 'RON'], ['BGN', 'BGN'], ['ISK', 'ISK'], ['ZAR', 'ZAR'],
  ];

  function normalizeNumber(numStr) {
    const hasDot = numStr.includes('.');
    const hasComma = numStr.includes(',');
    if (hasDot && hasComma) {
      const lastDot = numStr.lastIndexOf('.');
      const lastComma = numStr.lastIndexOf(',');
      const decimalSep = lastDot > lastComma ? '.' : ',';
      numStr = numStr.replace(/[.,]/g, (c) => (c === decimalSep ? '.' : ''));
    } else if (hasComma) {
      if (/,\d{1,2}$/.test(numStr)) numStr = numStr.replace(',', '.');
      else numStr = numStr.replace(/,/g, '');
    } else if (hasDot && numStr.split('.').length > 2) {
      numStr = numStr.replace(/\./g, '');
    }
    return parseFloat(numStr);
  }

  function parseAmount(text) {
    const raw = (text || '').trim();
    if (!raw) return null;
    let currency = null;
    let symbol = null;
    let numStr = '';

    // Tier 1: currency SYMBOL/PREFIX (most locales: "$5", "€12", "R$ 25").
    for (const [token, code] of CURRENCY_TOKENS) {
      if (raw.startsWith(token)) {
        currency = code;
        symbol = token;
        numStr = raw.slice(token.length).trim().replace(/\s+/g, '');
        break;
      }
    }

    // Tier 2: currency CODE SUFFIX (e.g. Swedish "50 kr" / "50 SEK", "DKK",
    // "NOK"). Some locales render the ISO code AFTER the amount; the prefix
    // scan misses these and was silently dropping real Super Chats/Stickers.
    // Only accept when a digit precedes the code so words can't fake a match.
    if (!currency) {
      const clean = raw.replace(/\s+/g, '');
      const lower = clean.toLowerCase();
      for (const [tok, code] of SUFFIX_TOKENS) {
        const lt = tok.toLowerCase();
        if (lower.endsWith(lt) && /\d/.test(clean.slice(0, clean.length - lt.length))) {
          currency = code;
          symbol = tok;
          numStr = clean.slice(0, clean.length - lt.length);
          break;
        }
      }
    }

    if (!currency) return null;
    const value = normalizeNumber(numStr);
    if (!isFinite(value)) return null;
    return { value, currency, symbol, raw };
  }

  /** Normalize a display name for dedup keys (mirrors normalizeName in shared/constants.js). */
  function normalizeName(name) {
    if (!name) return '';
    return name
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[^\p{L}\p{N} ]/gu, '')
      .trim();
  }

  /* ------------------------------------------------------------------ *
   * DOM helpers
   * ------------------------------------------------------------------ */

  const txt = (el, sel) => {
    if (!el) return '';
    const node = sel ? el.querySelector(sel) : el;
    return (node && node.textContent ? node.textContent : '').replace(/\s+/g, ' ').trim();
  };

  const attr = (el, sel, name) => {
    const node = el ? el.querySelector(sel) : null;
    return node ? node.getAttribute(name) || '' : '';
  };

  /** Best-effort read of an element's background color for paid cards. */
  function readBgColor(el) {
    try {
      const node = el.querySelector('#main, #card') || el;
      const color = getComputedStyle(node).backgroundColor;
      if (color && color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') return color;
    } catch (_) { /* ignore */ }
    return '';
  }

  /** Author name from #author-name, falling back to the avatar alt text. */
  function authorName(node) {
    let name = txt(node, '#author-name');
    if (!name) {
      const img = node.querySelector('#author-photo img, img[alt]');
      if (img) name = (img.getAttribute('alt') || '').trim();
    }
    return name;
  }

  /* ------------------------------------------------------------------ *
   * Video metadata + id resolution (3 fallback tiers)
   * ------------------------------------------------------------------ */

  function videoIdFromUrl(url) {
    try { return new URL(url).searchParams.get('v') || ''; } catch (_) { return ''; }
  }

  function resolveVideoId() {
    // Tier 1: the top window's URL (same-origin — YouTube serves the chat
    // iframe from the same host, so this is safe; wrapped anyway).
    try {
      const id = videoIdFromUrl(window.top.location.href);
      if (id) return id;
    } catch (_) { /* cross-origin or sandboxed — fall through */ }
    // Tier 2: this frame's own URL (live replays include ?v= or is_replay).
    {
      const id = videoIdFromUrl(location.href);
      if (id) return id;
    }
    // Tier 3a: <meta itemprop="videoId">.
    {
      const m = document.querySelector('meta[itemprop="videoId"]');
      if (m && m.content) return m.content.trim();
    }
    // Tier 3b: regex over the page HTML (the live_chat document embeds the
    // stream's videoId in its ytInitialData blob).
    try {
      const html = document.documentElement ? document.documentElement.innerHTML : '';
      const m = html.match(/["']videoId["']\s*:\s*["']([A-Za-z0-9_-]{11})["']/);
      if (m) return m[1];
      const m2 = html.match(/<meta itemprop="videoId" content="([A-Za-z0-9_-]{11})"/);
      if (m2) return m2[1];
    } catch (_) { /* ignore */ }
    return '';
  }

  function readTitle() {
    try {
      const h1 = document.querySelector('ytd-watch-metadata h1, h1.ytd-watch-metadata, ytd-watch-metadata yt-formatted-string.title');
      if (h1 && h1.textContent.trim()) return h1.textContent.trim();
      const meta = document.querySelector('meta[itemprop="name"]');
      if (meta && meta.content) return meta.content.trim();
      return document.title.replace(/\s*-\s*YouTube\s*$/, '').trim();
    } catch (_) { return ''; }
  }

  function readChannel() {
    try {
      const el = document.querySelector('#owner #channel-name, ytd-channel-name a#channel-name, #owner yt-formatted-string');
      return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
    } catch (_) { return ''; }
  }

  function detectChatMode(app) {
    const replayHints = [
      'yt-live-chat-replay-header-renderer',
      'yt-live-chat-replay-item-list-renderer',
      'yt-live-chat-replay-item-renderer',
      'yt-live-chat-replay-continuation-renderer',
    ];
    for (const sel of replayHints) {
      if (app.querySelector(sel)) return 'replay';
    }
    if (/[?&]is_replay=1/.test(location.search)) return 'replay';
    return 'live';
  }

  let videoId = resolveVideoId();

  function refreshVideoId() {
    const next = resolveVideoId();
    if (next && next !== videoId) {
      // Flush anything queued under the old id first so already-scraped
      // events don't get mislabeled, then adopt the new id (stream switch).
      flushNow();
      videoId = next;
      trace('videoId changed -> ' + videoId);
    }
    return videoId;
  }

  /* ------------------------------------------------------------------ *
   * Role split
   * ------------------------------------------------------------------ */

  const IS_SCRAPER = location.pathname.startsWith('/live_chat');

  function sendToBackground(msg) {
    try { chrome.runtime.sendMessage(msg); } catch (_) { /* context invalidated */ }
  }

  function sendHeartbeat(withMeta) {
    refreshVideoId();
    const base = { id: videoId };
    if (withMeta) {
      base.title = readTitle();
      base.channel = readChannel();
      base.url = location.href.split('#')[0];
    }
    if (IS_SCRAPER) {
      base.chatAttached = attached;
      base.hasChat = !!(chatApp || document.querySelector(CHAT_APP_SELECTOR));
      base.chatMode = chatApp ? detectChatMode(chatApp) : 'live';
    } else {
      // Top watch page: metadata only — never creates sessions.
      base.metaOnly = true;
    }
    sendToBackground({ type: 'scm:heartbeat', video: base });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'scm:ping') sendHeartbeat(true);
  });

  /* ------------------------------------------------------------------ *
   * Chat app discovery (scraper role) — plain light-DOM queries, with a
   * shadow-root fallback for safety. YouTube's chat uses Shady DOM, so
   * ordinary querySelector reaches inside.
   * ------------------------------------------------------------------ */

  let chatApp = null;
  let itemListEl = null;
  let attached = false;
  let observer = null;
  let chatMode = 'live';

  function findChatApp() {
    let app = document.querySelector(CHAT_APP_SELECTOR);
    if (app) return app;
    try {
      const hosts = document.querySelectorAll('yt-live-chat-frame, ytd-live-chat-frame');
      for (const host of hosts) {
        if (host.shadowRoot) {
          const a = host.shadowRoot.querySelector(CHAT_APP_SELECTOR);
          if (a) return a;
        }
      }
    } catch (_) { /* ignore */ }
    return null;
  }

  function findItemList(app) {
    return app ? app.querySelector(ITEM_LIST_SELECTOR) : null;
  }

  /* ------------------------------------------------------------------ *
   * Event extraction
   * ------------------------------------------------------------------ */

  function baseEvent(type, node, extra) {
    const tsText = txt(node, '#paid-timestamp') || txt(node, '#timestamp') || '';
    return Object.assign({
      id: (crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8),
      ts: Date.now(),
      tsText,
      type,
      name: authorName(node),
      message: '',
      avatar: attr(node, '#author-photo img, img#author-photo', 'src'),
      amount: null,
      color: '',
      chatMode,
      frame: FRAME_TAG.trim().toLowerCase(),
    }, extra || {});
  }

  function parseTextMessage(node) {
    const ev = baseEvent('chat', node);
    ev.message = txt(node, '#message');
    if (!ev.name && !ev.message) return null;
    return ev;
  }

  function parsePaidMessage(node) {
    const amount = parseAmount(txt(node, '#purchase-amount-chip') || txt(node, '#purchase-amount'));
    if (!amount) return null;
    const ev = baseEvent('superchat', node);
    ev.amount = amount;
    ev.message = txt(node, '#message');
    ev.color = readBgColor(node);

    // Super Thanks shares the paid-message renderer. It is detected from the
    // card's OWN header/icon — a localized "Thanks" label or a heart element —
    // NOT from the donor's message text: a Super Chat whose donor wrote
    // "thanks for the stream" must stay a Super Chat, not become a Super
    // Thanks. The generic `svg` every paid card carries is excluded so the
    // gate only matches a real heart/thanks marker.
    try {
      const headerText = txt(node, '#header').toLowerCase();
      const hasThanksBadge =
        /thanks/.test(headerText) ||
        !!(node.querySelector('[class*="thanks" i], [class*="heart" i]'));
      if (hasThanksBadge) ev.type = 'superthanks';
    } catch (_) { /* keep superchat */ }
    return ev;
  }

  function parsePaidSticker(node) {
    const amount = parseAmount(txt(node, '#purchase-amount'));
    if (!amount) return null;
    const ev = baseEvent('supersticker', node);
    ev.amount = amount;
    ev.message = attr(node, '#sticker img, img[alt]', 'alt') || 'Super Sticker';
    ev.color = readBgColor(node);
    return ev;
  }

  function parseMembership(node) {
    const amountEl = node.querySelector('#purchase-amount');
    // A membership-item-renderer with #purchase-amount is a PAID MEMBERSHIP
    // (viewer bought their own), NOT a gift. Gifts arrive via the separate
    // sponsorships-gift-purchase-announcement-renderer.
    const ev = baseEvent('membership', node);
    if (amountEl) ev.amount = parseAmount(txt(amountEl));
    ev.message = txt(node, '#content') || txt(node, '#message') || '';
    if (!ev.name && !ev.message) return null;
    return ev;
  }

  function parseGiftAnnouncement(node, type) {
    const ev = baseEvent(type, node);
    let text = node.textContent.replace(/\s+/g, ' ').trim();
    ev.message = text;
    const m = text.match(/^(.+?)\s+(?:redeemed|sent|purchased|gifted)\b/i);
    if (m) ev.name = m[1].trim();
    const amountM = text.match(/([$€£¥₹₩₺₽]\s*[\d.,]+)/);
    if (amountM) ev.amount = parseAmount(amountM[1]);
    return ev;
  }

  function parseLegacyPaid(node) {
    const amount = parseAmount(txt(node, '#purchase-amount'));
    if (!amount) return null;
    const ev = baseEvent('superchat', node);
    ev.amount = amount;
    ev.message = txt(node, '#message');
    ev.color = readBgColor(node);
    return ev;
  }

  /** Ticker strip item — usually a Super Chat / Super Thanks amount chip. */
  function parseTickerItem(node) {
    const amount = parseAmount(txt(node, '#purchase-amount-chip') || txt(node, '#purchase-amount'));
    if (!amount) return null;
    const ev = baseEvent('superthanks', node);
    ev.amount = amount;
    ev.message = '';
    // If this exact author+amount recently scrolled the MAIN list as a
    // superchat, the ticker entry is just the duplicate chip — skip it.
    if (recentMainKeys.has(normalizeName(ev.name) + '|' + amount.raw)) return null;
    ev._ticker = true;
    return ev;
  }

  /** Unwrap a replay wrapper node, if any, and return the inner renderer. */
  function unwrapReplay(node) {
    if (node.tagName === 'YT-LIVE-CHAT-REPLAY-ITEM-RENDERER') {
      return node.firstElementChild || null;
    }
    return node;
  }

  function classifyNode(node) {
    const inner = unwrapReplay(node);
    if (!inner || !inner.tagName) return null;
    const tag = inner.tagName;
    switch (tag) {
      case 'YT-LIVE-CHAT-TEXT-MESSAGE-RENDERER':
        return parseTextMessage(inner);
      case 'YT-LIVE-CHAT-PAID-MESSAGE-RENDERER':
        return parsePaidMessage(inner);
      case 'YT-LIVE-CHAT-PAID-STICKER-RENDERER':
        return parsePaidSticker(inner);
      case 'YT-LIVE-CHAT-MEMBERSHIP-ITEM-RENDERER':
        return parseMembership(inner);
      case 'YT-LIVE-CHAT-SPONSORSHIPS-GIFT-REDEMPTION-ANNOUNCEMENT-RENDERER':
        return parseGiftAnnouncement(inner, 'giftredemption');
      case 'YT-LIVE-CHAT-SPONSORSHIPS-GIFT-PURCHASE-ANNOUNCEMENT-RENDERER':
        return parseGiftAnnouncement(inner, 'gift');
      case 'YT-LIVE-CHAT-LEGACY-PAID-MESSAGE-RENDERER':
        return parseLegacyPaid(inner);
      case 'YT-LIVE-CHAT-TICKER-PAID-MESSAGE-ITEM-RENDERER':
        return parseTickerItem(inner);
      default:
        return null;
    }
  }

  /* ------------------------------------------------------------------ *
   * Queue + batching + dedupe
   * ------------------------------------------------------------------ */

  const queue = [];
  let flushTimer = null;

  // Ring of recent main-list events (name|amount) so ticker duplicates of
  // Super Chats are skipped instead of double-counted.
  const recentMainKeys = new Set();
  let recentMainPrune = 0;

  function rememberMainEvent(ev) {
      if (!ev.name || !ev.amount) return;
      recentMainKeys.add(normalizeName(ev.name) + '|' + ev.amount.raw);
      recentMainPrune++;
      if (recentMainPrune > 200) {
        // Simple decay: rebuild from a fresh window every ~200 events.
        recentMainKeys.clear();
        recentMainPrune = 0;
      }
    }

  function buildDedupeKey(ev) {
    const parts = [
      videoId || '?',
      ev.type,
      ev.name,
      ev.amount ? ev.amount.raw : '',
      ev.message,
      ev.tsText,
    ];
    return parts.join('|').toLowerCase();
  }

  function scheduleFlush() {
    if (flushTimer) return;
    if (queue.length >= 50) { flushNow(); return; }
    flushTimer = setTimeout(flushNow, FLUSH_MS);
  }

  function flushNow() {
    flushTimer = null;
    if (!queue.length) return;
    const batch = queue.splice(0);
    const events = [];
    for (const node of batch) {
      try {
        const ev = classifyNode(node);
        if (!ev) continue;
        if (ev.type === 'chat' && !ev.message) continue;

        // Settle-retry for cards that populate the author chip async.
        if (SETTLE_RETRY_TYPES.has(ev.type) && !ev.name && node.isConnected) {
          setTimeout(() => settleRetry(node), SETTLE_RETRY_MS);
          continue;
        }

        ev.dedupeKey = buildDedupeKey(ev);
        if (!ev._ticker) rememberMainEvent(ev);
        delete ev._ticker;
        events.push(ev);
      } catch (err) {
        trace('parse failed: ' + err);
      }
    }
    if (events.length) {
      sendToBackground({
        type: 'scm:events',
        events,
        video: { id: videoId, url: location.href.split('#')[0] },
      });
    }
  }

  function settleRetry(node) {
    try {
      if (!node.isConnected) return;
      const ev = classifyNode(node);
      if (!ev) return;
      if (!ev.name) ev.name = 'Unknown';
      ev.dedupeKey = buildDedupeKey(ev);
      if (!ev._ticker) rememberMainEvent(ev);
      delete ev._ticker;
      sendToBackground({
        type: 'scm:events',
        events: [ev],
        video: { id: videoId, url: location.href.split('#')[0] },
      });
    } catch (_) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ *
   * Scanning + observation (scraper role)
   * ------------------------------------------------------------------ */

  function scanRoot(root) {
    if (!root) return 0;
    let n = 0;
    try {
      const nodes = root.querySelectorAll(RENDERER_SELECTORS);
      for (const node of nodes) {
        if (node.dataset && node.dataset.scmSeen) continue;
        node.dataset.scmSeen = '1';
        queue.push(node);
        n++;
      }
    } catch (_) { /* ignore */ }
    return n;
  }

  function scanTicker() {
    if (!chatApp) return 0;
    let n = 0;
    try {
      const nodes = chatApp.querySelectorAll(TICKER_SELECTORS);
      for (const node of nodes) {
        if (node.dataset && node.dataset.scmTickerSeen) continue;
        node.dataset.scmTickerSeen = '1';
        queue.push(node);
        n++;
      }
    } catch (_) { /* ignore */ }
    return n;
  }

  function attach() {
    try {
      const app = findChatApp();
      if (!app) { trace('attach: no chat app found yet'); return false; }
      chatApp = app;
      const list = findItemList(app);
      if (!list) { trace('attach: chat app found but no item list yet'); attached = false; return false; }
      itemListEl = list;
      chatMode = detectChatMode(app);

      if (observer) observer.disconnect();
      observer = new MutationObserver(() => {
        scanRoot(itemListEl);
        scanTicker();
        if (queue.length) scheduleFlush();
      });
      observer.observe(list, { childList: true, subtree: true });

      attached = true;
      trace('attach: attached (' + chatMode + ') on ' + list.tagName);
      return true;
    } catch (e) {
      trace('attach: threw -> ' + e);
      return false;
    }
  }

  /* ------------------------------------------------------------------ *
   * Boot — scraper role
   * ------------------------------------------------------------------ */

  if (IS_SCRAPER) {
    let attachTimer = null;
    let firstAttachFailTs = 0;
    let stuckNotified = false;

    function ensureAttached() {
      if (attach()) {
        // Catch anything that was already on screen before the observer
        // attached (replay VODs especially).
        if (stuckNotified) {
          // We recovered after a suspected DOM-drift episode — tell the SW
          // to clear the "layout changed" alert so it doesn't linger.
          stuckNotified = false;
          sendToBackground({ type: 'scm:scraper-recovered', video: { id: videoId } });
        }
        firstAttachFailTs = 0;
        scanRoot(itemListEl);
        scanTicker();
        if (queue.length) scheduleFlush();
        return;
      }
      // The chat list never wired up. If this persists past STUCK_MS, YouTube
      // most likely changed its live-chat DOM (the #1 runtime risk) — raise a
      // real alert instead of failing silently. decisions.md (2026-08-21)
      // calls for alerting on selector failure, not just [SCM] log lines.
      if (!firstAttachFailTs) firstAttachFailTs = Date.now();
      if (!stuckNotified && Date.now() - firstAttachFailTs > STUCK_MS) {
        stuckNotified = true;
        sendToBackground({ type: 'scm:scraper-stuck', video: { id: videoId } });
      }
      clearTimeout(attachTimer);
      attachTimer = setTimeout(ensureAttached, RETRY_MS);
    }

    // Belt-and-braces periodic rescan: survives replaced containers,
    // virtualized scrollers, and anything the observer misses.
    setInterval(() => {
      refreshVideoId();
      if (itemListEl && itemListEl.isConnected) {
        scanRoot(itemListEl);
        scanTicker();
        if (queue.length) scheduleFlush();
      } else {
        attached = false;
        ensureAttached();
      }
    }, RESCAN_MS);

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      ensureAttached();
    } else {
      document.addEventListener('DOMContentLoaded', ensureAttached);
    }

    // Heartbeat (with chatAttached state) so the panel's dot stays honest.
    setInterval(() => sendHeartbeat(false), HEARTBEAT_MS);
    setTimeout(() => sendHeartbeat(false), 1500);

    window.addEventListener('yt-navigate-finish', () => { refreshVideoId(); });
  } else {
    /* ------------------------------------------------------------------ *
     * Boot — top-page metadata role
     * ------------------------------------------------------------------ */

    setInterval(() => sendHeartbeat(true), HEARTBEAT_MS);
    setTimeout(() => sendHeartbeat(true), 500);
    window.addEventListener('yt-navigate-finish', () => {
      refreshVideoId();
      sendHeartbeat(true);
    });
    window.addEventListener('popstate', () => setTimeout(() => sendHeartbeat(true), 500));
  }

  trace('active — role=' + (IS_SCRAPER ? 'scraper' : 'metadata') + ' videoId=' + (videoId || '(unresolved)'));
})();
