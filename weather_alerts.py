"""Hyperlocal weather, stargazing conditions, NWS weather alerts, and FAA NAS airport alerts.

Pure Python stdlib (zero third-party dependencies). All upstream fetches are free, keyless,
bounded-timeout, TTL-cached, and fail-soft (serve stale data or clean unavailable responses;
never raise unhandled exceptions into request handlers).
"""
import json
import math
import re
import threading
import time
import urllib.parse
import xml.etree.ElementTree as ET

import http_pool

DEFAULT_UA = "OverMyHouse-Live/2.1 (+https://github.com/jashsanghvi9/OverMyHouse-Live)"

WEATHER_TTL_SEC = 600.0        # 10 min fresh Open-Meteo cache
WEATHER_MAX_STALE_SEC = 3600.0 # serve stale up to 60 min on upstream outage
WEATHER_BACKOFF_SEC = 60.0

NWS_TTL_SEC = 180.0            # 3 min fresh NWS active alerts cache
NWS_MAX_STALE_SEC = 1200.0     # serve stale up to 20 min on transient error
NWS_BACKOFF_SEC = 60.0

FAA_TTL_SEC = 180.0            # 3 min fresh FAA NAS status cache
FAA_MAX_STALE_SEC = 1200.0
FAA_BACKOFF_SEC = 60.0

OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
NWS_ALERTS_URL = "https://api.weather.gov/alerts/active"
FAA_NAS_URL = "https://nasstatus.faa.gov/api/airport-status-information"

# WMO weather interpretation codes (Open-Meteo standard)
WMO_CODES = {
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Freezing fog",
    51: "Light drizzle",
    53: "Drizzle",
    55: "Dense drizzle",
    56: "Freezing drizzle",
    57: "Dense freezing drizzle",
    61: "Light rain",
    63: "Rain",
    65: "Heavy rain",
    66: "Freezing rain",
    67: "Heavy freezing rain",
    71: "Light snow",
    73: "Snow",
    75: "Heavy snow",
    77: "Snow grains",
    80: "Light rain showers",
    81: "Rain showers",
    82: "Heavy rain showers",
    85: "Light snow showers",
    86: "Heavy snow showers",
    95: "Thunderstorm",
    96: "Thunderstorm with hail",
    99: "Severe thunderstorm with hail",
}

SEVERITY_RANK = {
    "Extreme": 0,
    "Severe": 1,
    "Moderate": 2,
    "Minor": 3,
    "Unknown": 4,
}

# Generous US coverage boxes (CONUS, Alaska, Hawaii, Puerto Rico / USVI) for NWS alerts
_US_BOXES = (
    (24.0, 50.0, -126.0, -66.0),
    (51.0, 72.0, -172.0, -129.0),
    (18.0, 23.0, -161.0, -154.0),
    (17.5, 19.0, -68.0, -64.3),
)

_lock = threading.Lock()
_weather_cache = {}  # (lat_r, lon_r) -> {t, fail_t, data, error}
_nws_cache = {}      # (lat_r, lon_r) -> {t, fail_t, data, error}
_faa_cache = {"t": 0.0, "fail_t": 0.0, "data": None, "error": None}
_taf_cache = {}      # icao -> {t, fail_t, data, error}
_pirep_cache = {}    # (lat_r, lon_r, rad_r) -> {t, fail_t, data, error}

AVWX_TAF_URL = "https://aviationweather.gov/api/data/taf"
AVWX_PIREP_URL = "https://aviationweather.gov/api/data/pirep"
AVWX_TTL_SEC = 600.0
AVWX_MAX_STALE_SEC = 3600.0
AVWX_BACKOFF_SEC = 60.0


def reset_caches():
    """Clear in-memory caches (for tests)."""
    with _lock:
        _weather_cache.clear()
        _nws_cache.clear()
        _faa_cache.update({"t": 0.0, "fail_t": 0.0, "data": None, "error": None})
        _taf_cache.clear()
        _pirep_cache.clear()


def in_us_coverage(lat, lon):
    """Return True if (lat, lon) falls within generous US/territory NWS coverage."""
    try:
        la, lo = float(lat), float(lon)
    except (TypeError, ValueError):
        return False
    if not (math.isfinite(la) and math.isfinite(lo)):
        return False
    return any(s <= la <= n and w <= lo <= e for s, n, w, e in _US_BOXES)


def _num(v):
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def _f_to_c(f):
    return None if f is None else round((f - 32.0) * 5.0 / 9.0, 1)


def _c_to_f(c):
    return None if c is None else round(c * 9.0 / 5.0 + 32.0, 1)


def _mph_to_kmh(mph):
    return None if mph is None else round(mph * 1.609344, 1)


def _trim(text, limit):
    s = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(s) <= limit:
        return s
    return s[: max(0, limit - 1)].rstrip() + "…"


def _default_get_bytes(url, headers=None, timeout=6.0):
    h = {"User-Agent": DEFAULT_UA}
    if headers:
        h.update(headers)
    _status, raw = http_pool.POOL.request_bytes(url, headers=h, timeout=timeout)
    return raw


def _default_get_json(url, headers=None, timeout=6.0):
    raw = _default_get_bytes(url, headers=headers, timeout=timeout)
    if not raw or not raw.strip():
        return []
    return json.loads(raw.decode("utf-8"))


def _prune_cache(cache_dict, max_entries=64):
    if len(cache_dict) <= max_entries:
        return
    oldest = sorted(cache_dict.items(), key=lambda kv: float(kv[1].get("t", 0.0)))
    for k, _ in oldest[: len(cache_dict) - max_entries]:
        cache_dict.pop(k, None)


