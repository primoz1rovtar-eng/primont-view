// margin-call nivo (riskModel) na sintetičnih portfeljih: primerjava z analitično rešitvijo in z bisekcijo
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');
const STEP = 0.0025; // riskModel išče z linearnim korakom 0,25 % cene

function bisect(f, lo, hi, it = 100) { // f(lo) < 0 <= f(hi) ali obratno
  let flo = f(lo);
  for (let i = 0; i < it; i++) { const mid = (lo + hi) / 2, fm = f(mid); if ((fm < 0) === (flo < 0)) { lo = mid; flo = fm } else hi = mid }
  return (lo + hi) / 2;
}
const inStep = (found, root, dir, msg) => {
  // iskanje gre od m = 1 v smeri dir in vrne prvi m, kjer je MM ≥ nivo -> največ en korak čez koren
  assert.ok(found != null, msg + ': ni najdeno');
  const d = dir < 0 ? root - found : found - root;
  assert.ok(d >= -1e-9 && d <= STEP + 1e-9, `${msg}: najdeno ${found}, koren ${root}`);
};

test('linearni USDC perp: analitična likvidacija', () => {
  const now = Date.UTC(2026, 11, 6);
  const it = C.riskItem({ instrument_name: 'BTC_USDC-PERPETUAL', size: 1 }, {}, { BTC: 100000 }, now);
  assert.equal(it.kind, 'fut'); assert.equal(it.lin, true); assert.equal(it.settle, 'USDC');
  const M = { items: [it], eq: { USDC: 60000 }, px: { USDC: 1 }, other: 0, mm0: 5000, scope: new Set(['USDC']), eb: 1, vs: 50 };
  const r = C.riskModel(M);
  // equity(m) = 60000 + 100000(m−1); MM(m) = 5000·m  (k umerjen na najslabši šok −15 %)
  const root = lvl => lvl * (60000 - 100000) / (5000 - lvl * 100000);
  inStep(r.dn100, root(1), -1, 'MM 100 %');
  inStep(r.dn80, root(0.8), -1, 'MM 80 %');
  assert.equal(r.up100, null); // long perp: navzgor ni likvidacije
  // bisekcija na at() da isti koren -> at() in iskanje sta konsistentna
  const b = bisect(m => r.at(m, C.volUp(M, m)).mmPct - 100, 0.2, 1);
  assert.ok(Math.abs(b - root(1)) < 1e-9, `bisekcija ${b} vs ${root(1)}`);
  assert.ok(Math.abs(r.mmPct0 - 5000 / 60000 * 100) < 1e-9);
});

test('inverse: BTC collateral + short call + short perp (likvidacija dol in gor)', () => {
  const now = Date.UTC(2026, 11, 6, 12), idx = { BTC: 100000, ETH: 3500 };
  const book = { 'BTC-26DEC26-115000-C': { iv: 55, F: 100200 } };
  const items = [
    { instrument_name: 'BTC-26DEC26-115000-C', size: -3 },
    { instrument_name: 'BTC-PERPETUAL', size: -20000 },
  ].map(p => C.riskItem(p, book, idx, now));
  assert.equal(items[0].kind, 'opt'); assert.ok(items[0].T > 0 && items[0].T < 0.06);
  const M = { items, eq: { BTC: 1.0 }, px: { BTC: 100000 }, other: 0, mm0: 12000, scope: new Set(['BTC']), eb: 1, vs: 50 };
  const r = C.riskModel(M);
  assert.ok(r.calibrated);
  const f = m => r.at(m, C.volUp(M, m)).mmPct - 100;
  for (const [dir, key, lo, hi] of [[-1, 'dn100', 0.2, 1], [1, 'up100', 1, 3]]) {
    if (r[key] == null) continue;
    const root = dir < 0 ? bisect(f, lo, 1) : bisect(f, 1, hi);
    inStep(r[key], root, dir, key);
  }
  assert.ok(r.up100 != null, 'short call: pričakovana likvidacija navzgor');
  // scenariji stress testa se ujemajo z at()
  const s10 = r.sc.find(s => s.lab === '−10 %'), a10 = r.at(0.9, C.volUp(M, 0.9));
  assert.ok(Math.abs(s10.mmPct - a10.mmPct) < 1e-9 && Math.abs(s10.eq - a10.eq) < 1e-6);
});

test('brez pozicij in stabilen collateral (ni WL): MM ostane fiksen', () => {
  const M = { items: [], eq: { USDC: 50000 }, px: { USDC: 1 }, other: 0, mm0: 1000, scope: new Set(['USDC']), eb: 1, vs: 50 };
  const r = C.riskModel(M);
  assert.equal(r.calibrated, false);
  assert.ok(Math.abs(r.at(0.5, 0).mm - 1000) < 1e-9);
  assert.equal(r.dn100, null);
});
