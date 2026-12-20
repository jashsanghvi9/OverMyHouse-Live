"""Pluggable live airport security (TSA) checkpoint wait times.

Pure Python stdlib (zero third-party dependencies). Supports official public airport wait-time
endpoints for major US hubs (DFW, JFK, LGA, EWR, DCA, DTW, PDX, SLC) with TTL caching, stale
fallback, and graceful fallback to official airport security pages for all other airports.
"""
import json
import math
import re
import threading
import time

import http_pool

DEFAULT_UA = "OverMyHouse-Live/2.1 (+https://github.com/jashsanghvi9/OverMyHouse-Live)"

WAIT_TTL_SEC = 180.0        # 3 min fresh cache
WAIT_MAX_STALE_SEC = 900.0  # serve stale up to 15 min on transient upstream outage
WAIT_BACKOFF_SEC = 60.0

# Public webpage-backed checkpoint config for DFW (same public headers used by dfwairport.com/security/)
_DFW_URL = "https://api.dfwairport.mobi/wait-times/checkpoint/DFW"
_DFW_PUBLIC_KEY = "87856E0636AA4BF282150FCBE1AD63DE"
_DFW_API_VERSION = "170"

_PANYNJ_URL = "https://avi-prod-mpp-webapp-api.azurewebsites.net/api/v1/SecurityWaitTimesPoints/{code}"
_PANYNJ_REFERERS = {
    "JFK": "https://www.jfkairport.com/",
    "LGA": "https://www.laguardiaairport.com/",
    "EWR": "https://www.newarkairport.com/",
}

# Official airport security info URLs (used both as source links and graceful fallback)
OFFICIAL_URLS = {
    "ATL": "https://www.atl.com/times/",
    "AUS": "https://www.abi.austintexas.gov/department/security-wait-times",
    "BOS": "https://www.massport.com/logan-airport",
    "BWI": "https://bwiairport.com/",
    "CLT": "https://www.cltairport.com/airport-info/security/",
    "DCA": "https://www.flyreagan.com/travel-information/security-information",
    "DEN": "https://www.flydenver.com/security/",
    "DFW": "https://www.dfwairport.com/security/",
    "DTW": "https://www.metroairport.com/travelers/security",
    "EWR": "https://www.newarkairport.com/",
    "IAD": "https://www.flydulles.com/travel-information/security-information",
    "IAH": "https://www.fly2houston.com/iah/security",
    "HOU": "https://www.fly2houston.com/hou/security",
    "JFK": "https://www.jfkairport.com/",
    "LAS": "https://www.harryreidairport.com/TravelerInfo/Security",
    "LAX": "https://www.flylax.com/wait-times",
    "LGA": "https://www.laguardiaairport.com/",
    "MCO": "https://orlandoairports.net/getting-around-mco/security/",
    "MIA": "https://www.miami-airport.com/tsa-waittimes.asp",
    "MSP": "https://www.mspairport.com/airport/security-screening/security-wait-times",
    "ORD": "https://www.flychicago.com/ohare/myflight/security/pages/default.aspx",
    "PDX": "https://www.flypdx.com/",
    "PHL": "https://www.phl.org/flights/security-information/checkpoint-hours",
    "PHX": "https://www.skyharbor.com/flying-from-phx/security/",
    "SEA": "https://www.portseattle.org/sea-tac/security",
    "SFO": "https://www.flysfo.com/passengers/travel-tips/security",
    "SLC": "https://slcairport.com/airport-info/security/",
}

SUPPORTED_AIRPORTS = ("DFW", "JFK", "LGA", "EWR", "DCA", "DTW", "PDX", "SLC")

_lock = threading.Lock()
_wait_cache = {}  # code -> {t, fail_t, data, error}


def reset_cache():
    """Clear in-memory security wait cache (for tests)."""
    with _lock:
        _wait_cache.clear()


def normalize_airport_code(raw):
    """Normalize a 3-letter IATA (or US K-prefixed 4-letter ICAO) airport code."""
    s = re.sub(r"[^A-Za-z]", "", str(raw or "")).upper()
    if len(s) == 4 and s.startswith("K"):
        s = s[1:]
    return s if len(s) == 3 else ""


def _default_get_json(url, headers=None, timeout=6.0):
    h = {"User-Agent": DEFAULT_UA, "Accept": "application/json, text/plain, */*"}
    if headers:
        h.update(headers)
    _status, raw = http_pool.POOL.request_bytes(url, headers=h, timeout=timeout)
    return json.loads(raw.decode("utf-8"))