# ---- Open-Meteo hyperlocal weather & stargazing conditions ------------------

def parse_open_meteo(raw):
    """Normalize an Open-Meteo forecast JSON payload into Imperial + Metric fields."""
    if not isinstance(raw, dict):
        return None
    cur = raw.get("current")
    if not isinstance(cur, dict):
        return None

    # We request Fahrenheit + mph + mm from Open-Meteo and compute Metric/Imperial twins cleanly.
    units_meta = raw.get("current_units") or {}
    is_celsius = "C" in str(units_meta.get("temperature_2m") or "")
    t_raw = _num(cur.get("temperature_2m"))
    fl_raw = _num(cur.get("apparent_temperature"))
    dp_raw = _num(cur.get("dew_point_2m"))
    if is_celsius:
        temp_c = round(t_raw, 1) if t_raw is not None else None
        temp_f = _c_to_f(temp_c)
        feels_c = round(fl_raw, 1) if fl_raw is not None else None
        feels_f = _c_to_f(feels_c)
        dew_c = round(dp_raw, 1) if dp_raw is not None else None
        dew_f = _c_to_f(dew_c)
    else:
        temp_f = round(t_raw, 1) if t_raw is not None else None
        temp_c = _f_to_c(temp_f)
        feels_f = round(fl_raw, 1) if fl_raw is not None else None
        feels_c = _f_to_c(feels_f)
        dew_f = round(dp_raw, 1) if dp_raw is not None else None
        dew_c = _f_to_c(dew_f)

    wind_unit = str(units_meta.get("wind_speed_10m") or "").lower()
    w_raw = _num(cur.get("wind_speed_10m"))
    g_raw = _num(cur.get("wind_gusts_10m"))
    if "km" in wind_unit:
        wind_kmh = round(w_raw, 1) if w_raw is not None else None
        wind_mph = round(wind_kmh / 1.609344, 1) if wind_kmh is not None else None
        gusts_kmh = round(g_raw, 1) if g_raw is not None else None
        gusts_mph = round(gusts_kmh / 1.609344, 1) if gusts_kmh is not None else None
    else:
        wind_mph = round(w_raw, 1) if w_raw is not None else None
        wind_kmh = _mph_to_kmh(wind_mph)
        gusts_mph = round(g_raw, 1) if g_raw is not None else None
        gusts_kmh = _mph_to_kmh(gusts_mph)

    vis_m = _num(cur.get("visibility"))
    vis_mi = round(min(25.0, max(0.0, vis_m / 1609.344)), 1) if vis_m is not None else None
    vis_km = round(min(40.0, max(0.0, vis_m / 1000.0)), 1) if vis_m is not None else None

    precip_mm = _num(cur.get("precipitation"))
    precip_mm = round(max(0.0, precip_mm), 2) if precip_mm is not None else 0.0
    precip_in = round(precip_mm / 25.4, 2)

    hum = _num(cur.get("relative_humidity_2m"))
    cc = _num(cur.get("cloud_cover"))
    cc_lo = _num(cur.get("cloud_cover_low"))
    cc_mid = _num(cur.get("cloud_cover_mid"))
    cc_hi = _num(cur.get("cloud_cover_high"))
    wcode = cur.get("weather_code")
    try:
        wcode = int(wcode) if wcode is not None else None
    except (TypeError, ValueError):
        wcode = None

    hourly_out = []
    hr = raw.get("hourly")
    if isinstance(hr, dict):
        times = hr.get("time") or []
        h_cc = hr.get("cloud_cover") or []
        h_pp = hr.get("precipitation_probability") or []
        h_t = hr.get("temperature_2m") or []
        h_vis = hr.get("visibility") or []
        h_w = hr.get("wind_speed_10m") or []
        h_units = raw.get("hourly_units") or {}
        h_is_c = "C" in str(h_units.get("temperature_2m") or "")
        for i, ts in enumerate(times[:12]):
            ht = _num(h_t[i]) if i < len(h_t) else None
            hv = _num(h_vis[i]) if i < len(h_vis) else None
            hw = _num(h_w[i]) if i < len(h_w) else None
            hourly_out.append({
                "time": str(ts),
                "hours_ahead": i,
                "cloud_cover_pct": int(round(_num(h_cc[i]))) if i < len(h_cc) and _num(h_cc[i]) is not None else None,
                "precip_prob_pct": int(round(_num(h_pp[i]))) if i < len(h_pp) and _num(h_pp[i]) is not None else None,
                "temp_f": _c_to_f(ht) if (h_is_c and ht is not None) else (round(ht, 1) if ht is not None else None),
                "temp_c": round(ht, 1) if (h_is_c and ht is not None) else _f_to_c(ht),
                "visibility_mi": round(min(25.0, max(0.0, hv / 1609.344)), 1) if hv is not None else None,
                "wind_mph": round(hw, 1) if hw is not None else None,
            })

    return {
        "observed_at": str(cur.get("time") or ""),
        "temp_f": temp_f,
        "temp_c": temp_c,
        "feels_like_f": feels_f,
        "feels_like_c": feels_c,
        "dew_point_f": dew_f,
        "dew_point_c": dew_c,
        "humidity_pct": int(round(hum)) if hum is not None else None,
        "cloud_cover_pct": int(round(cc)) if cc is not None else None,
        "cloud_low_pct": int(round(cc_lo)) if cc_lo is not None else None,
        "cloud_mid_pct": int(round(cc_mid)) if cc_mid is not None else None,
        "cloud_high_pct": int(round(cc_hi)) if cc_hi is not None else None,
        "visibility_mi": vis_mi,
        "visibility_km": vis_km,
        "wind_mph": wind_mph,
        "wind_kmh": wind_kmh,
        "gusts_mph": gusts_mph,
        "gusts_kmh": gusts_kmh,
        "precip_mm": precip_mm,
        "precip_in": precip_in,
        "weather_code": wcode,
        "condition": WMO_CODES.get(wcode, "Clear" if (cc is not None and cc < 20) else "Cloudy"),
        "is_day": bool(cur.get("is_day")) if cur.get("is_day") is not None else None,
        "hourly": hourly_out,
    }


