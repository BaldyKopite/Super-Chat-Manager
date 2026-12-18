/**
 * SuperChat Manager 2.0 — stream recap generator.
 *
 * Renders a shareable 1080×1350 PNG (4:5, good for community posts) from
 * already-tracked data, plus a plain-text summary. Fully client-side —
 * nothing is uploaded anywhere.
 *
 * Avatar images are drawn cross-origin; if YouTube's avatar CDN ever blocks
 * anonymous reads for a specific image, that row falls back to a colored
 * initial instead of failing the whole recap.
 */

import { EVENT_TYPES, formatMoney, primaryCurrency } from './shared/constants.js';

const W = 1080;
const H = 1350;

/* ------------------------------------------------------------------ *
 * Canvas helpers
 * ------------------------------------------------------------------ */

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx, text, maxWidth, maxLines) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length >= maxLines) break;
    } else {
      line = test;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

/** Draw a circular avatar (or a colored initial fallback). Returns row height used. */
async function drawAvatar(ctx, x, y, size, supporter) {
  const r = size / 2;
  const cx = x + r;
  const cy = y + r;

  const initial = (supporter.name || '?').charAt(0).toUpperCase();
  const hue = Math.abs(hash(supporter.name || '')) % 360;

  // Fallback circle + initial.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = `hsl(${hue}, 70%, 38%)`;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${Math.round(size * 0.42)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initial, cx, cy + 1);
  ctx.restore();

  if (!supporter.avatar) return;

  try {
    const img = await loadImage(supporter.avatar);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, cx - r, cy - r, size, size);
    ctx.restore();
  } catch (_) { /* keep the initial fallback */ }

  // Ring stroke for polish.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,255,255,.25)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
    setTimeout(() => reject(new Error('avatar timeout')), 5000);
  });
}

function hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return h;
}

/* ------------------------------------------------------------------ *
 * Main renderer
 * ------------------------------------------------------------------ */

/**
 * @param {object} input
 *   title       — stream title
 *   dateLabel   — human date string
 *   totalLabel  — formatted total revenue, e.g. "$1,234.56"
 *   totals      — { [currency]: value }
 *   counts      — { [eventType]: n }
 *   supporters  — [{ name, avatar, totals, counts }] (≤5)
 *   footer      — footer text
 * @returns {Promise<string>} PNG data URL
 */
