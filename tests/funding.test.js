// funding annualization: povprečje interest_1h × 24 = dnevno, × 365 = letno (kot v Carry metru)
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('konstanten funding 0,00125 %/h -> 0,03 %/dan -> 10,95 % letno', () => {
  const L = Array.from({ length: 24 * 7 }, () => ({ interest_1h: 0.0000125 }));
  near(C.fundDaily(L), 0.0003, 1e-15);
  near(C.fundAnn(C.fundDaily(L)), 0.1095, 1e-12);
});

test('povprečje mešanih (tudi negativnih) stopenj', () => {
  const L = [{ interest_1h: 0.00002 }, { interest_1h: -0.00001 }, { interest_1h: 0.00005 }, { interest_1h: 0 }];
  near(C.fundDaily(L), (0.00006 / 4) * 24, 1e-15);
  near(C.fundAnn(-0.0001), -0.0365, 1e-15);
});

test('brez podatkov -> null', () => {
  assert.equal(C.fundDaily([]), null);
  assert.equal(C.fundAnn(null), null);
});