def assess_stargazing(weather):
    """Compute a stargazing viewing rating (0-100), clearest window, and practical gear checklist."""
    if not isinstance(weather, dict):
        return None

    cc = weather.get("cloud_cover_pct")
    cc_lo = weather.get("cloud_low_pct")
    cc_mid = weather.get("cloud_mid_pct")
    cc_hi = weather.get("cloud_high_pct")
    vis_mi = weather.get("visibility_mi")
    hum = weather.get("humidity_pct")
    temp_f = weather.get("temp_f")
    feels_f = weather.get("feels_like_f") if weather.get("feels_like_f") is not None else temp_f
    dew_f = weather.get("dew_point_f")
    wind_mph = weather.get("wind_mph") or 0.0
    gusts_mph = weather.get("gusts_mph") or wind_mph
    precip_mm = weather.get("precip_mm") or 0.0
    wcode = weather.get("weather_code")
    hourly = weather.get("hourly") or []

    near_precip_prob = max(
        (h.get("precip_prob_pct") or 0 for h in hourly[:4] if isinstance(h, dict)),
        default=0,
    )

    score = 100.0
    if cc is not None:
        # Thin high cirrus is slightly less obstructive than thick low/mid stratus.
        if cc_lo is not None and cc_mid is not None and cc_hi is not None:
            effective_cc = min(100.0, max(cc * 0.65, cc_lo * 1.0 + cc_mid * 0.8 + cc_hi * 0.45))
        else:
            effective_cc = float(cc)
        score -= effective_cc * 0.72

    if precip_mm > 0.05 or (wcode is not None and wcode >= 51):
        score -= 45.0
    elif near_precip_prob >= 50:
        score -= 22.0
    elif near_precip_prob >= 30:
        score -= 10.0

    if vis_mi is not None and vis_mi < 8.0:
        score -= min(28.0, (8.0 - vis_mi) * 4.5)

    dew_spread_f = (temp_f - dew_f) if (temp_f is not None and dew_f is not None) else None
    dew_risk = bool((dew_spread_f is not None and dew_spread_f <= 4.5) or (hum is not None and hum >= 85))
    if dew_risk:
        score -= 8.0
    elif hum is not None and hum >= 75:
        score -= 4.0

    breezy = bool(gusts_mph >= 18.0 or wind_mph >= 14.0)
    if gusts_mph >= 25.0 or wind_mph >= 20.0:
        score -= 12.0
    elif breezy:
        score -= 6.0

    score = int(round(max(0.0, min(100.0, score))))
    if score >= 78:
        rating, label = "excellent", "Excellent viewing"
    elif score >= 58:
        rating, label = "good", "Good viewing"
    elif score >= 35:
        rating, label = "fair", "Fair viewing"
    else:
        rating, label = "poor", "Poor viewing"

    # Scan next 12h for a clearer viewing window when skies aren't already clear
    best_window = None
    if (cc is not None and cc > 35) or precip_mm > 0.05:
        candidates = [
            h for h in hourly[1:]
            if isinstance(h, dict)
            and h.get("cloud_cover_pct") is not None
            and h["cloud_cover_pct"] <= 25
            and (h.get("precip_prob_pct") or 0) < 30
        ]
        if candidates:
            pick = min(candidates, key=lambda h: (h["cloud_cover_pct"], h.get("hours_ahead", 99)))
            best_window = {
                "time": pick["time"],
                "hours_ahead": pick.get("hours_ahead"),
                "cloud_cover_pct": pick["cloud_cover_pct"],
            }

    # Build concise, practical gear recommendations
    gear = []
    rain_now = precip_mm > 0.05 or (wcode is not None and wcode >= 51)
    if rain_now or near_precip_prob >= 55:
        gear.append("Keep optics indoors — precipitation risk")
    elif cc is not None and cc <= 20 and (vis_mi is None or vis_mi >= 6.0):
        gear.append("Binoculars or telescope + red-light headlamp")
    elif cc is not None and cc <= 45:
        gear.append("Binoculars or wide-field scope (best for Moon & bright planets)")
    elif cc is not None and cc <= 70:
        gear.append("Grab-and-go binoculars for cloud gaps")
    else:
        gear.append("Skip optics until skies clear")

    if not rain_now:
        if dew_risk:
            gear.append("Dew shield / lens warmer & microfiber cloth")
        if breezy:
            gear.append("Weighted tripod (breezy — keep magnification modest)")

    if feels_f is not None:
        if feels_f < 38:
            gear.append("Heavy winter coat, beanie & gloves")
        elif feels_f < 52:
            gear.append("Warm jacket & layers")
        elif feels_f < 64:
            gear.append("Light jacket for standing still")
        elif feels_f >= 76:
            gear.append("Light clothes & bug spray")

    # Summary line
    bits = []
    if cc is not None:
        bits.append(f"{cc}% clouds")
    if vis_mi is not None:
        bits.append(f"{vis_mi:g} mi vis")
    if dew_risk:
        bits.append("dew risk")
    elif hum is not None and hum <= 45:
        bits.append("dry air")
    if rain_now:
        bits.append(weather.get("condition", "precipitation").lower())
    elif breezy:
        bits.append(f"gusts {round(gusts_mph)} mph")
    summary = ", ".join(bits)
    if best_window and best_window.get("hours_ahead"):
        h_a = best_window["hours_ahead"]
        summary += f" — clearing to {best_window['cloud_cover_pct']}% in ~{h_a}h"

    return {
        "rating": rating,
        "label": label,
        "score": score,
        "dew_risk": dew_risk,
        "breezy": breezy,
        "summary": summary,
        "best_window": best_window,
        "gear": gear[:4],
    }


