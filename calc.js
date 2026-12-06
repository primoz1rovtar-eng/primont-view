/* PriMont View – čisti izračuni (brez DOM, brez omrežja). Uporabljata jih index.html (window.PVCalc) in testi (node --test tests/).
   Vsebina je izrezana iz index.html brez spremembe vedenja; dodani so samo bsGamma, bsVega, fundDaily, fundAnn (+ concAgg, concWarn za koncentracijo; parseCmd, resolveExp za ukazno vrstico Dashboard looka). */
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
    const at = (m, dv) => { const e=riskEqUsd(M, m, dv), x=mm(m, dv); return {eq:e, de:e-eq0, mm:x, mmPct: e>0 ? x/e*100 : 999} };
    const ratio = (m, dv) => { const e=riskEqUsd(M, m, dv); return e>0 ? mm(m,dv)/e : 9 };
    const find = (lvl, dir) => { for (let m=1; dir<0 ? m>=0.2 : m<=3; m+=dir*0.0025){ if (ratio(m, volUp(M,m))>=lvl) return m } return null };
    const sc = [['−10 %',0.9,null],['−25 %',0.75,null],['+15 %',1.15,null],['DVOL +20',1,20],['−25 % in DVOL +20',0.75,20]].map(([lab,m,dv])=>{
      const d = dv==null ? volUp(M,m) : dv + volUp(M,m), e=riskEqUsd(M,m,d); return {lab, m, eq:e, de:e-eq0, mmPct:mm(m,d)/Math.max(1e-9,e)*100} });
    return {eq0, mmPct0: M.mm0/Math.max(1e-9,eq0)*100, calibrated: !!M.k || P.some(p=>p.k), split: P.length>0, at, M,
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


  /* ---------- UKAZNA VRSTICA (Dashboard look): razčlenjevanje ukaza, brez DOM ----------
     vrne {t:'none'|'help'|'coin'|'mode'|'focus'|'export'|'pt'|'err', ...}; neobčutljivo na velike/male črke */
  const CMD_FOCUS = {RISK:'risk', TVEGANJE:'risk', RADAR:'radar', PT:'pt', CHAIN:'chain', FUND:'fund', FUNDING:'fund', GRAF:'chart', CHART:'chart'};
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
      if (CMD_FOCUS[c]) return {t:'focus', panel:CMD_FOCUS[c]};
    }
    if (c!=='PT') return {t:'err', msg:'Neznan ukaz: '+s.slice(0,40)+' – vpiši HELP'};
    const dir=CMD_DIR[w[1]]; if (!dir) return {t:'err', msg:'PT: manjka smer (SELL ali BUY), npr. PT SELL 0.2 C99000 13DEC'};
    const amt=+String(w[2]||'').replace(',', '.'); if (!(amt>0) || !isFinite(amt)) return {t:'err', msg:'PT: neveljavna količina "'+(w[2]||'')+'"'};
    const o={t:'pt', dir, amt, perp:false, cp:null, K:null, day:null, mon:null, yy:null};
    for (const x of w.slice(3)){
      let m;
      if (x==='PERP' || x==='PERPETUAL'){ o.perp=true; continue }
      if ((m=/^([CP])(\d+(?:\.\d+)?)(K?)$/.exec(x)) || (m=/^(\d+(?:\.\d+)?)(K?)([CP])$/.exec(x))){
        const cp=/^[CP]/.test(x) ? m[1] : m[3], num=/^[CP]/.test(x) ? m[2] : m[1], k=/^[CP]/.test(x) ? m[3] : m[2];
        o.cp=cp; o.K=+num*(k?1000:1); continue }
      if ((m=/^(\d{1,2})([A-Z]{3})(\d{2})?$/.exec(x)) && MON[m[2]]!=null && +m[1]>=1 && +m[1]<=31){ o.day=+m[1]; o.mon=m[2]; o.yy=m[3]||null; continue }
      return {t:'err', msg:'PT: ne razumem "'+x+'" (strike npr. C99000, expiry npr. 13DEC)'};
    }
    if (o.perp){ if (o.cp || o.day) return {t:'err', msg:'PT: PERP nima strika ali expiryja'}; return o }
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
    greeksAgg, fundDaily, fundAnn, concAgg, concWarn, parseCmd, resolveExp};
});
