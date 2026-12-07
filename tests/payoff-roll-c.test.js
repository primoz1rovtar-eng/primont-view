// del C: payoff (risk profile) ob expiryju proti analitičnim vrednostim; roll – pogoji ogroženosti in izbira kandidatov na sintetičnem chainu
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, a + ' ≠ ' + b);

const NOW = Date.UTC(2030, 0, 1, 8);                 // 1JAN30 08:00 UTC
const IDX = {BTC: 100000};
const opt = (name, size, iv) => C.riskItem({instrument_name: name, size, mark_iv: iv || 50}, {}, IDX, NOW);
const perp = usd => C.riskItem({instrument_name: 'BTC-PERPETUAL', size: usd, mark_price: 100000}, {}, IDX, NOW);

test('payoff ob expiryju: short call (inverse) = −max(0, S−K)/S − osnova; osnova entry = prejeta premija', () => {
  const it = opt('BTC-11JAN30-110000-C', -1); it.e0 = C.payEntry({average_price: 0.02}, it);   // prejel 0.02 BTC
  near(it.e0, -0.02);
  const P = C.payoff([it], 100000, 'BTC', {base: 'entry', n: 81, h: [{k: 'te', h: it.T, lab: 'exp'}]}), c = P.curves[0];
  P.px.forEach((S, i) => { const want = 0.02 - Math.max(0, S - 110000) / S; near(c.coin[i], want, 1e-12); near(c.usd[i], want * S, 1e-6) });
  // break-even: 0.02 = (S−110000)/S -> S = 110000/0.98
  const z = C.payZeros(P.px, c.coin); assert.equal(z.length, 1); near(z[0], 110000 / 0.98, 30);
});

test('payoff: long inverse perp = size·(1/F0 − 1/S) v coinu, USD = 10000·(S/F0 − 1); neodvisno od časa', () => {
  const it = perp(10000), P = C.payoff([it], 100000, 'BTC', {n: 41});
  for (const c of P.curves) P.px.forEach((S, i) => { near(c.coin[i], 10000 * (1 / 100000 - 1 / S), 1e-12); near(c.usd[i], 10000 * (S / 100000 - 1), 1e-6) });
  near(P.curves[0].coin[P.i0], 0, 1e-12);       // pri trenutni ceni 0
  // entry: vstop pri 95000 -> P&L = size·(1/95000 − 1/S)
  it.e0 = C.payEntry({average_price: 95000}, it);
  const E = C.payoff([it], 100000, 'BTC', {n: 41, base: 'entry'});
  E.px.forEach((S, i) => near(E.curves[0].coin[i], 10000 * (1 / 95000 - 1 / S), 1e-12));
});

test('payoff: kombinacija (long perp + short call + long put) ob expiryju = vsota analitičnih delov; T+0 pri trenutni ceni = 0', () => {
  const c = opt('BTC-11JAN30-110000-C', -0.5), p = opt('BTC-11JAN30-90000-P', 0.3), f = perp(20000);
  const v0c = C.itemVal(c, 1, 0), v0p = C.itemVal(p, 1, 0);
  const P = C.payoff([c, p, f], 100000, 'BTC', {n: 101});
  const te = P.curves.find(x => x.k === 'te' || Math.abs(x.h - c.T) < 1e-12);
  assert.ok(te, 'krivulja ob expiryju');
  P.px.forEach((S, i) => { const want = -0.5 * Math.max(0, S - 110000) / S - v0c + 0.3 * Math.max(0, 90000 - S) / S - v0p + 20000 * (1 / 100000 - 1 / S);
    near(te.coin[i], want, 1e-12) });
  near(P.curves[0].coin[P.i0], 0, 1e-12); near(P.curves[0].usd[P.i0], 0, 1e-6);
  // ETH pozicije ne vplivajo na BTC payoff
  const e = C.riskItem({instrument_name: 'ETH-PERPETUAL', size: 5000, mark_price: 3500}, {}, {ETH: 3500}, NOW);
  const P2 = C.payoff([c, p, f, e], 100000, 'BTC', {n: 101});
  assert.deepEqual(P2.curves[2].coin, P.curves[2].coin);
});

