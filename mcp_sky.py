"""Pure-stdlib astronomical ephemeris & LEO satellite pass predictor for OverMyHouse MCP.

Mirrors static/astronomy.js and static/satellites.js on the backend with zero
third-party packages so MCP clients can answer questions about planets, Moon phase,
constellations, bright stars, meteor showers, and ISS / Tiangong / Hubble passes.
"""
from datetime import datetime, timezone
import math

D2R = math.pi / 180.0
R2D = 180.0 / math.pi
TWO_PI = 2.0 * math.pi

# WGS84 & Earth orbital constants (matching static/satellites.js)
MU = 398600.4418        # Earth GM (km^3 / s^2)
RE = 6378.137           # WGS84 equatorial radius (km)
FLATTENING = 1.0 / 298.257223563
E2 = FLATTENING * (2.0 - FLATTENING)
J2 = 1.08262668e-3
SHADOW_RE = 6371.0

_DIRS = (
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
)
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _norm360(x):
    return x % 360.0


def _norm180(x):
    return ((x + 180.0) % 360.0) - 180.0


def _mod2pi(x):
    return x % TWO_PI


def compass_dir(az):
    return _DIRS[round(_norm360(az) / 22.5) % 16]


def _to_days(unix_s):
    return (float(unix_s) / 86400.0) - 10957.5


def _obliquity(d):
    return 23.4393 - 3.563e-7 * d


def _gmst_deg(d):
    return _norm360(280.46061837 + 360.98564736629 * d)


def _ecliptic_to_ra_dec(lon_deg, lat_deg, eps_deg):
    l = lon_deg * D2R
    b = lat_deg * D2R
    e = eps_deg * D2R
    sin_dec = math.sin(b) * math.cos(e) + math.cos(b) * math.sin(e) * math.sin(l)
    dec = math.asin(max(-1.0, min(1.0, sin_dec))) * R2D
    y = math.sin(l) * math.cos(e) - math.tan(b) * math.sin(e)
    x = math.cos(l)
    ra = _norm360(math.atan2(y, x) * R2D)
    return ra, dec


def ra_dec_to_az_el(ra_deg, dec_deg, lat_deg, lon_deg, d):
    lst = _norm360(_gmst_deg(d) + lon_deg)
    ha = _norm180(lst - ra_deg) * D2R
    dec = dec_deg * D2R
    lat = lat_deg * D2R
    sin_el = math.sin(dec) * math.sin(lat) + math.cos(dec) * math.cos(lat) * math.cos(ha)
    el = math.asin(max(-1.0, min(1.0, sin_el))) * R2D
    if el > -1.0:
        r_arcmin = 1.02 / math.tan((el + 10.3 / (el + 5.11)) * D2R)
        if 0.0 < r_arcmin < 45.0:
            el += r_arcmin / 60.0
    y = -math.sin(ha) * math.cos(dec)
    x = math.sin(dec) * math.cos(lat) - math.cos(dec) * math.sin(lat) * math.cos(ha)
    az = _norm360(math.atan2(y, x) * R2D)
    return az, el


def _sun_coords(d):
    m = _norm360(357.5291 + 0.98560028 * d)
    mr = m * D2R
    c = 1.9148 * math.sin(mr) + 0.0200 * math.sin(2.0 * mr) + 0.0003 * math.sin(3.0 * mr)
    lon = _norm360(m + c + 102.9372 + 180.0)
    ra, dec = _ecliptic_to_ra_dec(lon, 0.0, _obliquity(d))
    return lon, ra, dec


def _sky_phase(el):
    if el >= 6.0:
        return {"id": "day", "label": "Daylight", "dark": False}
    if el >= 0.0:
        return {"id": "golden", "label": "Golden hour", "dark": False}
    if el >= -6.0:
        return {"id": "civil", "label": "Civil twilight", "dark": False}
    if el >= -12.0:
        return {"id": "nautical", "label": "Nautical twilight", "dark": True}
    if el >= -18.0:
        return {"id": "astro", "label": "Astro twilight", "dark": True}
    return {"id": "night", "label": "Dark night", "dark": True}