def get_local_weather(lat, lon, *, now=None, get=None, ua=DEFAULT_UA):
    """Fetch and cache Open-Meteo hyperlocal weather + stargazing assessment."""
    now = time.time() if now is None else now
    key = (round(float(lat), 3), round(float(lon), 3))
    with _lock:
        ent = _weather_cache.get(key)
        if ent:
            if ent.get("data") and now - ent["t"] < WEATHER_TTL_SEC:
                return dict(ent["data"], stale=False)
            if ent.get("fail_t") and now - ent["fail_t"] < WEATHER_BACKOFF_SEC:
                if ent.get("data") and now - ent["t"] < WEATHER_MAX_STALE_SEC:
                    return dict(ent["data"], stale=True)
                return {"ok": False, "weather": None, "stargazing": None, "error": ent.get("error") or "unavailable"}

    params = urllib.parse.urlencode({
        "latitude": f"{float(lat):.4f}",
        "longitude": f"{float(lon):.4f}",
        "current": (
            "temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m,"
            "cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,"
            "visibility,wind_speed_10m,wind_gusts_10m,precipitation,weather_code,is_day"
        ),
        "hourly": "temperature_2m,cloud_cover,visibility,precipitation_probability,wind_speed_10m",
        "forecast_hours": "12",
        "temperature_unit": "fahrenheit",
        "wind_speed_unit": "mph",
        "precipitation_unit": "mm",
        "timezone": "UTC",
    })
    url = f"{OPEN_METEO_URL}?{params}"
    getter = get or (lambda u: _default_get_json(u, headers={"User-Agent": ua}, timeout=6.0))
    parsed = None
    err = None
    try:
        raw = getter(url)
        parsed = parse_open_meteo(raw)
        if not parsed:
            err = "invalid weather payload"
    except Exception as e:
        err = type(e).__name__

    with _lock:
        if parsed:
            payload = {
                "ok": True,
                "source": "Open-Meteo",
                "weather": parsed,
                "stargazing": assess_stargazing(parsed),
                "updated_at": round(now),
                "stale": False,
            }
            _weather_cache[key] = {"t": now, "fail_t": 0.0, "data": payload, "error": None}
            return dict(payload)
        prev = _weather_cache.get(key) or {"t": 0.0, "data": None}
        prev["fail_t"] = now
        prev["error"] = err or "unavailable"
        _weather_cache[key] = prev
        if prev.get("data") and now - prev["t"] < WEATHER_MAX_STALE_SEC:
            return dict(prev["data"], stale=True)
        return {"ok": False, "weather": None, "stargazing": None, "error": prev["error"]}


# ---- NOAA / NWS active weather alerts (US) ----------------------------------

def parse_nws_alerts(raw):
    """Normalize a NOAA/NWS GeoJSON /alerts/active FeatureCollection."""
    if not isinstance(raw, dict):
        return None
    feats = raw.get("features")
    if not isinstance(feats, list):
        return None

    out = []
    seen_ids = set()
    for feat in feats:
        if not isinstance(feat, dict):
            continue
        props = feat.get("properties")
        if not isinstance(props, dict):
            continue
        status = str(props.get("status") or "Actual")
        msg_type = str(props.get("messageType") or "Alert")
        if status.lower() in ("test", "draft") or msg_type.lower() == "cancel":
            continue
        aid = str(props.get("id") or feat.get("id") or "")
        if aid and aid in seen_ids:
            continue
        if aid:
            seen_ids.add(aid)
        event = str(props.get("event") or "Weather Alert").strip()
        severity = str(props.get("severity") or "Unknown").strip()
        if severity not in SEVERITY_RANK:
            severity = "Unknown"
        headline = _trim(props.get("headline") or event, 200)
        area = _trim(props.get("areaDesc") or "", 160)
        out.append({
            "id": aid,
            "source": "nws",
            "category": "weather",
            "event": event,
            "severity": severity,
            "urgency": str(props.get("urgency") or ""),
            "certainty": str(props.get("certainty") or ""),
            "headline": headline,
            "area": area,
            "onset": str(props.get("onset") or props.get("effective") or ""),
            "expires": str(props.get("expires") or props.get("ends") or ""),
            "description": _trim(props.get("description") or "", 600),
            "instruction": _trim(props.get("instruction") or "", 400),
            "url": "https://www.weather.gov/",
        })

    out.sort(key=lambda a: (SEVERITY_RANK.get(a["severity"], 4), a["event"]))
    return out[:8]


