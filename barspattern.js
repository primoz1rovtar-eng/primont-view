/* PriMont View - Bars Pattern (kot TradingView): kopija svečk, projicirana med dve sidri.
   Svečke so shranjene kot log-razmerja glede na zaprtje prve svečke (celo število x1000).
   Cena svečke = p1.value * exp(k * L/1000),  k = ln(p2.value/p1.value) / (lc/1000)
   => prva svečka (close) leži na p1, zadnja (close) na p2; vlečenje sidra spremeni merilo.
   X: svečke enakomerno med p1 in p2 (po pikslih = po indeksih, kot TV). */
(function () {
  /* Risbe, ki so bile v TradingViewu na podoknih indikatorjev (RSI/MFI, vrednosti 0-100), ne na ceni.
     Podpis: simbol -> [ime, vrednost prve točke]. Odstranimo jih iz uvoza (tv_drawings.json) in iz že shranjenih risb. */
  const SUB = {
    BTCUSD: [['rayLine', 89.92157]],
    ETHUSD: [['segment', 84.4136]],
    ETHBTC: [['segment', 93.5716], ['rayLine', 91.34855], ['horizontalStraightLine', 1]],
    PAXG: [['segment', 88.53311]]
  };
  const isSub = (id, d) => {
    const L = SUB[id]; if (!L || !d || !d.points || !d.points[0]) return false;
    return L.some(s => s[0] === d.name && Math.abs(d.points[0].value - s[1]) < 1e-6 * Math.max(1, Math.abs(s[1])));
  };
  try {
    if (!localStorage.getItem('lc_subclean1')) {
      for (const id of Object.keys(SUB).concat(['BTC-PERPETUAL'])) {
        const key = 'lc_draw_' + id, raw = localStorage.getItem(key); if (!raw) continue;
        const arr = JSON.parse(raw), sid = id === 'BTC-PERPETUAL' ? 'BTCUSD' : id;
        const out = arr.filter(d => !isSub(sid, d));
        if (out.length !== arr.length) localStorage.setItem(key, JSON.stringify(out));
      }
      localStorage.setItem('lc_subclean1', 'true');
    }
  } catch (e) {}
  try {
    const of = window.fetch;
    window.fetch = function (u) {
      const p = of.apply(this, arguments);
      if (typeof u === 'string' && u.indexOf('tv_drawings.json') >= 0) {
        return p.then(r => r.json().then(j => {
          for (const id of Object.keys(j)) if (Array.isArray(j[id])) j[id] = j[id].filter(d => !isSub(id, d));
          return new Response(JSON.stringify(j), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }));
      }
      return p;
    };
  } catch (e) {}

  if (!window.klinecharts) return;
  const ln = (a) => Math.log(a);
  klinecharts.registerOverlay({
    name: 'barsPattern', totalStep: 3,
    needDefaultPointFigure: true, needDefaultXAxisFigure: true, needDefaultYAxisFigure: true,
    createPointFigures: ({ overlay, coordinates, yAxis, bounding }) => {
      const ed = overlay.extendData || {}, B = ed.b, P = overlay.points || [];
      if (!B || B.length < 2 || coordinates.length < 2 || !yAxis || !P[0] || !P[1]) return [];
      const v1 = P[0].value, v2 = P[1].value, lc = (ed.lc || 0) / 1000;
      if (!(v1 > 0) || !(v2 > 0) || !lc) return [];
      const k = ln(v2 / v1) / lc;
      const Y = (L) => yAxis.convertToPixel(v1 * Math.exp(k * L / 1000));
      const n = B.length, x1 = coordinates[0].x, x2 = coordinates[1].x, step = (x2 - x1) / (n - 1);
      const col = ed.c || '#ffffff', mode = 2; /* fraktali vedno kot črta (close) */
      const bw = Math.max(1, Math.abs(step) * 0.7), W = (bounding && bounding.width) || 4000, F = [];
      if (mode >= 2) {
        const pts = B.map((b, i) => ({ x: x1 + i * step, y: Y(b[3]) }));
        F.push({ type: 'line', attrs: { coordinates: pts }, styles: { color: col, size: 1.5 } });
        return F;
      }
      for (let i = 0; i < n; i++) {
        const x = x1 + i * step; if (x < -60 || x > W + 60) continue;
        const b = B[i], yo = Y(b[0]), yh = Y(b[1]), yl = Y(b[2]), yc = Y(b[3]);
        F.push({ type: 'line', attrs: { coordinates: [{ x, y: yh }, { x, y: yl }] }, styles: { color: col, size: 1 } });
        if (mode === 0) {
          F.push({ type: 'line', attrs: { coordinates: [{ x: x - bw / 2, y: yo }, { x, y: yo }] }, styles: { color: col, size: 1 } });
          F.push({ type: 'line', attrs: { coordinates: [{ x, y: yc }, { x: x + bw / 2, y: yc }] }, styles: { color: col, size: 1 } });
        } else {
          const up = b[3] >= b[0];
          F.push({ type: 'rect', attrs: { x: x - bw / 2, y: Math.min(yo, yc), width: bw, height: Math.max(1, Math.abs(yc - yo)) },
            styles: { style: 'stroke_fill', color: up ? col + '33' : col, borderColor: col, borderSize: 1 } });
        }
      }
      return F;
    }
  });

  /* FRAKTALI: samo na BTCUSD (Bitstamp), nikoli na BTC perpu, vedno kot črta.
     Pravilo se uveljavi SINHRONO ob vsakem nalaganju (pred glavnim skriptom) in ob vsakem shranjevanju perp risb,
     zato ga ne more povoziti risba, ki je ostala v spominu grafa. */
  const LINE = 2, PERP = 'lc_draw_BTC-PERPETUAL', MAIN = 'lc_draw_BTCUSD';
  const sig = (p) => p && p[0] && p[1] ? Math.round(p[0].timestamp / 864e5) + ':' + Math.round(p[1].timestamp / 864e5) : '';
  const parse = (raw) => { try { const a = JSON.parse(raw || '[]'); return Array.isArray(a) ? a : [] } catch (e) { return [] } };
  const S = Storage.prototype, setRaw = S.setItem;
  const toLine = (d) => { d.extendData = Object.assign({}, d.extendData, { mode: LINE }); return d };
  /* premakne fraktale iz seznama perp risb na BTCUSD, vrne perp seznam brez fraktalov */
  const movePerp = (perpArr) => {
    const bp = perpArr.filter(d => d && d.name === 'barsPattern');
    if (bp.length) {
      const main = parse(localStorage.getItem(MAIN));
      const have = new Set(main.filter(d => d && d.name === 'barsPattern').map(d => sig(d.points)));
      for (const d of bp) { const k = sig(d.points); if (!have.has(k)) { main.push(toLine(d)); have.add(k) } }
      setRaw.call(localStorage, MAIN, JSON.stringify(main));
    }
    return perpArr.filter(d => !(d && d.name === 'barsPattern'));
  };
  try {
    S.setItem = function (k, v) {
      if (this === localStorage && k === PERP) { try { v = JSON.stringify(movePerp(parse(v))) } catch (e) {} }
      return setRaw.call(this, k, v);
    };
    /* ob vsakem nalaganju: perp -> BTCUSD, vse fraktale v vseh grafih -> črta */
    const p = localStorage.getItem(PERP);
    if (p) setRaw.call(localStorage, PERP, JSON.stringify(movePerp(parse(p))));
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i); if (!k || k.indexOf('lc_draw_') !== 0) continue;
      const L = parse(localStorage.getItem(k)); let ch = false;
      for (const d of L) if (d && d.name === 'barsPattern' && (!d.extendData || d.extendData.mode !== LINE)) { toLine(d); ch = true }
      if (ch) setRaw.call(localStorage, k, JSON.stringify(L));
    }
  } catch (e) {}

  /* enkratni uvoz iz TradingViewa (bars_patterns.json): doda samo manjkajoče, perp se preskoči */
  const VER = 'lc_bpimp3_done';
  if (!localStorage.getItem(VER)) fetch('bars_patterns.json?t=' + Date.now()).then(r => r.ok ? r.json() : null).then(j => {
    if (!j) return; let changed = false;
    for (const [id, list] of Object.entries(j)) {
      if (id === 'BTC-PERPETUAL' || id === 'BTC-PERP') continue;
      const key = 'lc_draw_' + id, cur = parse(localStorage.getItem(key));
      const have = new Set(cur.filter(d => d && d.name === 'barsPattern').map(d => sig(d.points)));
      for (const d of list) if (!have.has(sig(d.points))) {
        cur.push({ name: 'barsPattern', points: d.points, styles: { line: { color: d.c, size: 1 } }, lock: false, extendData: { c: d.c, mode: LINE, lc: d.lc, b: d.b } });
        changed = true;
      }
      setRaw.call(localStorage, key, JSON.stringify(cur));
    }
    setRaw.call(localStorage, VER, 'true');
    if (changed && !sessionStorage.getItem('bpReloaded3')) { sessionStorage.setItem('bpReloaded3', '1'); location.reload(); }
  }).catch(() => {});
})();