test('payoff: linear (USDC) opcija – P&L v USD neposredno, coin = USD/S', () => {
  const it = C.riskItem({instrument_name: 'BTC_USDC-11JAN30-110000-C', size: -1, mark_iv: 50}, {}, IDX, NOW); it.e0 = C.payEntry({average_price: 2000}, it);
  const P = C.payoff([it], 100000, 'BTC', {base: 'entry', n: 21, h: [{k: 'te', h: it.T}]});
  P.px.forEach((S, i) => { const u = 2000 - Math.max(0, S - 110000); near(P.curves[0].usd[i], u, 1e-6); near(P.curves[0].coin[i], u / S, 1e-12) });
});

test('payHorizons: T+7 ali prvi expiry; zadnji expiry do 30 d; podvojeni časi izpuščeni', () => {
  const a = opt('BTC-4JAN30-110000-C', -1), b = opt('BTC-25JAN30-120000-C', -1), x = opt('BTC-29MAR30-150000-C', -1);
  let H = C.payHorizons([a, b, x]);
  assert.deepEqual(H.map(h => h.k), ['t0', 't7', 'te']);
  near(H[1].h, a.T); near(H[2].h, b.T);                                // 3 d < 7 d -> 1. expiry; zadnji ≤ 30 d = 25JAN30
  H = C.payHorizons([b]); near(H[1].h, 7 / 365); near(H[2].h, b.T);
  H = C.payHorizons([opt('BTC-6JAN30-110000-C', -1)]); assert.equal(H.length, 2);   // 5 d: T+7 = expiry = zadnji -> samo dve krivulji
  H = C.payHorizons([perp(1000)]); assert.equal(H.length, 2);
});

/* ---------- ROLL ---------- */
const SR = Object.assign({}, C.SR_DEF);       // div 21, cm 2, pm 3, lin 3
const S = 100000, DV = 42;                     // dnevni premik 2 %; call pas za 5 d: 2·2·3·√(5/3) ≈ 15.49 %
const th = (name, size, delta) => C.rollThreat({instrument_name: name, size, delta}, S, DV, NOW, SR);

test('rollThreat: |Δ| ≥ 0.35, strike v pasu radarja, DTE ≤ 2 in blizu cene; long opcija ni ogrožena', () => {
  const far = th('BTC-6JAN30-130000-C', -1, -0.05); assert.equal(far.on, false); assert.deepEqual(far.why, []);
  const dl = th('BTC-6JAN30-130000-C', -0.5, -0.2); assert.equal(dl.on, true); near(dl.ud, 0.4); assert.match(dl.why[0], /\|Δ\|/);
  const band = th('BTC-6JAN30-112000-C', -1, -0.1); assert.equal(band.on, true); assert.ok(band.why.some(w => /pasu/.test(w)));
  near(band.Kb, S * (1 + C.srDist(5, DV, SR, 2) / 100), 1e-6);
  // put: pas 3× -> strike nad mejo = ogrožen
  const put = th('BTC-6JAN30-85000-P', -1, 0.1); assert.equal(put.on, true);
  const putOk = th('BTC-6JAN30-70000-P', -1, 0.02); assert.equal(putOk.on, false);
  // DTE ≤ 2 in |K−S| < 1 dnevni premik (2 % = 2000): 101500 čez 1 d; pas izklopljen, da preverimo samo ta pogoj
  const nr = C.rollThreat({instrument_name: 'BTC-2JAN30-101500-C', size: -1, delta: -0.3}, S, DV, NOW, SR, {band: false});
  assert.equal(nr.on, true); assert.ok(nr.why.some(w => /DTE/.test(w)));
  const nr2 = C.rollThreat({instrument_name: 'BTC-2JAN30-103000-C', size: -1, delta: -0.3}, S, DV, NOW, SR, {band: false}); assert.equal(nr2.on, false);
  assert.equal(th('BTC-6JAN30-112000-C', 1, 0.1), null);
  assert.equal(th('BTC-PERPETUAL', -1000, -0.01), null);
  // pragovi nastavljivi
  assert.equal(C.rollThreat({instrument_name: 'BTC-6JAN30-130000-C', size: -0.5, delta: -0.2}, S, DV, NOW, SR, {dAbs: 0.5}).on, false);
});

