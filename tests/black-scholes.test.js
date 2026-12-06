// Black-Scholes (Black-76, r = 0) cene in greki proti referenčnim vrednostim (izračunano neodvisno z erf v Pythonu)
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');

const REF = [ // F, K, T, iv, call, put, deltaC, deltaP, gamma (na 1 USD), vega (na 1 IV točko)
  [100, 100, 1, 0.2, 7.965567455, 7.965567455, 0.5398278373, -0.4601721627, 0.01984762737, 0.3969525475],
  [100, 110, 0.5, 0.3, 4.745683813, 14.74568381, 0.3657125384, -0.6342874616, 0.01773055413, 0.265958312],
  [100000, 120000, 30/365, 0.55, 1057.038506, 21057.03851, 0.1406429985, -0.8593570015, 1.415970862e-05, 64.00964169],
  [3500, 3000, 7/365, 0.7, 507.4651245, 7.465124485, 0.9493563249, -0.0506436751, 0.000307091169, 0.5050177376],
];
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

test('cene call/put', () => {
  for (const [F, K, T, iv, c, p] of REF) {
    const tol = 3e-7 * F + 1e-9; // nCdf je Abramowitz-Stegun 7.1.26 (napaka < 1.5e-7)
    near(C.bsUsd(F, K, T, iv, 'C'), c, tol, `call ${F}/${K}`);
    near(C.bsUsd(F, K, T, iv, 'P'), p, tol, `put ${F}/${K}`);
  }
});

test('put-call pariteta (r = 0): C − P = F − K', () => {
  for (const [F, K, T, iv] of REF) near(C.bsUsd(F, K, T, iv, 'C') - C.bsUsd(F, K, T, iv, 'P'), F - K, 1e-6 * F, `pariteta ${F}/${K}`);
});

test('delta, gamma, vega', () => {
  for (const [F, K, T, iv, , , dc, dp, g, v] of REF) {
    near(C.bsDelta(F, K, T, iv, 'C'), dc, 3e-7, 'delta call');
    near(C.bsDelta(F, K, T, iv, 'P'), dp, 3e-7, 'delta put');
    near(C.bsGamma(F, K, T, iv), g, Math.abs(g) * 1e-8, 'gamma');
    near(C.bsVega(F, K, T, iv), v, Math.abs(v) * 1e-8, 'vega');
  }
});

test('greki se ujemajo s končnimi razlikami cene', () => {
  const [F, K, T, iv] = [100000, 110000, 20/365, 0.6], h = 1;
  const fd = (C.bsUsd(F + h, K, T, iv, 'C') - C.bsUsd(F - h, K, T, iv, 'C')) / (2 * h);
  near(fd, C.bsDelta(F, K, T, iv, 'C'), 1e-4, 'delta ≈ dC/dF');
  const vd = (C.bsUsd(F, K, T, iv + 0.005, 'C') - C.bsUsd(F, K, T, iv - 0.005, 'C')) / 1; // na 1 IV točko
  near(vd, C.bsVega(F, K, T, iv), 0.05, 'vega ≈ dC/dIV');
});

test('robni primeri: potečena opcija = notranja vrednost', () => {
  assert.equal(C.bsUsd(100, 90, 0, 0.5, 'C'), 10);
  assert.equal(C.bsUsd(100, 90, 0, 0.5, 'P'), 0);
  assert.equal(C.bsDelta(100, 90, 0, 0.5, 'C'), 1);
  assert.equal(C.bsDelta(100, 110, -1, 0.5, 'P'), -1);
  assert.equal(C.bsGamma(100, 100, 0, 0.5), 0);
});

test('expTs: Deribit koda expiryja -> 08:00 UTC', () => {
  assert.equal(C.expTs('27DEC26'), Date.UTC(2026, 11, 27, 8));
  assert.equal(C.expTs('5JAN27'), Date.UTC(2027, 0, 5, 8));
  assert.equal(C.expTs('PERPETUAL'), null);
});