def _lane_kind(raw_lane):
    s = str(raw_lane or "").strip().lower()
    if "pre" in s:
        return "precheck"
    if "priority" in s or "clear" in s:
        return "priority"
    return "general"


def _lane_label(kind):
    return {"precheck": "TSA PreCheck", "priority": "Priority", "general": "General"}.get(kind, "General")


def _parse_int_min(val):
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return max(0, int(round(val))) if math.isfinite(val) else None
    m = re.search(r"(\d+)", str(val))
    return int(m.group(1)) if m else None


def _summarize_checkpoints(checkpoints):
    """Group checkpoints by terminal and compute overall summary ranges & level."""
    by_term = {}
    gen_waits = []
    pre_waits = []
    open_n = 0

    for cp in checkpoints:
        term = cp.get("terminal") or "Main"
        by_term.setdefault(term, []).append(cp)
        is_open = bool(cp.get("open", True))
        if is_open:
            open_n += 1
        wm = cp.get("wait_min")
        if is_open and wm is not None:
            if cp.get("lane_kind") == "precheck":
                pre_waits.append(wm)
            elif cp.get("lane_kind") == "general":
                gen_waits.append(wm)

    terminals = []
    for term in sorted(by_term.keys()):
        cps = sorted(by_term[term], key=lambda c: (c.get("name") or "", c.get("lane_kind") or ""))
        t_gen = [c["wait_min"] for c in cps if c.get("open", True) and c.get("lane_kind") == "general" and c.get("wait_min") is not None]
        t_pre = [c["wait_min"] for c in cps if c.get("open", True) and c.get("lane_kind") == "precheck" and c.get("wait_min") is not None]
        terminals.append({
            "terminal": term,
            "general_min": min(t_gen) if t_gen else None,
            "general_max": max(t_gen) if t_gen else None,
            "precheck_min": min(t_pre) if t_pre else None,
            "precheck_max": max(t_pre) if t_pre else None,
            "open_count": sum(1 for c in cps if c.get("open", True)),
            "total_count": len(cps),
            "checkpoints": cps,
        })

    def fmt_range(vals):
        if not vals:
            return ""
        lo, hi = min(vals), max(vals)
        if hi == 0:
            return "<5 min"
        return f"{lo} min" if lo == hi else f"{lo}–{hi} min"

    gen_txt = fmt_range(gen_waits)
    pre_txt = fmt_range(pre_waits)
    bits = []
    if gen_txt:
        bits.append(f"{gen_txt} general")
    if pre_txt:
        bits.append(f"{pre_txt} PreCheck")
    display = " · ".join(bits) if bits else ("No open checkpoints" if open_n == 0 and checkpoints else "Live wait times available")

    peak = max(gen_waits) if gen_waits else (max(pre_waits) if pre_waits else None)
    if peak is None:
        level = "unknown"
    elif peak >= 30:
        level = "high"
    elif peak >= 15:
        level = "moderate"
    else:
        level = "low"

    return {
        "general_min": min(gen_waits) if gen_waits else None,
        "general_max": max(gen_waits) if gen_waits else None,
        "precheck_min": min(pre_waits) if pre_waits else None,
        "precheck_max": max(pre_waits) if pre_waits else None,
        "open_checkpoints": open_n,
        "total_checkpoints": len(checkpoints),
        "level": level,
        "display": display,
    }, terminals


# ---- Per-airport parsers ----------------------------------------------------

def parse_dfw(raw):
    """Parse DFW checkpoint wait-times JSON payload."""
    if not isinstance(raw, dict):
        return None
    wts = (raw.get("data") or {}).get("wait_times")
    if not isinstance(wts, list):
        return None
    cps = []
    for item in wts:
        if not isinstance(item, dict):
            continue
        if item.get("isDisplayable") is False:
            continue
        name = str(item.get("name") or item.get("id") or "").strip()
        if not name:
            continue
        letter = name[0].upper() if name[0].isalpha() else ""
        terminal = f"Terminal {letter}" if letter else "Main"
        kind = _lane_kind(item.get("lane"))
        is_open = bool(item.get("isOpen"))
        ws = item.get("waitSeconds")
        wait_min = None
        if is_open and isinstance(ws, (int, float)) and math.isfinite(ws) and ws >= 0:
            wait_min = max(1, int(math.ceil(ws / 60.0))) if ws > 0 else 0
        hours = ""
        if item.get("openTime") and item.get("closeTime"):
            hours = f"{item['openTime']}–{item['closeTime']}"
        cps.append({
            "terminal": terminal,
            "name": name,
            "lane": _lane_label(kind),
            "lane_kind": kind,
            "open": is_open,
            "wait_min": wait_min,
            "status": f"{wait_min} min" if (is_open and wait_min is not None) else ("Open" if is_open else "Closed"),
            "hours": hours,
        })
    return cps