def _iso_utc(unix_s):
    return datetime.fromtimestamp(float(unix_s), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def next_sun_crossing(lat, lon, unix_s, target_el=-0.833):
    t0 = float(unix_s)
    step = 15.0 * 60.0

    def el_at(t):
        d = _to_days(t)
        _, ra, dec = _sun_coords(d)
        return ra_dec_to_az_el(ra, dec, lat, lon, d)[1]

    prev_t = t0
    prev_el = el_at(t0)
    for i in range(1, 97):
        cur_t = t0 + i * step
        cur_el = el_at(cur_t)
        if (prev_el < target_el <= cur_el) or (prev_el >= target_el > cur_el):
            rising = cur_el >= prev_el
            lo, hi = prev_t, cur_t
            for _ in range(12):
                mid = 0.5 * (lo + hi)
                m_el = el_at(mid)
                if (rising and m_el < target_el) or ((not rising) and m_el >= target_el):
                    lo = mid
                else:
                    hi = mid
            cross_t = 0.5 * (lo + hi)
            return {
                "kind": "sunrise" if rising else "sunset",
                "unix_s": round(cross_t),
                "utc": _iso_utc(cross_t),
                "in_min": max(0, round((cross_t - t0) / 60.0)),
            }
        prev_t, prev_el = cur_t, cur_el
    return None


def sun_position(lat, lon, unix_s):
    d = _to_days(unix_s)
    s_lon, ra, dec = _sun_coords(d)
    az, el = ra_dec_to_az_el(ra, dec, lat, lon, d)
    phase = _sky_phase(el)
    return {
        "az_deg": round(az, 1),
        "el_deg": round(el, 1),
        "dir": compass_dir(az),
        "phase": phase,
        "_lon": s_lon,
    }


def _moon_phase_name(frac):
    f = frac % 1.0
    if f < 0.03 or f >= 0.97:
        return "New Moon"
    if f < 0.22:
        return "Waxing Crescent"
    if f < 0.28:
        return "First Quarter"
    if f < 0.47:
        return "Waxing Gibbous"
    if f < 0.53:
        return "Full Moon"
    if f < 0.72:
        return "Waning Gibbous"
    if f < 0.78:
        return "Last Quarter"
    return "Waning Crescent"


def moon_position(lat, lon, unix_s, sun_lon=None):
    d = _to_days(unix_s)
    l_deg = _norm360(218.316 + 13.176396 * d)
    m_deg = _norm360(134.963 + 13.064993 * d)
    f_deg = _norm360(93.272 + 13.229350 * d)
    lam = _norm360(l_deg + 6.289 * math.sin(m_deg * D2R))
    bet = 5.128 * math.sin(f_deg * D2R)
    ra, dec = _ecliptic_to_ra_dec(lam, bet, _obliquity(d))
    az, el = ra_dec_to_az_el(ra, dec, lat, lon, d)
    el_corr = el - 0.95 * math.cos(max(0.0, el) * D2R)
    s_lon = sun_lon if sun_lon is not None else _sun_coords(d)[0]
    elong = _norm360(lam - s_lon)
    phase_frac = elong / 360.0
    illum = (1.0 - math.cos(elong * D2R)) / 2.0
    return {
        "az_deg": round(az, 1),
        "el_deg": round(el_corr, 1),
        "dir": compass_dir(az),
        "above_horizon": el_corr >= 0.0,
        "illumination_pct": round(illum * 100.0),
        "phase_name": _moon_phase_name(phase_frac),
        "waxing": phase_frac < 0.5,
    }


# J2000 low-precision orbital elements (Paul Schlyter; matching static/astronomy.js)
PLANET_ELS = (
    {"id": "mercury", "name": "Mercury", "note": "Swift inner planet near the horizon",
     "N0": 48.3313, "Nd": 3.24587e-5, "i0": 7.0047, "id_": 5.00e-8, "w0": 29.1241, "wd": 1.01444e-5,
     "a": 0.387098, "e0": 0.205635, "ed": 5.59e-10, "M0": 168.6562, "Md": 4.0923344368, "min_elong": 14},
    {"id": "venus", "name": "Venus", "note": "Brilliant evening/morning star",
     "N0": 76.6799, "Nd": 2.46590e-5, "i0": 3.3946, "id_": 2.75e-8, "w0": 54.8910, "wd": 1.38374e-5,
     "a": 0.723330, "e0": 0.006773, "ed": -1.302e-9, "M0": 48.0052, "Md": 1.6021302244, "min_elong": 10},
    {"id": "mars", "name": "Mars", "note": "Distinctive rusty-red glow",
     "N0": 49.5574, "Nd": 2.11081e-5, "i0": 1.8497, "id_": -1.78e-8, "w0": 286.5016, "wd": 2.92961e-5,
     "a": 1.523688, "e0": 0.093405, "ed": 2.516e-9, "M0": 18.6021, "Md": 0.5240207766, "min_elong": 15},
    {"id": "jupiter", "name": "Jupiter", "note": "King of planets — bright & steady",
     "N0": 100.4542, "Nd": 2.76854e-5, "i0": 1.3030, "id_": -1.557e-7, "w0": 273.8777, "wd": 1.64505e-5,
     "a": 5.20256, "e0": 0.048498, "ed": 4.469e-9, "M0": 19.8950, "Md": 0.0830853001, "min_elong": 12},
    {"id": "saturn", "name": "Saturn", "note": "Warm golden glow — ringed giant",
     "N0": 113.6634, "Nd": 2.38980e-5, "i0": 2.4886, "id_": -1.081e-7, "w0": 339.3939, "wd": 2.97661e-5,
     "a": 9.55475, "e0": 0.055546, "ed": -9.499e-9, "M0": 316.9670, "Md": 0.0334442282, "min_elong": 14},
)


def _helio_ecliptic(p, d):
    n = (p["N0"] + p["Nd"] * d) * D2R
    inc = (p["i0"] + p["id_"] * d) * D2R
    w = (p["w0"] + p["wd"] * d) * D2R
    e = p["e0"] + p["ed"] * d
    m = _norm360(p["M0"] + p["Md"] * d) * D2R
    ea = m + e * math.sin(m) * (1.0 + e * math.cos(m))
    for _ in range(4):
        ea -= (ea - e * math.sin(ea) - m) / (1.0 - e * math.cos(ea))
    xv = p["a"] * (math.cos(ea) - e)
    yv = p["a"] * math.sqrt(max(0.0, 1.0 - e * e)) * math.sin(ea)
    v = math.atan2(yv, xv)
    r = math.hypot(xv, yv)
    xh = r * (math.cos(n) * math.cos(v + w) - math.sin(n) * math.sin(v + w) * math.cos(inc))
    yh = r * (math.sin(n) * math.cos(v + w) + math.cos(n) * math.sin(v + w) * math.cos(inc))
    zh = r * (math.sin(v + w) * math.sin(inc))
    return xh, yh, zh


def _earth_helio(d):
    w = (282.9404 + 4.70935e-5 * d) * D2R
    e = 0.016709 - 1.151e-9 * d
    m = _norm360(356.0470 + 0.9856002585 * d) * D2R
    ea = m + e * math.sin(m) * (1.0 + e * math.cos(m))
    xv = math.cos(ea) - e
    yv = math.sqrt(max(0.0, 1.0 - e * e)) * math.sin(ea)
    v = math.atan2(yv, xv)
    r = math.hypot(xv, yv)
    lon = v + w
    return -r * math.cos(lon), -r * math.sin(lon), 0.0


def planet_positions(lat, lon, unix_s, sun_lon=None):
    d = _to_days(unix_s)
    eps = _obliquity(d)
    ex, ey, ez = _earth_helio(d)
    s_lon = sun_lon if sun_lon is not None else _sun_coords(d)[0]
    out = []
    for p in PLANET_ELS:
        hx, hy, hz = _helio_ecliptic(p, d)
        xg, yg, zg = hx - ex, hy - ey, hz - ez
        dist_au = math.sqrt(xg * xg + yg * yg + zg * zg)
        p_lon = _norm360(math.atan2(yg, xg) * R2D)
        p_lat = math.atan2(zg, math.hypot(xg, yg)) * R2D
        ra, dec = _ecliptic_to_ra_dec(p_lon, p_lat, eps)
        az, el = ra_dec_to_az_el(ra, dec, lat, lon, d)
        elong = abs(_norm180(p_lon - s_lon))
        clear = elong >= p["min_elong"]
        out.append({
            "id": p["id"],
            "name": p["name"],
            "note": p["note"],
            "az_deg": round(az, 1),
            "el_deg": round(el, 1),
            "dir": compass_dir(az),
            "above_horizon": el >= 0.0,
            "visible_now": el >= 4.0 and clear,
            "dist_au": round(dist_au, 2),
            "elongation_deg": round(elong),
            "clear_of_sun": clear,
        })
    return out


# Curated J2000 stars, constellations, and annual meteor showers (matching static/astronomy.js)
STARS = {
    "dubhe": {"name": "Dubhe", "ra": 11.062, "dec": 61.751, "mag": 1.8},
    "merak": {"name": "Merak", "ra": 11.031, "dec": 56.382, "mag": 2.4},
    "phecda": {"name": "Phecda", "ra": 11.897, "dec": 53.695, "mag": 2.4},
    "megrez": {"name": "Megrez", "ra": 12.257, "dec": 57.033, "mag": 3.3},
    "alioth": {"name": "Alioth", "ra": 12.900, "dec": 55.960, "mag": 1.8},
    "mizar": {"name": "Mizar", "ra": 13.399, "dec": 54.925, "mag": 2.2},
    "alkaid": {"name": "Alkaid", "ra": 13.792, "dec": 49.313, "mag": 1.9},
    "polaris": {"name": "Polaris", "ra": 2.530, "dec": 89.264, "mag": 2.0, "beacon": True, "tip": "North Star — anchors true north"},
    "kochab": {"name": "Kochab", "ra": 14.845, "dec": 74.156, "mag": 2.1},
    "pherkad": {"name": "Pherkad", "ra": 15.345, "dec": 71.834, "mag": 3.0},
    "yildun": {"name": "Yildun", "ra": 17.537, "dec": 86.586, "mag": 4.3},
    "eps_umi": {"name": "eps UMi", "ra": 16.766, "dec": 82.037, "mag": 4.2},
    "zeta_umi": {"name": "zeta UMi", "ra": 15.734, "dec": 77.795, "mag": 4.3},
    "caph": {"name": "Caph", "ra": 0.153, "dec": 59.150, "mag": 2.3},
    "schedar": {"name": "Schedar", "ra": 0.675, "dec": 56.537, "mag": 2.2},
    "gamma_cas": {"name": "gamma Cas", "ra": 0.945, "dec": 60.717, "mag": 2.5},
    "ruchbah": {"name": "Ruchbah", "ra": 1.430, "dec": 60.235, "mag": 2.7},
    "segin": {"name": "Segin", "ra": 1.907, "dec": 63.670, "mag": 3.4},
    "betelgeuse": {"name": "Betelgeuse", "ra": 5.919, "dec": 7.407, "mag": 0.5, "beacon": True, "tip": "Red supergiant shoulder of Orion"},
    "bellatrix": {"name": "Bellatrix", "ra": 5.419, "dec": 6.350, "mag": 1.6},
    "mintaka": {"name": "Mintaka", "ra": 5.533, "dec": -0.299, "mag": 2.2},
    "alnilam": {"name": "Alnilam", "ra": 5.604, "dec": -1.202, "mag": 1.7},
    "alnitak": {"name": "Alnitak", "ra": 5.679, "dec": -1.943, "mag": 1.8},
    "saiph": {"name": "Saiph", "ra": 5.796, "dec": -9.670, "mag": 2.1},
    "rigel": {"name": "Rigel", "ra": 5.242, "dec": -8.202, "mag": 0.1, "beacon": True, "tip": "Blue supergiant foot of Orion"},
    "aldebaran": {"name": "Aldebaran", "ra": 4.599, "dec": 16.509, "mag": 0.9, "beacon": True, "tip": "Fiery eye of Taurus the Bull"},
    "elnath": {"name": "Elnath", "ra": 5.438, "dec": 28.607, "mag": 1.7},
    "zeta_tau": {"name": "zeta Tau", "ra": 5.627, "dec": 21.143, "mag": 3.0},
    "ain": {"name": "Ain", "ra": 4.477, "dec": 19.180, "mag": 3.5},
    "gamma_tau": {"name": "gamma Tau", "ra": 4.330, "dec": 15.628, "mag": 3.6},
    "pleiades": {"name": "Pleiades (M45)", "ra": 3.790, "dec": 24.117, "mag": 1.6, "cluster": True, "beacon": True, "tip": "Seven Sisters open star cluster"},
    "castor": {"name": "Castor", "ra": 7.577, "dec": 31.888, "mag": 1.6},
    "pollux": {"name": "Pollux", "ra": 7.755, "dec": 28.026, "mag": 1.1},
    "alhena": {"name": "Alhena", "ra": 6.629, "dec": 16.399, "mag": 1.9},
    "wasat": {"name": "Wasat", "ra": 7.335, "dec": 21.982, "mag": 3.5},
    "mebsuta": {"name": "Mebsuta", "ra": 6.732, "dec": 25.131, "mag": 3.0},
    "sirius": {"name": "Sirius", "ra": 6.752, "dec": -16.716, "mag": -1.46, "beacon": True, "tip": "Brightest star in Earth's night sky"},
    "mirzam": {"name": "Mirzam", "ra": 6.378, "dec": -17.956, "mag": 2.0},
    "wezen": {"name": "Wezen", "ra": 7.140, "dec": -26.393, "mag": 1.8},
    "adhara": {"name": "Adhara", "ra": 6.977, "dec": -28.972, "mag": 1.5},
    "deneb": {"name": "Deneb", "ra": 20.690, "dec": 45.280, "mag": 1.25, "beacon": True, "tip": "Luminous tail star of Cygnus"},
    "sadr": {"name": "Sadr", "ra": 20.370, "dec": 40.257, "mag": 2.2},
    "albireo": {"name": "Albireo", "ra": 19.512, "dec": 27.960, "mag": 3.1},
    "gienah_cyg": {"name": "eps Cyg", "ra": 20.770, "dec": 33.970, "mag": 2.5},
    "fawaris": {"name": "delta Cyg", "ra": 19.750, "dec": 45.131, "mag": 2.9},
    "regulus": {"name": "Regulus", "ra": 10.139, "dec": 11.967, "mag": 1.35},
    "algieba": {"name": "Algieba", "ra": 10.333, "dec": 19.841, "mag": 2.0},
    "denebola": {"name": "Denebola", "ra": 11.817, "dec": 14.572, "mag": 2.1},
    "zosma": {"name": "Zosma", "ra": 11.235, "dec": 20.524, "mag": 2.6},
    "adhafera": {"name": "zeta Leo", "ra": 10.278, "dec": 23.417, "mag": 3.4},
    "antares": {"name": "Antares", "ra": 16.490, "dec": -26.432, "mag": 1.0, "beacon": True, "tip": "Red heart of Scorpius"},
    "dschubba": {"name": "Dschubba", "ra": 16.006, "dec": -22.622, "mag": 2.3},
    "sargas": {"name": "Sargas", "ra": 17.622, "dec": -42.998, "mag": 1.9},
    "shaula": {"name": "Shaula", "ra": 17.560, "dec": -37.104, "mag": 1.6},
    "eps_sco": {"name": "eps Sco", "ra": 16.836, "dec": -34.293, "mag": 2.3},
    "vega": {"name": "Vega", "ra": 18.616, "dec": 38.784, "mag": 0.03, "beacon": True, "tip": "Brilliant blue-white Summer Triangle star"},
    "capella": {"name": "Capella", "ra": 5.278, "dec": 45.998, "mag": 0.08, "beacon": True, "tip": "Golden beacon of Auriga"},
    "arcturus": {"name": "Arcturus", "ra": 14.261, "dec": 19.182, "mag": -0.05, "beacon": True, "tip": "Orange giant — brightest in Northern sky"},
    "procyon": {"name": "Procyon", "ra": 7.655, "dec": 5.225, "mag": 0.34, "beacon": True, "tip": "Winter Triangle companion to Sirius"},
    "altair": {"name": "Altair", "ra": 19.846, "dec": 8.868, "mag": 0.77, "beacon": True, "tip": "Fast-spinning Summer Triangle star"},
}

CONSTELLATIONS = (
    {"id": "uma", "name": "Big Dipper", "note": "Pointer stars aim straight at Polaris",
     "stars": ("alkaid", "mizar", "alioth", "megrez", "dubhe", "merak", "phecda")},
    {"id": "umi", "name": "Little Dipper", "note": "Anchored by Polaris (North Star)",
     "stars": ("polaris", "yildun", "eps_umi", "zeta_umi", "kochab", "pherkad")},
    {"id": "cas", "name": "Cassiopeia", "note": "Distinctive W-shape across the northern sky",
     "stars": ("caph", "schedar", "gamma_cas", "ruchbah", "segin")},
    {"id": "ori", "name": "Orion", "note": "Iconic 3-star Belt between Betelgeuse & Rigel",
     "stars": ("betelgeuse", "bellatrix", "mintaka", "alnilam", "alnitak", "saiph", "rigel")},
    {"id": "tau", "name": "Taurus", "note": "Aldebaran V-shape & the Pleiades cluster",
     "stars": ("elnath", "ain", "gamma_tau", "aldebaran", "zeta_tau")},
    {"id": "gem", "name": "Gemini", "note": "Twins Castor & Pollux — home of the Geminids",
     "stars": ("castor", "pollux", "mebsuta", "wasat", "alhena")},
    {"id": "cma", "name": "Canis Major", "note": "Led by Sirius, the brightest star in the sky",
     "stars": ("sirius", "mirzam", "wezen", "adhara")},
    {"id": "cyg", "name": "Cygnus", "note": "Northern Cross flying along the Milky Way",
     "stars": ("deneb", "sadr", "albireo", "fawaris", "gienah_cyg")},
    {"id": "leo", "name": "Leo", "note": "Spring lion marked by Regulus & Denebola",
     "stars": ("regulus", "algieba", "adhafera", "zosma", "denebola")},
    {"id": "sco", "name": "Scorpius", "note": "Summer scorpion anchored by red Antares",
     "stars": ("dschubba", "antares", "eps_sco", "sargas", "shaula")},
)

SHOWERS = (
    {"id": "quadrantids", "name": "Quadrantids", "start": (12, 28), "end": (1, 12), "peak": (1, 4), "zhr": 80, "speed": 41, "ra": 15.3, "dec": 49, "parent": "Asteroid 2003 EH1", "tip": "Sharp pre-dawn peak with bright fireballs"},
    {"id": "lyrids", "name": "Lyrids", "start": (4, 14), "end": (4, 30), "peak": (4, 22), "zhr": 18, "speed": 49, "ra": 18.1, "dec": 34, "parent": "Comet Thatcher", "tip": "Fast meteors radiating near Vega after midnight"},
    {"id": "eta-aquariids", "name": "Eta Aquariids", "start": (4, 19), "end": (5, 28), "peak": (5, 6), "zhr": 50, "speed": 66, "ra": 22.5, "dec": -1, "parent": "Comet Halley", "tip": "Long, swift earthgrazers best in the pre-dawn east"},
    {"id": "delta-aquariids", "name": "Delta Aquariids", "start": (7, 12), "end": (8, 23), "peak": (7, 30), "zhr": 25, "speed": 41, "ra": 22.7, "dec": -16, "parent": "Comet 96P/Machholz", "tip": "Steady summer shower radiating from the southern sky"},
    {"id": "perseids", "name": "Perseids", "start": (7, 17), "end": (8, 24), "peak": (8, 12), "zhr": 100, "speed": 59, "ra": 3.2, "dec": 58, "parent": "Comet Swift-Tuttle", "tip": "Summer favorite — bright, frequent meteors from NE"},
    {"id": "draconids", "name": "Draconids", "start": (10, 6), "end": (10, 10), "peak": (10, 8), "zhr": 10, "speed": 20, "ra": 17.5, "dec": 54, "parent": "Comet Giacobini-Zinner", "tip": "Rare evening-friendly shower, best right after dusk"},
    {"id": "orionids", "name": "Orionids", "start": (10, 2), "end": (11, 7), "peak": (10, 21), "zhr": 20, "speed": 66, "ra": 6.3, "dec": 16, "parent": "Comet Halley", "tip": "Fast streaks radiating just north of Betelgeuse"},
    {"id": "leonids", "name": "Leonids", "start": (11, 6), "end": (11, 30), "peak": (11, 17), "zhr": 15, "speed": 71, "ra": 10.1, "dec": 22, "parent": "Comet Tempel-Tuttle", "tip": "Ultra-fast meteors best after midnight from the east"},
    {"id": "geminids", "name": "Geminids", "start": (12, 4), "end": (12, 20), "peak": (12, 14), "zhr": 120, "speed": 35, "ra": 7.5, "dec": 33, "parent": "Asteroid 3200 Phaethon", "tip": "Year's richest shower — bright, colorful meteors from evening through dawn"},
    {"id": "ursids", "name": "Ursids", "start": (12, 17), "end": (12, 26), "peak": (12, 22), "zhr": 10, "speed": 33, "ra": 14.5, "dec": 76, "parent": "Comet 8P/Tuttle", "tip": "Solstice shower radiating from the Little Dipper"},
)


def _day_of_year_utc(dt):
    start = datetime(dt.year, 1, 1, tzinfo=timezone.utc)
    return (dt - start).total_seconds() / 86400.0 + 1.0


def _md_to_doy(year, month, day):
    start = datetime(year, 1, 1, tzinfo=timezone.utc)
    cur = datetime(year, month, day, 12, tzinfo=timezone.utc)
    return (cur - start).total_seconds() / 86400.0 + 1.0


def _cyclic_day_diff(a, b, year_days):
    diff = b - a
    if diff > year_days / 2.0:
        diff -= year_days
    if diff < -year_days / 2.0:
        diff += year_days
    return diff


def meteor_showers(lat, lon, unix_s):
    dt = datetime.fromtimestamp(float(unix_s), tz=timezone.utc)
    d = _to_days(unix_s)
    year = dt.year
    year_days = 366 if (year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)) else 365
    doy = _day_of_year_utc(dt)
    out = []
    for sh in SHOWERS:
        s_doy = _md_to_doy(year, sh["start"][0], sh["start"][1])
        e_doy = _md_to_doy(year, sh["end"][0], sh["end"][1])
        p_doy = _md_to_doy(year, sh["peak"][0], sh["peak"][1])
        active = (s_doy <= doy <= e_doy) if s_doy <= e_doy else (doy >= s_doy or doy <= e_doy)
        days_to_peak = _cyclic_day_diff(doy, p_doy, year_days)
        peak = active and abs(days_to_peak) <= 1.6
        upcoming = (not active) and 0.0 < days_to_peak <= 45.0
        if not active and not upcoming:
            continue
        az, el = ra_dec_to_az_el(sh["ra"] * 15.0, sh["dec"], lat, lon, d)
        out.append({
            "id": sh["id"],
            "name": sh["name"],
            "status": "peak" if peak else ("active" if active else "upcoming"),
            "days_to_peak": round(days_to_peak),
            "peak_date": f"{_MONTHS[sh['peak'][0] - 1]} {sh['peak'][1]}",
            "zhr": sh["zhr"],
            "speed_kms": sh["speed"],
            "parent": sh["parent"],
            "tip": sh["tip"],
            "radiant_az_deg": round(az, 1),
            "radiant_el_deg": round(el, 1),
            "radiant_dir": compass_dir(az),
            "radiant_up": el >= 5.0,
        })
    rank = {"peak": 0, "active": 1, "upcoming": 2}
    out.sort(key=lambda x: (rank[x["status"]], abs(x["days_to_peak"]), -x["zhr"]))
    return out


