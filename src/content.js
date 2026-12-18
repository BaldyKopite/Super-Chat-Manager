/*
 * Runs inside YouTube's live chat frame (and popout chat). Watches for Super
 * Chat and Super Sticker renderers, extracts their fields and stores them.
 * Also maintains a per-stream capture status so the popup can show whether
 * this chat is actually being watched.
 */
(function () {
  'use strict';
  const { SCM, SCMStorage } = globalThis;

  const SELECTOR = 'yt-live-chat-paid-message-renderer, yt-live-chat-paid-sticker-renderer';
  const FLUSH_MS = 400;
  const HYDRATE_RETRIES = 15;
  const HYDRATE_DELAY_MS = 100;
  // A message may legitimately be empty, so only wait briefly for one.
  const MESSAGE_RETRIES = 5;
  const HEARTBEAT_MS = 30000;

  const videoId = SCM.videoIdFromUrl(location.href) || SCM.videoIdFromUrl(document.referrer);
  if (!videoId) return;

  const pending = new Map();
  const handled = new WeakSet();
  const counted = new Set();
  let flushTimer = 0;
  let captured = 0;
  let syntheticSeq = 0;

  function text(root, selector) {
    const el = root.querySelector(selector);
    return el ? el.textContent.trim() : '';
  }

  function extractRaw(node) {
    const isSticker = node.localName === 'yt-live-chat-paid-sticker-renderer';
    return {
      // Fall back to a per-node synthetic id rather than dropping the entry
      // if YouTube stops putting an id on the renderer.
      id: node.id || node.getAttribute('id') || node.dataset.scmId ||
        (node.dataset.scmId = `local-${videoId}-${Date.now()}-${++syntheticSeq}`),
      kind: isSticker ? 'sticker' : 'superchat',
      author: text(node, '#author-name'),
      amountText: text(node, isSticker ? '#purchase-amount-chip' : '#purchase-amount'),
      message: isSticker ? '' : text(node, '#message'),
    };
  }

  function queue(entry) {
    if (!counted.has(entry.id)) { counted.add(entry.id); captured += 1; }
    pending.set(entry.id, entry);
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, FLUSH_MS);
  }

  // The embedded chat frame is same-origin with the watch page, so its title is readable.
  // Popout chat has no useful title; the popup fills that in from the active tab instead.
  function streamTitle() {
    try {
      return SCM.cleanTitle(window.parent !== window ? window.parent.document.title : '');
    } catch (_) {
      return '';
    }
  }

  function reportStatus() {
    SCMStorage.setStatus(videoId, { state: 'watching', captured, lastSeenAt: Date.now() });
  }

  function flush() {
    if (!pending.size) return;
    const batch = [...pending.values()];
    pending.clear();
    SCMStorage.addEntries(videoId, batch, streamTitle());
    reportStatus();
  }

  // Renderers are inserted before their text is hydrated, so retry briefly.
  // Wait the full window for an author, briefly for a message, and only
  // queue once the entry looks complete (or retries run out).
  function process(node, attempt = 0) {
    if (attempt === 0) {
      if (handled.has(node)) return;
      handled.add(node);
    }
    const raw = extractRaw(node);
    const entry = raw.amountText ? SCM.normalizeEntry(raw) : null;
    const state = entry ? SCM.hydrationState(raw) : 'wait-author';
    const retryLimit = state === 'wait-message' ? MESSAGE_RETRIES : HYDRATE_RETRIES;
    if (state !== 'ready' && attempt < retryLimit) {
      setTimeout(() => process(node, attempt + 1), HYDRATE_DELAY_MS);
      return;
    }
    if (entry) {
      queue(entry);
      // Saved incomplete rather than lost; re-check a couple of times so a
      // slow-hydrating author/message can fill the stored entry in.
      if (state !== 'ready') setTimeout(() => enrich(node, 1), 1000);
    }
  }

  function enrich(node, round) {
    const raw = extractRaw(node);
    const entry = raw.amountText ? SCM.normalizeEntry(raw) : null;
    if (entry && SCM.hydrationState(raw) === 'ready') return queue(entry);
    if (entry && round === 1) queue(entry);
    if (round < 3) setTimeout(() => enrich(node, round + 1), 2000);
  }

  function scan(root) {
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    if (root.matches(SELECTOR)) process(root);
    root.querySelectorAll(SELECTOR).forEach((n) => process(n));
  }

  new MutationObserver((mutations) => {
    for (const m of mutations) m.addedNodes.forEach(scan);
  }).observe(document.documentElement, { childList: true, subtree: true });

  scan(document.documentElement);
  reportStatus();
  setInterval(reportStatus, HEARTBEAT_MS);
  window.addEventListener('pagehide', flush);
})();