export async function generateRecapImage(input) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  /* Background — deep gradient with a soft neon glow. */
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0e1424');
  bg.addColorStop(0.5, '#0b0f1a');
  bg.addColorStop(1, '#131226');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle radial glow behind the total.
  const glow = ctx.createRadialGradient(W / 2, 300, 40, W / 2, 300, 500);
  glow.addColorStop(0, 'rgba(0,229,255,0.16)');
  glow.addColorStop(1, 'rgba(0,229,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 500);

  const PAD = 72;

  /* Brand chip. */
  ctx.save();
  roundRect(ctx, PAD, 56, 340, 56, 28);
  const brandGrad = ctx.createLinearGradient(PAD, 56, PAD + 340, 56);
  brandGrad.addColorStop(0, '#00e5ff');
  brandGrad.addColorStop(1, '#ff00ff');
  ctx.fillStyle = brandGrad;
  ctx.fill();
  ctx.fillStyle = '#0b0f1a';
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('STREAM RECAP', PAD + 24, 84);
  ctx.restore();

  /* Title — wrapped, up to 3 lines. */
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 58px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const titleLines = wrapText(ctx, input.title || 'Stream Recap', W - PAD * 2, 3);
  let y = 150;
  for (const line of titleLines) {
    ctx.fillText(line, PAD, y);
    y += 72;
  }

  /* Date. */
  ctx.fillStyle = '#8a93a6';
  ctx.font = '32px system-ui, sans-serif';
  ctx.fillText(input.dateLabel || '', PAD, y + 8);

  /* Total revenue — big. */
  y = 420;
  ctx.fillStyle = '#8a93a6';
  ctx.font = '28px system-ui, sans-serif';
  ctx.fillText('TOTAL RAISED', PAD, y);
  y += 62;
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 96px system-ui, sans-serif';
  ctx.fillText(input.totalLabel || formatMoney(0, 'USD'), PAD, y);
  y += 30;

  // Per-currency breakdown under the total, when more than one currency.
  const codes = Object.keys(input.totals || {});
  if (codes.length > 1) {
    ctx.fillStyle = '#8a93a6';
    ctx.font = '28px system-ui, sans-serif';
    const parts = codes.map((c) => `${formatMoney(input.totals[c], c)} ${c}`).join('  ·  ');
    ctx.fillText(parts, PAD, y);
    y += 60;
  } else {
    y += 60;
  }

  /* Event-type tally chips. */
  const chips = Object.entries(EVENT_TYPES)
    .filter(([t, m]) => m.kind !== 'chat' && (input.counts?.[t] || 0) > 0)
    .map(([t, m]) => ({ type: t, meta: m, n: input.counts[t] }));

  if (chips.length) {
    let cx = PAD;
    const cy = y;
    for (const chip of chips) {
      const text = `${chip.n} ${chip.meta.label.toUpperCase()}`;
      ctx.font = 'bold 26px system-ui, sans-serif';
      const tw = ctx.measureText(text).width;
      const pw = tw + 48;
      ctx.save();
      roundRect(ctx, cx, cy, pw, 58, 29);
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fill();
      ctx.strokeStyle = chip.meta.color;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = chip.meta.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, cx + 24, cy + 31);
      ctx.restore();
      cx += pw + 18;
    }
    y += 110;
  } else {
    y += 70;
  }

  /* Divider. */
  y += 20;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, y);
  ctx.lineTo(W - PAD, y);
  ctx.stroke();
  ctx.restore();
  y += 56;

  /* Top supporters. */
  ctx.fillStyle = '#8a93a6';
  ctx.font = '28px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('TOP SUPPORTERS', PAD, y);
  y += 48;

  const rows = (input.supporters || []).slice(0, 5);
  if (!rows.length) {
    ctx.fillStyle = '#8a93a6';
    ctx.font = '32px system-ui, sans-serif';
    ctx.fillText('No supporters yet.', PAD, y + 20);
  }

  const rowH = 128;
  for (let i = 0; i < rows.length; i++) {
    const s = rows[i];
    const ry = y + i * rowH;

    // Rank badge.
    ctx.save();
    ctx.beginPath();
    ctx.arc(PAD + 28, ry + 34, 28, 0, Math.PI * 2);
    ctx.fillStyle = i === 0 ? '#ffd60a' : 'rgba(255,255,255,0.10)';
    ctx.fill();
    ctx.fillStyle = i === 0 ? '#0b0f1a' : '#e8edf7';
    ctx.font = 'bold 30px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), PAD + 28, ry + 36);
    ctx.restore();

    // Avatar.
    await drawAvatar(ctx, PAD + 76, ry, 68, s);

    // Name + detail.
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(truncate(ctx, s.name || 'Unknown', 500), PAD + 176, ry + 42);

    const n = Object.values(s.counts || {}).reduce((a, b) => a + b, 0);
    ctx.fillStyle = '#8a93a6';
    ctx.font = '26px system-ui, sans-serif';
    ctx.fillText(`${n} event${n === 1 ? '' : 's'}`, PAD + 176, ry + 84);

    // Amount on the right.
    const total = formatMoney(totalValue(s.totals), primaryCurrency(s.totals));
    ctx.font = 'bold 38px system-ui, sans-serif';
    ctx.textAlign = 'right';
    const tw = ctx.measureText(total).width;
    ctx.save();
    roundRect(ctx, W - PAD - tw - 44, ry + 8, tw + 44, 52, 26);
    ctx.fillStyle = 'rgba(255,214,10,0.14)';
    ctx.fill();
    ctx.strokeStyle = '#ffd60a';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#ffd60a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(total, W - PAD - tw / 2 - 22, ry + 34);
    ctx.restore();
  }

  /* Footer. */
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.font = '26px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('Generated with ' + (input.footer || 'SuperChat Manager'), W / 2, H - 60);

  return canvas.toDataURL('image/png');
}

function truncate(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let t = text;
  while (t.length && ctx.measureText(t + '…').width > maxWidth) t = t.slice(0, -1);
  return t + '…';
}

function totalValue(totals) {
  const primary = primaryCurrency(totals);
  return totals[primary] || 0;
}

/* ------------------------------------------------------------------ *
 * Text summary
 * ------------------------------------------------------------------ */

export function generateRecapText(input) {
  const lines = [];
  lines.push(`📊 STREAM RECAP — ${input.title || 'Untitled'}`);
  lines.push(input.dateLabel || '');
  lines.push('');
  lines.push(`Total raised: ${input.totalLabel || formatMoney(0, 'USD')}`);

  const tally = Object.entries(EVENT_TYPES)
    .filter(([t, m]) => m.kind !== 'chat' && (input.counts?.[t] || 0) > 0)
    .map(([t, m]) => `${m.label}: ${input.counts[t]}`);
  if (tally.length) {
    lines.push('');
    lines.push(...tally);
  }

  const rows = (input.supporters || []).slice(0, 5);
  if (rows.length) {
    lines.push('');
    lines.push('Top supporters:');
    rows.forEach((s, i) => {
      const n = Object.values(s.counts || {}).reduce((a, b) => a + b, 0);
      lines.push(`${i + 1}. ${s.name} — ${formatMoney(totalValue(s.totals), primaryCurrency(s.totals))} (${n} event${n === 1 ? '' : 's'})`);
    });
  }

  lines.push('');
  lines.push('Generated with SuperChat Manager.');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ *
 * Download helpers
 * ------------------------------------------------------------------ */

export function downloadDataUrl(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function downloadText(text, filename) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