# ---- LEO Satellite propagation & 24h visible pass prediction (Kepler + secular J2) ----

def _julian_date(unix_s):
    return (float(unix_s) / 86400.0) + 2440587.5


def _gmst_rad(jd):
    t = (jd - 2451545.0) / 36525.0
    deg = (
        280.46061837
        + 360.98564736629 * (jd - 2451545.0)
        + 0.000387933 * t * t
        - (t * t * t) / 38710000.0
    )
    return _norm360(deg) * D2R


def _sun_unit_eci(jd):
    d = jd - 2451545.0
    l_rad = _norm360(280.460 + 0.9856474 * d) * D2R
    g_rad = _norm360(357.528 + 0.9856003 * d) * D2R
    lam = l_rad + (1.915 * math.sin(g_rad) + 0.020 * math.sin(2.0 * g_rad)) * D2R
    eps = (23.439 - 0.0000004 * d) * D2R
    sin_l = math.sin(lam)
    return math.cos(lam), math.cos(eps) * sin_l, math.sin(eps) * sin_l


def _observer_ecef(lat_deg, lon_deg, elev_m):
    phi = lat_deg * D2R
    lam = lon_deg * D2R
    s_phi, c_phi = math.sin(phi), math.cos(phi)
    s_lam, c_lam = math.sin(lam), math.cos(lam)
    n = RE / math.sqrt(1.0 - E2 * s_phi * s_phi)
    h = float(elev_m or 0.0) / 1000.0
    return {
        "x": (n + h) * c_phi * c_lam,
        "y": (n + h) * c_phi * s_lam,
        "z": (n * (1.0 - E2) + h) * s_phi,
        "s_phi": s_phi, "c_phi": c_phi, "s_lam": s_lam, "c_lam": c_lam,
    }


