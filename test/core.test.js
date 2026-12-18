'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SCM = require('../src/lib/core.js');

test('parseNumber handles US, EU and thousands formats', () => {
  assert.equal(SCM.parseNumber('5.00'), 5);
  assert.equal(SCM.parseNumber('10,50'), 10.5);
  assert.equal(SCM.parseNumber('1,234.56'), 1234.56);
  assert.equal(SCM.parseNumber('1.234,56'), 1234.56);
  assert.equal(SCM.parseNumber('1,000'), 1000);
  assert.equal(SCM.parseNumber('500'), 500);
  assert.equal(SCM.parseNumber('1 234,50'), 1234.5);
  assert.ok(Number.isNaN(SCM.parseNumber('abc')));
});

test('parseAmount maps symbols and codes to currencies', () => {
  assert.deepEqual(SCM.parseAmount('$5.00'), { currency: 'USD', value: 5, raw: '$5.00' });
  assert.equal(SCM.parseAmount('CA$5.00').currency, 'CAD');
  assert.equal(SCM.parseAmount('A$20.00').currency, 'AUD');
  assert.equal(SCM.parseAmount('R$ 10,00').currency, 'BRL');
  assert.equal(SCM.parseAmount('€10,50').value, 10.5);
  assert.equal(SCM.parseAmount('¥500').currency, 'JPY');
  assert.equal(SCM.parseAmount('PLN 20.00').currency, 'PLN');
  assert.equal(SCM.parseAmount('CHF 5.00').currency, 'CHF');
  assert.ok(Number.isNaN(SCM.parseAmount('free').value));
});

test('normalizeEntry rejects unusable input and fills defaults', () => {
  assert.equal(SCM.normalizeEntry(null), null);
  assert.equal(SCM.normalizeEntry({ id: 'x', amountText: 'n/a' }), null);
  const e = SCM.normalizeEntry({ id: 'a', amountText: '$2.00', author: '  ', message: ' hi ' }, 1000);
  assert.equal(e.author, 'Unknown');
  assert.equal(e.message, 'hi');
  assert.equal(e.ts, 1000);
  assert.equal(e.kind, 'superchat');
});

test('mergeEntries dedupes by id and respects the cap', () => {
  const mk = (id) => ({ id, ts: 0 });
  const merged = SCM.mergeEntries([mk('a'), mk('b')], [mk('b'), mk('c')]);
  assert.deepEqual(merged.map((e) => e.id), ['a', 'b', 'c']);
  assert.deepEqual(SCM.mergeEntries(merged, [mk('d')], 3).map((e) => e.id), ['b', 'c', 'd']);
});

test('mergeEntries fills in author/message captured before hydration', () => {
  const early = { id: 'a', author: 'Unknown', message: '', ts: 1 };
  const late = { id: 'a', author: 'Ann', message: 'hi', ts: 2 };
  const merged = SCM.mergeEntries([early], [late]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].author, 'Ann');
  assert.equal(merged[0].message, 'hi');
  assert.equal(merged[0].ts, 1);
  // A later incomplete sighting never overwrites complete data.
  assert.equal(SCM.mergeEntries(merged, [early])[0].author, 'Ann');
});

test('hydrationState waits for author, briefly for message, never for stickers', () => {
  assert.equal(SCM.hydrationState({ kind: 'superchat', author: '', message: '' }), 'wait-author');
  assert.equal(SCM.hydrationState({ kind: 'superchat', author: 'Ann', message: '' }), 'wait-message');
  assert.equal(SCM.hydrationState({ kind: 'superchat', author: 'Ann', message: 'hi' }), 'ready');
  assert.equal(SCM.hydrationState({ kind: 'sticker', author: 'Ann', message: '' }), 'ready');
  assert.equal(SCM.hydrationState(null), 'wait-author');
});

const sample = [
  { id: '1', kind: 'superchat', author: 'Ann', amount: 5, currency: 'USD', amountText: '$5.00', message: 'hello', ts: 3 },
  { id: '2', kind: 'sticker', author: 'Bob', amount: 20, currency: 'USD', amountText: '$20.00', message: '', ts: 2 },
  { id: '3', kind: 'superchat', author: 'Ann', amount: 10, currency: 'EUR', amountText: '€10.00', message: 'Danke', ts: 1 },
];

test('filterEntries combines filters', () => {
  assert.equal(SCM.filterEntries(sample, { minAmount: 10 }).length, 2);
  assert.equal(SCM.filterEntries(sample, { query: 'ann' }).length, 2);
  assert.equal(SCM.filterEntries(sample, { query: 'danke' })[0].id, '3');
  assert.equal(SCM.filterEntries(sample, { currency: 'USD', kind: 'sticker' }).length, 1);
});

test('sortEntries supports each mode without mutating input', () => {
  assert.deepEqual(SCM.sortEntries(sample, 'amount').map((e) => e.id), ['2', '3', '1']);
  assert.deepEqual(SCM.sortEntries(sample, 'oldest').map((e) => e.id), ['3', '2', '1']);
  assert.deepEqual(SCM.sortEntries(sample, 'author').map((e) => e.author), ['Ann', 'Ann', 'Bob']);
  assert.equal(sample[0].id, '1');
});

test('totalsByCurrency never mixes currencies', () => {
  const totals = SCM.totalsByCurrency(sample);
  assert.deepEqual(totals.find((t) => t.currency === 'USD'), { currency: 'USD', total: 25, count: 2, max: 20 });
  assert.equal(totals.find((t) => t.currency === 'EUR').total, 10);
});

test('topSupporters groups by author and currency', () => {
  const top = SCM.topSupporters(sample, 2);
  assert.equal(top.length, 2);
  assert.equal(top[0].author, 'Bob');
});

test('toCSV quotes cells and blocks formula injection', () => {
  const csv = SCM.toCSV([
    { id: '1', kind: 'superchat', author: '=HYPERLINK("x")', amount: 5, currency: 'USD', amountText: '$5.00', message: 'a,b\n"c"', ts: 0 },
  ]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'time,type,author,amount,currency,display,message');
  assert.ok(lines[1].includes("\"'=HYPERLINK(\"\"x\"\")\""));
  assert.ok(csv.includes('"a,b\n""c"""'));
});

test('videoIdFromUrl handles watch, live_chat and shorts URLs', () => {
  assert.equal(SCM.videoIdFromUrl('https://www.youtube.com/watch?v=abc123XYZ_-'), 'abc123XYZ_-');
  assert.equal(SCM.videoIdFromUrl('https://www.youtube.com/live_chat?is_popout=1&v=vid12345'), 'vid12345');
  assert.equal(SCM.videoIdFromUrl('https://www.youtube.com/live/liveId12345'), 'liveId12345');
  assert.equal(SCM.videoIdFromUrl('not a url'), '');
});

test('cleanTitle strips YouTube chrome and ignores generic titles', () => {
  assert.equal(SCM.cleanTitle('(3) My Stream - YouTube'), 'My Stream');
  assert.equal(SCM.cleanTitle('Plain title'), 'Plain title');
  assert.equal(SCM.cleanTitle('Live chat'), '');
  assert.equal(SCM.cleanTitle(''), '');
  assert.equal(SCM.cleanTitle(null), '');
  assert.equal(SCM.cleanTitle('x'.repeat(500)).length, 200);
});
