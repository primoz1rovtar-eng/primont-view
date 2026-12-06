// greki na grafu: seštevek Deribit grekov ene valute iz private/get_positions
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

const P = [
  { instrument_name: 'BTC-PERPETUAL', size: 50000, delta: 0.5 },
  { instrument_name: 'BTC-26DEC26-120000-C', size: -2, delta: -0.3, gamma: -0.00002, vega: -150 },
  { instrument_name: 'BTC_USDC-PERPETUAL', size: 0.2 },                      // brez polja delta -> size (BTC)
  { instrument_name: 'BTC-27MAR27', size: 10000, size_currency: 0.1 },         // dated future brez delte -> size_currency
  { instrument_name: 'BTC_USDC-26DEC26-90000-P', size: -1, delta: 0.2, gamma: -0.00001, vega: -50 },
  { instrument_name: 'ETH-PERPETUAL', size: 10000, delta: 2.8 },             // druga valuta
  { instrument_name: 'BTC-26DEC26-130000-C', size: 0, delta: 0 },            // zaprta pozicija
];

test('BTC: samo BTC pozicije, net = opcije + perp + futures', () => {
  const g = C.greeksAgg(P, 'BTC', 100000);
  assert.equal(g.n, 5); assert.equal(g.nOpt, 2);
  near(g.dOpt, -0.1, 1e-12, 'Δ opcij');
  near(g.dFut, 0.5 + 0.2 + 0.1, 1e-12, 'Δ futures');
  near(g.net, 0.7, 1e-12, 'net');
  near(g.netUsd, 70000, 1e-6);
  near(g.g1, -0.00003 * 100000 * 0.01, 1e-12, 'gamma na 1 %');
  near(g.vega, -200, 1e-12);
});

test('ETH: samo ETH pozicije; brez pozicij -> n = 0', () => {
  const g = C.greeksAgg(P, 'ETH', 3500);
  assert.equal(g.n, 1); near(g.net, 2.8, 1e-12); assert.equal(g.nOpt, 0);
  assert.equal(C.greeksAgg([], 'BTC', 100000).n, 0);
  assert.equal(C.greeksAgg(null, 'BTC', 100000).n, 0);
});

test('gamma 1 % = sprememba delte pri +1 % (BS, končne razlike)', () => {
  const [F, K, T, iv, size] = [100000, 115000, 14 / 365, 0.5, -3];
  const gPos = size * C.bsGamma(F, K, T, iv);
  const g = C.greeksAgg([{ instrument_name: 'BTC-20DEC26-115000-C', size, delta: 0, gamma: gPos, vega: 0 }], 'BTC', F);
  const dd = size * (C.bsDelta(F * 1.005, K, T, iv, 'C') - C.bsDelta(F * 0.995, K, T, iv, 'C'));
  near(g.g1, dd, Math.abs(dd) * 1e-3, 'Γ1%');
});
