// del B: spot kot sprememba collaterala, noge pre-tradea, likvidnost strikov, ∞ pri equity ≤ 0, options chain, pme/simulate, Deribit URL
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, a + ' ≠ ' + b);

test('spotApply: nakup BTC z USDC = več BTC, manj USDC; prodaja obratno', () => {
  const r = C.spotApply({BTC: 1, USDC: 20000}, [{type: 'spot', coin: 'BTC', dir: 'buy', amt: 0.1, px: 100000}]);
  near(r.bal.BTC, 1.1); near(r.bal.USDC, 10000); near(r.d.BTC, 0.1); near(r.d.USDC, -10000); near(r.notional, 10000);
  assert.deepEqual(r.short, []);
  const s = C.spotApply({BTC: 1, USDC: 0}, [{type: 'spot', coin: 'BTC', dir: 'sell', amt: 0.25, px: 100000}]);
  near(s.bal.BTC, 0.75); near(s.bal.USDC, 25000);
  // fee zmanjša prejeto stran
  const f = C.spotApply({BTC: 0, USDC: 1000}, [{type: 'spot', coin: 'BTC', dir: 'buy', amt: 0.01, px: 100000}], 0.001);
  near(f.bal.BTC, 0.01 * 0.999); near(f.bal.USDC, 0);
});

test('spotApply: premalo USDC ali coina -> short (Deribit bi zavrnil), opcije/perp ne vplivajo', () => {
  const r = C.spotApply({BTC: 0.5, USDC: 5000}, [{type: 'spot', coin: 'BTC', dir: 'buy', amt: 0.1, px: 100000}, {type: 'opt', coin: 'BTC', dir: 'sell', amt: 1}]);
  assert.equal(r.short.length, 1); assert.equal(r.short[0].cur, 'USDC'); near(r.short[0].need, 10000); near(r.short[0].have, 5000);
  near(r.bal.BTC, 0.6);
  const s = C.spotApply({ETH: 1}, [{type: 'spot', coin: 'ETH', dir: 'sell', amt: 2, px: 3500}]);
  assert.equal(s.short[0].cur, 'ETH');
});

test('spot nakup prevrednoten z modelom Tveganja: več BTC collaterala -> likvidacija nižje', () => {
  // kratki call, collateral 1 BTC; nakup 0.5 BTC z USDC (izven BTC margina) poveča BTC equity
  const it = C.riskItem({instrument_name: 'BTC-27DEC30-100000-C', size: -2, mark_iv: 60}, {}, {BTC: 100000}, Date.UTC(2030, 0, 1));
  const M = eq => ({items: [it], eq: {BTC: eq}, px: {BTC: 100000}, other: 0, mm0: 15000, scope: new Set(['BTC']), eb: 1, vs: 50});
  const before = C.riskModel(M(1)), after = C.riskModel(M(C.spotApply({BTC: 1, USDC: 60000}, [{type: 'spot', coin: 'BTC', dir: 'buy', amt: 0.5, px: 100000}]).bal.BTC));
  assert.ok(after.eq0 > before.eq0);
  assert.ok(after.mmPct0 < before.mmPct0);
  assert.ok(after.dn100 == null || before.dn100 == null || after.dn100 <= before.dn100);
});

test('noge: simPositions sešteje enake instrumente, izpusti spot; pmePositions pretvori perp USD v coin', () => {
  const L = [{type: 'opt', coin: 'BTC', exp: '27DEC26', K: 120000, cp: 'C', dir: 'sell', amt: 0.5},
    {type: 'perp', coin: 'BTC', dir: 'buy', amt: 10000}, {type: 'perp', coin: 'BTC', dir: 'sell', amt: 4000},
    {type: 'spot', coin: 'BTC', dir: 'buy', amt: 0.1}];
  assert.deepEqual(C.simPositions(L), {'BTC-27DEC26-120000-C': -0.5, 'BTC-PERPETUAL': 6000});
  assert.deepEqual(C.simPositions([{type: 'perp', coin: 'ETH', dir: 'buy', amt: 5}, {type: 'perp', coin: 'ETH', dir: 'sell', amt: 5}]), {});
  const p = C.pmePositions({'BTC-PERPETUAL': 6000, 'BTC-27DEC26-120000-C': -0.5}, {'BTC-PERPETUAL': 100000});
  near(p['BTC-PERPETUAL'], 0.06); near(p['BTC-27DEC26-120000-C'], -0.5);
  assert.equal(C.pmePositions({'BTC-PERPETUAL': 1}, {}), null);
  assert.equal(C.legInst({type: 'spot', coin: 'ETH'}), 'ETH_USDC');
});