def get_nws_alerts(lat, lon, *, now=None, get=None, ua=DEFAULT_UA):
    """Fetch and cache active NOAA/NWS weather alerts for a US point (no-op outside US)."""
    now = time.time() if now is None else now
    if not in_us_coverage(lat, lon):
        return {"ok": True, "supported": False, "alerts": [], "updated_at": round(now), "stale": False}

    key = (round(float(lat), 3), round(float(lon), 3))
    with _lock:
        ent = _nws_cache.get(key)
        if ent:
            if ent.get("data") is not None and now - ent["t"] < NWS_TTL_SEC:
                return dict(ent["data"], stale=False)
            if ent.get("fail_t") and now - ent["fail_t"] < NWS_BACKOFF_SEC:
                if ent.get("data") is not None and now - ent["t"] < NWS_MAX_STALE_SEC:
                    return dict(ent["data"], stale=True)
                return {"ok": False, "supported": True, "alerts": [], "error": ent.get("error") or "unavailable"}

    url = f"{NWS_ALERTS_URL}?point={float(lat):.4f},{float(lon):.4f}"
    getter = get or (
        lambda u: _default_get_json(u, headers={"User-Agent": ua, "Accept": "application/geo+json"}, timeout=6.0)
    )
    alerts = None
    err = None
    try:
        raw = getter(url)
        alerts = parse_nws_alerts(raw)
        if alerts is None:
            err = "invalid NWS payload"
    except Exception as e:
        err = type(e).__name__

    with _lock:
        if alerts is not None:
            payload = {
                "ok": True,
                "supported": True,
                "source": "NOAA/NWS",
                "alerts": alerts,
                "updated_at": round(now),
                "stale": False,
            }
            _nws_cache[key] = {"t": now, "fail_t": 0.0, "data": payload, "error": None}
            return dict(payload)
        prev = _nws_cache.get(key) or {"t": 0.0, "data": None}
        prev["fail_t"] = now
        prev["error"] = err or "unavailable"
        _nws_cache[key] = prev
        if prev.get("data") is not None and now - prev["t"] < NWS_MAX_STALE_SEC:
            return dict(prev["data"], stale=True)
        return {"ok": False, "supported": True, "alerts": [], "error": prev["error"]}


# ---- FAA NAS airport operational alerts (Ground Stops / Delays / Closures) --

def _xml_text(elem, tag):
    c = elem.find(tag)
    return (c.text or "").strip() if c is not None else ""


def parse_faa_nas_xml(xml_bytes):
    """Parse FAA NAS Status XML into a dict keyed by 3-letter airport IATA code."""
    if isinstance(xml_bytes, str):
        xml_bytes = xml_bytes.encode("utf-8")
    if not xml_bytes:
        return None
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        return None

    updated = _xml_text(root, "Update_Time")
    by_airport = {}

    def add(code, item):
        c = re.sub(r"[^A-Z0-9]", "", (code or "").upper())
        if not c:
            return
        by_airport.setdefault(c, []).append(item)

    for dt in root.findall("Delay_type"):
        # Ground Stop Programs
        for prog in dt.findall("./Ground_Stop_List/Program"):
            ap = _xml_text(prog, "ARPT").upper()
            reason = _xml_text(prog, "Reason") or "FAA traffic management"
            end_t = _xml_text(prog, "End_Time")
            hl = f"{ap} Ground Stop ({reason})" + (f" until {end_t}" if end_t else "")
            add(ap, {
                "id": f"faa-gs-{ap}",
                "source": "faa",
                "category": "aviation",
                "type": "ground_stop",
                "airport": ap,
                "event": f"{ap} Ground Stop",
                "severity": "Severe",
                "reason": reason,
                "end_time": end_t,
                "headline": hl,
                "description": f"FAA Ground Stop in effect at {ap}: {reason}." + (f" Expected end: {end_t}." if end_t else ""),
                "url": "https://nasstatus.faa.gov/",
            })

        # Ground Delay Programs
        for gd in dt.findall("./Ground_Delay_List/Ground_Delay"):
            ap = _xml_text(gd, "ARPT").upper()
            reason = _xml_text(gd, "Reason") or "FAA traffic management"
            avg = _xml_text(gd, "Avg")
            mx = _xml_text(gd, "Max")
            timing = f"avg {avg}" if avg else (f"max {mx}" if mx else "delays reported")
            hl = f"{ap} Ground Delay: {timing} ({reason})"
            desc = f"FAA Ground Delay Program at {ap} due to {reason}."
            if avg:
                desc += f" Average delay: {avg}."
            if mx:
                desc += f" Maximum delay: {mx}."
            add(ap, {
                "id": f"faa-gdp-{ap}",
                "source": "faa",
                "category": "aviation",
                "type": "ground_delay",
                "airport": ap,
                "event": f"{ap} Ground Delay",
                "severity": "Moderate",
                "reason": reason,
                "avg_delay": avg,
                "max_delay": mx,
                "headline": hl,
                "description": desc,
                "url": "https://nasstatus.faa.gov/",
            })

        # Arrival / Departure Delays
        for dl in dt.findall("./Arrival_Departure_Delay_List/Delay"):
            ap = _xml_text(dl, "ARPT").upper()
            reason = _xml_text(dl, "Reason") or "airport volume"
            ad = dl.find("Arrival_Departure")
            ad_type = (ad.attrib.get("Type") if ad is not None else "") or "Arrival/Departure"
            mn = _xml_text(ad, "Min") if ad is not None else ""
            mx = _xml_text(ad, "Max") if ad is not None else ""
            trend = _xml_text(ad, "Trend") if ad is not None else ""
            span = f"{mn}–{mx}" if (mn and mx and mn != mx) else (mx or mn or "active")
            hl = f"{ap} {ad_type} Delays: {span} ({reason})"
            desc = f"FAA {ad_type} delays at {ap}: {span} due to {reason}." + (f" Trend: {trend}." if trend else "")
            add(ap, {
                "id": f"faa-delay-{ap}-{ad_type.lower()}",
                "source": "faa",
                "category": "aviation",
                "type": "delay",
                "airport": ap,
                "direction": ad_type,
                "event": f"{ap} {ad_type} Delay",
                "severity": "Moderate",
                "reason": reason,
                "min_delay": mn,
                "max_delay": mx,
                "trend": trend,
                "headline": hl,
                "description": desc,
                "url": "https://nasstatus.faa.gov/",
            })

        # Airport Closures
        for cl in dt.findall("./Airport_Closure_List/Airport"):
            ap = _xml_text(cl, "ARPT").upper()
            reason = _xml_text(cl, "Reason") or "Airport closure NOTAM"
            start = _xml_text(cl, "Start")
            reopen = _xml_text(cl, "Reopen")
            # Long-running transient-GA PPR NOTAMs (e.g. LAX GA ramp PPR) shouldn't flash Severe.
            ga_ppr = bool(re.search(r"TRANSIENT\s+GA|NON\s+SKED.*PPR", reason, re.I))
            sev = "Minor" if ga_ppr else "Severe"
            ev = f"{ap} GA PPR Notice" if ga_ppr else f"{ap} Airport Closure"
            hl = f"{ev}: {_trim(reason, 110)}"
            desc = _trim(reason, 360)
            if start or reopen:
                desc += f" ({start} -> {reopen})".strip()
            add(ap, {
                "id": f"faa-closure-{ap}",
                "source": "faa",
                "category": "aviation",
                "type": "closure",
                "airport": ap,
                "event": ev,
                "severity": sev,
                "ga_ppr_only": ga_ppr,
                "reason": _trim(reason, 240),
                "start": start,
                "reopen": reopen,
                "headline": hl,
                "description": desc,
                "url": "https://nasstatus.faa.gov/",
            })

    for ap, items in by_airport.items():
        items.sort(key=lambda a: (SEVERITY_RANK.get(a["severity"], 4), a["type"]))

    return {"updated": updated, "by_airport": by_airport}


