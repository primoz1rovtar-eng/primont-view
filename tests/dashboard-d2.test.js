// del D2: košarica s klikom, nastavitve (validacija, privzeto, CSS spremenljivke), povzetek COPY, ukazi PT ADD / PT CLEAR / SET / COPY / CLAUDE
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');

const leg = (K, cp, dir, amt) => ({ type: 'opt', coin: 'BTC', dir: dir || 'sell', amt: amt || 0.1, exp: '13DEC26', K, cp: cp || 'C' });

test('košarica: klik doda nogo, ponoven klik jo odstrani; več nog naenkrat', () => {
  let L = [];
  let r = C.basketToggle(L, leg(99000)); assert.equal(r.added, true); L = r.legs;
  r = C.basketToggle(L, leg(100000)); assert.equal(r.added, true); L = r.legs;
  r = C.basketToggle(L, leg(84000, 'P')); L = r.legs;
  assert.equal(L.length, 3);
  assert.equal(C.basketHas(L, leg(100000)), true);
  assert.equal(C.basketHas(L, leg(100000, 'C', 'buy')), false, 'druga smer = druga noga');
  r = C.basketToggle(L, leg(100000)); assert.equal(r.added, false); L = r.legs;
  assert.equal(L.length, 2); assert.equal(C.basketHas(L, leg(100000)), false);
  assert.equal(C.basketHas(L, leg(99000)), true);
  // vhodni seznam se ne spremeni
  const L0 = [leg(1)]; C.basketToggle(L0, leg(2)); assert.equal(L0.length, 1);
});

test('košarica: dodaj (chain, roll) ne zamenja; enaka noga dobi prišteto količino', () => {
  let L = [leg(99000)];
  L = C.basketAdd(L, [leg(105000, 'C', 'buy', 0.5), leg(110000, 'C', 'sell', 0.5)]);
  assert.equal(L.length, 3);
  L = C.basketAdd(L, leg(99000, 'C', 'sell', 0.2));
  assert.equal(L.length, 3); assert.equal(L[0].amt, 0.3);
  assert.equal(C.basketAdd(L, { ...leg(1), amt: 0 }).length, 3, 'količina 0 se ne doda');
});

test('košarica iz localStorage: samo veljavne noge', () => {
  const bad = [null, 5, { type: 'opt', coin: 'BTC', dir: 'sell', amt: 0.1, exp: 'xx', K: 1, cp: 'C' }, { type: 'perp', coin: 'DOGE', dir: 'buy', amt: 1 },
    { type: 'opt', coin: 'BTC', dir: 'sell', amt: -1, exp: '13DEC26', K: 1, cp: 'C' }];
  const ok = [leg(99000), { type: 'perp', coin: 'ETH', dir: 'buy', amt: 1000 }];
  assert.deepEqual(C.basketClean(bad.concat(ok)), ok);
  assert.deepEqual(C.basketClean('neveljavno'), []);
});

test('ukazi PT ADD, PT CLEAR, SET, COPY, CLAUDE', () => {
  const a = C.parseCmd('pt add sell 0.1 c99000 13dec');
  assert.equal(a.t, 'pt'); assert.equal(a.add, true); assert.equal(a.dir, 'sell'); assert.equal(a.amt, 0.1); assert.equal(a.cp, 'C'); assert.equal(a.K, 99000); assert.equal(a.day, 13);
  const b = C.parseCmd('PT ADD BUY 1 P3000 27DEC26');
  assert.equal(b.add, true); assert.equal(b.dir, 'buy'); assert.equal(b.yy, '26');
  assert.equal(C.parseCmd('PT SELL 0.1 C99000 13DEC').add, undefined, 'PT brez ADD samo predizpolni');
  assert.equal(C.parseCmd('PT ADD').t, 'err');
  assert.match(C.parseCmd('PT ADD 0.1 C99000 13DEC').msg, /smer/);
  assert.deepEqual(C.parseCmd('pt clear'), { t: 'ptclear' });
  assert.equal(C.parseCmd('PT CLEAR X').t, 'err');
  assert.deepEqual(C.parseCmd('set'), { t: 'settings' });
  assert.deepEqual(C.parseCmd('Nastavitve'), { t: 'settings' });
  assert.deepEqual(C.parseCmd('copy'), { t: 'copy' });
  assert.deepEqual(C.parseCmd('KOPIRAJ'), { t: 'copy' });
  assert.deepEqual(C.parseCmd('claude'), { t: 'claude' });
});