def _sun_el_obs(jd, obs):
    sx0, sy0, sz0 = _sun_unit_eci(jd)
    th = _gmst_rad(jd)
    ct, st = math.cos(th), math.sin(th)
    sx = ct * sx0 + st * sy0
    sy = -st * sx0 + ct * sy0
    up = obs["c_phi"] * obs["c_lam"] * sx + obs["c_phi"] * obs["s_lam"] * sy + obs["s_phi"] * sz0
    return math.asin(max(-1.0, min(1.0, up))) * R2D


def _parse_epoch_s(epoch_str):
    if not epoch_str:
        return None
    s = str(epoch_str).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        return None


def _prepare_sat(sat):
    epoch_s = _parse_epoch_s(sat.get("epoch"))
    if epoch_s is None:
        return None
    try:
        n0 = (float(sat["mean_motion"]) * TWO_PI) / 86400.0
        if n0 <= 0:
            return None
        n_dot = (float(sat.get("mean_motion_dot") or 0.0) * TWO_PI) / (86400.0 * 86400.0)
        e = float(sat.get("eccentricity") or 0.0)
        inc = float(sat["inclination"]) * D2R
        raan0 = float(sat["ra_of_asc_node"]) * D2R
        argp0 = float(sat["arg_of_pericenter"]) * D2R
        ma0 = float(sat["mean_anomaly"]) * D2R
    except (KeyError, TypeError, ValueError):
        return None
    a = (MU / (n0 * n0)) ** (1.0 / 3.0)
    p = a * (1.0 - e * e)
    if p <= 0:
        return None
    cos_i, sin_i = math.cos(inc), math.sin(inc)
    factor = 1.5 * J2 * n0 * ((RE / p) ** 2)
    raan_dot = -factor * cos_i
    argp_dot = 0.5 * factor * (5.0 * cos_i * cos_i - 1.0)
    ma_dot = n0 + 0.5 * factor * math.sqrt(max(0.0, 1.0 - e * e)) * (3.0 * cos_i * cos_i - 1.0)
    return {
        "epoch_s": epoch_s, "n_dot": n_dot, "e": e, "cos_i": cos_i, "sin_i": sin_i,
        "raan0": raan0, "argp0": argp0, "ma0": ma0, "a": a,
        "raan_dot": raan_dot, "argp_dot": argp_dot, "ma_dot": ma_dot,
    }


