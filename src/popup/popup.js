(function () {
  'use strict';
  const { SCM, SCMStorage } = globalThis;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const state = { videos: [], videoId: '', activeVideoId: '', status: null, usage: { bytes: 0, quota: 0 } };
  const STATUS_FRESH_MS = 90000;
  let renderTimer = 0;

  const fmt = (n, currency) => {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n);
    } catch (_) {
      return `${currency} ${n.toFixed(2)}`;
    }
  };

  const current = () => state.videos.find((v) => v.videoId === state.videoId);

  function filtered() {
    const v = current();
    if (!v) return [];
    const list = SCM.filterEntries(v.entries, {
      minAmount: Number($('min').value) || 0,
      query: $('query').value,
      currency: $('currency').value,
      kind: $('kind').value,
    });
    return SCM.sortEntries(list, $('sort').value);
  }

  function renderVideoPicker() {
    const sel = $('video');
    sel.textContent = '';
    for (const v of state.videos) {
      const label = `${v.title || v.videoId} (${v.entries.length})`;
      const opt = el('option', '', label);
      opt.value = v.videoId;
      sel.appendChild(opt);
    }
    if (state.videoId && !state.videos.some((v) => v.videoId === state.videoId)) {
      const opt = el('option', '', `${state.videoId} (0)`);
      opt.value = state.videoId;
      sel.prepend(opt);
    }
    sel.value = state.videoId;
  }

  function renderCurrencies() {
    const v = current();
    const sel = $('currency');
    const keep = sel.value;
    sel.textContent = '';
    const all = el('option', '', 'All currencies');
    all.value = '';
    sel.appendChild(all);
    for (const t of v ? SCM.totalsByCurrency(v.entries) : []) {
      const o = el('option', '', t.currency);
      o.value = t.currency;
      sel.appendChild(o);
    }
    sel.value = [...sel.options].some((o) => o.value === keep) ? keep : '';
  }

  function renderStatus() {
    const box = $('status');
    const s = state.status;
    const fresh = s && Date.now() - s.lastSeenAt < STATUS_FRESH_MS;
    box.className = 'status' + (fresh ? ' live' : '');
    box.textContent = '';
    if (fresh) {
      box.append(el('span', 'dot', '● '), `Watching this stream's chat — ${s.captured || 0} captured this session.`);
    } else if (s) {
      box.textContent = `Not watching now. Last capture session ended ${new Date(s.lastSeenAt).toLocaleString()} — open the live chat to resume.`;
    } else if (state.videoId) {
      box.textContent = 'No capture detected for this stream yet. Open its live chat (or popout chat) and Super Chats will be recorded.';
    } else {
      box.textContent = 'Open a YouTube live stream with chat visible to start capturing.';
    }
    const { bytes, quota } = state.usage;
    if (quota && bytes / quota > 0.8) {
      box.className += ' warn';
      box.append(` Storage is ${Math.round((bytes / quota) * 100)}% full — export and delete old streams.`);
    }
  }

  function render() {
    const list = filtered();
    const v = current();
    renderStatus();

    const totals = $('totals');
    totals.textContent = '';
    for (const t of SCM.totalsByCurrency(list)) {
      const chip = el('div', 'chip');
      chip.append(el('b', '', fmt(t.total, t.currency)), el('span', '', `${t.count} ${t.count === 1 ? "chat" : "chats"} · max ${fmt(t.max, t.currency)}`));
      totals.appendChild(chip);
    }

    const top = $('top');
    top.textContent = '';
    const supporters = SCM.topSupporters(list, 3);
    if (supporters.length) {
      top.append('Top: ');
      supporters.forEach((s, i) => {
        if (i) top.append(' · ');
        const strong = el('strong', '', s.author);
        top.append(strong, ` ${fmt(s.total, s.currency)}`);
      });
    }

    const showing = $('showing');
    showing.hidden = list.length <= 300;
    if (!showing.hidden) showing.textContent = `Showing first 300 of ${list.length} — export includes all of them.`;

    const ul = $('list');
    ul.textContent = '';
    for (const e of list.slice(0, 300)) {
      const li = el('li', 'item');
      const head = el('div', 'head');
      head.append(el('span', 'who', (e.kind === 'sticker' ? '🎟 ' : '') + e.author), el('span', 'amt', e.amountText));
      li.appendChild(head);
      if (e.message) li.appendChild(el('div', 'msg', e.message));
      li.appendChild(el('div', 'time', new Date(e.ts).toLocaleString()));
      ul.appendChild(li);
    }

    const empty = $('empty');
    empty.hidden = list.length > 0;
    if (!v) empty.textContent = state.videoId
      ? 'Waiting for Super Chats on this stream.'
      : 'No streams yet. Open a YouTube live stream with chat visible and Super Chats will appear here.';
    else if (!list.length) empty.textContent = v.entries.length ? 'No Super Chats match these filters.' : 'Waiting for Super Chats on this stream.';

    const none = !v || !list.length;
    $('csv').disabled = none;
    $('json').disabled = none;
    $('clear').disabled = !v;
  }

  function download(name, mime, content) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = el('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const fileBase = () => `super-chats-${state.videoId}`;
  const meta = () => ({ id: state.videoId, title: (current() || {}).title || '' });

  async function refresh() {
    state.videos = await SCMStorage.listVideos();
    // Keep the active tab's stream selected even before its first capture,
    // so its watching status is visible.
    if (!state.videos.some((v) => v.videoId === state.videoId) && state.videoId !== state.activeVideoId) {
      state.videoId = state.videos.length ? state.videos[0].videoId : state.activeVideoId;
    }
    state.status = await SCMStorage.loadStatus(state.videoId);
    state.usage = await SCMStorage.usage();
    renderVideoPicker();
    renderCurrencies();
    render();
  }

  async function init() {
    // Prefer the stream in the active tab; record its title for nicer labels.
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const id = tab && SCM.videoIdFromUrl(tab.url || '');
      if (id) {
        state.videoId = id;
        state.activeVideoId = id;
        // Fallback for popout chat, where the content script cannot see the stream title.
        const known = await SCMStorage.loadVideo(id);
        if (known.entries.length && !known.title) await SCMStorage.setTitle(id, SCM.cleanTitle(tab.title));
      }
    } catch (_) { /* no tab access: fall back to most recent stream */ }
    await refresh();

    $('video').addEventListener('change', async (e) => {
      state.videoId = e.target.value;
      state.status = await SCMStorage.loadStatus(state.videoId);
      renderCurrencies();
      render();
    });
    for (const id of ['query', 'min', 'currency', 'kind', 'sort']) $(id).addEventListener('input', render);
    $('csv').addEventListener('click', () => download(`${fileBase()}.csv`, 'text/csv;charset=utf-8', '﻿' + SCM.toCSV(filtered())));
    $('json').addEventListener('click', () => download(`${fileBase()}.json`, 'application/json', SCM.toJSON(filtered(), meta())));
    $('clear').addEventListener('click', async () => {
      const v = current();
      if (v && confirm(`Delete ${v.entries.length} saved Super Chats for this stream?`)) {
        await SCMStorage.deleteVideo(v.videoId);
        await refresh();
      }
    });

    // Live updates while the popup is open.
    chrome.storage.onChanged.addListener((_c, area) => {
      if (area !== 'local') return;
      clearTimeout(renderTimer);
      renderTimer = setTimeout(refresh, 250);
    });
  }

  init();
})();