test('nastavitve: privzete vrednosti ustrezajo obstoječim (SR_DEF, ROLL_DEF, LQ_DEF, ROI 0.1)', () => {
  const d = C.setDefaults();
  assert.equal(d['sr.div'], 21); assert.equal(d['sr.cm'], 2); assert.equal(d['sr.pm'], 3); assert.equal(d['sr.lin'], 3); assert.equal(d['sr.maxD'], 30);
  assert.equal(d['sr.sq'], true); assert.equal(d['sr.put'], true);
  assert.equal(d['roi.coll'], 0.1); assert.equal(d['roi.amt.BTC'], 0.1);
  assert.equal(d['risk.lvW'], 80); assert.equal(d['risk.lvL'], 100); assert.equal(d['risk.alD'], 10);
  assert.equal(d['roll.dAbs'], 0.35); assert.equal(d['roll.dte'], 2); assert.equal(d['roll.n'], 3); assert.equal(d['roll.debit'], true);
  assert.equal(d['conc.exp'], 50); assert.equal(d['conc.k'], 35);
  assert.equal(d['data.ref'], '60'); assert.equal(d['data.claude'], 'https://claude.ai');
  assert.deepEqual(Object.keys(C.setDefaults('roll')).sort(), ['roll.dAbs', 'roll.debit', 'roll.dte', 'roll.minCr', 'roll.n']);
  // vsak ključ je unikaten in privzeta vrednost prestane validacijo
  const all = C.SET_SCHEMA.flatMap(g => g.f.map(f => f.k)); assert.equal(new Set(all).size, all.length);
  for (const k of all) assert.equal(C.setValidate(k, d[k], d).ok, true, k);
});

test('nastavitve: validacija – neveljavno zavrne s sporočilom', () => {
  const cur = C.setDefaults();
  assert.deepEqual(C.setValidate('sr.div', '25', cur), { ok: true, v: 25 });
  assert.deepEqual(C.setValidate('roi.coll', '0,2', cur), { ok: true, v: 0.2 });
  for (const [k, v] of [['sr.div', '0'], ['sr.div', 'abc'], ['sr.div', ''], ['sr.maxD', '9999'], ['roll.n', '4'], ['roll.n', '2.5'], ['ma.e1', '1'],
    ['risk.lvW', '100'], ['risk.lvL', '80'], ['look.fs', '40'], ['look.up', 'red'], ['look.pal', 'xx'], ['data.ref', '15'], ['roi.amt.BTC', '0'], ['roll.dAbs', '-1']]) {
    const r = C.setValidate(k, v, cur); assert.equal(r.ok, false, k + '=' + v); assert.ok(r.msg && r.msg.length > 3, k);
  }
  assert.equal(C.setValidate('risk.lvW', 70, { ...cur, 'risk.lvL': 90 }).ok, true);
  assert.equal(C.setValidate('risk.lvW', 95, { ...cur, 'risk.lvL': 90 }).ok, false);
  assert.equal(C.setValidate('nekaj.drugega', 1, cur).ok, false);
  assert.deepEqual(C.setValidate('sr.sq', false, cur), { ok: true, v: false });
  assert.deepEqual(C.setValidate('look.up', '#AABBCC', cur), { ok: true, v: '#aabbcc' });
  assert.deepEqual(C.setValidate('look.up', '', cur), { ok: true, v: '' });
});

test('nastavitve: seznam korakov stress mreže in URL', () => {
  assert.deepEqual(C.setValidate('risk.sp', '-30, -20, -10, 0, 10, 20').v, [-30, -20, -10, 0, 10, 20]);
  assert.deepEqual(C.setValidate('risk.sp', '20 -40 0').v, [-40, 0, 20], 'uredi naraščajoče');
  assert.deepEqual(C.setValidate('risk.sv', '0;30').v, [0, 30]);
  assert.equal(C.setValidate('risk.sp', '5').ok, false, 'premalo');
  assert.equal(C.setValidate('risk.sp', '0, 0, 10').ok, false, 'ponovitev');
  assert.equal(C.setValidate('risk.sp', '-95, 0').ok, false, 'izven mej');
  assert.equal(C.setValidate('risk.sp', 'a, b').ok, false);
  assert.equal(C.setValidate('data.claude', 'https://claude.ai/project/abc-123').ok, true);
  for (const u of ['http://claude.ai', 'javascript:alert(1)', 'https://', 'claude.ai', 'https://x.ai/"><script>']) assert.equal(C.setValidate('data.claude', u).ok, false, u);
});

test('Strike Radar: "vse linearno" (sq:false) in √t privzeto', () => {
  const cfg = { ...C.SR_DEF };
  const m = C.srMove(42, cfg); // 2 %
  assert.equal(C.srDist(9, 42, cfg, 1).toFixed(6), (m * 3 * Math.sqrt(3)).toFixed(6));
  assert.equal(C.srDist(9, 42, { ...cfg, sq: false }, 1).toFixed(6), (m * 9).toFixed(6));
  assert.equal(C.srDist(2, 42, { ...cfg, sq: false }, 2), C.srDist(2, 42, cfg, 2), 'do lin dni enako');
});

