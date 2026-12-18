/**
 * SuperChat Manager 2.0 — shared constants, types, settings & money helpers.
 *
 * This file is an ES module imported by every page that supports modules:
 * background.js (service worker), sidepanel.js, obs-source.js and recap.js.
 * content.js is deliberately a plain, dependency-free script (see its header
 * comment) and carries its own small copies of the parse/format helpers so it
 * never needs a bundler or module loader.
 */

/* ------------------------------------------------------------------ *
 * Event types
 * ------------------------------------------------------------------ */

export const EVENT_TYPES = {
  superchat: {
    label: 'Super Chat',
    short: 'SC',
    kind: 'paid',          // paid = counts towards $ revenue
    color: '#00e5ff',      // cyan
    icon: '💬',
  },
  supersticker: {
    label: 'Super Sticker',
    short: 'SS',
    kind: 'paid',
    color: '#ff00ff',      // magenta
    icon: '🖼️',
  },
  superthanks: {
    label: 'Super Thanks',
    short: 'ST',
    kind: 'paid',
    color: '#ffd60a',      // yellow
    icon: '❤️',
  },
  membership: {
    label: 'Membership',
    short: 'M',
    kind: 'membership',    // no per-event $ known
    color: '#00ff9d',      // green
    icon: '⭐',
  },
  gift: {
    label: 'Gift',
    short: 'G',
    kind: 'paid',          // the buyer pays real money
    color: '#ff5c00',      // orange
    icon: '🎁',
  },
  giftredemption: {
    label: 'Gift Redemption',
    short: 'GR',
    kind: 'membership',    // redemption, no $ for the redeemer
    color: '#ff9f0a',      // amber
    icon: '🎟️',
  },
  chat: {
    label: 'Chat',
    short: 'C',
    kind: 'chat',
    color: '#8a93a6',
    icon: '💬',
  },
};

/** Event types that are "actionable" — tracked for unread/badges/notifications. */
export const ACTIONABLE_TYPES = Object.keys(EVENT_TYPES).filter((t) => EVENT_TYPES[t].kind !== 'chat');

/** Event types that carry real money (used for revenue & donor totals). */
export const PAID_TYPES = ['superchat', 'supersticker', 'superthanks', 'gift'];

/** Event types shown in the "Super Chats" tab. */
export const SUPERCHAT_TAB_TYPES = ['superchat', 'supersticker', 'superthanks'];

/** Event types shown in the "Memberships" tab. */
export const MEMBERSHIP_TAB_TYPES = ['membership', 'gift', 'giftredemption'];

/* ------------------------------------------------------------------ *
 * Storage keys (chrome.storage.local unless noted)
 * ------------------------------------------------------------------ */

export const STORAGE = {
  sessions: 'scm.sessions',       // array of session objects, newest first (≤ LIMITS.sessions)
  current: 'scm.current',         // { sessionId, videoId, tabId, lastHeartbeat, chatMode }
  donors: 'scm.donors',           // all-time donor ledger: { [normalized name]: donor }
  settings: 'scm.settings',       // user settings
  ui: 'scm.ui',                   // side panel UI prefs (selected session, tab, filters)
  meta: 'scm.meta',               // install/version metadata
  seenKeys: 'scm.seenKeys',       // chrome.storage.session — dedupe ring buffer
  latestEvent: 'scm.latestEvent', // last monetized event — OBS overlay fallback channel
};

/* ------------------------------------------------------------------ *
 * Limits / budgets
 * ------------------------------------------------------------------ */

export const LIMITS = {
  sessions: 25,               // max stored sessions (oldest dropped)
  chatPerSession: 500,        // plain chat cap per session
  paidPerSession: 5000,       // paid events cap per session
  totalEvents: 60000,         // hard global cap across all sessions (storage safety)
  heartbeatStaleMs: 20000,    // no heartbeat for this long -> "disconnected"
  sessionStaleMs: 15 * 60 * 1000, // no heartbeat for this long -> mark session ended
  seenKeysMax: 3000,          // dedupe ring buffer size
  seenKeyTtlMs: 3 * 60 * 1000,    // dedupe keys expire after this
};

