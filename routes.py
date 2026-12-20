"""Callsign route lookup helpers: parse free route APIs, format labels, judge plausibility."""
import math, re

TTL_HIT = 6 * 3600
TTL_MISS = 2 * 3600
CROSS_OK_MI = 250
NEAR_APT_MI = 80

# ICAO prefixes we can drop to get a 3-letter code when IATA is missing (U.S., Canada, etc.)
_ICAO_PREFIX = re.compile(r"^[KC]([A-Z]{3})$")


def code_of(apt: dict) -> str:
    """Prefer IATA, then a 4-letter ICAO shortened when it's a K/C+3 pattern, else ICAO/ident."""
    iata = (apt.get("iata") or apt.get("iata_code") or "").strip().upper()
    icao = (apt.get("icao") or apt.get("icao_code") or apt.get("ident") or "").strip().upper()
    if iata and iata != "0":
        return iata
    m = _ICAO_PREFIX.match(icao)
    return m.group(1) if m else icao


def _apt(name="", city="", iata="", icao="", lat=None, lon=None):
    return {"name": name or "", "city": city or "", "iata": (iata or "").upper(),
            "icao": (icao or "").upper(), "lat": lat, "lon": lon, "code": code_of({"iata": iata, "icao": icao})}


def haversine_mi(la1, lo1, la2, lo2):
    p1, p2 = math.radians(la1), math.radians(la2)
    dphi, dl = p2 - p1, math.radians(lo2 - lo1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 3958.8 * 2 * math.asin(min(1, math.sqrt(a)))


def _cross_track_mi(lat, lon, a, b):
    """Signed-less distance from a point to the great-circle a→b, in miles."""
    if None in (lat, lon, a.get("lat"), a.get("lon"), b.get("lat"), b.get("lon")):
        return None
    r = 3958.8
    d13 = haversine_mi(a["lat"], a["lon"], lat, lon) / r
    # heading a→point and a→b
    def brg(la1, lo1, la2, lo2):
        p1, p2, dl = math.radians(la1), math.radians(la2), math.radians(lo2 - lo1)
        y = math.sin(dl) * math.cos(p2)
        x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
        return math.atan2(y, x)
    xt = math.asin(max(-1.0, min(1.0, math.sin(d13) * math.sin(brg(a["lat"], a["lon"], lat, lon) - brg(a["lat"], a["lon"], b["lat"], b["lon"])))))
    return abs(xt) * r


def plausible(route, lat, lon):
    """True if the plane sits near a listed airport or close to a route segment."""
    apts = route.get("airports") or []
    if lat is None or lon is None or len(apts) < 2:
        return None
    for a in apts:
        if a.get("lat") is not None and haversine_mi(lat, lon, a["lat"], a["lon"]) <= NEAR_APT_MI:
            return True
    best = None
    for a, b in zip(apts, apts[1:]):
        xt = _cross_track_mi(lat, lon, a, b)
        if xt is not None:
            best = xt if best is None else min(best, xt)
    if best is None:
        return None
    return best <= CROSS_OK_MI


def format_route(airports, plausible_flag=None, source=""):
    if not airports or len(airports) < 2:
        return None
    a, b = airports[0], airports[-1]
    if a['code'] and a['code'] == b['code'] and len(airports) == 2:
        return None  # same-airport 'routes' are not useful (e.g. DFW→DFW)
    via = airports[1:-1]
    short = "→".join(p["code"] for p in airports if p.get("code"))
    def place(p):
        city = p.get("city") or ""
        name = p.get("name") or ""
        fold = lambda x: x.lower().replace("-", " ")
        label = city or name
        if city and name and fold(city) not in fold(name) and fold(name) not in fold(city):
            label = f"{city} ({name})"
        return f"{label} ({p['code']})" if label else p["code"]
    long = f"{place(a)} to {place(b)}"
    if via:
        long += " via " + ", ".join(place(v) for v in via)
    return {
        "from": a["code"], "to": b["code"],
        "from_city": a.get("city") or "", "to_city": b.get("city") or "",
        "from_name": a.get("name") or "", "to_name": b.get("name") or "",
        "via": [v["code"] for v in via],
        "airports": airports,
        "short": short, "long": long,
        "uncertain": plausible_flag is False,
        "source": source,
    }


def parse_routeset_item(item, lat=None, lon=None):
    """Parse one object from POST /api/0/routeset (or a VRS standing-data file)."""
    if not isinstance(item, dict):
        return None
    codes = (item.get("airport_codes") or "").strip()
    if not codes or codes.lower() == "unknown":
        return None
    raw = item.get("_airports") or []
    apts = []
    for a in raw:
        if not isinstance(a, dict):
            continue
        apts.append(_apt(
            name=a.get("name") or "", city=a.get("location") or a.get("municipality") or "",
            iata=a.get("iata") or a.get("iata_code") or "", icao=a.get("icao") or a.get("icao_code") or "",
            lat=_f(a.get("lat") or a.get("latitude")), lon=_f(a.get("lon") or a.get("longitude")),
        ))
    if len(apts) < 2:
        return None
    flag = item.get("plausible")
    if flag is None and lat is not None:
        flag = plausible({"airports": apts}, lat, lon)
    return format_route(apts, flag, source=item.get("_source") or "adsb.lol")


def parse_adsbdb(payload, lat=None, lon=None):
    fr = (payload or {}).get("response", {}).get("flightroute") if isinstance(payload, dict) else None
    if not fr:
        return None
    def one(key):
        a = fr.get(key) or {}
        if not a:
            return None
        return _apt(name=a.get("name") or "", city=a.get("municipality") or "",
                    iata=a.get("iata_code") or "", icao=a.get("icao_code") or "",
                    lat=_f(a.get("latitude")), lon=_f(a.get("longitude")))
    orig, dest = one("origin"), one("destination")
    if not orig or not dest:
        return None
    apts = [orig]
    mid = one("stopover") or one("waypoint")
    if mid:
        apts.append(mid)
    apts.append(dest)
    flag = plausible({"airports": apts}, lat, lon) if lat is not None else None
    return format_route(apts, flag, source="adsbdb")


def _f(v):
    try:
        return float(v) if v is not None and v != "" else None
    except (TypeError, ValueError):
        return None


_AIRLINE_CS = re.compile(r"^[A-Z]{3}\d{1,4}[A-Z]{0,2}$")
_NNUM = re.compile(r"^N\d[A-Z0-9]{0,4}$")


def lookup_keys(callsign: str, reg: str = "") -> list:
    """Callsigns worth asking a route API about, most likely first."""
    out, seen = [], set()
    for raw in (callsign, reg):
        cs = re.sub(r"[\s_-]+", "", (raw or "")).upper()
        if not cs or cs in seen:
            continue
        seen.add(cs)
        if _AIRLINE_CS.match(cs) or (len(cs) >= 3 and not _NNUM.match(cs)):
            out.append(cs)
    return out


def is_ga(callsign: str, reg: str = "") -> bool:
    cs = re.sub(r"[\s_-]+", "", (callsign or "")).upper()
    rg = re.sub(r"[\s_-]+", "", (reg or "")).upper()
    if _AIRLINE_CS.match(cs):
        return False
    return bool(_NNUM.match(cs) or _NNUM.match(rg) or not cs)


def nearby_hint(lat, lon, alt, vrate, airports, max_nm=3, max_agl=3000):
    """If a low plane is close to a local field, guess departing vs landing from vertical rate."""
    if lat is None or lon is None or alt is None:
        return None
    best = None
    for apt in airports:
        nm = haversine_mi(lat, lon, apt["lat"], apt["lon"]) * 0.868976
        agl = alt - (apt.get("elev_ft") or 0)
        if nm <= max_nm and agl < max_agl:
            if best is None or nm < best[0]:
                best = (nm, agl, apt)
    if not best:
        return None
    nm, agl, apt = best
    if agl < -200:
        return None
    action = None
    if vrate is not None and vrate >= 200:
        action = "departing"
    elif vrate is not None and vrate <= -200:
        action = "landing at"
    elif agl < 200 and (vrate is None or abs(vrate) < 200):
        action = "on the ground at"
    if not action:
        return None
    return {
        "hint": f"likely {action} {apt['code']}",
        "note": f"guess, based on being low and within {nm:.1f} NM of {apt['name']}",
        "code": apt["code"], "nm": round(nm, 1), "agl": int(agl),
    }


# ── Multi-leg / round-trip routes: which leg is the aircraft flying now? ──────────
# Mirrors SkyMath.activeLeg in static/skymath.js so backend and frontend agree.

NEAR_END_MI = 3
VS_FPM = 250


def _num(v):
    if v is None or v == "" or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _ll_ok(p):
    if not isinstance(p, dict):
        return False
    la, lo = _num(p.get("lat")), _num(p.get("lon"))
    return la is not None and lo is not None and abs(la) <= 90 and abs(lo) <= 180


def _code(p):
    return str((p or {}).get("code") or "").strip().upper()


def bearing_deg(la1, lo1, la2, lo2):
    p1, p2, dl = math.radians(la1), math.radians(la2), math.radians(lo2 - lo1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def ang_diff(a, b):
    d = abs(a - b) % 360
    return 360 - d if d > 180 else d


def valid_route_pts(rpts):
    if not isinstance(rpts, (list, tuple)):
        return []
    out = [dict(p, lat=float(p["lat"]), lon=float(p["lon"])) for p in rpts if _ll_ok(p)]
    return out if len(out) >= 2 else []


def is_round_trip(pts):
    """True for A→B→A (exactly three stops, first and last the same airport)."""
    return isinstance(pts, (list, tuple)) and len(pts) == 3 and bool(_code(pts[0])) and _code(pts[0]) == _code(pts[2])


def _seg_metrics(P, A, B):
    r = 3958.7613
    d_ab = haversine_mi(A["lat"], A["lon"], B["lat"], B["lon"])
    d13 = haversine_mi(A["lat"], A["lon"], P["lat"], P["lon"]) / r
    dth = math.radians(bearing_deg(A["lat"], A["lon"], P["lat"], P["lon"]) - bearing_deg(A["lat"], A["lon"], B["lat"], B["lon"]))
    xt = math.asin(max(-1.0, min(1.0, math.sin(d13) * math.sin(dth)))) * r
    at = math.atan2(math.sin(d13) * math.cos(dth), math.cos(d13)) * r
    return abs(xt), (at / d_ab if d_ab > 0.5 else 0), d_ab


def active_leg(rpts, lat, lon, track=None, vrate=None):
    """Index of the leg (pts[i] -> pts[i+1]) the aircraft is flying, or None.

    Round trip A→B→A: heading toward B = outbound (0), toward A = return (1); near A or with no
    heading, climb = outbound and descent = return. Linear multi-leg: best segment by cross-track
    distance (penalised outside the segment) with heading alignment as tie-breaker.
    """
    pts = valid_route_pts(rpts)
    la, lo = _num(lat), _num(lon)
    if not pts or la is None or lo is None or abs(la) > 90 or abs(lo) > 180:
        return None
    P = {"lat": la, "lon": lo}
    n = len(pts) - 1
    trk, vs = _num(track), _num(vrate)
    if trk is not None:
        trk %= 360
    if n == 1:
        return 0
    if is_round_trip(pts):
        A, B = pts[0], pts[1]
        d_a = haversine_mi(la, lo, A["lat"], A["lon"])
        d_b = haversine_mi(la, lo, B["lat"], B["lon"])
        if d_b <= NEAR_END_MI:
            # Near the turnaround B: descending into B is still outbound (A->B); climbing out of B is the return (B->A).
            if vs is not None and vs <= -VS_FPM:
                return 0
            if vs is not None and vs >= VS_FPM:
                return 1
        elif trk is None or d_a <= NEAR_END_MI:
            # Near A (or no heading): climbing out of A is outbound; descending into A is the return.
            if vs is not None and vs >= VS_FPM:
                return 0
            if vs is not None and vs <= -VS_FPM:
                return 1
        if trk is not None and d_a > NEAR_END_MI and d_b > NEAR_END_MI:
            to_b = ang_diff(trk, bearing_deg(la, lo, B["lat"], B["lon"]))
            to_a = ang_diff(trk, bearing_deg(la, lo, A["lat"], A["lon"]))
            if to_b + 10 < to_a:
                return 0
            if to_a + 10 < to_b:
                return 1
        if trk is not None:
            h0 = ang_diff(trk, bearing_deg(A["lat"], A["lon"], B["lat"], B["lon"]))
            h1 = ang_diff(trk, bearing_deg(B["lat"], B["lon"], A["lat"], A["lon"]))
            if h0 != h1:
                return 0 if h0 < h1 else 1
        return 0
    best, best_score = 0, float("inf")
    for i in range(n):
        xt, frac, length = _seg_metrics(P, pts[i], pts[i + 1])
        score = xt
        if frac < 0:
            score += -frac * length
        if frac > 1:
            score += (frac - 1) * length
        if trk is not None:
            score += ang_diff(trk, bearing_deg(pts[i]["lat"], pts[i]["lon"], pts[i + 1]["lat"], pts[i + 1]["lon"])) * 0.5
        if score < best_score - 1e-9:
            best, best_score = i, score
    return best
