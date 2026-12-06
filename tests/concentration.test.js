// koncentracija opcij: delež |delta| in |vega| po expiryju in striku, opozorila nad pragom
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

const P = [
  { instrument_name: 'BTC-26DEC26-120000-C', size: -2, delta: -0.30, vega: -150 },
  { instrument_name: 'BTC-26DEC26-110000-C', size: -1, delta: -0.30, vega: -50 },
  { instrument_name: 'BTC-30JAN27-120000-C', size: -1, delta: -0.20, vega: -200 },
  { instrument_name: 'BTC_USDC-26DEC26-90000-P', size: -1, delta: 0.20, vega: -100 },
  { instrument_name: 'BTC-PERPETUAL', size: 50000, delta: 0.5 },              // ni opcija
  { instrument_name: 'ETH-26DEC26-4000-C', size: -10, delta: -2, vega: -80 }, // druga valuta
];

test('deleži po expiryju in striku', () => {
  const c = C.concAgg(P, 'BTC');
  assert.equal(c.n, 4); near(c.D, 1.0, 1e-12); near(c.V, 500, 1e-12);
  const e = Object.fromEntries(c.exp.map(x => [x.k, x]));
  near(e['26DEC26'].pd, 80, 1e-9); near(e['26DEC26'].pv, 60, 1e-9);
  near(e['30JAN27'].pd, 20, 1e-9); near(e['30JAN27'].pv, 40, 1e-9);
  assert.equal(c.exp[0].k, '26DEC26');
  const k = Object.fromEntries(c.strike.map(x => [x.k, x]));
  near(k[120000].pd, 50, 1e-9); near(k[120000].pv, 70, 1e-9);
  near(k[90000].pd, 20, 1e-9);
  assert.equal(c.exp[0].ts, Date.UTC(2026, 11, 26, 8));
});

test('opozorila: privzeto 50 % expiry, 35 % strike', () => {
  const w = C.concWarn(C.concAgg(P, 'BTC'), { exp: 50, k: 35 });
  const keys = w.map(x => x.t + ':' + x.k).sort();
  assert.deepEqual(keys, ['exp:26DEC26', 'strike:120000']);
  const s = w.find(x => x.t === 'strike'); assert.deepEqual(s.by, ['|Δ| 50 %', 'vega 70 %']);
  assert.equal(C.concWarn(C.concAgg(P, 'BTC'), { exp: 90, k: 90 }).length, 0);
});

test('ena sama opcija ali brez opcij -> brez opozoril', () => {
  assert.equal(C.concWarn(C.concAgg(P, 'ETH'), { exp: 50, k: 35 }).length, 0);
  const c = C.concAgg([], 'BTC'); assert.equal(c.n, 0); assert.equal(C.concWarn(c, { exp: 50, k: 35 }).length, 0);
});