def parse_panynj(raw):
    """Parse Port Authority NY/NJ (JFK, LGA, EWR) wait-times JSON array."""
    if not isinstance(raw, list):
        return None
    cps = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        if str(item.get("area") or "TSA").upper() != "TSA":
            continue
        term_raw = str(item.get("terminal") or item.get("title") or "Main").strip()
        terminal = term_raw if term_raw.lower().startswith("terminal") else f"Terminal {term_raw}"
        cp_name = str(item.get("checkPoint") or item.get("gate") or "Main Checkpoint").strip()
        cp_name = cp_name.replace("ChekPoint", "Checkpoint")
        kind = _lane_kind(item.get("queueType"))
        is_open = bool(item.get("queueOpen"))
        avail = bool(item.get("isWaitTimeAvailable"))
        wm = _parse_int_min(item.get("timeInMinutes")) if (is_open and avail) else None
        status = str(item.get("status") or "").strip()
        if is_open and wm is not None:
            status = f"{wm} min"
        elif not is_open:
            status = status or "Closed"
        else:
            status = status or "Open"
        cps.append({
            "terminal": terminal,
            "name": cp_name,
            "lane": _lane_label(kind),
            "lane_kind": kind,
            "open": is_open,
            "wait_min": wm,
            "status": status,
            "hours": "",
        })
    return cps


def parse_dca(raw):
    """Parse DCA (Reagan National) JSON wait-times payload."""
    if not isinstance(raw, dict):
        return None
    res = (raw.get("response") or {}).get("res")
    if not isinstance(res, dict):
        return None
    cps = []
    for k, item in res.items():
        if not isinstance(item, dict):
            continue
        loc = str(item.get("location") or f"Terminal {k}").strip()
        gates = str(item.get("gates") or "").strip().strip("()")
        wt_raw = str(item.get("waittime") or "").strip()
        closed = bool(item.get("isDisabled")) or "open" in wt_raw.lower() or "closed" in wt_raw.lower()
        wm = None if closed else _parse_int_min(wt_raw)
        cps.append({
            "terminal": loc,
            "name": gates or str(k),
            "lane": "General",
            "lane_kind": "general",
            "open": not closed,
            "wait_min": wm,
            "status": f"{wm} min" if (not closed and wm is not None) else (wt_raw or "Closed"),
            "hours": "",
        })
    return cps


def parse_dtw(raw):
    """Parse DTW (Detroit Metro) SkyFii JSON array."""
    if not isinstance(raw, list):
        return None
    cps = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        name = str(item.get("Name") or "").strip()
        if not name:
            continue
        wm = _parse_int_min(item.get("WaitTime"))
        cps.append({
            "terminal": f"{name} Terminal",
            "name": "Main Checkpoint",
            "lane": "General",
            "lane_kind": "general",
            "open": True,
            "wait_min": wm,
            "status": f"{wm} min" if wm is not None else "Open",
            "hours": "",
        })
    return cps


def parse_pdx(raw):
    """Parse PDX (Portland) TSAWaitTimesRefresh JSON payload."""
    if not isinstance(raw, dict):
        return None
    wts = raw.get("WaitTimes")
    if not isinstance(wts, list):
        return None
    cps = []
    for item in wts:
        if not isinstance(item, dict):
            continue
        cname = str(item.get("CounterName") or "").strip()
        if not cname:
            continue
        side = "North Concourse" if "north" in cname.lower() else ("South Concourse" if "south" in cname.lower() else "Main")
        kind = _lane_kind(cname)
        wm = _parse_int_min(item.get("DisplayText"))
        if wm is None:
            est = item.get("EstimatedDwell") or item.get("PredictedDwell")
            if isinstance(est, (int, float)) and est >= 0:
                wm = int(round(est / 60.0))
        cps.append({
            "terminal": side,
            "name": side,
            "lane": _lane_label(kind),
            "lane_kind": kind,
            "open": True,
            "wait_min": wm,
            "status": f"{wm} min" if wm is not None else "Open",
            "hours": "",
        })
    return cps