// sintetični chain: bid/ask v BTC, OI, underlying; expiryji 6JAN30 (5 d), 11JAN30 (10 d), 25JAN30 (24 d), 22FEB30 (52 d > 30)
const row = (n, bid, ask, oi) => ({instrument_name: n, bid_price: bid, ask_price: ask, open_interest: oi == null ? 200 : oi, underlying_price: 100000});
function chain(){ return [
  row('BTC-6JAN30-112000-C', 0.0090, 0.0100),            // trenutna (ogrožena) – odkup @ ask 0.0100
  row('BTC-6JAN30-114000-C', 0.0080, 0.0088),            // v pasu (meja ≈ 115.5k) -> ne
  row('BTC-6JAN30-116000-C', 0.0060, 0.0066),            // izven pasu, debit
  row('BTC-6JAN30-118000-C', 0.0040, 0.0045),
  row('BTC-11JAN30-112000-C', 0.0150, 0.0160),           // roll ven: isti strike, v pasu za 10 d -> ne
  row('BTC-11JAN30-122000-C', 0.0095, 0.0105),           // izven pasu (10 d: ≈ 21.9 %), kredit
  row('BTC-11JAN30-124000-C', 0.0085, 0.0095),
  row('BTC-25JAN30-135000-C', 0.0120, 0.0135, 2),        // OI 2 < 5 -> nelikvidno (siva)
  row('BTC-25JAN30-140000-C', 0.0110, 0.0125),           // 24 d: pas ≈ 34.6 % -> 134.6k; kredit
  row('BTC-22FEB30-150000-C', 0.0300, 0.0320),           // > 30 d -> ne
  row('BTC-11JAN30-90000-P', 0.0100, 0.0110)] }

test('rollCands: izven pasu, ≤ 30 d, likviden, globina ≥ količina; kredit pred debitom', () => {
  const t = th('BTC-6JAN30-112000-C', -1, -0.3);
  const dep = {'BTC-6JAN30-116000-C': 5, 'BTC-6JAN30-118000-C': 5, 'BTC-11JAN30-122000-C': 3, 'BTC-11JAN30-124000-C': 3, 'BTC-25JAN30-140000-C': 4, 'BTC-25JAN30-135000-C': 9};
  const r = C.rollCands(t, chain(), S, DV, NOW, SR, null, dep);
  assert.equal(r.err, null); assert.equal(r.credit, true);
  // 'up' ima samo debit (116k: 0.006 − 0.010) -> izpuščen, ker obstaja kredit; 'out' (isti strike) je v pasu; upout: 11JAN30 122k je debit (0.0095 − 0.0100),
  // 135k nelikviden, 150k > 30 d -> edini kredit = 25JAN30 140k (0.0110 − 0.0100)
  assert.deepEqual(r.picks.map(p => p.type + ' ' + p.n), ['upout BTC-25JAN30-140000-C']);
  near(r.picks[0].cr, 0.0010, 1e-12); assert.equal(r.picks[0].pending, false);
});