/* ------------------------------------------------------------------ *
 * Default settings
 * ------------------------------------------------------------------ */

export const DEFAULT_SETTINGS = {
  soundEnabled: true,
  soundVolume: 0.7,
  soundMinAmount: 0,
  soundTypes: { superchat: true, supersticker: true, superthanks: true, membership: true, gift: true, giftredemption: false },

  notifyEnabled: true,
  notifyMinAmount: 0,
  notifyTypes: { superchat: true, supersticker: true, superthanks: true, membership: true, gift: true, giftredemption: false },

  badgeMode: 'count',            // 'count' | 'amount'

  feedDefaultView: 'highlights', // 'highlights' | 'all' | 'chat'

  overlayEnabled: true,
  overlayDuration: 8000,         // ms a card stays on the OBS overlay
  overlayReplayOnOpen: true,     // show current unread events when overlay opens
  chromaColor: '#0000ff',        // chroma key color (blue — see README "OBS overlay")
};

/* ------------------------------------------------------------------ *
 * Currency parsing / formatting
 *
 * YouTube renders amounts as strings like "$5.00", "¥1,000", "€12,50",
 * "R$ 25.00", "AU$5.00", "₹ 79".  We map the symbol to an ISO currency
 * code and normalize the number into a float.
 * ------------------------------------------------------------------ */

const CURRENCY_BY_TOKEN = [
  // multi-character tokens first (longest match wins)
  ['US$', 'USD'], ['AU$', 'AUD'], ['A$', 'AUD'], ['CA$', 'CAD'], ['C$', 'CAD'],
  ['NZ$', 'NZD'], ['HK$', 'HKD'], ['S$', 'SGD'], ['MX$', 'MXN'], ['R$', 'BRL'],
  ['kr', 'SEK'],
  // single-symbol tokens
  ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['₹', 'INR'],
  ['₩', 'KRW'], ['₺', 'TRY'], ['₽', 'RUB'], ['₱', 'PHP'], ['฿', 'THB'],
  ['₫', 'VND'], ['₪', 'ILS'], ['₦', 'NGN'], ['₴', 'UAH'],
];

// Currencies some locales render as a SUFFIX after the number (e.g. Swedish
// "50 kr" for SEK, or "DKK"/"NOK"). The prefix scan above silently dropped
// these, losing real Super Chats/Stickers — Tier 2 of parseAmount recovers
// them. Each entry maps its ISO code (or the "kr" shorthand) to its code.
const SUFFIX_TOKENS = [
  ['kr', 'SEK'], ['SEK', 'SEK'],
  ['DKK', 'DKK'], ['NOK', 'NOK'], ['PLN', 'PLN'], ['HUF', 'HUF'],
  ['CZK', 'CZK'], ['RON', 'RON'], ['BGN', 'BGN'], ['ISK', 'ISK'], ['ZAR', 'ZAR'],
];

const SYMBOL_BY_CURRENCY = {
  USD: '$', EUR: '€', GBP: '£', JPY: '¥', INR: '₹', KRW: '₩', TRY: '₺',
  RUB: '₽', BRL: 'R$', AUD: 'A$', CAD: 'C$', NZD: 'NZ$', HKD: 'HK$',
  SGD: 'S$', MXN: 'MX$', PHP: '₱', THB: '฿', VND: '₫', ILS: '₪',
  NGN: '₦', UAH: '₴', SEK: 'kr',
};

/** Currencies that don't use decimals. */
const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'PYG']);

/**
 * Parse a YouTube amount string like "$12.50", "€1.999,99" or "¥500".
 * @returns {{ value: number, currency: string, symbol: string, raw: string } | null}
 */
/**
 * Normalize a numeric string that may carry thousands/decimal separators
 * (YouTube uses 1,234.56 in most locales but 1.234,56 in some). When both
 * separators appear the last one is the decimal; when only a comma appears and
 * it's followed by 1-2 digits it's a decimal, otherwise it's a thousands
 * separator. Returns NaN if the result isn't finite.
 */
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

