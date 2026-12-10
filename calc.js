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
  const SR_DEF = {div:21, cm:2, pm:3, lin:3, sq:true, maxD:30, oi:{BTC:10, ETH:100}, spr:40, put:true, ex:[]};
  const srMove = (dvol, cfg) => dvol/cfg.div;
  const srDist = (t, dvol, cfg, mult) => { const m=srMove(dvol,cfg), L=Math.max(1e-9,cfg.lin); return mult*(t<=L || cfg.sq===false ? t*m : m*L*Math.sqrt(t/L)) };   // sq:false = vse linearno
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
    const mmRaw = P.length ? (m, dv) => P.reduce((a,p)=>a+(p.k ? p.k*riskWL(p.Sx, m, dv) : p.mm0), 0) : (m, dv) => M.k ? M.k*riskWL(M, m, dv) : M.mm0;
    // E1 kalibracija: sredina mreže (0 %, DVOL 0) mora biti dejanski MM % iz Deribita (maintenance_margin / margin_balance); sicer skaliraj in označi
    const c0 = mmPctOf(mmRaw(1, 0), eq0), tg = M.mmTarget;
    const calScale = (tg!=null && isFinite(tg) && tg>0 && isFinite(c0) && c0>0 && Math.abs(c0-tg)>0.05) ? tg/c0 : 1;
    const mm = calScale===1 ? mmRaw : (m, dv) => calScale*mmRaw(m, dv);
    const at = (m, dv) => { const e=riskEqUsd(M, m, dv), x=mm(m, dv); return {eq:e, de:e-eq0, mm:x, mmPct: mmPctOf(x, e)} };
    const ratio = (m, dv) => { const e=riskEqUsd(M, m, dv); return e>0 ? mm(m,dv)/e : 9 };
    const find = (lvl, dir) => { for (let m=1; dir<0 ? m>=0.2 : m<=3; m+=dir*0.0025){ if (ratio(m, volUp(M,m))>=lvl) return m } return null };
    const sc = [['−10 %',0.9,null],['−25 %',0.75,null],['+15 %',1.15,null],['DVOL +20',1,20],['−25 % in DVOL +20',0.75,20]].map(([lab,m,dv])=>{
      const d = dv==null ? volUp(M,m) : dv + volUp(M,m), e=riskEqUsd(M,m,d); return {lab, m, eq:e, de:e-eq0, mmPct:mmPctOf(mm(m,d), e)} });
    return {eq0, mmPct0: calScale!==1 ? tg : mmPctOf(M.mm0, eq0), calibrated: !!M.k || P.some(p=>p.k), split: P.length>0, at, M, calScale, center0: c0, mmTarget: tg==null ? null : tg,
      dn100: find((M.lvL||100)/100,-1), dn80: find((M.lvW||80)/100,-1), up100: find((M.lvL||100)/100,1), up80: find((M.lvW||80)/100,1), sc};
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

  /* ---------- E1: PORTFELJSKI GREKI 1:1 Z DERIBITOM (private/get_account_summaries, extended) ----------
     Net delta = delta_total (Net Transaction Delta opcij = BS delta − mark cena opcije, + pozicija futuresov) = Deribitov stolpec "Net Delta";
     BS delta = options_delta + delta futuresov (iz get_positions); gamma/vega/theta = options_gamma / options_vega / options_theta (theta USD/dan, vega USD/IV t.);
     equity = polje equity (margin_balance = equity − options_value pod SM, zato ga za equity ne uporabljamo).
     Linearne (USDC) pozicije te valute niso v povzetku te valute -> prištejemo polja iz get_positions (delta, gamma, vega, theta po instrumentu). */
  const drbNum = v => v==null || v==='' || !isFinite(+v) ? null : +v;
  function drbGreeks(S, P, base, px){
    const s=(S||[]).find(x=>x && x.currency===base); if (!s) return null;
    let futInv=0, linD=0, linG=0, linV=0, linT=0, nLin=0, nOpt=0, n=0;
    for (const x of P||[]){ if (!x || !x.size || Math.abs(x.size)<1e-12) continue;
      const parts=String(x.instrument_name||'').split('-'), h=parts[0], lin=h.indexOf('_')>0; if (h.split('_')[0]!==base) continue; n++;
      if (parts.length===4){ if (lin){ nLin++; linD+=+x.delta||0; linG+=+x.gamma||0; linV+=+x.vega||0; linT+=+x.theta||0 } else nOpt++ }
      else { const d = x.delta!=null ? +x.delta : x.size_currency!=null ? +x.size_currency : (lin ? x.size : x.size/(x.mark_price||px||1));
        if (lin){ nLin++; linD+=d } else futInv+=d } }
    const od=drbNum(s.options_delta), dt=drbNum(s.delta_total), eq=drbNum(s.equity), mb=drbNum(s.margin_balance), mm=drbNum(s.maintenance_margin);
    const g = {base, n, nOpt, nLin, cur:s.currency,
      deltaTotal: dt==null ? null : dt+linD,                       // Deribit "Net Delta"
      bsDelta: (od==null ? 0 : od)+futInv+linD, optDelta: od, futDelta: futInv,
      gamma: (drbNum(s.options_gamma)||0)+linG, vega: (drbNum(s.options_vega)||0)+linV, theta: (drbNum(s.options_theta)||0)+linT,
      eqCoin: eq, eqUsd: eq!=null && px>0 ? eq*px : null, mbCoin: mb, mmCoin: mm, mmPct: mm!=null && mb>0 ? mm/mb*100 : null};
    g.g1 = gamma1(g.gamma, px); return g;
  }
  /* gama na 1 % premika: coin = options_gamma × S × 1 %, USD = coin × S; brez zaokroževanja posameznih pozicij */
  function gamma1(gamma, S){ if (gamma==null || !isFinite(gamma) || !(S>0)) return null; const c=gamma*S*0.01; return {coin:c, usd:c*S} }
  /* število z vsaj minSig značilnimi mesti (in vsaj minDp decimalkami), s predznakom (+ / −) */
  function sigFmt(v, minSig, minDp){ if (v==null || !isFinite(v)) return '—'; const a=Math.abs(v); minSig=minSig||2; minDp=minDp||0;
    if (a===0) return (0).toFixed(minDp); const dp=Math.min(10, Math.max(minDp, minSig-1-Math.floor(Math.log10(a)))); return (v<0?'−':'+')+a.toFixed(dp) }
  /* theta: Deribitova vrednost (USD/dan), zaokrožena na celo (18.98 -> 19) */
  const thetaRound = t => t==null || !isFinite(t) ? null : Math.round(t);
  /* carry na isti osnovi kot Theta %: equity (USD). fcost = funding na dan (+ = plačujem, − = prejemam);
     neto = theta − fcost; mesečno = 30 × neto / equity -> carry % ≥ theta %, kadar funding ni strošek */
  function carryPct(theta, fcost, eq){ if (theta==null || !isFinite(theta) || !(eq>0)) return null; const f=fcost||0, net=theta-f;
    return {net, mo:30*net, d:net/eq*100, m:30*net/eq*100, th:thetaPct(theta, eq)} }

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
      o.gamma = size*(T>0 && iv>0 ? bsGamma(F,l.K,T,iv) : (g && g.gamma!=null ? g.gamma : 0));   // E2: BS iz mark IV (Deribitova gama je zaokrožena na 5 decimalk)
      o.vega = size*(g && g.vega!=null ? g.vega : bsVega(F,l.K,T,iv));
      o.theta = g && g.theta!=null ? size*g.theta : T>0 ? size*(bsUsd(F,l.K,Math.max(0,T-1/365),iv,l.cp)-bsUsd(F,l.K,T,iv,l.cp)) : 0;   // E1: Deribit ticker theta (USD/dan), BS samo brez tickerja
      const p = size<0 ? tk.best_bid_price : tk.best_ask_price; o.prem = p>0 ? -size*p*F : null; o.notional=Math.abs(size)*F }
    else if (l.type==='perp'){ const m=tk.mark_price||S; o.delta = m>0 ? size/m : 0; o.notional=Math.abs(size) }
    else { const p = size>0 ? (tk.best_ask_price||tk.mark_price||S) : (tk.best_bid_price||tk.mark_price||S); o.delta=size; o.px=p; o.notional=Math.abs(size)*p }
    o.ntd = l.type==='opt' && legInst(l).split('-')[0].indexOf('_')<0 && tk.mark_price!=null ? o.delta - size*tk.mark_price : o.delta;   // E1: Net Transaction Delta noge (kot delta_total)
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
  const ROLL_DEF = {dAbs:0.35, band:true, dte:2, mv:1, maxD:30, n:3, minCr:0, debit:true};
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
      if (cr>=0 && cfg.minCr>0 && crUsd<cfg.minCr) continue;                                                   // kredit pod min. kreditom -> ne
      if (cr<0 && cfg.debit===false) continue;                                                         // debit ni dovoljen -> ne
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
  function mmCls(v, w, l){ w=w||80; l=l||100; const y=Math.min(55, w*0.6875); return !isFinite(v) || v>=l ? 3 : v>=w ? 2 : v>=y ? 1 : 0 }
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
      if (c==='SET' || c==='NASTAVITVE') return {t:'settings'};
      if (c==='COPY' || c==='KOPIRAJ') return {t:'copy'};
      if (c==='CLAUDE') return {t:'claude'};
      if (c==='SKRIJ' || c==='HIDE') return {t:'priv'};
      if (c==='SHOT' || c==='SCREENSHOT') return {t:'shot'};
      if (CMD_FOCUS[c]) return {t:'focus', panel:CMD_FOCUS[c]};
    }
    if (c!=='PT') return {t:'err', msg:'Neznan ukaz: '+s.slice(0,40)+' – vpiši HELP'};
    if (w[1]==='CLEAR' || w[1]==='POCISTI' || w[1]==='POČISTI') return w.length===2 ? {t:'ptclear'} : {t:'err', msg:'PT CLEAR: brez dodatnih besed'};
    const add = w[1]==='ADD' || w[1]==='DODAJ'; if (add) w.splice(1,1);
    if (add && !w[1]) return {t:'err', msg:'PT ADD: manjka smer, npr. PT ADD SELL 0.1 C99000 13DEC'};
    const dir=CMD_DIR[w[1]]; if (!dir) return {t:'err', msg:'PT: manjka smer (SELL ali BUY), npr. PT SELL 0.2 C99000 13DEC'};
    const amt=+String(w[2]||'').replace(',', '.'); if (!(amt>0) || !isFinite(amt)) return {t:'err', msg:'PT: neveljavna količina "'+(w[2]||'')+'"'};
    const o={t:'pt', dir, amt, perp:false, cp:null, K:null, day:null, mon:null, yy:null}; if (add) o.add=true;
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


  /* ---------- KOŠARICA (del D2): noge seje; klik v radarju / chainu / roll doda nogo, ponoven klik v radarju jo odstrani ----------
     noga = {type:'opt'|'perp'|'spot', coin, dir:'sell'|'buy', amt, exp, K, cp}; enakost = isti coin, tip, smer in instrument */
  const legSame = (a, b) => !!a && !!b && a.coin===b.coin && a.type===b.type && a.dir===b.dir && legInst(a)===legInst(b);
  const basketHas = (legs, leg) => (legs||[]).some(l=>legSame(l, leg));
  /* vrne {legs (nov seznam), added}: če noga že obstaja -> odstrani vse enake, sicer doda */
  function basketToggle(legs, leg){ legs=legs||[]; if (basketHas(legs, leg)) return {legs: legs.filter(l=>!legSame(l, leg)), added:false};
    return {legs: legs.concat([{...leg}]), added:true} }
  /* doda (ne zamenja): enaka noga dobi prišteto količino, sicer nova vrstica */
  function basketAdd(legs, add){ const out=(legs||[]).map(l=>({...l}));
    for (const a of [].concat(add||[])){ if (!a || !(a.amt>0)) continue; const o=out.find(l=>legSame(l, a)); if (o) o.amt=+(o.amt+a.amt).toFixed(8); else out.push({...a}) }
    return out }
  /* iz shranjene vrednosti (localStorage) -> samo veljavne noge */
  function basketClean(v){ return (Array.isArray(v) ? v : []).filter(l=>l && ['opt','perp','spot'].includes(l.type) && (l.coin==='BTC' || l.coin==='ETH') && (l.dir==='sell' || l.dir==='buy') && l.amt>0 &&
    (l.type!=='opt' || (typeof l.exp==='string' && /^\d{1,2}[A-Z]{3}\d{2}$/.test(l.exp) && l.K>0 && (l.cp==='C' || l.cp==='P')))) }

  /* ---------- NASTAVITVE (del D2): ena shema za okno Nastavitve, validacijo in "privzeto" ----------
     polje: k (ključ), lab, t ('n' število | 'b' da/ne | 's' izbira | 'c' barva | 'l' seznam števil | 'u' https URL), def, min, max, st, o (možnosti), u (enota) */
  const PALETTES = {
    d:    {lab:'D', bg:'#0a0f1c', panel:'#0f1629', panel2:'#131c34', zebra:'#0c1324', line:'#1a2440', line2:'#141d33', text:'#dfe5f2', mute:'#7f8bab', up:'#3ad6a4', dn:'#ff5f73', warn:'#ffb547', acc:'#2b4cff', acc2:'#6d8eff', call:'#3ad6a4', put:'#ff8b9a', sel:'#b98cff', selbg:'#1c1a3a'},
    pm:   {lab:'PriMont (privzeta)', bg:'#000000', panel:'#101010', panel2:'#1a1a1a', zebra:'#0c0c0c', line:'#2b2b2b', line2:'#1c1c1c', text:'#f2f2f2', mute:'#a6a6a6', up:'#2ee06f', dn:'#ff4d4d', warn:'#f5a524', acc:'#ff3131', acc2:'#ff3131', call:'#2ee06f', put:'#ff6b6b', sel:'#ff3131', selbg:'#2a0b0b', glass:'1'},
    tv:   {lab:'TradingView', bg:'#131722', panel:'#1e222d', panel2:'#2a2e39', zebra:'#1a1e29', line:'#2a2e39', line2:'#252935', text:'#d1d4dc', mute:'#787b86', up:'#089981', dn:'#f23645', warn:'#ff9800', acc:'#2962ff', acc2:'#82a6ff', call:'#089981', put:'#f23645', sel:'#ab47bc', selbg:'#2b2140'},
    light:{lab:'Svetla', bg:'#eef0f4', panel:'#ffffff', panel2:'#e6e9f0', zebra:'#f6f7fa', line:'#d3d8e2', line2:'#e3e6ed', text:'#1b2130', mute:'#5d6680', up:'#0a8f6a', dn:'#d6334a', warn:'#b86e00', acc:'#2b4cff', acc2:'#2b4cff', call:'#0a8f6a', put:'#d6334a', sel:'#7b4dd6', selbg:'#ece4fb'}};
  const TFS = ['', '15m', '1h', '4h', 'D', 'W'];
  const SET_SCHEMA = [
    {g:'radar', lab:'Strike Radar', f:[
      {k:'sr.div', lab:'Delitelj DVOL (dnevni premik = DVOL / x)', t:'n', def:SR_DEF.div, min:1, max:100, st:1},
      {k:'sr.cm', lab:'Množitelj call', t:'n', def:SR_DEF.cm, min:0.1, max:20, st:0.1},
      {k:'sr.pm', lab:'Množitelj put', t:'n', def:SR_DEF.pm, min:0.1, max:20, st:0.1},
      {k:'sr.lin', lab:'Linearno do dne', t:'n', def:SR_DEF.lin, min:0.25, max:60, st:0.25, u:'d'},
      {k:'sr.sq', lab:'Po tem √t (izklop = vse linearno)', t:'b', def:true},
      {k:'sr.maxD', lab:'Max DTE', t:'n', def:SR_DEF.maxD, min:1, max:365, st:1, u:'d'},
      {k:'sr.put', lab:'Puti', t:'b', def:true}]},
    {g:'roi', lab:'ROI', f:[
      {k:'roi.coll', lab:'Teoretični kolateral na kontrakt', t:'n', def:ROI_COLL, min:0.001, max:10, st:0.01, u:'coin'},
      {k:'roi.per', lab:'Prikaz ROI', t:'s', def:'d', o:[['d','na dan'],['m','na mesec (×30)']]},
      {k:'roi.amt.BTC', lab:'Privzeta količina noge v košarici BTC', t:'n', def:0.1, min:0.1, max:1000, st:0.1, u:'BTC'},
      {k:'roi.amt.ETH', lab:'Privzeta količina noge v košarici ETH', t:'n', def:1, min:1, max:10000, st:1, u:'ETH'}]},
    {g:'liq', lab:'Likvidnost', f:[
      {k:'sr.oi.BTC', lab:'Min OI BTC', t:'n', def:SR_DEF.oi.BTC, min:0, max:1e6, st:1, u:'BTC'},
      {k:'sr.oi.ETH', lab:'Min OI ETH', t:'n', def:SR_DEF.oi.ETH, min:0, max:1e7, st:10, u:'ETH'},
      {k:'sr.spr', lab:'Max spread', t:'n', def:SR_DEF.spr, min:1, max:500, st:1, u:'%'},
      {k:'lq.depG.BTC', lab:'Min ×BID (globina na bidu) BTC', t:'n', def:LQ_DEF.depG.BTC, min:0, max:1e5, st:0.1, u:'BTC'},
      {k:'lq.depG.ETH', lab:'Min ×BID (globina na bidu) ETH', t:'n', def:LQ_DEF.depG.ETH, min:0, max:1e6, st:1, u:'ETH'},
      {k:'lq.oiG.BTC', lab:'Zelena: OI ≥ BTC', t:'n', def:LQ_DEF.oiG.BTC, min:0, max:1e6, st:1, u:'BTC'},
      {k:'lq.oiG.ETH', lab:'Zelena: OI ≥ ETH', t:'n', def:LQ_DEF.oiG.ETH, min:0, max:1e7, st:10, u:'ETH'},
      {k:'lq.sprG', lab:'Zelena: spread ≤', t:'n', def:LQ_DEF.sprG, min:0, max:500, st:1, u:'%'},
      {k:'lq.oiO.BTC', lab:'Siva: OI < BTC', t:'n', def:LQ_DEF.oiO.BTC, min:0, max:1e6, st:1, u:'BTC'},
      {k:'lq.oiO.ETH', lab:'Siva: OI < ETH', t:'n', def:LQ_DEF.oiO.ETH, min:0, max:1e7, st:1, u:'ETH'},
      {k:'lq.sprO', lab:'Siva: spread >', t:'n', def:LQ_DEF.sprO, min:0, max:500, st:1, u:'%'}]},
    {g:'risk', lab:'Tveganje', f:[
      {k:'risk.lvW', lab:'Prag MM – opozorilo', t:'n', def:80, min:10, max:99, st:1, u:'%'},
      {k:'risk.lvL', lab:'Prag MM – likvidacija', t:'n', def:100, min:50, max:200, st:1, u:'%'},
      {k:'risk.alD', lab:'Razdalja alarma do črte', t:'n', def:10, min:1, max:50, st:1, u:'%'},
      {k:'risk.snd', lab:'Zvok in pasica opozorila', t:'b', def:true},
      {k:'risk.sp', lab:'Stress mreža – koraki cene', t:'l', def:[-30,-20,-10,0,10,20], min:-90, max:200, n:[2,9], u:'%'},
      {k:'risk.sv', lab:'Stress mreža – koraki DVOL', t:'l', def:[-10,0,20,40], min:-80, max:200, n:[1,8], u:'točk'},
      {k:'risk.ivm', lab:'Premik IV na vsakih −10 % cene', t:'n', def:5, min:0, max:50, st:0.5, u:'točk'}]},
    {g:'roll', lab:'Roll', f:[
      {k:'roll.dAbs', lab:'Ogrožena, če |Δ| ≥', t:'n', def:ROLL_DEF.dAbs, min:0.05, max:0.95, st:0.05},
      {k:'roll.dte', lab:'DTE prag', t:'n', def:ROLL_DEF.dte, min:0, max:30, st:1, u:'d'},
      {k:'roll.minCr', lab:'Min kredit', t:'n', def:ROLL_DEF.minCr, min:0, max:1e6, st:10, u:'$'},
      {k:'roll.debit', lab:'Debit dovoljen', t:'b', def:true},
      {k:'roll.n', lab:'Število predlogov', t:'n', def:ROLL_DEF.n, min:1, max:3, st:1, int:true}]},
    {g:'conc', lab:'Koncentracija / greki', f:[
      {k:'conc.exp', lab:'Prag koncentracije po expiryju (|Δ|)', t:'n', def:50, min:1, max:100, st:1, u:'%'},
      {k:'conc.k', lab:'Prag koncentracije po striku (|Δ|)', t:'n', def:35, min:1, max:100, st:1, u:'%'},
      {k:'grk.thr', lab:'Barvni prag Net delta', t:'n', def:25000, min:100, max:1e8, st:1000, u:'$'}]},
    {g:'chart', lab:'Graf', f:[
      {k:'ma.e1', lab:'EMA 1', t:'n', def:10, min:2, max:500, st:1, int:true}, {k:'ma.e2', lab:'EMA 2', t:'n', def:21, min:2, max:500, st:1, int:true},
      {k:'ma.e3', lab:'EMA 3', t:'n', def:50, min:2, max:500, st:1, int:true}, {k:'ma.e4', lab:'EMA 4', t:'n', def:200, min:2, max:500, st:1, int:true},
      {k:'ma.s1', lab:'SMA 1', t:'n', def:7, min:2, max:500, st:1, int:true}, {k:'ma.s2', lab:'SMA 2', t:'n', def:200, min:2, max:500, st:1, int:true},
      {k:'ma.bb', lab:'Bollinger (dolžina)', t:'n', def:20, min:2, max:500, st:1, int:true},
      {k:'chart.draw', lab:'Risbe na grafu (fraktali, črte)', t:'b', def:true},
      {k:'chart.cone', lab:'IV stožec', t:'b', def:true},
      {k:'chart.tf', lab:'Privzeti timeframe ob zagonu', t:'s', def:'', o:TFS.map(x=>[x, x||'zadnji izbrani'])}]},
    {g:'look', lab:'Videz', f:[
      {k:'look.pal', lab:'Paleta', t:'s', def:'pm', o:Object.keys(PALETTES).map(k=>[k, PALETTES[k].lab])},
      {k:'look.up', lab:'Barva gor', t:'c', def:''}, {k:'look.dn', lab:'Barva dol', t:'c', def:''},
      {k:'look.call', lab:'Barva call', t:'c', def:''}, {k:'look.put', lab:'Barva put', t:'c', def:''},
      {k:'look.warn', lab:'Barva opozorila', t:'c', def:''}, {k:'look.bg', lab:'Barva ozadja', t:'c', def:''},
      {k:'look.fs', lab:'Velikost pisave', t:'n', def:12, min:9, max:18, st:0.5, u:'px'},
      {k:'look.dens', lab:'Gostota tabel', t:'s', def:'n', o:[['c','zgoščeno'],['n','običajno'],['r','zračno']]}]},
    {g:'data', lab:'Podatki', f:[
      {k:'data.ref', lab:'Interval osveževanja', t:'s', def:'60', o:[['30','30 s'],['60','60 s']]},
      {k:'data.coin', lab:'Privzeti coin', t:'s', def:'BTC', o:[['BTC','BTC'],['ETH','ETH']]},
      {k:'data.claude', lab:'Povezava gumba CLAUDE ↗', t:'u', def:'https://claude.ai'}]}];
  const setField = k => { for (const g of SET_SCHEMA) for (const f of g.f) if (f.k===k) return f; return null };
  const setGroup = g => SET_SCHEMA.find(x=>x.g===g) || null;
  /* privzete vrednosti skupine (ali vseh) -> {ključ: vrednost} */
  function setDefaults(g){ const o={}; for (const x of SET_SCHEMA) if (!g || x.g===g) for (const f of x.f) o[f.k]=Array.isArray(f.def) ? f.def.slice() : f.def; return o }
  /* validacija vnosa: vrne {ok:true, v} ali {ok:false, msg}; cur = trenutne vrednosti (za medsebojne pogoje) */
  function setValidate(k, raw, cur){
    const f=setField(k); if (!f) return {ok:false, msg:'Neznana nastavitev'}; cur=cur||{};
    const bad = m => ({ok:false, msg:f.lab+': '+m});
    if (f.t==='b'){ if (raw===true || raw===false) return {ok:true, v:raw}; if (raw==='true' || raw==='1') return {ok:true, v:true}; if (raw==='false' || raw==='0') return {ok:true, v:false}; return bad('da ali ne') }
    if (f.t==='s'){ const v=String(raw==null?'':raw); return f.o.some(o=>o[0]===v) ? {ok:true, v} : bad('neveljavna izbira') }
    if (f.t==='c'){ const v=String(raw==null?'':raw).trim().toLowerCase(); if (v==='') return {ok:true, v:''}; return /^#[0-9a-f]{6}$/.test(v) ? {ok:true, v} : bad('barva v obliki #rrggbb') }
    if (f.t==='u'){ const v=String(raw==null?'':raw).trim(); if (v.length>500) return bad('predolga povezava');
      return /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?::\d{2,5})?(?:[/?#][^\s"'<>\\`]*)?$/i.test(v) ? {ok:true, v} : bad('povezava mora biti https://…') }
    if (f.t==='l'){ const parts=(Array.isArray(raw) ? raw : String(raw==null?'':raw).split(/[;\s]+|,(?=\s*[-+−]?\d)/)).map(x=>String(x).trim()).filter(x=>x!=='');
      const L=parts.map(x=>+x.replace('−','-').replace('+','')); if (!L.length || L.some(x=>!isFinite(x))) return bad('seznam števil, npr. '+f.def.join(', '));
      if (L.length<f.n[0] || L.length>f.n[1]) return bad(f.n[0]+'–'+f.n[1]+' vrednosti');
      if (L.some(x=>x<f.min || x>f.max)) return bad('vrednosti med '+f.min+' in '+f.max);
      const v=[...new Set(L)].sort((a,b)=>a-b); if (v.length!==L.length) return bad('brez ponovitev'); return {ok:true, v} }
    const x = typeof raw==='number' ? raw : +String(raw==null?'':raw).trim().replace(',', '.');
    if (String(raw).trim()==='' || !isFinite(x)) return bad('vpiši število');
    if (x<f.min || x>f.max) return bad('dovoljeno '+f.min+' – '+f.max+(f.u?' '+f.u:''));
    if (f.int && x!==Math.round(x)) return bad('celo število');
    if (k==='risk.lvW' && cur['risk.lvL']!=null && x>=cur['risk.lvL']) return bad('mora biti manj kot prag likvidacije ('+cur['risk.lvL']+' %)');
    if (k==='risk.lvL' && cur['risk.lvW']!=null && x<=cur['risk.lvW']) return bad('mora biti več kot prag opozorila ('+cur['risk.lvW']+' %)');
    return {ok:true, v:x} }
  /* paleta + uporabnikove barve -> CSS spremenljivke (--d-…) */
  function lookVars(look){ look=look||{}; const P=PALETTES[look.pal] || PALETTES.pm, o={};
    for (const k of Object.keys(P)) if (k!=='lab' && k!=='glass') o['--d-'+k]=P[k];
    for (const k of ['up','dn','call','put','warn','bg']){ const c=look[k]; if (typeof c==='string' && /^#[0-9a-f]{6}$/i.test(c)) o['--d-'+k]=c.toLowerCase() }
    const fs=+look.fs; o['--d-fz']=String(fs>=9 && fs<=18 ? +(fs/12).toFixed(4) : 1); o['--d-dz']=({c:'0.45', r:'1.7'})[look.dens] || '1';
    return o }


  /* ---------- E2 ---------- */
  /* gama portfelja po BS iz mark IV (items = riskItem); Deribitov options_gamma je zaokrožen na 5 decimalk (0.00000) */
  function gammaBsSum(items, base){ let g=0, n=0;
    for (const it of items||[]) if (it && it.kind==='opt' && it.base===base && it.T>0 && it.iv>0){ g+=it.size*bsGamma(it.F0, it.K, it.T, it.iv); n++ }
    return n ? g : null }
  /* net delta v % equityja (coin): nad = delta_total / equity; skupaj long v $ = (equity + delta_total) / equity */
  function deltaPct(dt, eq){ if (dt==null || !isFinite(dt) || !(eq>0)) return null; return {over:dt/eq*100, tot:(eq+dt)/eq*100} }
  /* theta v 30 dneh do expirijev (USD): Σ size × (BS vrednost čez min(30 d, T) − vrednost zdaj); + = zaslužek short opcij */
  function theta30(items, base){ let s=0, n=0;
    for (const it of items||[]) if (it && it.kind==='opt' && it.base===base && it.T>0){ const v0=bsUsd(it.F0,it.K,it.T,it.iv,it.cp), v1=bsUsd(it.F0,it.K,Math.max(0,it.T-30/365),it.iv,it.cp);
      s += it.lin ? it.size*(v1-v0) : it.size*(v1-v0); n++ }
    return n ? s : null }
  /* stress mreža (E2): cena v %, DVOL relativno v %; razred celice: g < 55, y 55–w, r w–L, L ≥ L (likvidacija) */
  const STRESS_P = [-90,-70,-50,-40,-30,-15,0,15,30,50,100], STRESS_V = [-80,-40,0,40,80];
  const stressCls = (x, w, L) => !isFinite(x) || x>=L ? 'L' : x>=w ? 'r' : x>=55 ? 'y' : 'g';
  /* dv (vol točke) za relativni premik DVOL v % */
  const stressDv = (dvol, rel) => dvol>0 ? dvol*rel/100 : 0;

  /* ---------- KOPIRAJ STANJE (del D2): kratek tekstovni povzetek za Claude – samo izbrana polja (brez ključev, brez ID-jev računa) ---------- */
  function copySummary(d){ d=d||{};
    const N=(v, dp)=> v==null || !isFinite(+v) ? '—' : (+v).toLocaleString('en-US', {minimumFractionDigits:dp||0, maximumFractionDigits:dp||0});
    const sU=v=> v==null || !isFinite(+v) ? '—' : (v<0?'−':'+')+'$'+N(Math.abs(v), 0);
    const pc=(v, dp)=> v==null || !isFinite(+v) ? '—' : (v>=0?'+':'−')+Math.abs(v).toFixed(dp==null?1:dp)+' %';
    const C=d.coin==='ETH' ? 'ETH' : 'BTC', dp=C==='BTC'?3:2, cn=v=> v==null || !isFinite(+v) ? '—' : (v<0?'−':'+')+Math.abs(v).toFixed(dp)+' '+C;
    const g=d.g||{}, L=[];
    L.push('PriMont View · '+C+' · '+(d.t ? new Date(d.t).toISOString().replace('T',' ').slice(0,16)+' UTC' : '—'));
    L.push('Cena '+N(d.S, C==='BTC'?0:1)+' · DVOL '+(d.dvol==null?'—':(+d.dvol).toFixed(1))+(d.margin?' · margin '+String(d.margin).slice(0,20):''));
    L.push('Greki (Deribit): Net delta '+cn(g.delta)+' ('+sU(g.deltaUsd)+')'+(g.bsDelta!=null?' · BS delta '+cn(g.bsDelta):'')+' · Gama 1 % '+(g.gamma1c!=null?sigFmt(g.gamma1c, 2, dp)+' '+C+' / ':'')+sU(g.gamma1)+' · Vega '+sU(g.vega)+' · Theta '+sU(g.theta)+'/d ('+pc(g.thetaPct, 3)+' equity/d)');
    const lv=d.lv||{w:80, l:100};
    L.push('MM poraba '+(d.mmPct==null?'—':isFinite(d.mmPct)?(+d.mmPct).toFixed(1)+' %':'∞')+' · LIQ '+N(d.liq)+' ('+pc(d.liqPct,0)+') · MM'+lv.w+' '+N(d.mm80)+' ('+pc(d.mm80Pct,0)+') · equity '+(d.eq==null?'—':'$'+N(d.eq))+'');
    const c=d.carry||{}; L.push('Carry: Θ short '+sU(c.thS)+'/d · funding 7d '+sU(c.f7==null?null:-c.f7)+'/d · neto '+sU(c.net)+'/d · mesečno '+(c.moPct==null?'—':(+c.moPct).toFixed(2)+' %')+(c.thPct!=null?' (theta '+(+c.thPct).toFixed(2)+' %)':'')+' equity');
    const f=d.fund; L.push('Perp funding: '+(f ? (f.ann==null?'—':pc(f.ann*100, 1)+' letno')+(f.perp!=null?' · perp '+(f.perp>=0?'long':'short')+' $'+N(Math.abs(f.perp)):'')+(f.day!=null?' · '+(f.day>0?'plačuješ ':'prejemaš ')+'$'+N(Math.abs(f.day))+'/d':'') : '—'));
    const P=(d.pos||[]).slice(0, 40);
    L.push('Pozicije ('+P.length+'):');
    if (!P.length) L.push('  (ni)');
    for (const p of P){ if (p.perp){ L.push('  '+(p.qty<0?'SHORT':'LONG')+' PERP '+(p.lin?'USDC ':'')+'$'+N(Math.abs(p.usd))+' @ '+N(p.entry)); continue }
      L.push('  '+(p.qty<0?'S':'L')+' '+(p.cp==='P'?'P':'C')+' '+N(p.K)+' '+String(p.exp||'').slice(0,8)+' · kol. '+N(Math.abs(p.qty), Math.abs(p.qty)<1?2:1)+' · value '+(p.val==null?'—':(+p.val).toFixed(4)+' '+C)+' ($'+N(p.usd)+')'+
        ' · '+(p.days==null?'—':(+p.days).toFixed(1)+' d')+' · od strika '+pc(p.od,1)+' · '+String(p.st||'').slice(0,140)) }
    const B=(d.basket||[]).slice(0, 30);
    if (B.length){ L.push('Košarica ('+B.length+'):'); for (const b of B) L.push('  '+String(b.dir==='buy'?'BUY':'SELL')+' '+N(b.amt, b.amt<1?2:1)+' '+String(b.inst||'').slice(0,40)+(b.prem!=null?' · premija '+(b.prem>=0?'+':'−')+Math.abs(b.prem).toFixed(4)+' '+C:'')) }
    else L.push('Košarica: prazna');
    const a=d.after; if (a) L.push('Po seji: Net delta '+cn(a.delta)+' · Theta '+sU(a.theta)+'/d · MM '+(a.mmPct==null?'—':isFinite(a.mmPct)?(+a.mmPct).toFixed(1)+' %':'∞')+' · LIQ '+N(a.liq)+' · MM'+lv.w+' '+N(a.mm80)+' · neto carry '+sU(a.net)+'/d'+(a.roi!=null?' · ROI seje '+(+a.roi).toFixed(2)+' %/d':''));
    return L.join('\n') }

  return {MON, expTs, SR_DEF, srMove, srDist, bsDelta, srCompute, RISK_GRID, nCdf, nPdf, bsUsd, bsGamma, bsVega, riskItem, itemVal, riskEqUsd, volUp, riskWL, riskModel,
    greeksAgg, fundDaily, fundAnn, concAgg, concWarn, parseCmd, resolveExp,
    mmPctOf, pctTxt, legInst, legSize, simPositions, pmePositions, pmeMargins, spotApply, legGreeks, LQ_DEF, liqClass, oiRadius, chainExps, chainRows, deribitUrl,
    PAY_DEF, payEntry, payHorizons, payAt, payoff, payZeros, ROLL_DEF, srBand, rollThreat, rollCands,
    ROI_COLL, roi01, roiIm, roiSession, thetaPct, drbGreeks, gamma1, sigFmt, thetaRound, carryPct, FUND_PAY, FUND_GET, perpFunding, mmCls, mergePos,
    legSame, basketHas, basketToggle, basketAdd, basketClean, gammaBsSum, deltaPct, theta30, STRESS_P, STRESS_V, stressCls, stressDv, PALETTES, SET_SCHEMA, setField, setGroup, setDefaults, setValidate, lookVars, copySummary};
});