test('legGreeks: perp delta = USD / cena, spot delta = coin, opcija = ticker greki × velikost, premija po bidu', () => {
  const now = Date.UTC(2026, 11, 6);
  const pg = C.legGreeks({type: 'perp', coin: 'BTC', dir: 'sell', amt: 20000}, {mark_price: 100000}, 100000, now);
  near(pg.delta, -0.2); near(pg.notional, 20000); near(pg.deltaUsd, -20000);
  const sg = C.legGreeks({type: 'spot', coin: 'ETH', dir: 'buy', amt: 2}, {best_ask_price: 3500, best_bid_price: 3499}, 3500, now);
  near(sg.delta, 2); near(sg.notional, 7000); near(sg.px, 3500);
  const og = C.legGreeks({type: 'opt', coin: 'BTC', exp: '27DEC26', K: 120000, cp: 'C', dir: 'sell', amt: 0.5},
    {mark_iv: 50, underlying_price: 100000, best_bid_price: 0.01, best_ask_price: 0.011, greeks: {delta: 0.2, gamma: 0.00001, vega: 50}}, 100000, now);
  near(og.delta, -0.1); near(og.gamma, -0.5 * C.bsGamma(100000, 120000, (C.expTs('27DEC26') - now) / (365 * 864e5), 0.5), 1e-15); near(og.vega, -25);   // E2: gama BS iz mark IV (ticker gama je zaokrožena)
  near(og.prem, 0.5 * 0.01 * 100000);
  assert.ok(og.theta > 0, 'prodana opcija ima pozitivno Θ');
  // brez tickerjevih grekov -> Black-Scholes
  const bg = C.legGreeks({type: 'opt', coin: 'BTC', exp: '27DEC26', K: 100000, cp: 'P', dir: 'buy', amt: 1}, {mark_iv: 50, underlying_price: 100000}, 100000, now);
  assert.ok(bg.delta < 0 && bg.delta > -1 && bg.gamma > 0 && bg.vega > 0 && bg.theta < 0);
  assert.equal(bg.prem, null);
});

test('liqClass: zelena / oranžna / siva po OI, spreadu in globini na bidu', () => {
  const g = C.liqClass({oi: 200, bid: 0.01, ask: 0.0105, dep: 5}, 'BTC');
  assert.equal(g.c, 'g'); assert.equal(g.pending, false);
  assert.equal(C.liqClass({oi: 200, bid: 0.01, ask: 0.0105, dep: null}, 'BTC').c, 'g');   // globina še ni naložena
  assert.equal(C.liqClass({oi: 200, bid: 0.01, ask: 0.0105, dep: null}, 'BTC').pending, true);
  assert.equal(C.liqClass({oi: 20, bid: 0.01, ask: 0.0105, dep: 5}, 'BTC').c, 'o');       // nizek OI
  assert.equal(C.liqClass({oi: 200, bid: 0.01, ask: 0.0125, dep: 5}, 'BTC').c, 'o');      // spread ~22 %
  assert.equal(C.liqClass({oi: 200, bid: 0.01, ask: 0.0105, dep: 0.3}, 'BTC').c, 'o');    // tanka globina
  assert.equal(C.liqClass({oi: 200, bid: 0, ask: 0.0105, dep: 5}, 'BTC').c, 'x');         // ni bida
  assert.equal(C.liqClass({oi: 200, bid: 0.01, ask: 0.0105, dep: 0}, 'BTC').c, 'x');      // ni globine
  assert.equal(C.liqClass({oi: 200, bid: 0.01, ask: 0.02, dep: 5}, 'BTC').c, 'x');        // spread 67 %
  assert.equal(C.liqClass({oi: 2, bid: 0.01, ask: 0.0105, dep: 5}, 'BTC').c, 'x');        // OI < 5
  // pragovi nastavljivi in po valuti
  assert.equal(C.liqClass({oi: 200, bid: 0.01, ask: 0.0105, dep: 5}, 'ETH').c, 'o');      // ETH zelena šele pri OI 500
  assert.equal(C.liqClass({oi: 20, bid: 0.01, ask: 0.0105, dep: 5}, 'BTC', {oiG: {BTC: 10}}).c, 'g');
  assert.equal(C.liqClass({oi: 200, bid: 0.01, ask: 0.0125, dep: 5}, 'BTC', {sprO: 20}).c, 'x');
  assert.ok(C.oiRadius(0, 100) < C.oiRadius(50, 100) && C.oiRadius(50, 100) < C.oiRadius(100, 100));
  near(C.oiRadius(500, 100), C.oiRadius(100, 100));
});

