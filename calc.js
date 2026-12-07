/* PriMont View – čisti izračuni (brez DOM, brez omrežja). Uporabljata jih index.html (window.PVCalc) in testi (node --test tests/).
   Vsebina je izrezana iz index.html brez spremembe vedenja; dodani so samo bsGamma, bsVega, fundDaily, fundAnn (+ concAgg, concWarn za koncentracijo; parseCmd, resolveExp za ukazno vrstico Dashboard looka;
   del B: mmPctOf/pctTxt (∞), noge pre-tradea, spotApply, pmeMargins, liqClass, chainRows, deribitUrl;
   del C: payoff krivulje (payoff, payHorizons, payEntry, payZeros), roll (rollThreat, rollCands); ukaza PAYOFF in ROLL v parseCmd;
   del D1: ROI 0.1 / ROI IM / ROI seje, theta % portfelja, perp funding po obdobjih, razredi stress matrike, mergePos; fokus GREKI, KOŠARICA, POZICIJE, STRESS). */
(function(root, factory){
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m; else root.PVCalc = m;
})(typeof self !== 'undefined' ? self : this, function(){
  'use strict';
  /* ---------- datumi expiryjev (Deribit koda, npr. 27DEC26 -> 08:00 UTC) ---------- */
  const MON = {JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11};
  const expTs = code => { const m=/^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(code); return m ? Date.UTC(2000+ +m[3], MON[m[2]], +m[1], 8) : null };

  /* ---------- STRIKE RADAR ---------- */
  const SR_DEF = {div:21, cm:2, pm:3, lin:3, maxD:30, oi:{BTC:10, ETH:100}, spr:40, put:true, ex:[]};
  const srMove = (dvol, cfg) => dvol/cfg.div;
  const srDist = (t, dvol, cfg, mult) => { const m=srMove(dvol,cfg), L=Math.max(1e-9,cfg.lin); return mult*(t<=L ? t*m : m*L*Math.sqrt(t/L)) };
  const bsDelta = (F,K,T,iv,cp) => { if (!(T>0) || !(iv>0)) return cp==='C' ? (F>K?1:0) : (F<K?-1:0); const s=iv*Math.sqrt(T), d1=(Math.log(F/K)+s*s/2)/s; return cp==='C' ? nCdf(d1) : nCdf(d1)-1 };
  /* book = public/get_book_summary_by_currency (opcije), S = cena (perp), dvol = DVOL; vrne pasove in predlagane strike po expiryjih */
  function srCompute(book, S, dvol, now, cfg, cur){
    const by={}, minOi=(cfg.oi&&cfg.oi[cur])!=null ? cfg.oi[cur] : (SR_DEF.oi[cur]||0);
    for (const o of book||[]){ const p=o.instrument_name.split('-'); if (p.length!==4 || p[0]!==cur) continue; const ts=expTs(p[1]); if (!ts) continue;
      const days=(ts-now)/864e5; if (!(days>0) || days>cfg.maxD) continue;
      (by[p[1]]=by[p[1]]||{code:p[1], ts, days, L:[]}).L.push(o) }
    const liq = o => { const b=o.bid_price, a=o.ask_price; if (!(b>0) || !(a>0)) return null; const spr=(a-b)/((a+b)/2)*100;
      return (o.open_interest||0)>=minOi && spr<=cfg.spr ? spr : null };
    const pick = (e, cp, Kt) => { if (Kt==null) return null;
      const c=e.L.filter(o=>o.instrument_name.endsWith('-'+cp)).map(o=>({o, K:+o.instrument_name.split('-')[2], spr:liq(o)})).filter(x=>x.spr!=null);
      const beyond=c.filter(x=> cp==='C' ? x.K>=Kt : x.K<=Kt).sort((a,b)=>Math.abs(a.K-Kt)-Math.abs(b.K-Kt))[0];
      // nadomestek znotraj pasu samo, če je strike vsaj 75 % razdalje do pasu (sicer bi predlagal preblizu cene)
      const inside=c.filter(x=> (cp==='C' ? x.K<Kt && x.K>S : x.K>Kt && x.K<S) && Math.abs(x.K-S)>=0.75*Math.abs(Kt-S)).sort((a,b)=>Math.abs(a.K-Kt)-Math.abs(b.K-Kt))[0];
      const x=beyond||inside; if (!x) return null; const o=x.o, F=o.underlying_price||S, T=e.days/365, iv=(o.mark_iv||0)/100;
      return {n:o.instrument_name, K:x.K, cp, ok:!!beyond, bid:o.bid_price, ask:o.ask_price, spr:x.spr, oi:o.open_interest, iv:o.mark_iv, F,
        delta:bsDelta(F,x.K,T,iv,cp), premUsd:o.bid_price*F, theta:bsUsd(F,x.K,T,iv,cp)-bsUsd(F,x.K,Math.max(0,T-1/365),iv,cp), pct:(x.K/S-1)*100} };
    const rows=Object.values(by).sort((a,b)=>a.ts-b.ts).map(e=>{ const tc=srDist(e.days,dvol,cfg,cfg.cm), tp=srDist(e.days,dvol,cfg,cfg.pm);
      const Kc=S*(1+tc/100), Kp=tp<100 ? S*(1-tp/100) : null;
      return {code:e.code, ts:e.ts, days:e.days, tc, tp, Kc, Kp, call:pick(e,'C',Kc), put:cfg.put ? pick(e,'P',Kp) : null, on:!(cfg.ex||[]).includes(e.code)} });
    return {S, dvol, move:srMove(dvol,cfg), minOi, rows};
  }

  /* ---------- TVEGANJE (Black-Scholes, prevrednotenje, margin-call nivo) ---------- */
  const RISK_GRID = [-0.15,-0.12,-0.09,-0.06,-0.03,0.03,0.06,0.09,0.12,0.15];
  const nCdf = x => { const a1=0.254829592,a2=-0.284496736,a3=1.421413741,a4=-1.453152027,a5=1.061405429,p=0.3275911;
    const s=x<0?-1:1, z=Math.abs(x)/Math.SQRT2, t=1/(1+p*z), y=1-(((((a5*t+a4)*t)+a3)*t+a2)*t+a1)*t*Math.exp(-z*z); return 0.5*(1+s*y) };
  const bsUsd = (F,K,T,iv,cp) => { if (!(T>0) || !(iv>0)) return Math.max(0, cp==='C'?F-K:K-F);
    const s=iv*Math.sqrt(T), d1=(Math.log(F/K)+s*s/2)/s, d2=d1-s; return cp==='C' ? F*nCdf(d1)-K*nCdf(d2) : K*nCdf(-d2)-F*nCdf(-d1) };
  /* instrument -> model; p = Deribit pozicija, book = {name:{iv,F}}, idx = {BTC:cena, ETH:cena} */
  function riskItem(p, book, idx, now){
    const n=p.instrument_name, parts=n.split('-'), lin=parts[0].indexOf('_')>0, base=parts[0].split('_')[0];
    const settle = lin ? parts[0].split('_')[1] : base, b=book[n]||{}, F0=b.F||idx[base]||p.mark_price;
    if (parts.length===4){ const T=(expTs(parts[1])-now)/(365*864e5), iv=(b.iv||p.mark_iv||80)/100;
      return {n, kind:'opt', base, settle, lin, size:p.size, K:+parts[2], cp:parts[3], T, iv, F0} }
    return {n, kind:'fut', base, settle, lin, size:p.size, F0};
  }
  /* vrednost pozicije v valuti poravnave pri množitelju cene m (za base) in premiku IV dv (vol točke) */
  function itemVal(it, m, dv){
    const F=it.F0*m;
    if (it.kind==='opt'){ const v=it.size*bsUsd(F, it.K, it.T, Math.max(0.05, it.iv+dv/100), it.cp); return it.lin ? v : v/F }
    return it.lin ? it.size*(F-it.F0) : it.size*(1/it.F0-1/F);
  }
  /* model: {items, eq:{cur:equity v valuti}, px:{cur:cena USD}, other:USD, mm0:USD, scope:Set valut, eb:beta ETH, vs:vol točke na -100 % ln} */
  function riskEqUsd(M, m, dv){
    let tot=M.other||0;
    for (const c of Object.keys(M.eq)){ if (!M.scope.has(c)) continue;
      const mc = c==='BTC' ? m : c==='ETH' ? 1+(m-1)*M.eb : 1;
      let e=M.eq[c];
      for (const it of M.items) if (it.settle===c){ const mi = it.base==='BTC' ? m : it.base==='ETH' ? 1+(m-1)*M.eb : 1;
        e += itemVal(it, mi, dv) - itemVal(it, 1, 0) }
      tot += e*(M.px[c]||0)*mc }
    return tot;
  }
  /* MM poraba v %: equity ≤ 0 -> ∞ (Infinity), ne ogromno število; pctTxt izpiše ∞ */
  const mmPctOf = (mm, eq) => eq>0 ? mm/eq*100 : Infinity;
  const pctTxt = (v, dp) => v==null || isNaN(v) ? '—' : isFinite(v) ? v.toFixed(dp==null ? 0 : dp)+' %' : '∞';
  const volUp = (M, m) => Math.max(0, -Math.log(m))*M.vs;
  function riskWL(M, m, dv){ const e0=riskEqUsd(M, m, dv); let worst=0;
    for (const g of RISK_GRID){ const m2=m*(1+g); const d=riskEqUsd(M, m2, dv+Math.max(0,-Math.log(1+g))*M.vs)-e0; if (d<worst) worst=d }
    return -worst }
  function riskModel(M){
    const wl0=riskWL(M, 1, 0), eq0=riskEqUsd(M, 1, 0); M.k = wl0 > 1e-6*Math.max(1,M.mm0) ? M.mm0/wl0 : null;
    // standard margin (SM): Deribit sešteje margin po pozicijah (brez nettinga) -> MM = vsota delov (opcije, futures),
    // vsak del umerjen na svoj MM iz private/simulate_portfolio; WL dela = samo pozicije (brez collaterala)
    const P=(M.parts||[]).map(p=>{ const Sx={...M, items:p.items, eq:Object.fromEntries(Object.keys(M.eq).map(c=>[c,0])), other:0}, w=riskWL(Sx,1,0);
      return {Sx, mm0:p.mm0, k: w>1e-6*Math.max(1,p.mm0) ? p.mm0/w : null} });
    const mm = P.length ? (m, dv) => P.reduce((a,p)=>a+(p.k ? p.k*riskWL(p.Sx, m, dv) : p.mm0), 0) : (m, dv) => M.k ? M.k*riskWL(M, m, dv) : M.mm0;
    const at = (m, dv) => { const e=riskEqUsd(M, m, dv), x=mm(m, dv); return {eq:e, de:e-eq0, mm:x, mmPct: mmPctOf(x, e)} };
    const ratio = (m, dv) => { const e=riskEqUsd(M, m, dv); return e>0 ? mm(m,dv)/e : 9 };
    const find = (lvl, dir) => { for (let m=1; dir<0 ? m>=0.2 : m<=3; m+=dir*0.0025){ if (ratio(m, volUp(M,m))>=lvl) return m } return null };
    const sc = [['−10 %',0.9,null],['−25 %',0.75,null],['+15 %',1.15,null],['DVOL +20',1,20],['−25 % in DVOL +20',0.75,20]].map(([lab,m,dv])=>{
      const d = dv==null ? volUp(M,m) : dv + volUp(M,m), e=riskEqUsd(M,m,d); return {lab, m, eq:e, de:e-eq0, mmPct:mmPctOf(mm(m,d), e)} });
    return {eq0, mmPct0: mmPctOf(M.mm0, eq0), calibrated: !!M.k || P.some(p=>p.k), split: P.length>0, at, M,
      dn100: find(1,-1), dn80: find(0.8,-1), up100: find(1,1), up80: find(0.8,1), sc};
  }
  /* Black-Scholes (Black-76, r = 0) greki na 1 enoto: gamma na 1 USD premika, vega na 1 IV točko (0,01) */
  const nPdf = x => Math.exp(-x*x/2)/Math.sqrt(2*Math.PI);
  const bsGamma = (F,K,T,iv) => { if (!(T>0) || !(iv>0)) return 0; const s=iv*Math.sqrt(T), d1=(Math.log(F/K)+s*s/2)/s; return nPdf(d1)/(F*s) };
  const bsVega = (F,K,T,iv) => { if (!(T>0) || !(iv>0)) return 0; const s=iv*Math.sqrt(T), d1=(Math.log(F/K)+s*s/2)/s; return F*nPdf(d1)*Math.sqrt(T)/100 };

  /* ---------- FUNDING: Deribit get_funding_rate_history -> povprečje interest_1h × 24 = dnevna stopnja; letno = × 365 ---------- */
  const fundDaily = a => a.length ? a.reduce((x,r)=>x+r.interest_1h,0)/a.length*24 : null;
  const fundAnn = r => r==null ? null : r*365;

  /* ---------- GREKI NA GRAFU ---------- */
  /* P = Deribit pozicije; delta v coinu, gamma v coinu na 1 USD, vega v USD na 1 IV točko (vrednosti, ki jih vrne Deribit za pozicijo) */
  function greeksAgg(P, base, S){
    const o={base, S, n:0, nOpt:0, dOpt:0, dFut:0, gamma:0, vega:0};
    for (const x of P||[]){ if (!x || !x.size || Math.abs(x.size)<1e-12) continue;
      const parts=String(x.instrument_name||'').split('-'); if (parts[0].split('_')[0]!==base) continue; o.n++;
      if (parts.length===4){ o.nOpt++; o.dOpt+=+x.delta||0; o.gamma+=+x.gamma||0; o.vega+=+x.vega||0 }
      else { const lin=parts[0].indexOf('_')>0; o.dFut += x.delta!=null ? +x.delta : x.size_currency!=null ? +x.size_currency : (lin ? x.size : x.size/(x.mark_price||S||1)) } }
    o.net=o.dOpt+o.dFut; o.g1=o.gamma*S*0.01; o.netUsd=o.net*S; o.dOptUsd=o.dOpt*S; o.g1Usd=o.g1*S;
    return o;
  }

  /* ---------- KONCENTRACIJA: delež |delta| in |vega| opcij ene valute po expiryju in po striku (Deribit greki pozicij) ---------- */
  function concAgg(P, base){
    const E={}, K={}; let D=0, V=0, n=0;
    for (const x of P||[]){ if (!x || !x.size || Math.abs(x.size)<1e-12) continue;
      const p=String(x.instrument_name||'').split('-'); if (p.length!==4 || p[0].split('_')[0]!==base) continue;
      const d=Math.abs(+x.delta||0), v=Math.abs(+x.vega||0); n++; D+=d; V+=v;
      const e=E[p[1]]=E[p[1]]||{k:p[1], ts:expTs(p[1]), d:0, v:0}; e.d+=d; e.v+=v;
      const s=K[p[2]]=K[p[2]]||{k:+p[2], d:0, v:0}; s.d+=d; s.v+=v }
    const fin=o=>Object.values(o).map(x=>({...x, pd: D>0 ? x.d/D*100 : 0, pv: V>0 ? x.v/V*100 : 0})).sort((a,b)=>Math.max(b.pd,b.pv)-Math.max(a.pd,a.pv) || a.k-b.k);
    return {base, n, D, V, exp:fin(E), strike:fin(K)};
  }
  /* opozorila nad pragom (v %); pri samo eni opciji ni opozorila (100 % po definiciji) */
  function concWarn(c, cfg){ const w=[]; if (!c || c.n<2) return w;
    for (const [L, t, lim] of [[c.exp,'exp',cfg.exp],[c.strike,'strike',cfg.k]]) for (const x of L){ const by=[]; if (x.pd>lim) by.push('|Δ| '+x.pd.toFixed(0)+' %'); if (x.pv>lim) by.push('vega '+x.pv.toFixed(0)+' %'); if (by.length) w.push({t, k:x.k, ts:x.ts, by, lim}) }
    return w }


  /* ---------- PRE-TRADE (del B): noge vseh tipov – opcija, inverse perp, spot ----------
     noga = {type:'opt'|'perp'|'spot', coin:'BTC'|'ETH', dir:'buy'|'sell', amt (opt, spot: coin; perp: USD kontrakti), exp, K, cp} */
  const legInst = l => l.type==='spot' ? l.coin+'_USDC' : l.type==='perp' ? l.coin+'-PERPETUAL' : l.coin+'-'+l.exp+'-'+l.K+'-'+l.cp;
  const legSize = l => (l.dir==='buy' ? 1 : -1)*(+l.amt||0);
  /* simulated_positions za private/simulate_portfolio (futures v USD, opcije v coinu); spot izpusti (ni pozicija); enake instrumente sešteje */
  function simPositions(legs){ const o={}; for (const l of legs||[]){ if (l.type==='spot') continue; const n=legInst(l); o[n]=(o[n]||0)+legSize(l) }
    for (const k of Object.keys(o)) if (Math.abs(o[k])<1e-12) delete o[k]; return o }
  /* private/pme/simulate želi velikost v base coinu tudi za perp: inverse perp USD -> coin po mark ceni */
  function pmePositions(sp, mark){ const o={}; for (const [n,v] of Object.entries(sp||{})){ const fut=n.split('-').length===2;
      if (fut){ const m=mark && mark[n]; if (!(m>0)) return null; o[n]=v/m } else o[n]=v } return o }
  /* margins iz private/pme/simulate -> USD; ključ cross/usd (če obstaja) je že v USD, sicer vsota valut × cena; null = ni podatkov */
  function pmeMargins(res, px){ const M=res && res.margins; if (!M || typeof M!=='object') return null;
    const ks=Object.keys(M), x=ks.find(k=>/^(cross|usd)$/i.test(k)), use = x ? [x] : ks; let mm=0, im=0, n=0;
    for (const k of use){ const v=M[k]; if (!v || v.maintenance_margin==null) continue; const p = x ? 1 : px(k.toUpperCase()); if (!(p>0)) continue;
      mm+=v.maintenance_margin*p; im+=(v.initial_margin||0)*p; n++ }
    return n ? {mm, im} : null }
  /* SPOT = stanje, ne pozicija: nakup amt coina po ceni px z USDC -> coin +amt·(1−fee), USDC −amt·px; prodaja obratno.
     bal = {BTC:…, USDC:…} (v enotah valute); vrne novo stanje, spremembe, nominal (USD) in manjkajoča sredstva (Deribit bi zavrnil) */
  function spotApply(bal, legs, fee){ const b={...(bal||{})}, d={}, f=+fee||0; let notional=0;
    for (const l of legs||[]){ if (l.type!=='spot') continue; const q=l.quote||'USDC', a=+l.amt||0, n=a*(+l.px||0); notional+=n;
      const dc = l.dir==='buy' ? a*(1-f) : -a, dq = l.dir==='buy' ? -n : n*(1-f);
      b[l.coin]=(b[l.coin]||0)+dc; b[q]=(b[q]||0)+dq; d[l.coin]=(d[l.coin]||0)+dc; d[q]=(d[q]||0)+dq }
    const short=Object.keys(d).filter(c=>d[c]<0 && b[c]< -1e-9).map(c=>({cur:c, need:-d[c], have:(bal&&bal[c])||0}));
    return {bal:b, d, notional, short} }
  /* greki ene noge (USD; delta v coinu): opcija = Deribit ticker greki (sicer BS iz mark IV), Θ/dan = BS (kot Carry);
     inverse perp: delta = USD/cena; spot: delta = količina coina; prem = prejeta (+) / plačana (−) premija v USD, notional = nominal v USD */
  function legGreeks(l, tk, S, now){ const size=legSize(l), o={inst:legInst(l), size, delta:0, gamma:0, vega:0, theta:0, prem:null, notional:0};
    tk=tk||{}; const F=tk.underlying_price||tk.index_price||S;
    if (l.type==='opt'){ const T=(expTs(l.exp)-now)/(365*864e5), iv=(tk.mark_iv||0)/100, g=tk.greeks;
      o.delta = size*(g && g.delta!=null ? g.delta : bsDelta(F,l.K,T,iv,l.cp));
      o.gamma = size*(g && g.gamma!=null ? g.gamma : bsGamma(F,l.K,T,iv));
      o.vega = size*(g && g.vega!=null ? g.vega : bsVega(F,l.K,T,iv));
      o.theta = T>0 ? size*(bsUsd(F,l.K,Math.max(0,T-1/365),iv,l.cp)-bsUsd(F,l.K,T,iv,l.cp)) : 0;
      const p = size<0 ? tk.best_bid_price : tk.best_ask_price; o.prem = p>0 ? -size*p*F : null; o.notional=Math.abs(size)*F }
    else if (l.type==='perp'){ const m=tk.mark_price||S; o.delta = m>0 ? size/m : 0; o.notional=Math.abs(size) }
    else { const p = size>0 ? (tk.best_ask_price||tk.mark_price||S) : (tk.best_bid_price||tk.mark_price||S); o.delta=size; o.px=p; o.notional=Math.abs(size)*p }
    o.deltaUsd=o.delta*S; return o }

  /* ---------- STRIKE RADAR: likvidnost predlaganega strika ----------
     zelena = proda se (OI ≥ oiG, spread ≤ sprG, globina na bidu ≥ depG), siva = nelikvidno (ni bida / globine, spread > sprO ali OI < oiO), sicer oranžna (tanko).
     OI in globina v kontraktih (= coin), spread v % sredine; dep = best_bid_amount iz public/get_order_book (null = še ni naloženo) */
  const LQ_DEF = {oiG:{BTC:50, ETH:500}, oiO:{BTC:5, ETH:50}, sprG:15, sprO:35, depG:{BTC:1, ETH:10}};
  function liqClass(x, cur, th){ th=Object.assign({}, LQ_DEF, th||{}); const pick=v=> v && typeof v==='object' ? (v[cur]!=null ? +v[cur] : 0) : +v||0;
    const oi=+x.oi||0, b=+x.bid||0, a=+x.ask||0, dep = x.dep==null ? null : +x.dep, spr = b>0 && a>0 ? (a-b)/((a+b)/2)*100 : null;
    const r=(c, why)=>({c, why, oi, spr, dep, pending: dep==null});
    if (!(b>0)) return r('x', 'ni bida');
    if (dep!=null && !(dep>0)) return r('x', 'ni globine na bidu');
    if (spr==null) return r('x', 'ni aska (spread neznan)');
    if (spr>th.sprO) return r('x', 'spread '+spr.toFixed(0)+' % > '+th.sprO+' %');
    if (oi<pick(th.oiO)) return r('x', 'OI '+oi+' < '+pick(th.oiO));
    const w=[]; if (oi<pick(th.oiG)) w.push('OI < '+pick(th.oiG)); if (spr>th.sprG) w.push('spread > '+th.sprG+' %'); if (dep!=null && dep<pick(th.depG)) w.push('bid globina < '+pick(th.depG));
    return w.length ? r('o', w.join(', ')) : r('g', dep==null ? 'OI in spread v redu (globina se nalaga)' : 'proda se') }
  /* polmer oznake strika na grafu glede na OI (koren, 2,5–7 px) */
  const oiRadius = (oi, max) => 2.5 + 4.5*Math.sqrt(Math.max(0, Math.min(1, max>0 ? (+oi||0)/max : 0)));

  /* ---------- OPTIONS CHAIN iz public/get_book_summary_by_currency ---------- */
  function chainExps(book, cur, now){ const s=new Set();
    for (const o of book||[]){ const p=String(o.instrument_name).split('-'); if (p.length===4 && p[0]===cur && expTs(p[1])>now) s.add(p[1]) }
    return [...s].sort((a,b)=>expTs(a)-expTs(b)) }
  /* vrstice chaina za expiry: calli | strike | puti; Δ = Black-Scholes iz mark IV; atm = indeks strika najbližjega ceni S */
  function chainRows(book, cur, code, S, now){ const T=Math.max(0,(expTs(code)-now)/(365*864e5)), by={};
    for (const o of book||[]){ const p=String(o.instrument_name).split('-'); if (p.length!==4 || p[0]!==cur || p[1]!==code) continue;
      const K=+p[2], F=o.underlying_price||S, iv=o.mark_iv, r=by[K]=by[K]||{K};
      r[p[3]]={n:o.instrument_name, bid:o.bid_price>0 ? o.bid_price : null, ask:o.ask_price>0 ? o.ask_price : null, iv:iv!=null ? iv : null, oi:o.open_interest||0, mark:o.mark_price, F,
        delta: iv>0 ? bsDelta(F,K,T,iv/100,p[3]) : null} }
    const rows=Object.values(by).sort((a,b)=>a.K-b.K); let atm=-1, best=Infinity;
    rows.forEach((r,i)=>{ const d=Math.abs(r.K-S); if (d<best){ best=d; atm=i } });
    return {code, T, rows, atm} }
  /* povezava na Deribitovo stran instrumenta (format spletnega vmesnika deribit.com) */
  function deribitUrl(inst){ const n=String(inst||''), p=n.split('-'), cur=p[0].split('_')[0];
    if (p.length===4) return 'https://www.deribit.com/options/'+cur+'/'+n;
    if (p.length===1 && p[0].indexOf('_')>0) return 'https://www.deribit.com/spot/'+n;
    if (p.length===2) return 'https://www.deribit.com/futures/'+n;
    return 'https://www.deribit.com/options/'+(cur||'BTC') }

  /* ---------- PAYOFF (risk profile) po coinu (del C) ----------
     items = riskItem(...) (opcije, perp, futures); P&L pri ceni S0·m in času h (leta od zdaj): opcije BS z mark IV pri T−h (T−h ≤ 0 -> intrinzično),
     futures/perp linearno (USDC) ali inverzno (coin). P&L v valuti poravnave = vrednost − osnova; osnova 'now' = vrednost zdaj pri trenutni ceni (krivulja
     T+0 gre skozi 0 pri trenutni ceni), 'entry' = vstopna vrednost it.e0 (payEntry; povprečna cena iz Deribita). coin = P&L coin-poravnanih + USDC/S, usd = coin·S + USDC. */
  const PAY_DEF = {rng:0.4, n:161, h7:7, maxD:30};
  /* vstopna vrednost pozicije v valuti poravnave (za osnovo 'entry'); p = Deribit pozicija (average_price), it = riskItem; null = ni podatka */
  function payEntry(p, it){ const a=+p.average_price; if (!(a>0)) return null;
    if (it.kind==='opt') return it.size*a;                       // opcija: plačana (+) / prejeta (−) premija; inverse v coinu, linear v USDC
    return it.lin ? it.size*(a-it.F0) : it.size*(1/it.F0-1/a) }   // futures: vrednost pri F0 je 0 -> P&L = size·(F−avg) oz. size·(1/avg−1/F)
  /* časi krivulj: T+0, T+7 (ali prvi expiry, če je prej) in zadnji expiry (do maxD dni); podvojene izpusti */
  function payHorizons(items, cfg){ cfg=Object.assign({}, PAY_DEF, cfg||{}); const Y=365, Ts=items.filter(it=>it.kind==='opt' && it.T>0).map(it=>it.T).sort((a,b)=>a-b);
    const h7 = Ts.length ? Math.min(cfg.h7/Y, Ts[0]) : cfg.h7/Y, inR=Ts.filter(t=>t<=cfg.maxD/Y+1e-12), he = inR.length ? inR[inR.length-1] : (Ts.length ? cfg.maxD/Y : h7);
    const dl = h => { const d=h*Y; return d<1 ? Math.round(d*24)+' h' : (Math.abs(d-Math.round(d))<0.05 ? Math.round(d) : d.toFixed(1))+' d' };
    const H=[{k:'t0', h:0, lab:'T+0 (danes)'}, {k:'t7', h:h7, lab:'T+'+dl(h7)+(Ts.length && Math.abs(h7-Ts[0])<1e-9 ? ' (1. expiry)' : '')}];
    if (Math.abs(he-h7)>1e-6) H.push({k:'te', h:he, lab:'T+'+dl(he)+(inR.length ? ' (zadnji expiry)' : ' (30 d)')});
    else H[1].lab='T+'+dl(h7)+(Ts.length ? ' (expiry)' : '');
    return H }
  /* P&L vseh items coina cur pri množitelju m in času h */
  function payAt(items, cur, S0, m, h, base){ let coin=0, usd=0; const S=S0*m;
    for (const it of items){ if (it.base!==cur) continue;
      const v=itemVal(it.kind==='opt' ? {...it, T:it.T-h} : it, m, 0), b0 = base==='entry' && it.e0!=null ? it.e0 : itemVal(it, 1, 0), d=v-b0;
      if (it.lin){ usd+=d; coin+=d/S } else { coin+=d; usd+=d*S } }
    return {coin, usd} }
  /* krivulje: {S0, m[], px[], curves:[{k, lab, h, coin[], usd[]}], i0 = indeks trenutne cene}; opts = {base, rng, n, h:[…] (časi), …PAY_DEF} */
  function payoff(items, S0, cur, opts){ const o=Object.assign({}, PAY_DEF, opts||{}), n=Math.max(3, o.n|0), its=(items||[]).filter(it=>it.base===cur);
    const H = o.h || payHorizons(its, o), m=[], px=[];
    for (let i=0;i<n;i++){ const x=1-o.rng+2*o.rng*i/(n-1); m.push(x); px.push(S0*x) }
    const curves=H.map(hz=>{ const c={...hz, coin:[], usd:[]}; for (const x of m){ const r=payAt(its, cur, S0, x, hz.h, o.base); c.coin.push(r.coin); c.usd.push(r.usd) } return c });
    return {S0, cur, m, px, curves, i0:Math.round((n-1)/2), n:its.length} }
  /* ničle krivulje (break-even), linearna interpolacija med točkami mreže */
  function payZeros(px, y){ const z=[]; for (let i=1;i<y.length;i++){ const a=y[i-1], b=y[i]; if (a===0) z.push(px[i-1]); else if (a*b<0) z.push(px[i-1]+(px[i]-px[i-1])*a/(a-b)) } return z }

  /* ---------- ROLL: ogrožene short opcije + predlogi (del C) ----------
     ogrožena = |Δ| ≥ dAbs  ALI  strike znotraj pasu Strike Radarja za preostali čas (srDist: DVOL/div, call cm×, put pm×)  ALI  DTE ≤ dte in |K−S| < mv dnevnih premikov */
  const ROLL_DEF = {dAbs:0.35, band:true, dte:2, mv:1, maxD:30, n:3};
  const srBand = (S, days, dvol, sr, cp) => { const d=srDist(Math.max(0,days), dvol, sr, cp==='C' ? sr.cm : sr.pm); return cp==='C' ? S*(1+d/100) : (d<100 ? S*(1-d/100) : 0) };
  /* x = Deribit pozicija {instrument_name, size, delta (pozicije)} ali {…, ud} (Δ na enoto); vrne null, če ni short opcija */
  function rollThreat(x, S, dvol, now, sr, cfg){ cfg=Object.assign({}, ROLL_DEF, cfg||{}); sr=Object.assign({}, SR_DEF, sr||{});
    const p=String(x && x.instrument_name || '').split('-'); if (p.length!==4 || !(x.size<0)) return null;
    const K=+p[2], cp=p[3], days=(expTs(p[1])-now)/864e5, ud = x.ud!=null ? Math.abs(+x.ud) : (x.delta!=null && x.size ? Math.abs(x.delta/x.size) : null);
    const why=[], Kb = dvol>0 && S>0 ? srBand(S, days, dvol, sr, cp) : null, mv = dvol>0 && S>0 ? S*srMove(dvol, sr)/100 : null;
    if (ud!=null && ud>=cfg.dAbs) why.push('|Δ| '+ud.toFixed(2)+' ≥ '+cfg.dAbs);
    const inB = cfg.band && Kb!=null && (cp==='C' ? K<Kb : K>Kb); if (inB) why.push('strike v pasu radarja ('+(cp==='C'?'meja ':'meja ')+Math.round(Kb)+')');
    const near = mv!=null && days<=cfg.dte && Math.abs(K-S)<cfg.mv*mv; if (near) why.push('DTE '+days.toFixed(1)+' ≤ '+cfg.dte+' in strike < '+cfg.mv+'× dnevni premik od cene');
    return {n:x.instrument_name, K, cp, exp:p[1], days, qty:-x.size, ud, Kb, mv, on:why.length>0, why} }
  /* kandidati za roll: book = get_book_summary_by_currency (bid/ask v coinu, OI, underlying_price), dep = {inst: best_bid_amount}, lq = pragovi liqClass.
     tipi: 'up' (isti expiry, strike dlje od cene: call višji / put nižji), 'out' (kasnejši expiry, isti strike), 'upout' (oboje); nov strike izven pasu za svoj expiry,
     expiry ≤ maxD dni, likvidnost ≠ siva in globina na bidu ≥ količina (neznana globina -> pending + v need za nalaganje).
     kredit = prodaj novo @ bid − odkupi trenutno @ ask; če obstaja vsaj en kredit, debitnih ne vrne; iz vsakega tipa najmanjša sprememba (najbližji expiry, strike najbližje pasu). */
  function rollCands(th, book, S, dvol, now, sr, lq, dep, cfg){ cfg=Object.assign({}, ROLL_DEF, cfg||{}); sr=Object.assign({}, SR_DEF, sr||{}); dep=dep||{};
    const out={picks:[], need:[], err:null, credit:false}; if (!th) return out;
    const cur=th.n.split('-')[0], by={}; for (const o of book||[]) by[o.instrument_name]=o;
    const c0=by[th.n]; if (!c0 || !(c0.ask_price>0)){ out.err='ni aska za odkup '+th.n; return out }
    const ts0=expTs(th.exp), F0=c0.underlying_price||S, q=th.qty, dir = th.cp==='C' ? 1 : -1, all=[];
    for (const o of book||[]){ const p=String(o.instrument_name).split('-'); if (p.length!==4 || p[0]!==cur || p[3]!==th.cp || o.instrument_name===th.n) continue;
      const ts=expTs(p[1]), K=+p[2], days=(ts-now)/864e5; if (!ts || !(days>0) || days>cfg.maxD || ts<ts0) continue;
      const later=ts>ts0, further=dir*(K-th.K)>0, same=K===th.K; let type=null;
      if (!later && further) type='up'; else if (later && same) type='out'; else if (later && further) type='upout'; if (!type) continue;
      const Kb=srBand(S, days, dvol, sr, th.cp); if (dir*(K-Kb)<0) continue;                         // znotraj pasu -> ne
      const d=dep[o.instrument_name], L=liqClass({oi:o.open_interest, bid:o.bid_price, ask:o.ask_price, dep:d}, cur, lq); if (L.c==='x') continue;
      const pending = d==null; if (!pending && d<q) continue;                                          // globina na bidu < količina -> ne
      const F=o.underlying_price||S, cr=q*(o.bid_price-c0.ask_price), crUsd=q*(o.bid_price*F-c0.ask_price*F0);
      all.push({type, n:o.instrument_name, exp:p[1], ts, days, K, Kb, bid:o.bid_price, ask:o.ask_price, buyN:th.n, buyAsk:c0.ask_price, q, cr, crUsd, debit:cr<0, liq:L.c, pending}) }
    const order={up:0, out:1, upout:2}, best={};
    for (const t of Object.keys(order)){ const L=all.filter(x=>x.type===t).sort((a,b)=> (b.cr>=0)-(a.cr>=0) || a.ts-b.ts || dir*(a.K-b.K) || (a.liq==='g'?0:1)-(b.liq==='g'?0:1));
      if (L.length) best[t]=L[0];
      // globino naloži za prve kandidate tega tipa (da se pending razreši)
      for (const x of L.slice(0,3)) if (x.pending) out.need.push(x.n) }
    let picks=Object.values(best); out.credit=picks.some(x=>!x.debit);
    if (out.credit){ // kredit pred debitom: debitni tip zamenjaj z najboljšim kreditnim istega tipa (če obstaja), sicer izpusti
      picks=Object.keys(order).map(t=>all.filter(x=>x.type===t && !x.debit).sort((a,b)=>a.ts-b.ts || dir*(a.K-b.K))[0]).filter(Boolean) }
    else picks=picks.sort((a,b)=>b.cr-a.cr);
    out.picks=picks.sort((a,b)=>order[a.type]-order[b.type]).slice(0, cfg.n); out.need=[...new Set(out.need)];
    return out }

  /* ---------- DASHBOARD F (del D1): ROI, theta % portfelja, perp funding, stress razredi, pozicije po seji ---------- */
  const ROI_COLL = 0.1;   // teoretični kolateral na 1 kontrakt za ROI 0.1 (nastavljivo kasneje)
  /* ROI 0.1 = bid / dni do expiryja / kolateral (0.1) -> % na dan (uporabnikova formula iz Google Sheeta) */
  function roi01(bid, days, coll){ const c = coll>0 ? coll : ROI_COLL; return (bid>0 && days>0) ? bid/days/c*100 : null }
  /* ROI IM = premija / dni / prirastek IM za 1 kontrakt (ista enota, npr. USD) -> % na dan; brez prirastka IM (≤ 0) ni smiselno -> null */
  function roiIm(prem, days, dIm){ return (prem>0 && days>0 && dIm>0) ? prem/days/dIm*100 : null }
  /* ROI seje / dan: Σ (premija noge / dni noge) ÷ prirastek IM seje × 100; legs = [{prem (USD, + prejeto, − plačano), days}], perp/spot brez dni se ne štejejo */
  function roiSession(legs, dIm){ let s=0, n=0; for (const l of legs||[]){ if (!(l && l.days>0) || l.prem==null || !isFinite(l.prem)) continue; s+=l.prem/l.days; n++ }
    return (n && dIm>0) ? s/dIm*100 : null }
  /* theta % portfelja: theta $/dan ÷ equity -> dan / teden (×7) / mesec (×30) v % */
  function thetaPct(theta, eq){ if (theta==null || !isFinite(theta) || !(eq>0)) return null; const d=theta/eq*100; return {d, w:d*7, m:d*30} }
  /* perp funding iz TRENUTNE stopnje: rDay = dnevna stopnja (npr. funding_8h × 3), notional = velikost perpa v USD (+ long, − short).
     cost > 0 = uporabnik plača (long pri pozitivnem fundingu ali short pri negativnem) -> rdeče; cost < 0 = prejme -> zeleno */
  const FUND_PAY = '#ff5f73', FUND_GET = '#3ad6a4', FUND_NIL = '#7f8bab';
  function perpFunding(rDay, notional){ if (rDay==null || !isFinite(rDay) || notional==null || !isFinite(notional)) return null;
    const d=notional*rDay, pays=d>0, gets=d<0;
    return {cost:{d, w:d*7, m:d*30, y:d*365}, pays, gets, ann:rDay*365, col: pays ? FUND_PAY : gets ? FUND_GET : FUND_NIL, txt: pays ? 'plačuješ' : gets ? 'prejemaš' : 'brez'} }
  /* razred celice stress matrike po MM %: 0 = < 55, 1 = 55–80, 2 = 80–100, 3 = ≥ 100 ali ∞ (likvidacija) */
  function mmCls(v){ return !isFinite(v) || v>=100 ? 3 : v>=80 ? 2 : v>=55 ? 1 : 0 }
  /* Deribit pozicije + dodatne (noge seje kot {instrument_name, size, delta, vega}) -> združeno po instrumentu (za koncentracijo po seji); size 0 -> izpade */
  function mergePos(P, extra){ const by=new Map();
    for (const x of [...(P||[]), ...(extra||[])]){ if (!x || !x.instrument_name) continue; const o=by.get(x.instrument_name);
      if (!o) by.set(x.instrument_name, {...x, size:+x.size||0, delta:+x.delta||0, vega:+x.vega||0});
      else { o.size+=+x.size||0; o.delta+=+x.delta||0; o.vega+=+x.vega||0 } }
    return [...by.values()].filter(x=>Math.abs(x.size)>1e-12) }

  /* ---------- UKAZNA VRSTICA (Dashboard look): razčlenjevanje ukaza, brez DOM ----------
     vrne {t:'none'|'help'|'coin'|'mode'|'focus'|'export'|'pt'|'err', ...}; neobčutljivo na velike/male črke */
  const CMD_FOCUS = {RISK:'risk', TVEGANJE:'risk', GREKI:'risk', CARRY:'risk', KOSARICA:'pt', 'KOŠARICA':'pt', POZICIJE:'pos', POS:'pos', STRESS:'stress', RADAR:'radar', PT:'pt', CHAIN:'chain', FUND:'fund', FUNDING:'fund', GRAF:'chart', CHART:'chart'};
  const CMD_DIR = {SELL:'sell', S:'sell', PRODAJ:'sell', BUY:'buy', B:'buy', KUPI:'buy'};
  function parseCmd(input){
    const s=String(input==null?'':input).trim().toUpperCase().replace(/\s+/g,' ');
    if (!s) return {t:'none'};
    const w=s.split(' '), c=w[0];
    if (w.length===1){
      if (c==='HELP' || c==='?' || c==='POMOC' || c==='POMOČ') return {t:'help'};
      if (c==='BTC' || c==='ETH') return {t:'coin', coin:c};
      if (c==='TV' || c==='DASH') return {t:'mode', mode:c.toLowerCase()};
      if (c==='EXPORT' || c==='IZVOZ') return {t:'export'};
      if (c==='PAYOFF') return {t:'payoff'};
      if (c==='ROLL') return {t:'roll'};
      if (CMD_FOCUS[c]) return {t:'focus', panel:CMD_FOCUS[c]};
    }
    if (c!=='PT') return {t:'err', msg:'Neznan ukaz: '+s.slice(0,40)+' – vpiši HELP'};
    const dir=CMD_DIR[w[1]]; if (!dir) return {t:'err', msg:'PT: manjka smer (SELL ali BUY), npr. PT SELL 0.2 C99000 13DEC'};
    const amt=+String(w[2]||'').replace(',', '.'); if (!(amt>0) || !isFinite(amt)) return {t:'err', msg:'PT: neveljavna količina "'+(w[2]||'')+'"'};
    const o={t:'pt', dir, amt, perp:false, cp:null, K:null, day:null, mon:null, yy:null};
    for (const x of w.slice(3)){
      let m;
      if (x==='PERP' || x==='PERPETUAL'){ o.perp=true; continue }
      if (x==='SPOT'){ o.spot=true; continue }
      if ((m=/^([CP])(\d+(?:\.\d+)?)(K?)$/.exec(x)) || (m=/^(\d+(?:\.\d+)?)(K?)([CP])$/.exec(x))){
        const cp=/^[CP]/.test(x) ? m[1] : m[3], num=/^[CP]/.test(x) ? m[2] : m[1], k=/^[CP]/.test(x) ? m[3] : m[2];
        o.cp=cp; o.K=+num*(k?1000:1); continue }
      if ((m=/^(\d{1,2})([A-Z]{3})(\d{2})?$/.exec(x)) && MON[m[2]]!=null && +m[1]>=1 && +m[1]<=31){ o.day=+m[1]; o.mon=m[2]; o.yy=m[3]||null; continue }
      return {t:'err', msg:'PT: ne razumem "'+x+'" (strike npr. C99000, expiry npr. 13DEC)'};
    }
    if (o.perp && o.spot) return {t:'err', msg:'PT: PERP ali SPOT, ne oboje'};
    if (o.perp || o.spot){ if (o.cp || o.day) return {t:'err', msg:'PT: '+(o.perp?'PERP':'SPOT')+' nima strika ali expiryja'}; return o }
    if (!o.cp) return {t:'err', msg:'PT: manjka strike (npr. C99000 ali P84000)'};
    if (!(o.K>0)) return {t:'err', msg:'PT: neveljaven strike'};
    if (!o.day) return {t:'err', msg:'PT: manjka expiry (npr. 13DEC)'};
    return o;
  }
  /* expiry iz ukaza (dan + mesec [+ leto]) -> Deribit koda iz option chaina (npr. 13DEC26); brez leta najbližji prihodnji; null = ni v chainu */
  function resolveExp(p, codes, now){
    if (!p || !p.day || !p.mon) return null;
    if (p.yy) { const c=p.day+p.mon+p.yy; return (codes||[]).includes(c) && expTs(c)>now ? c : null }
    const L=(codes||[]).map(c=>({c, m:/^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(c), ts:expTs(c)})).filter(x=>x.m && +x.m[1]===p.day && x.m[2]===p.mon && x.ts>now).sort((a,b)=>a.ts-b.ts);
    return L.length ? L[0].c : null;
  }

  return {MON, expTs, SR_DEF, srMove, srDist, bsDelta, srCompute, RISK_GRID, nCdf, nPdf, bsUsd, bsGamma, bsVega, riskItem, itemVal, riskEqUsd, volUp, riskWL, riskModel,
    greeksAgg, fundDaily, fundAnn, concAgg, concWarn, parseCmd, resolveExp,
    mmPctOf, pctTxt, legInst, legSize, simPositions, pmePositions, pmeMargins, spotApply, legGreeks, LQ_DEF, liqClass, oiRadius, chainExps, chainRows, deribitUrl,
    PAY_DEF, payEntry, payHorizons, payAt, payoff, payZeros, ROLL_DEF, srBand, rollThreat, rollCands,
    ROI_COLL, roi01, roiIm, roiSession, thetaPct, FUND_PAY, FUND_GET, perpFunding, mmCls, mergePos};
});
