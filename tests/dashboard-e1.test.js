// del E1: številke 1:1 z Deribitom – greki in equity iz private/get_account_summaries, carry % na osnovi equityja, kalibracija stress mreže
// mocki = številke, ki jih je uporabnik 8. 12. 2026 ob 07:56 odčital na Deribitu (Expiry Greeks, vrstica Total)
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');

const S_BTC = 47556, S_ETH = 2688 / 1.25;   // ETH cena samo za mock
const summaries = [
  { currency: 'BTC', delta_total: 0.14, options_delta: -0.18, options_gamma: -0.000005, options_vega: -33.30, options_theta: 18.98,
    equity: 0.2349, margin_balance: 0.23515, maintenance_margin: 0.04837, options_value: -0.00025 },
  { currency: 'ETH', delta_total: 0.41, options_delta: -0.71, options_gamma: -0.001030, options_vega: -6.06, options_theta: 2.96,
    equity: 1.25, margin_balance: 1.252, maintenance_margin: 0.2575 },
];
const positions = [
  { instrument_name: 'BTC-PERPETUAL', size: 14267, delta: 0.30, kind: 'future' },
  { instrument_name: 'BTC-11DEC26-52000-C', size: -0.3, delta: -0.105, gamma: -0.00001, vega: -20.1, theta: 11.2, kind: 'option' },
  { instrument_name: 'BTC-18DEC26-54000-C', size: -0.3, delta: -0.075, gamma: 0.00000, vega: -13.2, theta: 7.78, kind: 'option' },
  { instrument_name: 'ETH-PERPETUAL', size: 2400, delta: 1.0, kind: 'future' },
  { instrument_name: 'ETH-11DEC26-2300-C', size: -3, delta: -0.71, gamma: -0.00103, vega: -6.06, theta: 2.96, kind: 'option' },
];
const cn = (v, dp) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(dp);   // isti zapis kot p2Html (Net delta)

test('Net delta = delta_total (BTC 0.14 -> +0.140), BS delta = options_delta + futures (0.12)', () => {
  const g = C.drbGreeks(summaries, positions, 'BTC', S_BTC);
  assert.equal(g.deltaTotal, 0.14);
  assert.equal(cn(g.deltaTotal, 3), '+0.140');
  assert.ok(Math.abs(g.bsDelta - 0.12) < 1e-12, 'BS delta ' + g.bsDelta);
  assert.equal(cn(g.bsDelta, 3), '+0.120');
  const e = C.drbGreeks(summaries, positions, 'ETH', S_ETH);
  assert.equal(cn(e.deltaTotal, 2), '+0.41');
  assert.ok(Math.abs(e.bsDelta - 0.29) < 1e-12);
});

test('Gama 1 %: options_gamma −0.000005 pri S 47 556 -> −0.0024 ₿ ≈ −$113 (ne +0.000)', () => {
  const g = C.drbGreeks(summaries, positions, 'BTC', S_BTC);
  assert.equal(g.gamma, -0.000005, 'iz povzetka, ne iz zaokroženih gam pozicij (te dajo −0.00001)');
  const g1 = C.gamma1(g.gamma, S_BTC);
  assert.ok(Math.abs(g1.coin - (-0.0023778)) < 1e-7);
  assert.equal(C.sigFmt(g1.coin, 2, 3), '−0.0024');
  assert.equal(Math.round(g1.usd), -113);
  // vsaj 2 značilni mesti, pravilen predznak, nikoli "0.000"
  assert.equal(C.sigFmt(0.0000123, 2, 3), '+0.000012');
  assert.equal(C.sigFmt(-0.017, 2, 2), '−0.017');
  assert.equal(C.sigFmt(1.234, 2, 3), '+1.234');
  assert.equal(C.sigFmt(null), '—');
  assert.equal(C.gamma1(null, S_BTC), null);
});

test('Vega in Theta iz povzetka; theta 18.98 -> $19 (ne $18)', () => {
  const g = C.drbGreeks(summaries, positions, 'BTC', S_BTC);
  assert.equal(g.vega, -33.30);
  assert.equal(g.theta, 18.98);
  assert.equal(C.thetaRound(g.theta), 19);
  assert.equal(C.thetaRound(2.96), 3);
  assert.equal(C.thetaRound(null), null);
});

test('equity = polje equity × index (ne margin_balance = equity − options_value)', () => {
  const g = C.drbGreeks(summaries, positions, 'BTC', S_BTC);
  assert.equal(g.eqCoin, 0.2349);
  assert.ok(Math.abs(g.eqUsd - 0.2349 * S_BTC) < 1e-9);
  assert.ok(g.eqUsd < 0.23515 * S_BTC, 'margin_balance bi dal previsoko vrednost (kot $11,187 v appu)');
  assert.ok(Math.abs(g.mmPct - 0.04837 / 0.23515 * 100) < 1e-9);
});

test('linearne (USDC) pozicije se prištejejo iz get_positions; brez povzetka valute -> null', () => {
  const P = positions.concat([{ instrument_name: 'BTC_USDC-11DEC26-50000-C', size: -0.1, delta: -0.04, gamma: -0.000002, vega: -5, theta: 3 },
    { instrument_name: 'BTC_USDC-PERPETUAL', size: 0.05, delta: 0.05 }]);
  const g = C.drbGreeks(summaries, P, 'BTC', S_BTC);
  assert.ok(Math.abs(g.deltaTotal - (0.14 - 0.04 + 0.05)) < 1e-12);
  assert.ok(Math.abs(g.gamma - (-0.000007)) < 1e-15);
  assert.equal(g.vega, -38.3); assert.equal(g.theta, 21.98); assert.equal(g.nLin, 2);
  assert.equal(C.drbGreeks([{ currency: 'ETH' }], P, 'BTC', S_BTC), null);
});