test('rollCands: kredit izračun, ODKUPI @ ask + PRODAJ @ bid, globina < količina izloči kandidata', () => {
  const t = th('BTC-6JAN30-112000-C', -1, -0.3);
  const ch = chain(); ch[5] = row('BTC-11JAN30-122000-C', 0.0110, 0.0118);             // zdaj kredit 0.0010
  const dep = {'BTC-11JAN30-122000-C': 3, 'BTC-11JAN30-124000-C': 3, 'BTC-25JAN30-140000-C': 4};
  const r = C.rollCands(t, ch, S, DV, NOW, SR, null, dep);
  const p = r.picks.find(x => x.type === 'upout');
  assert.equal(p.n, 'BTC-11JAN30-122000-C'); assert.equal(p.buyN, 'BTC-6JAN30-112000-C');
  near(p.cr, 0.0010, 1e-12); near(p.crUsd, 100, 1e-6); assert.equal(p.debit, false); near(p.buyAsk, 0.0100); near(p.bid, 0.0110);
  // globina 0.5 < količina 1 -> 122k izpade, naslednji 124k ima debit -> kreditna možnost še vedno 140k? (25JAN30: 0.0110 − 0.0100 = kredit)
  const r2 = C.rollCands(t, ch, S, DV, NOW, SR, null, {...dep, 'BTC-11JAN30-122000-C': 0.5});
  assert.equal(r2.picks[0].n, 'BTC-25JAN30-140000-C'); assert.equal(r2.picks[0].debit, false);
  // nelikvidni (OI 2) in > 30 d se ne pojavita nikoli
  for (const x of [r, r2]) for (const q of x.picks) { assert.notEqual(q.n, 'BTC-25JAN30-135000-C'); assert.notEqual(q.n, 'BTC-22FEB30-150000-C') }
});

test('rollCands: brez kreditne možnosti vrne debitne, jasno označene; neznana globina -> pending + need', () => {
  const t = th('BTC-6JAN30-112000-C', -1, -0.3);
  const ch = chain().map(o => o.instrument_name === 'BTC-6JAN30-112000-C' ? row(o.instrument_name, 0.019, 0.020) : o);   // drag odkup -> vse debit
  const dep = {'BTC-6JAN30-116000-C': 5, 'BTC-11JAN30-122000-C': 3, 'BTC-25JAN30-140000-C': 4};
  const r = C.rollCands(t, ch, S, DV, NOW, SR, null, dep);
  assert.equal(r.credit, false); assert.ok(r.picks.length >= 2 && r.picks.length <= 3);
  assert.ok(r.picks.every(p => p.debit && p.cr < 0));
  assert.deepEqual(r.picks.map(p => p.type), ['up', 'upout']);
  // brez globine: kandidati pending, need vsebuje imena za public/get_order_book
  const r3 = C.rollCands(t, chain(), S, DV, NOW, SR, null, {});
  assert.ok(r3.picks.every(p => p.pending)); assert.ok(r3.need.includes('BTC-11JAN30-122000-C'));
  // ni aska za odkup -> napaka, brez predlogov
  const r4 = C.rollCands(t, chain().map(o => o.instrument_name === 'BTC-6JAN30-112000-C' ? {...o, ask_price: 0} : o), S, DV, NOW, SR, null, dep);
  assert.match(r4.err, /aska/); assert.equal(r4.picks.length, 0);
});

test('rollCands: short put – "gor" pomeni nižji strike (stran od cene)', () => {
  const t = C.rollThreat({instrument_name: 'BTC-6JAN30-85000-P', size: -1, delta: 0.2}, S, DV, NOW, SR);
  const ch = [row('BTC-6JAN30-85000-P', 0.004, 0.005), row('BTC-6JAN30-75000-P', 0.0015, 0.002), row('BTC-25JAN30-45000-P', 0.0060, 0.007), row('BTC-25JAN30-90000-P', 0.03, 0.031)];
  const r = C.rollCands(t, ch, S, DV, NOW, SR, null, {'BTC-6JAN30-75000-P': 5, 'BTC-25JAN30-45000-P': 5, 'BTC-25JAN30-90000-P': 5});
  assert.deepEqual(r.picks.map(p => p.type + ' ' + p.K), ['upout 45000']);   // 75k: debit (izpuščen); 90k: bližje ceni -> ni roll
});

test('parseCmd: PAYOFF in ROLL', () => {
  assert.deepEqual(C.parseCmd('payoff'), {t: 'payoff'});
  assert.deepEqual(C.parseCmd(' ROLL '), {t: 'roll'});
});
