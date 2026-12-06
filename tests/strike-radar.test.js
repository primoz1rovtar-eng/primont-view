// Strike Radar: premik = DVOL/21, razdalja = mult × (t·premik do 3 dni, nato premik·3·sqrt(t/3)) – zveznost pri t = 3
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');
const cfg = { ...C.SR_DEF };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b}`);

test('dnevni premik in razdalje', () => {
  const dv = 52.5, m = dv / 21; // 2,5 %
  near(C.srMove(dv, cfg), m, 1e-12);
  near(C.srDist(1, dv, cfg, 2), 2 * m, 1e-12, 't=1 call');
  near(C.srDist(3, dv, cfg, 2), 2 * 3 * m, 1e-12, 't=3 call');
  near(C.srDist(3, dv, cfg, 3), 3 * 3 * m, 1e-12, 't=3 put');
  near(C.srDist(12, dv, cfg, 1), m * 3 * 2, 1e-12, 't=12: 3·premik·sqrt(4)');
  near(C.srDist(0, dv, cfg, 2), 0, 1e-12);
});

test('zveznost in monotonost pri t = 3 (lin)', () => {
  const dv = 60, e = 1e-9;
  near(C.srDist(3 - e, dv, cfg, 2), C.srDist(3 + e, dv, cfg, 2), 1e-6, 'skok pri t=3');
  // odvod: levo m, desno m/2 (sqrt) -> zvezna funkcija, lom v naklonu
  const m = dv / 21, h = 1e-6;
  near((C.srDist(3, dv, cfg, 1) - C.srDist(3 - h, dv, cfg, 1)) / h, m, 1e-5, 'naklon levo');
  near((C.srDist(3 + h, dv, cfg, 1) - C.srDist(3, dv, cfg, 1)) / h, m / 2, 1e-5, 'naklon desno');
  let prev = -1; for (let t = 0; t <= 30; t += 0.1) { const d = C.srDist(t, dv, cfg, 2); assert.ok(d >= prev); prev = d }
  // drug lin (npr. 5 dni) je tudi zvezen
  const c5 = { ...cfg, lin: 5 }; near(C.srDist(5 - e, dv, c5, 2), C.srDist(5 + e, dv, c5, 2), 1e-6, 'lin=5');
});

test('srCompute: strike za pasom, filter likvidnosti, put stikalo, izključeni expiryji', () => {
  const now = Date.UTC(2026, 11, 6, 8), S = 100000, dv = 42; // premik 2 %/dan
  const L = (n, bid, ask, oi) => ({ instrument_name: n, bid_price: bid, ask_price: ask, open_interest: oi, mark_iv: 45, underlying_price: S });
  // 9DEC26 = 3 dni -> call pas 2·3·2 % = 12 % (112 000), put pas 3·3·2 % = 18 % (82 000)
  const book = [
    L('BTC-9DEC26-110000-C', 0.004, 0.005, 50), L('BTC-9DEC26-112000-C', 0.003, 0.0035, 2), // 112k: premalo OI
    L('BTC-9DEC26-114000-C', 0.002, 0.0022, 40), L('BTC-9DEC26-116000-C', 0.001, 0.0011, 40),
    L('BTC-9DEC26-80000-P', 0.002, 0.0023, 30), L('BTC-9DEC26-84000-P', 0.003, 0.009, 30), // 84k: spread prevelik
    L('ETH-9DEC26-4000-C', 0.01, 0.011, 999), L('BTC-26JAN27-150000-C', 0.01, 0.011, 99), // druga valuta / > 30 dni
  ];
  const r = C.srCompute(book, S, dv, now, cfg, 'BTC');
  assert.equal(r.rows.length, 1);
  const x = r.rows[0];
  near(x.days, 3, 1e-9); near(x.tc, 12, 1e-9); near(x.tp, 18, 1e-9);
  near(x.Kc, 112000, 1e-6); near(x.Kp, 82000, 1e-6);
  assert.equal(x.call.K, 114000); assert.equal(x.call.ok, true);
  assert.equal(x.put.K, 80000); assert.equal(x.put.ok, true);
  near(x.call.premUsd, 0.002 * S, 1e-9);
  assert.equal(C.srCompute(book, S, dv, now, { ...cfg, put: false }, 'BTC').rows[0].put, null);
  assert.equal(C.srCompute(book, S, dv, now, { ...cfg, ex: ['9DEC26'] }, 'BTC').rows[0].on, false);
  // nadomestek znotraj pasu (⚠), če za pasom ni likvidnega
  const r2 = C.srCompute(book.filter(o => !/11[46]000-C/.test(o.instrument_name)), S, dv, now, cfg, 'BTC');
  assert.equal(r2.rows[0].call.K, 110000); assert.equal(r2.rows[0].call.ok, false);
});
