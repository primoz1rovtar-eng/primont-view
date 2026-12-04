"""Build-time popravki index.html (originalna datoteka ostane nespremenjena)."""
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = os.path.join(ROOT, "index.html")

OLD_A = "let bsWs=null, bsCb={};"
NEW_BLOCK = '''let bsWs=null, bsCb={}, bsPair={}, bsSubd={};
function bsSend(pair){ if (bsWs && bsWs.readyState===1 && !bsSubd[pair]){ bsSubd[pair]=1; bsWs.send(JSON.stringify({event:'bts:subscribe',data:{channel:'live_trades_'+pair}})) } }
function bsSub(pair, cb, key){ bsCb[key]=cb; bsPair[key]=pair;
  if (bsWs && bsWs.readyState<2){ bsSend(pair); return }
  bsSubd={}; bsWs = new WebSocket('wss://ws.bitstamp.net');
  bsWs.onopen = () => { Object.values(bsPair).forEach(bsSend) };
  bsWs.onmessage = e => { const m=JSON.parse(e.data); if (m.event==='trade' && m.data){ const p=String(m.channel||'').replace('live_trades_',''); const t={price:+m.data.price, amount:+m.data.amount, ts:+m.data.timestamp*1000}; Object.keys(bsCb).forEach(k=>{ if (bsCb[k] && bsPair[k]===p) bsCb[k](t) }) } else if (m.event==='bts:request_reconnect'){ try{ bsWs.close() }catch(x){} } };
  bsWs.onclose = () => { bsWs=null; bsSubd={}; setTimeout(()=>{ const ks=Object.keys(bsCb).filter(k=>bsCb[k]); if (ks.length) bsSub(bsPair[ks[0]], bsCb[ks[0]], ks[0]) }, 3000) };
}
'''

def apply():
    s = open(P, encoding="utf-8").read()
    if "bsPair" in s:
        return
    a = s.index(OLD_A)
    b = s.index("const yCache = {};")
    assert 0 < a < b
    s = s[:a] + NEW_BLOCK + s[b:]
    open(P, "w", encoding="utf-8").write(s)
    print("patches: bitstamp ws fixed")

if __name__ == "__main__":
    apply()