def _norm_faa_code(raw):
    c = re.sub(r"[^A-Z0-9]", "", (raw or "").upper())
    if len(c) == 4 and c.startswith("K"):
        c = c[1:]
    return c


def _norm_faa_codes(airport_code="", airport_codes=None):
    out = []
    seen = set()
    raw_list = list(airport_codes) if airport_codes is not None else ([airport_code] if airport_code else [])
    for item in raw_list:
        c = _norm_faa_code(item)
        if c and c not in seen:
            seen.add(c)
            out.append(c)
    return out


def get_faa_status(airport_code="", *, airport_codes=None, now=None, get_bytes=None, ua=DEFAULT_UA):
    """Fetch and cache FAA NAS airport operational alerts, filtered to one or more IATA codes."""
    now = time.time() if now is None else now
    codes = _norm_faa_codes(airport_code, airport_codes)
    code = codes[0] if codes else ""

    cached_data = None
    stale = False
    err = None
    with _lock:
        if _faa_cache["data"] is not None and now - _faa_cache["t"] < FAA_TTL_SEC:
            cached_data = _faa_cache["data"]
        elif _faa_cache["fail_t"] and now - _faa_cache["fail_t"] < FAA_BACKOFF_SEC:
            if _faa_cache["data"] is not None and now - _faa_cache["t"] < FAA_MAX_STALE_SEC:
                cached_data = _faa_cache["data"]
                stale = True
            else:
                return {"ok": False, "airport": code, "airports": codes, "alerts": [], "by_airport": {}, "error": _faa_cache["error"] or "unavailable"}

    if cached_data is None:
        getter = get_bytes or (lambda u: _default_get_bytes(u, headers={"User-Agent": ua}, timeout=6.0))
        parsed = None
        try:
            raw = getter(FAA_NAS_URL)
            parsed = parse_faa_nas_xml(raw)
            if parsed is None:
                err = "invalid FAA XML"
        except Exception as e:
            err = type(e).__name__

        with _lock:
            if parsed is not None:
                _faa_cache.update({"t": now, "fail_t": 0.0, "data": parsed, "error": None})
                cached_data = parsed
            else:
                _faa_cache["fail_t"] = now
                _faa_cache["error"] = err or "unavailable"
                if _faa_cache["data"] is not None and now - _faa_cache["t"] < FAA_MAX_STALE_SEC:
                    cached_data = _faa_cache["data"]
                    stale = True
                else:
                    return {"ok": False, "airport": code, "airports": codes, "alerts": [], "by_airport": {}, "error": _faa_cache["error"]}

    by_ap = cached_data.get("by_airport") or {}
    alerts = []
    per_ap = {}
    for c in codes:
        ap_alerts = list(by_ap.get(c, ()))
        per_ap[c] = ap_alerts
        alerts.extend(ap_alerts)
    return {
        "ok": True,
        "source": "FAA NAS Status",
        "airport": code,
        "airports": codes,
        "by_airport": per_ap,
        "faa_updated": cached_data.get("updated") or "",
        "alerts": alerts,
        "updated_at": round(_faa_cache["t"] or now),
        "stale": stale,
    }