test('carry %: ista osnova (equity) kot theta %; carry ≥ theta %, ko funding ≥ 0 (ni strošek)', () => {
  const eq = 0.2349 * S_BTC;
  const recv = C.carryPct(18.98, -1.5, eq);     // funding prejemaš 1,5 $/dan
  assert.ok(recv.m >= recv.th.m, recv.m + ' < ' + recv.th.m);
  const zero = C.carryPct(18.98, 0, eq);
  assert.ok(Math.abs(zero.m - zero.th.m) < 1e-12, 'brez fundinga = theta %');
  assert.ok(Math.abs(zero.m - 18.98 * 30 / eq * 100) < 1e-12);
  const pay = C.carryPct(18.98, 2, eq);          // funding plačuješ
  assert.ok(pay.m < pay.th.m);
  assert.equal(pay.net, 16.98); assert.equal(pay.mo, 30 * 16.98);
  assert.equal(C.carryPct(18.98, 0, 0), null);
});

test('stari carry: 30-dnevni BS razpad opcije, ki poteče prej kot v 30 dneh, je manjši od 30 × dnevne thete (vzrok za nižji "Mesečno")', () => {
  const F = 47556, iv = 0.55, T = 10.2 / 365;
  const r = K => { const v0 = C.bsUsd(F, K, T, iv, 'C'), th1 = C.bsUsd(F, K, T - 1 / 365, iv, 'C') - v0, d30 = C.bsUsd(F, K, Math.max(0, T - 30 / 365), iv, 'C') - v0; return (30 * th1) / d30 };
  assert.ok(Math.abs(r(47556) - 1.5) < 0.1, 'ATM ≈ 30/(2×10.2) = 1.47: ' + r(47556).toFixed(3));
  assert.ok(r(52000) > 1.5, 'OTM še bolj: ' + r(52000).toFixed(3));
});

test('stress kalibracija: sredina mreže (0 %, DVOL 0) = Deribitov MM % (maintenance_margin / margin_balance)', () => {
  const now = Date.parse('2026-12-08T07:56:00Z');
  const it = C.riskItem({ instrument_name: 'BTC-18DEC26-54000-C', size: -0.6, mark_iv: 55 }, {}, { BTC: S_BTC }, now);
  const pp = C.riskItem({ instrument_name: 'BTC-PERPETUAL', size: 14267 }, {}, { BTC: S_BTC }, now);
  const base = { items: [it, pp], eq: { BTC: 0.23515 }, px: { BTC: S_BTC }, other: 0, scope: new Set(['BTC']), eb: 1, vs: 50, lvW: 80, lvL: 100 };
  const target = 0.04837 / 0.23515 * 100;   // 20.57 %
  // 1) mm0 = Deribit MM -> že umerjeno, brez skaliranja
  const r1 = C.riskModel({ ...base, mm0: 0.04837 * S_BTC, mmTarget: target });
  assert.equal(r1.calScale, 1);
  assert.ok(Math.abs(r1.at(1, 0).mmPct - target) < 0.01, r1.at(1, 0).mmPct);
  // 2) neskladje (npr. drug MM v modelu) -> skalirano na dejanski MM %, označeno s calScale
  const r2 = C.riskModel({ ...base, mm0: 0.03 * S_BTC, mmTarget: target });
  assert.notEqual(r2.calScale, 1);
  assert.ok(Math.abs(r2.at(1, 0).mmPct - target) < 1e-9);
  assert.ok(Math.abs(r2.mmPct0 - target) < 1e-9);
  assert.ok(r2.dn100 == null || r2.dn100 < 1);
  // 3) brez cilja (po seji) -> nespremenjeno vedenje
  const r3 = C.riskModel({ ...base, mm0: 0.03 * S_BTC });
  assert.equal(r3.calScale, 1);
});

test('noga pre-tradea: theta iz Deribit tickerja (ne BS), Net Transaction Delta = BS delta − mark', () => {
  const l = { type: 'opt', coin: 'BTC', dir: 'sell', amt: 0.1, exp: '18DEC26', K: 54000, cp: 'C' };
  const tk = { mark_iv: 55, underlying_price: 47556, mark_price: 0.012, best_bid_price: 0.0115, greeks: { delta: 0.2, gamma: 0.00003, vega: 30, theta: -40 } };
  const g = C.legGreeks(l, tk, 47556, Date.parse('2026-12-08T07:56:00Z'));
  assert.ok(Math.abs(g.theta - 4) < 1e-12, 'short 0.1 × theta −40 = +4 $/dan');
  assert.ok(Math.abs(g.delta - (-0.02)) < 1e-12);
  assert.ok(Math.abs(g.ntd - (-0.02 + 0.0012)) < 1e-12);
});

test('COPY povzetek: Net delta (delta_total), BS delta, gama v coinu z 2 značilnima mestoma, theta zaokrožena', () => {
  const txt = C.copySummary({ coin: 'BTC', t: Date.parse('2026-12-08T07:56:00Z'), S: S_BTC,
    g: { delta: 0.14, bsDelta: 0.12, deltaUsd: 0.14 * S_BTC, gamma1: -113.08, gamma1c: -0.0023778, vega: -33.3, theta: 19, thetaPct: 0.17 },
    carry: { thS: 18.98, f7: 0, net: 18.98, moPct: 5.10, thPct: 5.10 } });
  assert.match(txt, /Net delta \+0\.140 BTC/);
  assert.match(txt, /BS delta \+0\.120 BTC/);
  assert.match(txt, /Gama 1 % −0\.0024 BTC \/ −\$113/);
  assert.match(txt, /Theta \+\$19\/d/);
  assert.match(txt, /mesečno 5\.10 % \(theta 5\.10 %\) equity/);
});
