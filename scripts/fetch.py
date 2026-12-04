"""Pobere OHLCV z Yahoo Finance za watchlist.json in zapiše data/<id>_<interval>.json + data/meta.json."""
import json, math, os, re, time
import pandas as pd
import yfinance as yf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
try:
    import patches; patches.apply()
except Exception as e:  # noqa
    print('patches failed:', e)
OUT = os.path.join(ROOT, "data")
os.makedirs(OUT, exist_ok=True)
INTERVALS = {"1d": "max", "1h": "730d", "15m": "60d"}


def rnd(x):
    if x is None or (isinstance(x, float) and math.isnan(x)):
        return None
    return float(f"{x:.6g}")


def fname(sid):
    return re.sub(r"[^A-Za-z0-9._-]", "_", sid)


def download(tickers, interval, prepost=False):
    """Vrne {ticker: DataFrame} (samo neprazne). prepost=True: z US pre/post-market svečami (kot TV podaljšane seje)."""
    out = {}
    for chunk in [tickers[i:i + 25] for i in range(0, len(tickers), 25)]:
        for attempt in range(3):
            try:
                df = yf.download(chunk, period=INTERVALS[interval], interval=interval, group_by="ticker", prepost=prepost,
                                 auto_adjust=False, actions=False, progress=False, threads=False)
                break
            except Exception as e:  # noqa
                print(f"  ! download {interval} poskus {attempt + 1}: {e}")
                time.sleep(5 * (attempt + 1))
        else:
            continue
        if df is None or df.empty:
            continue
        lvl0 = set(df.columns.get_level_values(0)) if isinstance(df.columns, pd.MultiIndex) else set()
        for t in chunk:
            d = df[t] if t in lvl0 else (df if not lvl0 and len(chunk) == 1 else None)
            if d is None:
                continue
            d = d.dropna(subset=["Open", "High", "Low", "Close"])
            if interval == "1d" and t.endswith("=X") and len(d) > 1:
                # Yahoo pri forexu (EURUSD=X …) daje dnevni Open ≈ Close = cena ob ZAČETKU dneva (doji sveče),
                # High/Low pa sta za cel dan. Pravi Close dneva = Open naslednjega dne; zadnji (današnji) bar ostane.
                d = d.copy()
                nc = d["Open"].shift(-1)
                d.loc[nc.notna(), "Close"] = nc[nc.notna()]
                d["High"] = d[["High", "Open", "Close"]].max(axis=1)
                d["Low"] = d[["Low", "Open", "Close"]].min(axis=1)
            if not d.empty:
                out[t] = d
        time.sleep(1)
    return out


def to_json(df):
    vol = df["Volume"] if "Volume" in df else pd.Series(0, index=df.index)
    return {
        "t": [int(pd.Timestamp(ts).timestamp() * 1000) for ts in df.index],
        "o": [rnd(v) for v in df["Open"]], "h": [rnd(v) for v in df["High"]],
        "l": [rnd(v) for v in df["Low"]], "c": [rnd(v) for v in df["Close"]],
        "v": [int(v) if v == v else 0 for v in vol],
    }


def ratio(a, b):
    j = a[["Open", "High", "Low", "Close"]].join(b[["Open", "High", "Low", "Close"]], lsuffix="_a", rsuffix="_b", how="inner")
    r = pd.DataFrame(index=j.index)
    r["Open"] = j.Open_a / j.Open_b
    r["Close"] = j.Close_a / j.Close_b
    r["High"] = r[["Open", "Close"]].max(axis=1)
    r["Low"] = r[["Open", "Close"]].min(axis=1)
    r["Volume"] = 0
    return r



# ---------- Ljubljanska borza (ljse.si) ----------
import datetime as _dt
import requests as _rq

_UA = {"User-Agent": "Mozilla/5.0 (primont-view robot)", "X-Requested-With": "XMLHttpRequest"}