def _ecef_to_alt_km(x, y, z):
    rho = math.hypot(x, y)
    phi = math.atan2(z, rho * (1.0 - E2))
    for _ in range(4):
        s = math.sin(phi)
        n = RE / math.sqrt(1.0 - E2 * s * s)
        phi = math.atan2(z + E2 * n * s, rho)
    s, c = math.sin(phi), math.cos(phi)
    n = RE / math.sqrt(1.0 - E2 * s * s)
    if abs(c) > 1e-6:
        return rho / c - n
    return abs(z) / max(1e-9, abs(s)) - n * (1.0 - E2)


def _propagate_sat(sat, prep, unix_s, obs):
    dt = float(unix_s) - prep["epoch_s"]
    m = _mod2pi(prep["ma0"] + prep["ma_dot"] * dt + 0.5 * prep["n_dot"] * dt * dt)
    e = prep["e"]
    ea = m + e * math.sin(m)
    for _ in range(5):
        de = (ea - e * math.sin(ea) - m) / (1.0 - e * math.cos(ea))
        ea -= de
        if abs(de) < 1e-11:
            break
    sin_e, cos_e = math.sin(ea), math.cos(ea)
    sq = math.sqrt(max(0.0, 1.0 - e * e))
    a = prep["a"]
    r = a * (1.0 - e * cos_e)
    xo = a * (cos_e - e)
    yo = a * sq * sin_e

    raan = prep["raan0"] + prep["raan_dot"] * dt
    argp = prep["argp0"] + prep["argp_dot"] * dt
    co, so = math.cos(raan), math.sin(raan)
    cw, sw = math.cos(argp), math.sin(argp)
    cos_i, sin_i = prep["cos_i"], prep["sin_i"]

    px = co * cw - so * sw * cos_i
    py = so * cw + co * sw * cos_i
    pz = sw * sin_i
    qx = -co * sw - so * cw * cos_i
    qy = -so * sw + co * cw * cos_i
    qz = cw * sin_i

    x_eci = px * xo + qx * yo
    y_eci = py * xo + qy * yo
    z_eci = pz * xo + qz * yo

    jd = _julian_date(unix_s)
    th = _gmst_rad(jd)
    ct, st = math.cos(th), math.sin(th)
    x_ecef = ct * x_eci + st * y_eci
    y_ecef = -st * x_eci + ct * y_eci
    z_ecef = z_eci

    dx, dy, dz = x_ecef - obs["x"], y_ecef - obs["y"], z_ecef - obs["z"]
    east = -obs["s_lam"] * dx + obs["c_lam"] * dy
    north = -obs["s_phi"] * obs["c_lam"] * dx - obs["s_phi"] * obs["s_lam"] * dy + obs["c_phi"] * dz
    up = obs["c_phi"] * obs["c_lam"] * dx + obs["c_phi"] * obs["s_lam"] * dy + obs["s_phi"] * dz
    range_km = math.sqrt(east * east + north * north + up * up)
    el = math.asin(max(-1.0, min(1.0, up / max(1e-9, range_km)))) * R2D
    az = _norm360(math.atan2(east, north) * R2D)

    sx, sy, sz = _sun_unit_eci(jd)
    dot = x_eci * sx + y_eci * sy + z_eci * sz
    sunlit = True
    if dot < 0.0:
        perp_sq = max(0.0, (x_eci * x_eci + y_eci * y_eci + z_eci * z_eci) - dot * dot)
        sunlit = perp_sq > SHADOW_RE * SHADOW_RE
    sun_el = _sun_el_obs(jd, obs)
    dark_sky = sun_el < -4.0
    alt_km = _ecef_to_alt_km(x_ecef, y_ecef, z_ecef)
    speed_kms = math.sqrt(max(0.0, MU * (2.0 / max(1.0, r) - 1.0 / a)))
    return {
        "id": sat.get("id"),
        "name": sat.get("name") or "",
        "full_name": sat.get("full_name") or sat.get("name") or "",
        "az_deg": round(az, 1),
        "el_deg": round(el, 1),
        "dir": compass_dir(az),
        "alt_km": round(alt_km),
        "speed_kms": round(speed_kms, 2),
        "sunlit": sunlit,
        "dark_sky": dark_sky,
        "visible": sunlit and dark_sky and el >= 0.0,
        "above_horizon": el >= 0.0,
    }


