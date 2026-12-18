'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

let C;
test.before(async () => {
  C = await import(pathToFileURL(path.join(__dirname, '..', 'code', 'shared', 'constants.js')).href);
});

test('parseAmount maps symbols and codes to currencies', () => {
  assert.deepEqual(C.parseAmount('$5.00'), { value: 5, currency: 'USD', symbol: '$', raw: '$5.00' });
  assert.equal(C.parseAmount('CA$5.00').currency, 'CAD');
  assert.equal(C.parseAmount('A$20.00').currency, 'AUD');
  assert.equal(C.parseAmount('€10,50').value, 10.5);
  assert.equal(C.parseAmount('¥500').currency, 'JPY');
  assert.equal(C.parseAmount('50 SEK').currency, 'SEK');
  assert.equal(C.parseAmount('free'), null);
  assert.equal(C.parseAmount(''), null);
});

test('sumByCurrency never mixes currencies', () => {
  const totals = C.sumByCurrency([
    { value: 5, currency: 'USD' },
    { value: 20, currency: 'USD' },
    { value: 10, currency: 'EUR' },
    null,
    { value: 'x', currency: 'USD' },
  ]);
  assert.deepEqual(totals, { USD: 25, EUR: 10 });
  assert.deepEqual(C.sumByCurrency(null), {});
});

test('formatMoney uses symbols and zero-decimal currencies', () => {
  assert.equal(C.formatMoney(12.5, 'USD'), '$12.50');
  assert.equal(C.formatMoney(500, 'JPY'), '¥500');
});

test('event type groupings cover the store feature set', () => {
  assert.ok(C.SUPERCHAT_TAB_TYPES.includes('superthanks'));
  assert.ok(C.MEMBERSHIP_TAB_TYPES.includes('giftredemption'));
  assert.ok(!C.ACTIONABLE_TYPES.includes('chat'));
});