def _num(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    return float(str(v).replace(".", "").replace(",", "."))


def ljse_fetch(it):
    isin, kind = it["isin"], it.get("kind", "stock")
    to = _dt.date.today()
    frm = to - _dt.timedelta(days=5 * 365 - 5)   # borza vrne največ ~5 let
    if kind == "index":
        url = f"https://ljse.si/json/indexHistory/{isin}/{frm}/{to}/si"
    else:
        url = f"https://ljse.si/json/securityHistory/{isin}/{frm}/{to}/si?trading_model_id=ALL"
    j = _rq.get(url, headers=_UA, timeout=30).json()
    if j.get("error"):
        raise RuntimeError(j["error"])
    bars = {}
    for r in j.get("rows", []):
        d = r.get("date_yyyy_MM_dd") or _dt.datetime.strptime(r["date"], "%d.%m.%Y").strftime("%Y-%m-%d")
        if kind == "index":
            o, h, l, c, v = (_num(r.get(k)) for k in ("open_value", "high_value", "low_value", "last_value", "turnover"))
        else:
            if d in bars and r.get("trading_model_id") != "CT":
                continue
            o, h, l, c, v = (r.get(k) for k in ("open_price_n", "high_price_n", "low_price_n", "last_price_n", "volume_n"))
        if c is None:
            continue
        o = o if o is not None else c
        bars[d] = (o, h if h is not None else max(o, c), l if l is not None else min(o, c), c, v or 0)
    # današnja (še nezaključena) sveča iz današnjih poslov
    today = to.strftime("%Y-%m-%d")
    try:
        probe = isin if kind != "index" else it.get("probe_isin", "SI0031102120")
        pj = _rq.get(f"https://ljse.si/si/papir/310?isin={probe}&range=1m", headers=_UA, timeout=30).json()
        if kind == "index":
            dates, vals = pj["moves"]["date"], pj["moves"]["index"]
            if dates and dates[-1][:10] == today and today not in bars and vals[-1]:
                c = float(vals[-1])
                prev = list(bars.values())[-1][3] if bars else c
                bars[today] = (prev, max(prev, c), min(prev, c), c, 0)
        else:
            rows = (pj.get("Trades") or {}).get("rows") or []
            if rows and today not in bars:
                px = [_num(r["price"]) for r in sorted(rows, key=lambda r: int(r["seqno"]))]
                qty = sum(_num(r["quantity"]) for r in rows)
                bars[today] = (px[0], max(px), min(px), px[-1], qty)
    except Exception as e:  # noqa
        print(f"  ! {it['id']} današnji posli: {e}")
    keys = sorted(bars)
    tz = _dt.timezone.utc
    out = {"t": [], "o": [], "h": [], "l": [], "c": [], "v": []}
    for d in keys:
        o, h, l, c, v = bars[d]
        out["t"].append(int(_dt.datetime.strptime(d, "%Y-%m-%d").replace(tzinfo=tz).timestamp() * 1000))
        for k, x in zip("ohlc", (o, h, l, c)):
            out[k].append(rnd(x))
        out["v"].append(int(v or 0))
    return out


def _day(ts):
    t = pd.Timestamp(ts)
    if t.tzinfo is not None:
        t = t.tz_convert("America/New_York")
    return t.date()


def _yahoo_daily(t, rng="1mo"):
    """Dnevne sveče neposredno iz Yahoo chart API (brez yfinance)."""
    j = _rq.get(f"https://query2.finance.yahoo.com/v8/finance/chart/{t}?range={rng}&interval=1d",
                headers={"User-Agent": "Mozilla/5.0"}, timeout=30).json()
    r = j["chart"]["result"][0]
    q = r["indicators"]["quote"][0]
    tz = r["meta"].get("exchangeTimezoneName", "America/New_York")
    idx = [pd.Timestamp(pd.Timestamp(x, unit="s", tz="UTC").tz_convert(tz).date()) for x in r["timestamp"]]
    df = pd.DataFrame({"Open": q["open"], "High": q["high"], "Low": q["low"], "Close": q["close"],
                       "Volume": q["volume"]}, index=idx)
    return df.dropna(subset=["Open", "High", "Low", "Close"])


def reg_only(d):
    """Samo redno trgovanje (9:30–16:00 New York) – za dnevne sveče in zadnjo ceno (pre/post ostane samo na intraday grafu)."""
    if d is None or d.empty:
        return d
    idx = d.index.tz_convert("America/New_York") if d.index.tz is not None else d.index.tz_localize("UTC").tz_convert("America/New_York")
    m = idx.hour * 60 + idx.minute
    return d[(m >= 570) & (m < 960)]


PREPOST = set()  # tickerji, ki imajo v 1h/15m tudi pre/post-market sveče


def patch_daily(data):
    """yfinance po splitu (npr. SNDK 8:1, 20. 11. 2026) zna izpustiti zadnje dnevne sveče.
    Če dnevni podatki zaostajajo za urnimi, manjkajoče dni doda iz Yahoo chart API,
    sicer jih sestavi iz urnih sveč."""
    for t, d in list(data["1d"].items()):
        intra = data["1h"].get(t)
        if t in PREPOST:
            intra = reg_only(intra)
        if intra is None or intra.empty or d.empty:
            continue
        last_d, last_i = _day(d.index[-1]), _day(intra.index[-1])
        if last_d >= last_i:
            continue
        add = None
        try:
            y = _yahoo_daily(t)
            add = y[[x.date() > last_d for x in y.index]]
        except Exception as e:  # noqa
            print(f"  ! {t}: Yahoo chart API: {e}")
        if add is None or add.empty:
            h = intra.copy()
            h["_d"] = [_day(x) for x in h.index]
            h = h[h["_d"] > last_d]
            add = h.groupby("_d").agg(Open=("Open", "first"), High=("High", "max"), Low=("Low", "min"),
                                      Close=("Close", "last"), Volume=("Volume", "sum"))
            add.index = [pd.Timestamp(x) for x in add.index]
        if add.empty:
            continue
        if d.index.tz is not None:
            add.index = add.index.tz_localize(d.index.tz)
        cols = [c for c in ["Open", "High", "Low", "Close", "Volume"] if c in d.columns]
        data["1d"][t] = pd.concat([d, add[cols]]).sort_index()
        print(f"  ~ {t}: dodanih {len(add)} manjkajočih dnevnih sveč ({last_d} → {last_i})")


US_RE = re.compile(r"^[A-Z]{1,5}(-[A-Z])?$")


def extended(tickers):
    """Pre/post-market zadnja cena za ameriške delnice/ETF (Yahoo 5m prepost)."""
    out = {}
    for chunk in [tickers[i:i + 25] for i in range(0, len(tickers), 25)]:
        try:
            df = yf.download(chunk, period="5d", interval="5m", prepost=True, group_by="ticker",
                             auto_adjust=False, actions=False, progress=False, threads=False)
        except Exception as e:  # noqa
            print("  ! prepost:", e)
            continue
        if df is None or df.empty:
            continue
        lvl0 = set(df.columns.get_level_values(0)) if isinstance(df.columns, pd.MultiIndex) else set()
        for t in chunk:
            d = df[t] if t in lvl0 else (df if not lvl0 and len(chunk) == 1 else None)
            if d is None:
                continue
            d = d.dropna(subset=["Close"])
            if d.empty:
                continue
            idx = d.index.tz_convert("America/New_York") if d.index.tz is not None else d.index.tz_localize("UTC").tz_convert("America/New_York")
            mins = idx.hour * 60 + idx.minute
            reg = (mins >= 570) & (mins < 960) & (idx.dayofweek < 5)
            if not reg.any():
                continue
            last_reg_i = max(i for i, r in enumerate(reg) if r)
            reg_close = float(d["Close"].iloc[last_reg_i])
            if last_reg_i == len(d) - 1:
                continue  # zadnja sveča je v rednem trgovanju → ni pre/post
            p = float(d["Close"].iloc[-1]); ts = idx[-1]
            sess = "post" if ts.date() == idx[last_reg_i].date() and ts.hour * 60 + ts.minute >= 960 else "pre"
            out[t] = {"s": sess, "p": rnd(p), "chg": rnd((p / reg_close - 1) * 100), "base": rnd(reg_close),
                      "t": int(ts.timestamp() * 1000)}
        time.sleep(1)
    return out


def quote_ext(tickers):
    """Pre/post cena iz Yahoo quote (preMarketPrice/postMarketPrice). Sveče 5m včasih zamujajo
    (preverjeno 27. 11. 2026: chart brez današnjega premarketa, quote pa SPY pre 729.53 kot TV)."""
    out = {}
    for t in tickers:
        try:
            i = yf.Ticker(t).info or {}
        except Exception as e:  # noqa
            print(f"  ! quote {t}: {e}")
            continue
        reg_t, reg_p = i.get("regularMarketTime") or 0, i.get("regularMarketPrice")
        cand = []
        if i.get("preMarketPrice") and (i.get("preMarketTime") or 0) > reg_t:
            cand.append(("pre", i["preMarketPrice"], i["preMarketTime"]))
        if i.get("postMarketPrice") and (i.get("postMarketTime") or 0) > reg_t:
            cand.append(("post", i["postMarketPrice"], i["postMarketTime"]))
        if not cand or not reg_p:
            continue
        sess, p, ts = max(cand, key=lambda x: x[2])
        out[t] = {"s": sess, "p": rnd(float(p)), "chg": rnd((float(p) / float(reg_p) - 1) * 100), "base": rnd(float(reg_p)),
                  "t": int(ts) * 1000, "src": "quote"}
        time.sleep(0.2)
    return out


def main():
    groups = json.load(open(os.path.join(ROOT, "watchlist.json"), encoding="utf-8"))
    items = [it for g in groups for it in g["items"] if it.get("src", "yahoo") == "yahoo"]
    # vsi kandidati + tickerji za razmerja
    want = sorted({c for it in items for c in it.get("y", [])} | {c for it in items for c in it.get("ratio", [])})
    us = [t for t in want if US_RE.match(t)]
    rest = [t for t in want if not US_RE.match(t)]
    data = {}
    for iv in INTERVALS:
        ext_iv = iv != "1d"  # US delnice/ETF: 1h in 15m s pre/post-market (4:00–20:00 NY), dnevne brez
        data[iv] = {**download(rest, iv), **download(us, iv, prepost=ext_iv)}
        if ext_iv:
            PREPOST.update(data[iv].keys() & set(us))
    print("Prenešeno:", {iv: len(d) for iv, d in data.items()}, "od", len(want))
    patch_daily(data)

    try:
        ext = extended([t for t in want if US_RE.match(t)])
        try:
            q = quote_ext([t for t in want if US_RE.match(t)])
            for t, v in q.items():  # novejša cena zmaga
                if t not in ext or v["t"] > ext[t]["t"]:
                    ext[t] = v
            print("Pre/post (quote):", {k: (v["s"], v["p"]) for k, v in q.items()})
        except Exception as e:  # noqa
            print("  ! quote napaka:", e)
        print("Pre/post:", {k: (v["s"], v["p"]) for k, v in ext.items()})
    except Exception as e:  # noqa
        print("  ! pre/post napaka:", e); ext = {}
    meta = {"updated": int(time.time() * 1000), "symbols": {}}
    for it in items:
        sid, info = it["id"], {"ok": False}
        frames = {}
        if "ratio" in it:
            a, b = it["ratio"]
            for iv in INTERVALS:
                if a in data[iv] and b in data[iv]:
                    frames[iv] = ratio(data[iv][a], data[iv][b])
            used = f"{a}/{b}"
        else:
            used = next((c for c in it.get("y", []) if c in data["1d"]), None)
            if used:
                frames = {iv: data[iv][used] for iv in INTERVALS if used in data[iv]}
        if "1d" in frames and not frames["1d"].empty:
            for iv, df in frames.items():
                json.dump(to_json(df), open(os.path.join(OUT, f"{fname(sid)}_{iv}.json"), "w"), separators=(",", ":"))
            d = frames["1d"]
            latest = frames.get("15m", d)
            if used in PREPOST and "15m" in frames:
                r = reg_only(latest)
                latest = r if not r.empty else d
            last = float(latest["Close"].iloc[-1])
            last_day = pd.Timestamp(latest.index[-1]).date()
            prev_rows = d[[pd.Timestamp(x).date() < last_day for x in d.index]]
            prev = float(prev_rows["Close"].iloc[-1]) if len(prev_rows) else float(d["Close"].iloc[0])
            info = {"ok": True, "yahoo": used, "last": rnd(last), "prev": rnd(prev),
                    "chg": rnd((last / prev - 1) * 100) if prev else None,
                    "lastBar": int(pd.Timestamp(latest.index[-1]).timestamp() * 1000)}
            if used in ext:
                info["ext"] = ext[used]
            print(f"  + {sid:8} {used:10} {info['last']} ({info['chg']}%) od {pd.Timestamp(d.index[0]).date()}")
        else:
            print(f"  - {sid:8} ni podatkov (kandidati: {it.get('y') or it.get('ratio') or 'brez'})")
        meta["symbols"][sid] = info
    for g in groups:
        for it in g["items"]:
            if it.get("src") != "ljse":
                continue
            sid = it["id"]
            try:
                d = ljse_fetch(it)
                if not d["t"]:
                    raise RuntimeError("ni vrstic")
                json.dump(d, open(os.path.join(OUT, f"{fname(sid)}_1d.json"), "w"), separators=(",", ":"))
                c = d["c"]
                meta["symbols"][sid] = {"ok": True, "yahoo": "LJSE " + it.get("isin", ""), "source": "Ljubljanska borza",
                                        "last": c[-1], "prev": c[-2] if len(c) > 1 else c[-1],
                                        "chg": rnd((c[-1] / c[-2] - 1) * 100) if len(c) > 1 and c[-2] else None,
                                        "lastBar": d["t"][-1]}
                print(f"  + {sid:8} LJSE       {c[-1]} ({meta['symbols'][sid]['chg']}%) {len(c)} dni")
            except Exception as e:  # noqa
                meta["symbols"][sid] = {"ok": False}
                print(f"  - {sid:8} LJSE napaka: {e}")
    json.dump(meta, open(os.path.join(OUT, "meta.json"), "w"), separators=(",", ":"))
    print("Brez podatkov:", [k for k, v in meta["symbols"].items() if not v["ok"]] or "nič")


if __name__ == "__main__":
    main()