def predict_satellite_passes(sats, lat, lon, elev_m, now_s, hours=24, min_el=12.0):
    """Return currently overhead satellites and upcoming passes over the next `hours`."""
    if not isinstance(sats, list) or not sats:
        return [], []
    obs = _observer_ecef(lat, lon, elev_m)
    now_f = float(now_s)
    end_s = now_f + float(hours) * 3600.0
    step_s = 45.0
    live = []
    passes = []

    for sat in sats:
        prep = _prepare_sat(sat)
        if not prep:
            continue
        cur = _propagate_sat(sat, prep, now_f, obs)
        if cur["above_horizon"]:
            live.append(cur)

        in_pass = False
        pass_start = now_f
        max_el = -90.0
        peak_s = now_f
        t = now_f - 600.0
        while t <= end_s:
            p = _propagate_sat(sat, prep, t, obs)
            if p["el_deg"] >= 0.0:
                if not in_pass:
                    in_pass = True
                    pass_start = t
                    max_el = p["el_deg"]
                    peak_s = t
                elif p["el_deg"] > max_el:
                    max_el = p["el_deg"]
                    peak_s = t
            elif in_pass:
                pass_end = t
                in_pass = False
                if pass_end > now_f and max_el >= min_el:
                    refined = _refine_pass(sat, prep, pass_start, peak_s, pass_end, now_f, obs)
                    if refined:
                        passes.append(refined)
            t += step_s

    passes.sort(key=lambda x: (not x["in_progress"], not x["visible"], x["rise_unix_s"]))
    return live, passes


