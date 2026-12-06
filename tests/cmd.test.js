// ukazna vrstica Dashboard looka: razčlenjevanje ukazov in iskanje expiryja v option chainu
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');

test('prazno in pomoč', () => {
  assert.deepEqual(C.parseCmd(''), { t: 'none' });
  assert.deepEqual(C.parseCmd('   '), { t: 'none' });
  assert.equal(C.parseCmd('help').t, 'help');
  assert.equal(C.parseCmd('HELP').t, 'help');
  assert.equal(C.parseCmd('?').t, 'help');
});

test('coin, način, izvoz (neobčutljivo na velike/male črke)', () => {
  assert.deepEqual(C.parseCmd('btc'), { t: 'coin', coin: 'BTC' });
  assert.deepEqual(C.parseCmd(' Eth '), { t: 'coin', coin: 'ETH' });
  assert.deepEqual(C.parseCmd('tv'), { t: 'mode', mode: 'tv' });
  assert.deepEqual(C.parseCmd('Dash'), { t: 'mode', mode: 'dash' });
  assert.deepEqual(C.parseCmd('export'), { t: 'export' });
});

test('fokus panelov', () => {
  for (const [c, p] of [['RISK', 'risk'], ['radar', 'radar'], ['pt', 'pt'], ['Chain', 'chain'], ['fund', 'fund'], ['graf', 'chart']])
    assert.deepEqual(C.parseCmd(c), { t: 'focus', panel: p }, c);
});

test('PT SELL 0.2 C99000 13DEC', () => {
  assert.deepEqual(C.parseCmd('PT SELL 0.2 C99000 13DEC'),
    { t: 'pt', dir: 'sell', amt: 0.2, perp: false, cp: 'C', K: 99000, day: 13, mon: 'DEC', yy: null });
});

test('PT BUY 1 P84000 27DEC, male črke, vejica, K, obrnjen vrstni red, leto', () => {
  const a = C.parseCmd('pt buy 1 p84000 27dec');
  assert.equal(a.dir, 'buy'); assert.equal(a.amt, 1); assert.equal(a.cp, 'P'); assert.equal(a.K, 84000); assert.equal(a.day, 27);
  const b = C.parseCmd('PT  S  0,5  27DEC26  99K C');
  assert.equal(b.t, 'err'); // "99K" brez C/P in ločen "C" ni strike
  const c = C.parseCmd('PT S 0,5 27DEC26 99KC');
  assert.equal(c.t, 'pt'); assert.equal(c.amt, 0.5); assert.equal(c.K, 99000); assert.equal(c.cp, 'C'); assert.equal(c.yy, '26');
  const d = C.parseCmd('PT KUPI 2 5JAN C4000');
  assert.equal(d.dir, 'buy'); assert.equal(d.day, 5); assert.equal(d.mon, 'JAN'); assert.equal(d.K, 4000);
});

test('PT PERP', () => {
  const p = C.parseCmd('PT BUY 10000 PERP');
  assert.equal(p.t, 'pt'); assert.equal(p.perp, true); assert.equal(p.amt, 10000);
  assert.equal(C.parseCmd('PT BUY 10000 PERP C99000').t, 'err');
});

test('napake PT in neznan ukaz', () => {
  assert.match(C.parseCmd('PT 0.2 C99000 13DEC').msg, /smer/);
  assert.match(C.parseCmd('PT SELL x C99000 13DEC').msg, /količina/);
  assert.match(C.parseCmd('PT SELL 0 C99000 13DEC').msg, /količina/);
  assert.match(C.parseCmd('PT SELL 0.2 13DEC').msg, /strike/);
  assert.match(C.parseCmd('PT SELL 0.2 C99000').msg, /expiry/);
  assert.match(C.parseCmd('PT SELL 0.2 C99000 13XYZ').msg, /ne razumem/);
  assert.match(C.parseCmd('PT SELL 0.2 C99000 32DEC').msg, /ne razumem/);
  const u = C.parseCmd('foo bar');
  assert.equal(u.t, 'err'); assert.match(u.msg, /Neznan ukaz/);
  assert.equal(C.parseCmd('BTC ETH').t, 'err');
});

test('resolveExp: najbližji prihodnji expiry, z letom natančno, sicer null', () => {
  const codes = ['6DEC26', '13DEC26', '27DEC26', '13DEC27', '26MAR27'];
  const now = Date.UTC(2026, 11, 6, 12); // 6. dec 2026 12:00 UTC (6DEC26 je že potekel ob 08:00)
  assert.equal(C.resolveExp(C.parseCmd('PT SELL 1 C1 13DEC'), codes, now), '13DEC26');
  assert.equal(C.resolveExp(C.parseCmd('PT SELL 1 C1 13DEC27'), codes, now), '13DEC27');
  assert.equal(C.resolveExp(C.parseCmd('PT SELL 1 C1 6DEC'), codes, now), null);
  assert.equal(C.resolveExp(C.parseCmd('PT SELL 1 C1 06DEC26'), codes, now), null); // z letom, a že potekel
  assert.equal(C.resolveExp(C.parseCmd('PT SELL 1 C1 14DEC'), codes, now), null);
  const later = Date.UTC(2026, 11, 20);
  assert.equal(C.resolveExp(C.parseCmd('PT SELL 1 C1 13DEC'), codes, later), '13DEC27');
  assert.equal(C.resolveExp(null, codes, now), null);
});
