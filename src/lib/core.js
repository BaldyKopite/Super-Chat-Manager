/*
 * Super Chat Manager - core logic.
 *
 * Pure functions with no DOM or chrome.* access so they can be unit tested in
 * Node and shared by the content script and the popup. Exposed as
 * `globalThis.SCM` in the browser and via `module.exports` in Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SCM = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Longest prefixes first so "CA$" wins over "$".
  const SYMBOLS = [
    ['US$', 'USD'], ['CA$', 'CAD'], ['A$', 'AUD'], ['AU$', 'AUD'], ['NZ$', 'NZD'],
    ['HK$', 'HKD'], ['NT$', 'TWD'], ['MX$', 'MXN'], ['R$', 'BRL'], ['S$', 'SGD'],
    ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['￥', 'JPY'], ['₹', 'INR'],
    ['₩', 'KRW'], ['₱', 'PHP'], ['₽', 'RUB'], ['₺', 'TRY'], ['₪', 'ILS'],
    ['₫', 'VND'], ['฿', 'THB'], ['zł', 'PLN'], ['kr', 'SEK'], ['$', 'USD'],
  ];

  const MAX_ENTRIES_PER_VIDEO = 5000;

  /** Parse "1,234.56", "10,50", "1.234,56", "500" into a number (or NaN). */
  function parseNumber(text) {
    const s = String(text).replace(/[\s  ]/g, '');
    if (!/\d/.test(s)) return NaN;
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    let normalized;
    if (lastDot !== -1 && lastComma !== -1) {
      // Both present: whichever comes last is the decimal separator.
      const decimal = lastDot > lastComma ? '.' : ',';
      const thousands = decimal === '.' ? ',' : '.';
      normalized = s.split(thousands).join('').replace(decimal, '.');
    } else if (lastDot !== -1 || lastComma !== -1) {
      const sep = lastDot !== -1 ? '.' : ',';
      const parts = s.split(sep);
      const looksLikeThousands =
        parts.length > 2 || (parts.length === 2 && parts[1].length === 3 && parts[0].length <= 3 && parts[0] !== '0');
      normalized = looksLikeThousands ? parts.join('') : parts.join('.');
    } else {
      normalized = s;
    }
    const n = Number(normalized);
    return Number.isFinite(n) ? n : NaN;
  }

  /** "CA$5.00" -> { currency: 'CAD', value: 5, raw: 'CA$5.00' } */
  function parseAmount(raw) {
    const text = String(raw == null ? '' : raw).trim();
    const match = text.match(/\d[\d.,\s  ]*\d|\d/);
    if (!match) return { currency: '', value: NaN, raw: text };
    const value = parseNumber(match[0]);
    const label = (text.slice(0, match.index) + ' ' + text.slice(match.index + match[0].length)).trim();
    let currency = '';
    if (label) {
      const symbol = SYMBOLS.find(([s]) => label.includes(s));
      if (symbol) currency = symbol[1];
      else {
        const code = label.match(/[A-Za-z]{3}/);
        currency = code ? code[0].toUpperCase() : label.replace(/\s+/g, '');
      }
    }
    return { currency, value, raw: text };
  }

  /** Build a stored entry from raw scraped strings. Returns null if unusable. */
  function normalizeEntry(raw, now) {
    if (!raw || !raw.id) return null;
    const { currency, value } = parseAmount(raw.amountText);
    if (!Number.isFinite(value)) return null;
    return {
      id: String(raw.id),
      kind: raw.kind === 'sticker' ? 'sticker' : 'superchat',
      author: String(raw.author || '').trim() || 'Unknown',
      amountText: String(raw.amountText).trim(),
      amount: value,
      currency: currency || 'UNK',
      message: String(raw.message || '').trim(),
      ts: Number.isFinite(raw.ts) ? raw.ts : now == null ? Date.now() : now,
    };
  }

  /**
   * Whether a scraped entry looks fully hydrated. YouTube inserts the
   * renderer before its text, so an amount can appear before the author or
   * message. 'wait-author' should retry for the full hydration window;
   * 'wait-message' only briefly, since a Super Chat may legitimately have
   * no message. Stickers never carry a message.
   */
  function hydrationState(raw) {
    if (!raw || !String(raw.author || '').trim()) return 'wait-author';
    if (raw.kind !== 'sticker' && !String(raw.message || '').trim()) return 'wait-message';
    return 'ready';
  }

  /**
   * Merge new entries into an existing list by id, preserving order and the
   * cap. A repeat sighting of a known id fills in author/message that were
   * missing when it was first captured, instead of being dropped.
   */
  function mergeEntries(existing, incoming, cap) {
    const limit = cap || MAX_ENTRIES_PER_VIDEO;
    const byId = new Map(existing.map((e) => [e.id, e]));
    const merged = existing.slice();
    for (const e of incoming) {
      if (!e) continue;
      const known = byId.get(e.id);
      if (!known) {
        byId.set(e.id, e);
        merged.push(e);
      } else {
        const filled = { ...known };
        if ((!known.author || known.author === 'Unknown') && e.author && e.author !== 'Unknown') filled.author = e.author;
        if (!known.message && e.message) filled.message = e.message;
        if (filled.author !== known.author || filled.message !== known.message) {
          merged[merged.indexOf(known)] = filled;
          byId.set(e.id, filled);
        }
      }
    }
    return merged.length > limit ? merged.slice(merged.length - limit) : merged;
  }

  function filterEntries(entries, opts) {
    const { minAmount = 0, query = '', currency = '', kind = '' } = opts || {};
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (currency && e.currency !== currency) return false;
      if (kind && e.kind !== kind) return false;
      if (minAmount > 0 && e.amount < minAmount) return false;
      if (q && !(e.author.toLowerCase().includes(q) || e.message.toLowerCase().includes(q))) return false;
      return true;
    });
  }

  const SORTERS = {
    newest: (a, b) => b.ts - a.ts,
    oldest: (a, b) => a.ts - b.ts,
    amount: (a, b) => b.amount - a.amount || b.ts - a.ts,
    author: (a, b) => a.author.localeCompare(b.author) || b.ts - a.ts,
  };

  function sortEntries(entries, by) {
    return entries.slice().sort(SORTERS[by] || SORTERS.newest);
  }

  /** Totals per currency, rounded to cents. Currencies are never summed together. */
  function totalsByCurrency(entries) {
    const map = new Map();
    for (const e of entries) {
      const t = map.get(e.currency) || { currency: e.currency, total: 0, count: 0, max: 0 };
      t.total += e.amount;
      t.count += 1;
      t.max = Math.max(t.max, e.amount);
      map.set(e.currency, t);
    }
    return [...map.values()]
      .map((t) => ({ ...t, total: Math.round(t.total * 100) / 100 }))
      .sort((a, b) => b.total - a.total);
  }

  /** Top supporters per currency. */
  function topSupporters(entries, limit) {
    const map = new Map();
    for (const e of entries) {
      const key = e.author + '\u0000' + e.currency;
      const t = map.get(key) || { author: e.author, currency: e.currency, total: 0, count: 0 };
      t.total += e.amount;
      t.count += 1;
      map.set(key, t);
    }
    return [...map.values()]
      .map((t) => ({ ...t, total: Math.round(t.total * 100) / 100 }))
      .sort((a, b) => b.total - a.total)
      .slice(0, limit || 5);
  }

  /** Neutralise spreadsheet formula injection and quote per RFC 4180. */
  function csvCell(value) {
    let s = String(value == null ? '' : value);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(entries) {
    const header = ['time', 'type', 'author', 'amount', 'currency', 'display', 'message'];
    const rows = entries.map((e) =>
      [new Date(e.ts).toISOString(), e.kind, e.author, e.amount, e.currency, e.amountText, e.message].map(csvCell).join(',')
    );
    return [header.join(','), ...rows].join('\r\n') + '\r\n';
  }

  function toJSON(entries, meta) {
    return JSON.stringify({ video: meta || null, exportedAt: new Date().toISOString(), entries }, null, 2);
  }

  /** Extract a video id from a YouTube URL (watch, live_chat, shorts, live). */
  function videoIdFromUrl(url) {
    try {
      const u = new URL(url);
      const v = u.searchParams.get('v');
      if (v) return v;
      const m = u.pathname.match(/\/(?:live|shorts|embed)\/([\w-]{6,})/);
      return m ? m[1] : '';
    } catch (_) {
      return '';
    }
  }

  /** "(3) My Stream - YouTube" -> "My Stream". Generic chat-frame titles yield ''. */
  function cleanTitle(raw) {
    const t = String(raw == null ? '' : raw)
      .replace(/^\(\d+\)\s*/, '')
      .replace(/\s*-\s*YouTube$/i, '')
      .trim();
    return /^(live chat|top chat|youtube)?$/i.test(t) ? '' : t.slice(0, 200);
  }

  return {
    MAX_ENTRIES_PER_VIDEO,
    cleanTitle,
    parseNumber,
    parseAmount,
    normalizeEntry,
    hydrationState,
    mergeEntries,
    filterEntries,
    sortEntries,
    totalsByCurrency,
    topSupporters,
    toCSV,
    toJSON,
    videoIdFromUrl,
  };
});