def _refine_pass(sat, prep, rough_start, rough_peak, rough_end, now_s, obs):
    rise_s, set_s, peak_s = rough_start, rough_end, rough_peak
    rise_az, set_az = 0.0, 0.0
    max_el = -90.0
    peak_p = None

    t = rough_start - 45.0
    while t <= rough_start + 45.0:
        p = _propagate_sat(sat, prep, t, obs)
        if p["el_deg"] >= 0.0:
            rise_s, rise_az = t, p["az_deg"]
            break
        t += 10.0

    t = rough_peak - 45.0
    while t <= rough_peak + 45.0:
        p = _propagate_sat(sat, prep, t, obs)
        if p["el_deg"] > max_el:
            max_el, peak_s, peak_p = p["el_deg"], t, p
        t += 10.0

    t = rough_end + 45.0
    while t >= rough_end - 45.0:
        p = _propagate_sat(sat, prep, t, obs)
        if p["el_deg"] >= 0.0:
            set_s, set_az = t, p["az_deg"]
            break
        t -= 10.0

    if not peak_p:
        return None
    return {
        "id": sat.get("id"),
        "name": sat.get("name") or "",
        "full_name": sat.get("full_name") or sat.get("name") or "",
        "rise_unix_s": round(rise_s),
        "rise_utc": _iso_utc(rise_s),
        "peak_utc": _iso_utc(peak_s),
        "in_min": max(0, round((rise_s - now_s) / 60.0)),
        "duration_min": max(1, round((set_s - rise_s) / 60.0)),
        "rise_dir": compass_dir(rise_az),
        "peak_dir": compass_dir(peak_p["az_deg"]),
        "set_dir": compass_dir(set_az),
        "max_el_deg": round(max_el),
        "alt_km": peak_p["alt_km"],
        "sunlit": peak_p["sunlit"],
        "dark_sky": peak_p["dark_sky"],
        "visible": bool(peak_p["sunlit"] and peak_p["dark_sky"]),
        "in_progress": rise_s <= now_s <= set_s,
    }


