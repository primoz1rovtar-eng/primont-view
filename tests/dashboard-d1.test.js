// del D1: ROI 0.1, ROI IM, ROI seje, theta % portfelja, perp funding po obdobjih in barva po smeri denarja, stress razredi, mergePos, nove fokus besede
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= (tol || 1e-12), `${a} vs ${b}`);

test('ROI 0.1 = bid / dni / 0.1 (v % na dan)', () => {
  near(C.roi01(0.0031, 1), 3.1);              // 0.0031 / 1 / 0.1 = 3.1 %
  near(C.roi01(0.0038, 6), 0.0038 / 6 / 0.1 * 100);
  near(C.roi01(0.004, 8, 0.2), 0.25);         // drug kolateral
  near(C.roi01(0.004, 8, 0), C.roi01(0.004, 8)); // neveljaven kolateral -> privzeto 0.1
  assert.equal(C.ROI_COLL, 0.1);
  assert.equal(C.roi01(0, 5), null);
  assert.equal(C.roi01(0.001, 0), null);
  assert.equal(C.roi01(null, 3), null);
});

test('ROI IM = premija / dni / prirastek IM', () => {
  near(C.roiIm(355, 6, 9300), 355 / 6 / 9300 * 100);
  assert.equal(C.roiIm(355, 6, 0), null);     // IM se ne poveča
  assert.equal(C.roiIm(355, 6, -50), null);
  assert.equal(C.roiIm(355, 0, 9000), null);
});

test('ROI seje / dan: vsota premij na dan ÷ prirastek IM; perp brez dni ne šteje', () => {
  const legs = [{ prem: 355, days: 6 }, { prem: -290, days: 1 }, { prem: 485, days: 6 }, { prem: null, days: 0 }];
  near(C.roiSession(legs, 20000), (355 / 6 - 290 + 485 / 6) / 20000 * 100);
  assert.equal(C.roiSession(legs, 0), null);
  assert.equal(C.roiSession([{ prem: null }], 1000), null);
});

test('theta % portfelja: dan / teden / mesec', () => {
  const t = C.thetaPct(158, 184000);
  near(t.d, 158 / 184000 * 100); near(t.w, t.d * 7); near(t.m, t.d * 30);
  near(C.thetaPct(-50, 10000).d, -0.5);
  assert.equal(C.thetaPct(100, 0), null);
  assert.equal(C.thetaPct(null, 1000), null);
});

test('perp funding: obdobja iz trenutne stopnje × velikost', () => {
  const rDay = 0.098 / 365, f = C.perpFunding(rDay, 93450);   // +9.8 % letno, long $93k
  near(f.cost.d, 93450 * rDay); near(f.cost.w, f.cost.d * 7); near(f.cost.m, f.cost.d * 30); near(f.cost.y, f.cost.d * 365);
  near(f.ann, 0.098);
  near(f.cost.y, 93450 * 0.098, 1e-9);
});

test('perp funding: barva po smeri denarja za uporabnika', () => {
  const r = 0.0003;
  const longPos = C.perpFunding(r, 10000), shortNeg = C.perpFunding(-r, -10000), longNeg = C.perpFunding(-r, 10000), shortPos = C.perpFunding(r, -10000);
  for (const x of [longPos, shortNeg]) { assert.equal(x.pays, true); assert.equal(x.col, '#ff5f73'); assert.equal(x.txt, 'plačuješ'); assert.ok(x.cost.d > 0) }
  for (const x of [longNeg, shortPos]) { assert.equal(x.gets, true); assert.equal(x.col, '#3ad6a4'); assert.equal(x.txt, 'prejemaš'); assert.ok(x.cost.d < 0) }
  assert.equal(C.FUND_PAY, '#ff5f73'); assert.equal(C.FUND_GET, '#3ad6a4');
  const z = C.perpFunding(r, 0); assert.equal(z.pays, false); assert.equal(z.gets, false);
  assert.equal(C.perpFunding(null, 1000), null);
  assert.equal(C.perpFunding(r, null), null);
});

test('stress razredi: < 55 / 55–80 / 80–100 / ∞', () => {
  assert.equal(C.mmCls(40), 0); assert.equal(C.mmCls(54.9), 0);
  assert.equal(C.mmCls(55), 1); assert.equal(C.mmCls(79.9), 1);
  assert.equal(C.mmCls(80), 2); assert.equal(C.mmCls(99.9), 2);
  assert.equal(C.mmCls(100), 3); assert.equal(C.mmCls(Infinity), 3); assert.equal(C.mmCls(NaN), 3);
});

test('mergePos: noge seje se seštejejo z obstoječimi pozicijami, zaprte izpadejo', () => {
  const P = [{ instrument_name: 'BTC-8DEC26-96000-C', size: -0.1, delta: -0.04, vega: -2 }, { instrument_name: 'BTC-13DEC26-104000-C', size: -0.2, delta: -0.03, vega: -4 }];
  const X = [{ instrument_name: 'BTC-8DEC26-96000-C', size: 0.1, delta: 0.04, vega: 2 }, { instrument_name: 'BTC-13DEC26-102000-C', size: -0.1, delta: -0.02, vega: -2 }];
  const M = C.mergePos(P, X);
  assert.deepEqual(M.map(x => x.instrument_name).sort(), ['BTC-13DEC26-102000-C', 'BTC-13DEC26-104000-C']);
  const c = C.concAgg(M, 'BTC');
  assert.equal(c.exp.length, 1); assert.equal(c.exp[0].k, '13DEC26'); near(c.exp[0].pd, 100);
});

test('ukazna vrstica: fokus GREKI, KOŠARICA, POZICIJE, STRESS', () => {
  for (const [c, p] of [['GREKI', 'risk'], ['carry', 'risk'], ['kosarica', 'pt'], ['KOŠARICA', 'pt'], ['pozicije', 'pos'], ['POS', 'pos'], ['stress', 'stress']])
    assert.deepEqual(C.parseCmd(c), { t: 'focus', panel: p }, c);
});
