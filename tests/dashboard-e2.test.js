// E2/E3: BS gama iz mark IV, net delta v % equityja, theta do expirijev, stress razredi, ukazi SKRIJ/SHOT
const test = require('node:test'); const assert = require('node:assert'); const C = require('../calc.js');
const now = Date.UTC(2026, 11, 10, 8, 30), T = c => (C.expTs(c) - now) / (365 * 864e5);
const items = [
  { kind: 'opt', base: 'BTC', lin: false, size: -0.2, K: 35000, cp: 'P', T: T('26MAR27'), iv: 0.72, F0: 48176 },
  { kind: 'opt', base: 'BTC', lin: false, size: -0.1, K: 30000, cp: 'P', T: T('25DEC26'), iv: 0.95, F0: 48176 },
  { kind: 'opt', base: 'ETH', lin: false, size: -1, K: 1000, cp: 'P', T: T('26MAR27'), iv: 0.8, F0: 1470 },
  { kind: 'fut', base: 'BTC', size: 2830, F0: 48176 }];
test('gama BS: vsota po pozicijah iz mark IV, brez zaokroževanja; samo opcije te valute', () => {
  const g = C.gammaBsSum(items, 'BTC'), ref = -0.2 * C.bsGamma(48176, 35000, items[0].T, 0.72) - 0.1 * C.bsGamma(48176, 30000, items[1].T, 0.95);
  assert.ok(Math.abs(g - ref) < 1e-15); assert.ok(g < 0 && Math.abs(g) < 1e-4 && Math.abs(g) > 1e-8, 'ni zaokrožena na 0');
  const g1 = C.gamma1(g, 48176); assert.ok(g1.coin < 0 && Math.abs(g1.coin) > 1e-5);
  assert.equal(C.gammaBsSum([], 'BTC'), null);
});
test('net delta v % equityja: 0.131 / 0.2395 = +55 %, skupaj long 155 %', () => {
  const p = C.deltaPct(0.131, 0.2395); assert.equal(Math.round(p.over), 55); assert.equal(Math.round(p.tot), 155);
  assert.equal(C.deltaPct(0.1, 0), null); assert.equal(C.deltaPct(null, 1), null);
});
test('theta do expirijev: opcija, ki poteče prej kot v 30 dneh, prispeva vso preostalo vrednost', () => {
  const it = { kind: 'opt', base: 'BTC', size: -1, K: 45000, cp: 'P', T: 5 / 365, iv: 0.7, F0: 48000 };
  const v = C.bsUsd(48000, 45000, 5 / 365, 0.7, 'P'); assert.ok(Math.abs(C.theta30([it], 'BTC') - v) < 1e-9);
  assert.ok(C.theta30(items, 'BTC') > 0, 'short opcije: pozitiven zaslužek');
});
test('stress mreža in razredi: <55 siva, 55–80 rumena, 80–100 rdeča, ≥100 LIKV', () => {
  assert.deepEqual(C.STRESS_P, [-90, -70, -50, -40, -30, -15, 0, 15, 30, 50, 100]); assert.deepEqual(C.STRESS_V, [-80, -40, 0, 40, 80]);
  assert.equal(C.stressCls(18, 80, 100), 'g'); assert.equal(C.stressCls(57, 80, 100), 'y'); assert.equal(C.stressCls(85, 80, 100), 'r');
  assert.equal(C.stressCls(100, 80, 100), 'L'); assert.equal(C.stressCls(Infinity, 80, 100), 'L');
  assert.equal(C.stressDv(73.3, -80), 73.3 * -0.8); assert.equal(C.stressDv(0, 40), 0);
});
test('ukaza SKRIJ in SHOT', () => {
  assert.equal(C.parseCmd('skrij').t, 'priv'); assert.equal(C.parseCmd('SHOT').t, 'shot');
});