def build_sky_report(lat, lon, elev_m=200.0, unix_s=None, sats=None, sat_hours=24):
    """Compute a complete Sky Tonight observatory snapshot + human-readable summary."""
    import time as _time
    now_s = float(_time.time() if unix_s is None else unix_s)
    d = _to_days(now_s)

    sun = sun_position(lat, lon, now_s)
    sun_lon = sun.pop("_lon")
    next_sun = next_sun_crossing(lat, lon, now_s, -0.833)
    moon = moon_position(lat, lon, now_s, sun_lon=sun_lon)
    planets = planet_positions(lat, lon, now_s, sun_lon=sun_lon)
    showers = meteor_showers(lat, lon, now_s)

    # Evaluate stars & constellations
    star_pos = {}
    for sid, st in STARS.items():
        az, el = ra_dec_to_az_el(st["ra"] * 15.0, st["dec"], lat, lon, d)
        star_pos[sid] = {
            "id": sid, "name": st["name"], "mag": st["mag"],
            "az_deg": round(az, 1), "el_deg": round(el, 1), "dir": compass_dir(az),
            "beacon": bool(st.get("beacon")), "cluster": bool(st.get("cluster")),
            "tip": st.get("tip") or "",
        }

    constellations = []
    for c in CONSTELLATIONS:
        sin_s = cos_s = el_s = 0.0
        vis_n = 0
        for sid in c["stars"]:
            sp = star_pos.get(sid)
            if sp and sp["el_deg"] > 0.0:
                sin_s += math.sin(sp["az_deg"] * D2R)
                cos_s += math.cos(sp["az_deg"] * D2R)
                el_s += sp["el_deg"]
                vis_n += 1
        c_az = _norm360(math.atan2(sin_s, cos_s) * R2D) if vis_n else 0.0
        c_el = (el_s / vis_n) if vis_n else -90.0
        if c_el >= 15.0 and vis_n >= 3:
            constellations.append({
                "id": c["id"], "name": c["name"], "note": c["note"],
                "az_deg": round(c_az, 1), "el_deg": round(c_el, 1), "dir": compass_dir(c_az),
                "visible_stars": vis_n, "total_stars": len(c["stars"]),
            })
    constellations.sort(key=lambda x: -x["el_deg"])

    bright_stars = [
        {
            "name": sp["name"], "mag": sp["mag"], "az_deg": sp["az_deg"],
            "el_deg": sp["el_deg"], "dir": sp["dir"],
            "kind": "cluster" if sp["cluster"] else "star", "tip": sp["tip"],
        }
        for sp in star_pos.values()
        if sp["beacon"] and sp["el_deg"] >= 15.0
    ]
    bright_stars.sort(key=lambda x: x["mag"])

    live_sats, sat_passes = predict_satellite_passes(sats or [], lat, lon, elev_m, now_s, hours=sat_hours, min_el=12.0)

    # Human-readable report text
    is_dark = bool(sun["phase"]["dark"])
    next_str = f" | next {next_sun['kind']} in {next_sun['in_min']} min ({next_sun['utc']})" if next_sun else ""
    lines = [
        f"Sky Tonight ({_iso_utc(now_s)}): {sun['phase']['label']} (Sun {sun['el_deg']} deg {sun['dir']}{next_str})",
    ]
    if moon["above_horizon"]:
        lines.append(f"Moon: {moon['phase_name']} ({moon['illumination_pct']}% lit), up {moon['el_deg']} deg {moon['dir']}.")
    else:
        lines.append(f"Moon: {moon['phase_name']} ({moon['illumination_pct']}% lit), below horizon (dark skies).")

    vis_planets = sorted([p for p in planets if p["visible_now"]], key=lambda x: -x["el_deg"])
    if vis_planets:
        lines.append("Planets visible now:")
        for p in vis_planets:
            after_note = " (visible after dark)" if (not is_dark and p["id"] != "venus") else ""
            lines.append(f"- {p['name']}: {p['el_deg']} deg {p['dir']} ({p['dist_au']} AU){after_note} — {p['note']}")
    else:
        lines.append("Planets visible right now: none clearly above horizon & away from Sun.")

    if showers:
        lines.append("Meteor showers (active / upcoming):")
        for sh in showers[:4]:
            tag = sh["status"].upper()
            rad = f"radiant {sh['radiant_dir']} {sh['radiant_el_deg']} deg" if sh["radiant_up"] else f"radiant {sh['radiant_dir']} (below horizon now)"
            lines.append(f"- {sh['name']} [{tag}, peak {sh['peak_date']}, up to ~{sh['zhr']}/hr, {sh['speed_kms']} km/s]: {rad} — {sh['tip']}")
    else:
        lines.append("Meteor showers: no major showers active or peaking in the next 45 days.")

    if constellations:
        lines.append("High constellations right now: " + ", ".join(f"{c['name']} ({round(c['el_deg'])} deg {c['dir']})" for c in constellations[:4]))
    if bright_stars:
        lines.append("Brightest stars/clusters up: " + ", ".join(f"{s['name']} ({round(s['el_deg'])} deg {s['dir']})" for s in bright_stars[:4]))

    if live_sats:
        lines.append("Satellites overhead right now:")
        for s in live_sats:
            vis = "VISIBLE (sunlit against dark sky)" if s["visible"] else ("daytime pass" if s["sunlit"] else "in Earth shadow")
            lines.append(f"- {s['name']} ({s['full_name']}): {s['el_deg']} deg {s['dir']}, {s['alt_km']} km — {vis}")
    if sat_passes:
        lines.append(f"Upcoming satellite passes (next {sat_hours}h):")
        for ps in sat_passes[:5]:
            vis = "VISIBLE naked-eye" if ps["visible"] else ("eclipsed" if ps["dark_sky"] else "daytime")
            lines.append(
                f"- {ps['name']} at {ps['rise_utc']} (in {ps['in_min']} min): peak {ps['max_el_deg']} deg {ps['peak_dir']} "
                f"({ps['rise_dir']}->{ps['set_dir']}, ~{ps['duration_min']}m) — {vis}"
            )

    structured = {
        "timestamp_utc": _iso_utc(now_s),
        "sun": sun,
        "next_sun_event": next_sun,
        "moon": moon,
        "planets": planets,
        "visible_planets": vis_planets,
        "meteor_showers": showers,
        "constellations": constellations[:6],
        "bright_stars": bright_stars[:6],
        "satellites_overhead": live_sats,
        "satellite_passes": sat_passes[:8],
    }
    return "\n".join(lines), structured