def parse_slc(raw):
    """Parse SLC (Salt Lake City) ajaxtsa JSON payload."""
    if not isinstance(raw, dict):
        return None
    wm = _parse_int_min(raw.get("rightnow"))
    desc = str(raw.get("rightnow_description") or "").strip()
    if wm is None and not desc:
        return None
    return [{
        "terminal": "Main Terminal",
        "name": "Central Security",
        "lane": "General",
        "lane_kind": "general",
        "open": True,
        "wait_min": wm,
        "status": f"{wm} min" if wm is not None else desc,
        "hours": "",
    }]


def _fetch_for_airport(code, get_json, ua):
    if code == "DFW":
        headers = {
            "User-Agent": ua,
            "Referer": "https://www.dfwairport.com/",
            "api-key": _DFW_PUBLIC_KEY,
            "api-version": _DFW_API_VERSION,
        }
        return "DFW Airport live checkpoints", parse_dfw(get_json(_DFW_URL, headers))
    if code in _PANYNJ_REFERERS:
        headers = {"User-Agent": ua, "Referer": _PANYNJ_REFERERS[code]}
        return f"Port Authority ({code}) live checkpoints", parse_panynj(get_json(_PANYNJ_URL.format(code=code), headers))
    if code == "DCA":
        return "Reagan National (DCA) live wait times", parse_dca(get_json("https://www.flyreagan.com/security-wait-times", {"User-Agent": ua}))
    if code == "DTW":
        return "Detroit Metro (DTW) live wait times", parse_dtw(get_json("https://proxy.metroairport.com/SkyFiiTSAProxy.ashx", {"User-Agent": ua}))
    if code == "PDX":
        return "Portland (PDX) live wait times", parse_pdx(get_json("https://www.pdx.com/TSAWaitTimesRefresh", {"User-Agent": ua}))
    if code == "SLC":
        return "Salt Lake City (SLC) live wait times", parse_slc(get_json("https://slcairport.com/ajaxtsa/waittimes", {"User-Agent": ua}))
    return "", None


def get_airport_wait(airport_code, *, now=None, get=None, ua=DEFAULT_UA):
    """Fetch and cache live security checkpoint wait times for a supported airport code.

    Unsupported airports return ok=True, supported=False with an official_url link when known.
    """
    now = time.time() if now is None else now
    code = normalize_airport_code(airport_code)
    if not code:
        return {"ok": True, "supported": False, "airport": "", "official_url": "", "summary": None, "terminals": []}

    official_url = OFFICIAL_URLS.get(code, "")
    if code not in SUPPORTED_AIRPORTS:
        return {
            "ok": True,
            "supported": False,
            "airport": code,
            "source": "",
            "official_url": official_url,
            "summary": None,
            "terminals": [],
            "updated_at": round(now),
            "stale": False,
        }

    with _lock:
        ent = _wait_cache.get(code)
        if ent:
            if ent.get("data") and now - ent["t"] < WAIT_TTL_SEC:
                return dict(ent["data"], stale=False)
            if ent.get("fail_t") and now - ent["fail_t"] < WAIT_BACKOFF_SEC:
                if ent.get("data") and now - ent["t"] < WAIT_MAX_STALE_SEC:
                    return dict(ent["data"], stale=True)
                return {
                    "ok": False, "supported": True, "airport": code,
                    "official_url": official_url, "summary": None, "terminals": [],
                    "error": ent.get("error") or "unavailable",
                }

    getter = get or (lambda u, h: _default_get_json(u, headers=h, timeout=6.0))
    source_name = ""
    cps = None
    err = None
    try:
        source_name, cps = _fetch_for_airport(code, getter, ua)
        if cps is None:
            err = "invalid wait-times payload"
    except Exception as e:
        err = type(e).__name__

    with _lock:
        if cps is not None:
            summary, terminals = _summarize_checkpoints(cps)
            payload = {
                "ok": True,
                "supported": True,
                "airport": code,
                "source": source_name,
                "official_url": official_url,
                "summary": summary,
                "terminals": terminals,
                "updated_at": round(now),
                "stale": False,
            }
            _wait_cache[code] = {"t": now, "fail_t": 0.0, "data": payload, "error": None}
            return dict(payload)
        prev = _wait_cache.get(code) or {"t": 0.0, "data": None}
        prev["fail_t"] = now
        prev["error"] = err or "unavailable"
        _wait_cache[code] = prev
        if prev.get("data") and now - prev["t"] < WAIT_MAX_STALE_SEC:
            return dict(prev["data"], stale=True)
        return {
            "ok": False, "supported": True, "airport": code,
            "official_url": official_url, "summary": None, "terminals": [],
            "error": prev["error"],
        }