export function parseAmount(text) {
  const raw = (text || '').trim();
  if (!raw) return null;

  let currency = null;
  let symbol = null;
  let numStr = '';

  // Tier 1: currency SYMBOL/PREFIX (most locales: "$5", "€12", "R$ 25").
  for (const [token, code] of CURRENCY_BY_TOKEN) {
    if (raw.startsWith(token)) {
      currency = code;
      symbol = token;
      numStr = raw.slice(token.length).trim().replace(/\s+/g, '');
      break;
    }
  }

  // Tier 2: currency CODE SUFFIX (e.g. Swedish "50 kr" / "50 SEK", "DKK",
  // "NOK"). Some locales render the ISO code AFTER the amount; the prefix scan
  // misses these and was silently dropping real Super Chats/Stickers. Only
  // accept when a digit precedes the code so ordinary words can't fake a match.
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

/**
 * Format a number + currency code into a display string, e.g. (12.5, 'USD') -> "$12.50".
 */
export function formatMoney(value, currency = 'USD') {
  const symbol = SYMBOL_BY_CURRENCY[currency] || (currency ? currency + ' ' : '');
  const maxFrac = ZERO_DECIMAL.has(currency) ? 0 : 2;
  const fixed = Number(value || 0).toLocaleString('en-US', {
    minimumFractionDigits: maxFrac ? 2 : 0,
    maximumFractionDigits: maxFrac,
  });
  return symbol + fixed;
}

/**
 * Sum per-currency amounts into a { [currency]: value } map.
 * Defensive: returns {} for null/undefined/non-array input.
 */
export function sumByCurrency(amounts) {
  const totals = {};
  if (!Array.isArray(amounts)) return totals;
  for (const a of amounts) {
    if (!a || typeof a.value !== 'number') continue;
    const code = a.currency || 'USD';
    totals[code] = (totals[code] || 0) + a.value;
  }
  return totals;
}

/** Pick the "primary" currency from a totals map (the one with the highest sum). */
export function primaryCurrency(totals) {
  let best = 'USD';
  let bestValue = -1;
  for (const [code, value] of Object.entries(totals || {})) {
    if (value > bestValue) {
      bestValue = value;
      best = code;
    }
  }
  return best;
}

/**
 * Sort supporters (donor-ish aggregates) by total paid, using the primary
 * currency of the set as the comparison base. Mixed-currency sessions compare
 * raw numeric totals, which is imperfect — documented limitation.
 */
export function sortSupporters(list, totals) {
  if (!Array.isArray(list)) return [];
  const primary = primaryCurrency(totals);
  // Value used for ranking: prefer the globally-dominant currency when a donor
  // has it; otherwise use that donor's own primary currency so a donor who only
  // gave in a secondary currency isn't wrongly demoted to 0 (old behaviour).
  // Keeps the documented mixed-currency imperfection (raw numeric, no FX) but no
  // longer mis-ranks donors who simply never paid in the top currency.
  const donorValue = (d) => {
    if (!d.totals) return d.value || 0;
    if (d.totals[primary] != null) return d.totals[primary];
    const own = primaryCurrency(d.totals);
    return d.totals[own] || 0;
  };
  return [...list].sort((a, b) => donorValue(b) - donorValue(a));
}

/**
 * Normalize a display name into a stable merge key for the donor ledger.
 * Donor identity is by display name (YouTube live chat exposes no per-message
 * channel id), so the same supporter rendered slightly differently must
 * collapse to one entry. Lowercase + NFKC-normalize (unifies fullwidth/halfwidth
 * and compatibility forms) + collapse whitespace + strip punctuation, so
 * "Alex!", "alex.", and "Alex  Smith" all merge — but diacritics are kept
 * ("José" vs "Jose" may be different people).
 */
export function normalizeName(name) {
  if (!name) return '';
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .trim();
}