test('∞: equity ≤ 0 -> MM % = Infinity (stress vrstica druge valute izpiše ∞)', () => {
  assert.equal(C.mmPctOf(100, 0), Infinity); assert.equal(C.mmPctOf(100, -5), Infinity); near(C.mmPctOf(50, 200), 25);
  assert.equal(C.pctTxt(Infinity), '∞'); assert.equal(C.pctTxt(12.345, 1), '12.3 %'); assert.equal(C.pctTxt(null), '—');
  // ETH margin s kratkim callom in majhnim collateralom: pri −25 % (in +20 DVOL) equity ne pade pod 0, pri +100 % pa;
  // scenariji z equity ≤ 0 morajo dati ∞, ne ~1e12 %
  const it = C.riskItem({instrument_name: 'ETH-PERPETUAL', size: -400000}, {}, {ETH: 3500}, Date.UTC(2026, 0, 1));
  const M = {items: [it], eq: {ETH: 10}, px: {ETH: 3500}, other: 0, mm0: 4000, scope: new Set(['ETH']), eb: 1, vs: 50};
  const r = C.riskModel(M);
  const a = r.at(1.15, 0);   // kratki perp 400k USD pri +15 % izgubi več kot equity 35k
  assert.ok(a.eq < 0); assert.equal(a.mmPct, Infinity); assert.equal(C.pctTxt(a.mmPct), '∞');
  const up = r.sc.find(s => s.lab === '+15 %');
  assert.ok(up.eq < 0 && up.mmPct === Infinity);
  for (const s of r.sc) assert.ok(s.eq > 0 ? isFinite(s.mmPct) : s.mmPct === Infinity);
  const neg = C.riskModel({...M, eq: {ETH: -1}});
  assert.equal(neg.mmPct0, Infinity);
});

test('chainRows: calli | strike | puti za expiry, Δ iz mark IV, atm najbližji ceni', () => {
  const now = Date.UTC(2026, 11, 6);
  const B = (n, bid, ask, iv, oi) => ({instrument_name: n, bid_price: bid, ask_price: ask, mark_iv: iv, open_interest: oi, underlying_price: 100000, mark_price: (bid + ask) / 2});
  const book = [B('BTC-27DEC26-100000-C', 0.03, 0.031, 50, 300), B('BTC-27DEC26-100000-P', 0.029, 0.03, 50, 200),
    B('BTC-27DEC26-110000-C', 0.01, 0.011, 52, 100), B('BTC-27DEC26-90000-P', 0.008, 0, 55, 10),
    B('BTC-3JAN27-100000-C', 0.04, 0.041, 50, 1), B('ETH-27DEC26-4000-C', 0.01, 0.011, 60, 1), B('BTC-27DEC26-95000-C', 0, 0, 51, 0)];
  const c = C.chainRows(book, 'BTC', '27DEC26', 101000, now);
  assert.deepEqual(c.rows.map(r => r.K), [90000, 95000, 100000, 110000]);
  assert.equal(c.rows[c.atm].K, 100000);
  const r = c.rows[2]; assert.equal(r.C.n, 'BTC-27DEC26-100000-C'); assert.equal(r.P.oi, 200);
  assert.ok(r.C.delta > 0.4 && r.C.delta < 0.6 && r.P.delta < -0.4 && r.P.delta > -0.6);
  assert.equal(c.rows[0].P.ask, null); assert.equal(c.rows[0].C, undefined); assert.equal(c.rows[1].C.bid, null);
  assert.deepEqual(C.chainExps(book, 'BTC', now), ['27DEC26', '3JAN27']);
});

test('pmeMargins: valute × cena, ali že USD ključ cross', () => {
  const px = c => ({BTC: 100000, ETH: 3500, USDC: 1})[c] || 0;
  const r = C.pmeMargins({margins: {btc: {initial_margin: 0.12, maintenance_margin: 0.05}, eth: {initial_margin: 1, maintenance_margin: 0.5}}}, px);
  near(r.mm, 0.05 * 100000 + 0.5 * 3500); near(r.im, 0.12 * 100000 + 3500);
  const x = C.pmeMargins({margins: {cross: {initial_margin: 9000, maintenance_margin: 6000}, btc: {initial_margin: 1, maintenance_margin: 1}}}, px);
  near(x.mm, 6000); near(x.im, 9000);
  assert.equal(C.pmeMargins({}, px), null); assert.equal(C.pmeMargins({margins: {xyz: {maintenance_margin: 1}}}, px), null);
});

test('deribitUrl in PT ukaz SPOT', () => {
  assert.equal(C.deribitUrl('BTC-27DEC26-100000-C'), 'https://www.deribit.com/options/BTC/BTC-27DEC26-100000-C');
  assert.equal(C.deribitUrl('ETH-PERPETUAL'), 'https://www.deribit.com/futures/ETH-PERPETUAL');
  assert.equal(C.deribitUrl('BTC_USDC'), 'https://www.deribit.com/spot/BTC_USDC');
  assert.equal(C.deribitUrl(''), 'https://www.deribit.com/options/BTC');
  const p = C.parseCmd('pt buy 0.1 spot');
  assert.equal(p.t, 'pt'); assert.equal(p.spot, true); assert.equal(p.dir, 'buy'); assert.equal(p.amt, 0.1);
  assert.equal(C.parseCmd('PT SELL 1 SPOT PERP').t, 'err');
  assert.equal(C.parseCmd('PT SELL 1 SPOT C90000').t, 'err');
});