test('stress razredi in roll z nastavljivimi pragovi', () => {
  assert.equal(C.mmCls(85), 2); assert.equal(C.mmCls(85, 90, 110), 1); assert.equal(C.mmCls(105, 90, 110), 2); assert.equal(C.mmCls(115, 90, 110), 3);
  assert.equal(C.mmCls(Infinity, 90, 110), 3); assert.equal(C.mmCls(40, 50, 100), 1, 'spodnji prag sledi nizkemu opozorilu');
});

test('CSS spremenljivke palete: privzeta PriMont, D, TradingView, svetla, lastne barve, pisava in gostota', () => {
  const d = C.lookVars({});
  assert.equal(d['--d-bg'], '#000000'); assert.equal(d['--d-acc'], '#ff3131'); assert.equal(d['--d-glass'], undefined);
  assert.equal(C.lookVars({ pal: 'd' })['--d-bg'], '#0a0f1c'); assert.equal(C.lookVars({ pal: 'd' })['--d-up'], '#3ad6a4'); assert.equal(d['--d-fz'], '1'); assert.equal(d['--d-dz'], '1');
  assert.equal(C.lookVars({ pal: 'tv' })['--d-bg'], '#131722');
  assert.equal(C.lookVars({ pal: 'light' })['--d-text'], '#1b2130');
  const u = C.lookVars({ pal: 'tv', up: '#00FF00', dn: 'rdeča', fs: 15, dens: 'c' });
  assert.equal(u['--d-up'], '#00ff00'); assert.equal(u['--d-dn'], '#f23645', 'neveljavna barva -> paleta'); assert.equal(u['--d-fz'], '1.25'); assert.equal(u['--d-dz'], '0.45');
  for (const P of Object.values(C.PALETTES)) for (const [k, v] of Object.entries(P)) if (k !== 'lab' && k !== 'glass') assert.match(v, /^#[0-9a-f]{6}$/, k);
});

test('COPY povzetek: vsebuje stanje, NE vsebuje ključev ali ID-jev računa', () => {
  const secret = 'Zx9-SECRET-abcdef123456', cid = 'CLIENTID_77aa', tok = 'ghp_TOKENxyz';
  const d = {
    t: Date.UTC(2026, 11, 7, 10, 30), coin: 'BTC', S: 101234.5, dvol: 48.2, margin: 'BTC margin',
    g: { delta: 0.123, deltaUsd: 12450, gamma1: -320, vega: -850, theta: 410, thetaPct: 0.21 },
    mmPct: 42.5, liq: 140000, liqPct: 38, mm80: 131000, mm80Pct: 29, eq: 195000, lv: { w: 80, l: 100 },
    carry: { thS: 410, f7: 35, net: 375, moPct: 5.8 }, fund: { ann: 0.08, perp: 60000, day: 13 },
    pos: [{ perp: true, qty: 60000, usd: 60000, entry: 95000 }, { K: 105000, cp: 'C', exp: '13DEC26', qty: -0.5, val: 0.0042, usd: 425, days: 6.1, od: 3.7, st: 'ROLL – ogrožena' }],
    basket: [{ dir: 'sell', amt: 0.1, inst: 'BTC-27DEC26-120000-C', prem: 0.0021 }],
    after: { delta: 0.08, theta: 450, mmPct: 47.1, liq: 138000, mm80: 129000, net: 410, roi: 0.31 },
    // tudi če bi kdo podal ključe, jih povzetek ne izpiše
    drbKey: { id: cid, secret }, ghToken: tok, client_id: cid, access_token: tok, account: { id: 'ACC-123456', email: 'x@y.z' }
  };
  const s = C.copySummary(d);
  for (const x of [secret, cid, tok, 'ACC-123456', 'x@y.z', 'secret', 'token', 'client']) assert.equal(s.toLowerCase().includes(x.toLowerCase()), false, x);
  for (const x of ['BTC', '101,235', 'DVOL 48.2', 'Net delta', 'Gama', 'Vega', 'Theta', 'MM poraba 42.5 %', 'LIQ 140,000', 'MM80 131,000', 'Carry', 'Perp funding',
    'C 105,000 13DEC26', 'ROLL', 'LONG PERP', 'Košarica (1)', 'SELL 0.10 BTC-27DEC26-120000-C', 'Po seji', 'ROI seje 0.31'])
    assert.ok(s.includes(x), 'manjka: ' + x + '\n' + s);
  assert.ok(C.copySummary({}).includes('Košarica: prazna'));
});