def get_weather_bundle(lat, lon, airport_code="", *, airport_codes=None, now=None, get_json=None, get_bytes=None, ua=DEFAULT_UA):
    """Combined payload for /api/weather: hyperlocal weather + stargazing + NWS & FAA alerts."""
    now = time.time() if now is None else now
    wx = get_local_weather(lat, lon, now=now, get=get_json, ua=ua)
    nws = get_nws_alerts(lat, lon, now=now, get=get_json, ua=ua)
    codes = _norm_faa_codes(airport_code, airport_codes)
    code = codes[0] if codes else ""
    faa = (
        get_faa_status(code, airport_codes=codes, now=now, get_bytes=get_bytes, ua=ua)
        if codes and in_us_coverage(lat, lon)
        else {"ok": True, "airport": code, "airports": codes, "alerts": [], "by_airport": {}, "stale": False}
    )

    # Combine active alerts (omit routine GA-only PPR notices from the top banner while keeping them in faa_alerts)
    combined = list(nws.get("alerts") or [])
    for a in (faa.get("alerts") or []):
        if not a.get("ga_ppr_only"):
            combined.append(a)
    combined.sort(key=lambda a: (SEVERITY_RANK.get(a.get("severity"), 4), a.get("source") or ""))

    return {
        "ok": bool(wx.get("ok") or nws.get("ok") or faa.get("ok")),
        "weather": wx.get("weather"),
        "stargazing": wx.get("stargazing"),
        "weather_ok": bool(wx.get("ok")),
        "weather_stale": bool(wx.get("stale")),
        "alerts": combined,
        "nws_alerts": nws.get("alerts") or [],
        "nws_supported": bool(nws.get("supported")),
        "faa_airport": code,
        "faa_airports": codes,
        "faa_alerts": faa.get("alerts") or [],
        "updated_at": round(now),
    }


# ---- Aviation forecast (TAF) & Pilot Reports (PIREPs) via aviationweather.gov ----

def _to_icao(code):
    c = re.sub(r"[^A-Za-z0-9]", "", str(code or "")).upper()
    if len(c) == 3 and c.isalpha():
        return "K" + c
    return c if len(c) == 4 else ""


def _iso_utc(epoch):
    try:
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(epoch)))
    except Exception:
        return ""


def parse_taf(raw):
    """Normalize aviationweather.gov JSON TAF response."""
    if not isinstance(raw, list) or not raw:
        return None
    rec = raw[0]
    if not isinstance(rec, dict):
        return None
    periods = []
    for f in (rec.get("fcsts") or [])[:8]:
        if not isinstance(f, dict):
            continue
        wdir = f.get("wdir")
        wspd = f.get("wspd")
        wgst = f.get("wgst")
        wind = ""
        if wspd is not None:
            d_s = "VRB" if str(wdir) == "VRB" else (f"{int(wdir):03d}°" if isinstance(wdir, (int, float)) else "")
            wind = f"{d_s} {int(wspd)} kt".strip()
            if isinstance(wgst, (int, float)) and wgst > 0:
                wind += f" G{int(wgst)}"
        clouds = []
        for cl in f.get("clouds") or []:
            if isinstance(cl, dict) and cl.get("cover"):
                base = cl.get("base")
                clouds.append(f"{cl['cover']} {int(base):,} ft" if isinstance(base, (int, float)) else str(cl["cover"]))
        vis = f.get("visib")
        vis_s = f"{vis} SM" if vis is not None and str(vis) != "" else ""
        periods.append({
            "from_utc": _iso_utc(f.get("timeFrom")),
            "to_utc": _iso_utc(f.get("timeTo")),
            "change": str(f.get("fcstChange") or "BASE"),
            "probability": f.get("probability"),
            "wind": wind,
            "visibility": vis_s,
            "weather": str(f.get("wxString") or ""),
            "clouds": ", ".join(clouds),
        })
    return {
        "icao": str(rec.get("icaoId") or "").upper(),
        "name": str(rec.get("name") or ""),
        "issued_utc": str(rec.get("issueTime") or ""),
        "valid_from_utc": _iso_utc(rec.get("validTimeFrom")),
        "valid_to_utc": _iso_utc(rec.get("validTimeTo")),
        "raw": str(rec.get("rawTAF") or ""),
        "periods": periods,
    }


def get_taf(airport_code, *, now=None, get=None, ua=DEFAULT_UA):
    """Fetch and cache Terminal Aerodrome Forecast (TAF) from aviationweather.gov."""
    now = time.time() if now is None else now
    icao = _to_icao(airport_code)
    if not icao:
        return {"ok": True, "icao": "", "taf": None, "stale": False}

    with _lock:
        ent = _taf_cache.get(icao)
        if ent:
            if ent.get("data") is not None and now - ent["t"] < AVWX_TTL_SEC:
                return dict(ent["data"], stale=False)
            if ent.get("fail_t") and now - ent["fail_t"] < AVWX_BACKOFF_SEC:
                if ent.get("data") is not None and now - ent["t"] < AVWX_MAX_STALE_SEC:
                    return dict(ent["data"], stale=True)
                return {"ok": False, "icao": icao, "taf": None, "error": ent.get("error") or "unavailable"}

    url = f"{AVWX_TAF_URL}?ids={urllib.parse.quote(icao)}&format=json"
    getter = get or (lambda u: _default_get_json(u, headers={"User-Agent": ua}, timeout=6.0))
    parsed = None
    err = None
    try:
        raw = getter(url)
        parsed = parse_taf(raw)
        if parsed is None:
            # Empty list is valid when a small airport has no TAF
            if isinstance(raw, list):
                parsed = {}
            else:
                err = "invalid TAF payload"
    except Exception as e:
        err = type(e).__name__

    with _lock:
        if parsed is not None:
            payload = {"ok": True, "icao": icao, "taf": parsed or None, "updated_at": round(now), "stale": False}
            _taf_cache[icao] = {"t": now, "fail_t": 0.0, "data": payload, "error": None}
            _prune_cache(_taf_cache, 64)
            return dict(payload)
        prev = _taf_cache.get(icao) or {"t": 0.0, "data": None}
        prev["fail_t"] = now
        prev["error"] = err or "unavailable"
        _taf_cache[icao] = prev
        if prev.get("data") is not None and now - prev["t"] < AVWX_MAX_STALE_SEC:
            return dict(prev["data"], stale=True)
        return {"ok": False, "icao": icao, "taf": None, "error": prev["error"]}


