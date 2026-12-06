/*
 * Runs inside YouTube's live chat frame (and popout chat). Watches for Super
 * Chat and Super Sticker renderers, extracts their fields and stores them.
 */
(function () {
  'use strict';
  const { SCM, SCMStorage } = globalThis;

  const SELECTOR = 'yt-live-chat-paid-message-renderer, yt-live-chat-paid-sticker-renderer';
  const FLUSH_MS = 400;
  const HYDRATE_RETRIES = 15;
  const HYDRATE_DELAY_MS = 100;

  const videoId = SCM.videoIdFromUrl(location.href) || SCM.videoIdFromUrl(document.referrer);
  if (!videoId) return;

  const pending = new Map();
  let flushTimer = 0;

  function text(root, selector) {
    const el = root.querySelector(selector);
    return el ? el.textContent.trim() : '';
  }

  function extract(node) {
    const isSticker = node.localName === 'yt-live-chat-paid-sticker-renderer';
    const amountText = text(node, isSticker ? '#purchase-amount-chip' : '#purchase-amount');
    const id = node.id || node.getAttribute('id');
    if (!id || !amountText) return null;
    return SCM.normalizeEntry({
      id,
      kind: isSticker ? 'sticker' : 'superchat',
      author: text(node, '#author-name'),
      amountText,
      message: isSticker ? '' : text(node, '#message'),
    });
  }

  function queue(entry) {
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

  function flush() {
    if (!pending.size) return;
    const batch = [...pending.values()];
    pending.clear();
    SCMStorage.addEntries(videoId, batch, streamTitle());
  }

  // Renderers are inserted before their text is hydrated, so retry briefly.
  function process(node, attempt = 0) {
    const entry = extract(node);
    if (entry) return queue(entry);
    if (attempt < HYDRATE_RETRIES) setTimeout(() => process(node, attempt + 1), HYDRATE_DELAY_MS);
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
  window.addEventListener('pagehide', flush);
})();