def parse_pireps(raw, *, limit=15):
    """Normalize aviationweather.gov JSON PIREP response (turbulence, icing, sky reports)."""
    if not isinstance(raw, list):
        return None
    out = []
    for r in raw:
        if not isinstance(r, dict):
            continue
        tb_int = str(r.get("tbInt1") or "").strip()
        tb_type = str(r.get("tbType1") or "").strip()
        icg_int = str(r.get("icgInt1") or "").strip()
        icg_type = str(r.get("icgType1") or "").strip()
        fl = r.get("fltLvl")
        alt_ft = int(fl) * 100 if isinstance(fl, (int, float)) and fl > 0 else None
        urgent = str(r.get("pirepType") or "").upper() == "URGENT" or " UUA " in f" {r.get('rawOb') or ''} "
        obs_epoch = _num(r.get("obsTime")) or 0.0
        out.append({
            "_obs_epoch": obs_epoch,
            "time_utc": _iso_utc(r.get("obsTime")),
            "urgent": urgent,
            "aircraft_type": str(r.get("acType") or ""),
            "altitude_ft": alt_ft,
            "lat": _num(r.get("lat")),
            "lon": _num(r.get("lon")),
            "turbulence": " ".join(x for x in (tb_int, tb_type) if x) or None,
            "icing": " ".join(x for x in (icg_int, icg_type) if x) or None,
            "weather": str(r.get("wxString") or "") or None,
            "raw": _trim(r.get("rawOb") or "", 240),
        })
    # Strictly newest-first by observation time before slicing [:limit] (urgent/turbulence/icing are
    # still counted separately and flagged per report).
    out.sort(key=lambda p: -p["_obs_epoch"])
    trimmed = out[:limit]
    for p in trimmed:
        p.pop("_obs_epoch", None)
    return trimmed


def get_pireps(lat, lon, radius_mi=75.0, *, now=None, get=None, ua=DEFAULT_UA):
    """Fetch and cache recent pilot reports (PIREPs) in a bounding box around (lat, lon)."""
    now = time.time() if now is None else now
    rad = max(20.0, min(150.0, float(radius_mi or 75.0)))
    key = (round(float(lat), 2), round(float(lon), 2), int(round(rad / 25.0) * 25))
    with _lock:
        ent = _pirep_cache.get(key)
        if ent:
            if ent.get("data") is not None and now - ent["t"] < AVWX_TTL_SEC:
                return dict(ent["data"], stale=False)
            if ent.get("fail_t") and now - ent["fail_t"] < AVWX_BACKOFF_SEC:
                if ent.get("data") is not None and now - ent["t"] < AVWX_MAX_STALE_SEC:
                    return dict(ent["data"], stale=True)
                return {"ok": False, "pireps": [], "error": ent.get("error") or "unavailable"}

    dlat = rad / 69.0
    dlon = rad / max(15.0, 69.0 * math.cos(math.radians(float(lat))))
    s = max(-90.0, float(lat) - dlat)
    n = min(90.0, float(lat) + dlat)
    w = max(-180.0, float(lon) - dlon)
    e = min(180.0, float(lon) + dlon)
    url = f"{AVWX_PIREP_URL}?bbox={s:.3f},{w:.3f},{n:.3f},{e:.3f}&age=3&format=json"
    getter = get or (lambda u: _default_get_json(u, headers={"User-Agent": ua}, timeout=6.0))
    parsed = None
    err = None
    try:
        raw = getter(url)
        parsed = parse_pireps(raw)
        if parsed is None:
            err = "invalid PIREP payload"
    except Exception as exc:
        err = type(exc).__name__

    with _lock:
        if parsed is not None:
            payload = {"ok": True, "radius_mi": rad, "pireps": parsed, "updated_at": round(now), "stale": False}
            _pirep_cache[key] = {"t": now, "fail_t": 0.0, "data": payload, "error": None}
            _prune_cache(_pirep_cache, 64)
            return dict(payload)
        prev = _pirep_cache.get(key) or {"t": 0.0, "data": None}
        prev["fail_t"] = now
        prev["error"] = err or "unavailable"
        _pirep_cache[key] = prev
        if prev.get("data") is not None and now - prev["t"] < AVWX_MAX_STALE_SEC:
            return dict(prev["data"], stale=True)
        return {"ok": False, "radius_mi": rad, "pireps": [], "error": prev["error"]}


def get_aviation_weather(lat, lon, airport_code="", radius_mi=75.0, *, now=None, get=None, ua=DEFAULT_UA):
    """Combined TAF forecast + nearby PIREPs (turbulence/icing reports)."""
    now = time.time() if now is None else now
    taf_res = get_taf(airport_code, now=now, get=get, ua=ua) if airport_code else {"ok": True, "icao": "", "taf": None, "stale": False}
    pirep_res = get_pireps(lat, lon, radius_mi=radius_mi, now=now, get=get, ua=ua)
    pireps = pirep_res.get("pireps") or []
    turb_count = sum(1 for p in pireps if p.get("turbulence"))
    icing_count = sum(1 for p in pireps if p.get("icing"))
    urgent_count = sum(1 for p in pireps if p.get("urgent"))
    return {
        "ok": bool(taf_res.get("ok") or pirep_res.get("ok")),
        "icao": taf_res.get("icao") or "",
        "taf": taf_res.get("taf"),
        "taf_ok": bool(taf_res.get("ok")),
        "radius_mi": pirep_res.get("radius_mi", radius_mi),
        "pirep_count": len(pireps),
        "turbulence_reports": turb_count,
        "icing_reports": icing_count,
        "urgent_reports": urgent_count,
        "pireps": pireps,
        "updated_at": round(now),
    }
