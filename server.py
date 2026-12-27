"""Overhead flights: tiny stdlib server. Caches free ADS-B feeds, serves the page, keeps the watch list."""
import html as html_lib, ipaddress, itertools, json, math, os, re, signal, threading, time, uuid, urllib.parse, urllib.request, urllib.error
try:
    import fcntl as _fcntl
except ImportError:
    _fcntl = None
try:
    from zoneinfo import ZoneInfo as _ZoneInfo, ZoneInfoNotFoundError as _ZoneInfoNotFoundError, available_timezones as _available_timezones
except ImportError:
    _ZoneInfo = None
    _ZoneInfoNotFoundError = KeyError
    _available_timezones = lambda: set()
import airspace as airspace_lib, airport_wait as airport_wait_lib, dfw_flow, http_pool, mcp_server as mcp_lib, owners as owners_lib, routes as routes_lib, satellites as satellites_lib, weather_alerts as weather_alerts_lib
from collections import deque
from contextlib import contextmanager
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from pathlib import Path


def log(msg):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), msg, flush=True)


def read_secret_env(name, env=None):
    """Read a secret from <NAME>_FILE (e.g. Docker /run/secrets/...) or <NAME>.

    If both are set, <NAME>_FILE wins. Never logs any secret value.
    """
    src = os.environ if env is None else env
    file_var = f"{name}_FILE"
    path_raw = (src.get(file_var) or "").strip()
    if path_raw:
        try:
            return Path(path_raw).read_text("utf-8").strip()
        except Exception as e:
            fallback = (src.get(name) or "").strip()
            log(
                f"WARNING: {file_var} unreadable ({type(e).__name__}); "
                + (f"falling back to {name}" if fallback else "secret unset")
            )
            return fallback
    return (src.get(name) or "").strip()


@contextmanager
def _file_lock(path):
    """Best-effort advisory POSIX file lock around read-merge-write cache saves."""
    if _fcntl is None:
        yield
        return
    lk = None
    try:
        lock_path = Path(f"{path}.lock")
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        lk = open(lock_path, "a", encoding="utf-8")
        _fcntl.flock(lk.fileno(), _fcntl.LOCK_EX)
    except Exception:
        if lk is not None:
            try:
                lk.close()
            except OSError:
                pass
        lk = None
    try:
        yield
    finally:
        if lk is not None:
            try:
                _fcntl.flock(lk.fileno(), _fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                lk.close()
            except OSError:
                pass


_tmp_seq = itertools.count(1)


def atomic_write_json(path, payload, *, indent=None, mode=None):
    """Write JSON atomically via a unique per-process/thread/write temp file, cleaning up on error."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=indent) if indent is not None else json.dumps(payload)
    tmp = path.parent / f".{path.name}.{os.getpid()}.{threading.get_ident()}.{next(_tmp_seq)}.tmp"
    file_mode = 0o644 if mode is None else mode
    fd = None
    try:
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, file_mode)
        f = os.fdopen(fd, "w", encoding="utf-8")
        fd = None
        with f:
            f.write(text)
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except Exception:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _merge_disk_cache(path, snap, ttl_hit, ttl_miss, max_entries, now=None, key_norm=None):
    """Re-read and merge disk cache entries with in-memory snap so concurrent writers don't wipe each other."""
    now = time.time() if now is None else now
    merged = {}
    try:
        if path.is_file():
            raw = json.loads(path.read_text("utf-8"))
            if isinstance(raw, dict):
                for k, v in raw.items():
                    nk = key_norm(k) if key_norm else k
                    if not nk or not isinstance(v, dict):
                        continue
                    t = float(v.get("t", 0))
                    ttl = ttl_hit if v.get("data") else ttl_miss
                    if now - t <= ttl:
                        merged[nk] = v
    except Exception:
        pass
    for k, v in snap.items():
        if not isinstance(v, dict):
            continue
        t = float(v.get("t", 0))
        ttl = ttl_hit if v.get("data") else ttl_miss
        if now - t > ttl:
            continue
        prev = merged.get(k)
        if prev is None or t >= float(prev.get("t", 0)):
            merged[k] = v
    if len(merged) > max_entries:
        keep = sorted(merged.items(), key=lambda kv: float(kv[1].get("t", 0)), reverse=True)[:max_entries]
        merged = dict(keep)
    return merged


def _require_coord(name):
    raw = os.environ.get(name, "").strip()
    if not raw:
        raise SystemExit(
            f"Missing required environment variable {name}. "
            f"Set HOME_LAT and HOME_LON (e.g. HOME_LAT=40.7128 HOME_LON=-74.0060). See .env.example."
        )
    return float(raw)


HOME_LAT = _require_coord("HOME_LAT")
HOME_LON = _require_coord("HOME_LON")
HOME_ELEV_M = float(os.environ.get("HOME_ELEV_M", "200"))

_IANA_TZ_RE = re.compile(r"^[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+){0,2}$")
_GENERIC_UTC_TZS = frozenset({"utc", "etc/utc", "gmt", "etc/gmt", "etc/gmt+0", "etc/gmt-0", "gmt0", "z"})
_HAS_TZDATA = None


def _validate_iana_tz(raw):
    """Return a validated IANA timezone string, or None if invalid (never raises)."""
    global _HAS_TZDATA
    s = (raw or "").strip()
    if not s or len(s) > 64 or not _IANA_TZ_RE.fullmatch(s):
        return None
    if _ZoneInfo is not None:
        if _HAS_TZDATA is None:
            try:
                _HAS_TZDATA = bool(_available_timezones())
            except Exception:
                _HAS_TZDATA = False
        if _HAS_TZDATA:
            try:
                _ZoneInfo(s)
            except (_ZoneInfoNotFoundError, ValueError, KeyError):
                return None
    return s


def resolve_home_timezone(env=None):
    """Resolve the home IANA timezone from explicit HOME_TZ or non-UTC TZ, else None (browser local time)."""
    src = os.environ if env is None else env
    raw_home = (src.get("HOME_TZ") or "").strip()
    if raw_home:
        valid = _validate_iana_tz(raw_home)
        if valid:
            return valid
        log(f"WARNING: HOME_TZ ignored invalid timezone {repr(raw_home)[:64]}")
    raw_tz = (src.get("TZ") or "").strip()
    if raw_tz and raw_tz.lower() not in _GENERIC_UTC_TZS:
        valid = _validate_iana_tz(raw_tz)
        if valid:
            return valid
        log(f"WARNING: TZ ignored invalid timezone {repr(raw_tz)[:64]}")
    return None


HOME_TZ = resolve_home_timezone(os.environ)
DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))
STATIC = Path(__file__).parent / "static"
LOCAL_ADSB_URL = os.environ.get("LOCAL_ADSB_URL", "").strip()
LOCAL_ADSB_ONLY = os.environ.get("LOCAL_ADSB_ONLY", "0").strip().lower() in ("1", "true", "yes")
ADSB_LOL_API_KEY = read_secret_env("ADSB_LOL_API_KEY")


def default_poll_sec(env, local_adsb_url=""):
    """Pick a gentle 10s default for shared public feeds, or fast 2s for a local receiver."""
    raw = (env.get("POLL_SEC") or "").strip()
    if raw:
        return max(1.0, float(raw))
    return 2.0 if (local_adsb_url or "").strip() else 10.0


POLL_BASE_SEC = default_poll_sec(os.environ, LOCAL_ADSB_URL)
POLL_MAX_SEC = max(POLL_BASE_SEC, float(os.environ.get("POLL_MAX_SEC", "30")))


def tail_poll_sec(env):
    """Fast shared poll interval while a Tail View session is open (default 2 s, never below 1 s)."""
    try:
        raw = float((env.get("TAIL_POLL_SEC") or "").strip() or "2.0")
    except ValueError:
        raw = 2.0
    if not math.isfinite(raw):
        raw = 2.0
    return max(1.0, raw)


TAIL_POLL_SEC = tail_poll_sec(os.environ)
TAIL_LEASE_TTL_SEC = 20.0     # a lease lapses this long after its last heartbeat
TAIL_LEASE_MAX = 64           # bounded number of concurrent Tail View leases
TAIL_LEASE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
FETCH_RADIUS_MI = float(os.environ.get("FETCH_RADIUS_MI", "70"))
DEFAULT_RADIUS_MI = float(os.environ.get("DEFAULT_RADIUS_MI", "25"))
OVERHEAD_RADIUS_MI = float(os.environ.get("OVERHEAD_RADIUS_MI", "3.5"))
OVERHEAD_TTL_SEC = float(os.environ.get("OVERHEAD_TTL_SEC", "1800"))
OVERHEAD_MAX = 40
ROUTE_MEM_MAX = int(os.environ.get("ROUTE_MEM_MAX", "2000"))
OWNER_MEM_MAX = int(os.environ.get("OWNER_MEM_MAX", str(owners_lib.MEM_MAX)))
START_TIME = time.time()
PORT = int(os.environ.get("PORT", "8080"))
_HOST_RE = re.compile(
    r"^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*"
    r"|\[[0-9A-Fa-f:]+\])(?::(\d{1,5}))?$"
)


def valid_host(raw):
    """Validate a hostname[:port] value; reject spaces, quotes, angle brackets, slashes, or bad ports."""
    if not isinstance(raw, str) or not raw or len(raw) > 253:
        return ""
    if any(c.isspace() or c in "\"'<>/\\" for c in raw):
        return ""
    m = _HOST_RE.fullmatch(raw)
    if not m:
        return ""
    if m.group(1) is not None and not (1 <= int(m.group(1)) <= 65535):
        return ""
    return raw


def parse_public_base_url(raw):
    """Parse an optional PUBLIC_BASE_URL (e.g. https://example.com); returns '' if unset or invalid."""
    s = (raw or "").strip().rstrip("/")
    if not s or any(c.isspace() or c in "\"'<>" for c in s):
        return ""
    u = urllib.parse.urlsplit(s)
    if u.scheme.lower() not in ("http", "https") or u.username or u.password or u.query or u.fragment or u.path:
        return ""
    host = valid_host(u.netloc)
    return f"{u.scheme.lower()}://{host}" if host else ""


def _env_flag_default_on(name):
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return True
    return raw.strip().lower() not in ("0", "false", "no", "off")


READ_ONLY = os.environ.get("READ_ONLY", "0").strip().lower() in ("1", "true", "yes")
DEMO_MODE = os.environ.get("DEMO_MODE", "0").strip().lower() in ("1", "true", "yes")
# Tail View and Airspace Zones are graduated ON by default (including in DEMO_MODE, where Tail View is locked to 10s
# and /api/tail-lease stays hard-blocked). Keep backwards-compatible opt-out via TAIL_VIEW_ENABLED=0 / AIRSPACE_ENABLED=0.
TAIL_VIEW_ENABLED = _env_flag_default_on("TAIL_VIEW_ENABLED")
AIRSPACE_ENABLED = _env_flag_default_on("AIRSPACE_ENABLED")
# Experimental built-in MCP endpoint (POST /mcp): opt-in via MCP_ENABLED=1, always off in DEMO_MODE.
MCP_ENABLED = os.environ.get("MCP_ENABLED", "0").strip().lower() in ("1", "true", "yes")
MCP_TOKEN = read_secret_env("MCP_TOKEN")
DEMO_AIRSPACE_RADIUS_DEG = 3.0
TRUST_PROXY = os.environ.get("TRUST_PROXY", "0").strip().lower() in ("1", "true", "yes")
MCP_ALLOWED_HOSTS = mcp_lib.parse_allowed_hosts(os.environ.get("MCP_ALLOWED_HOSTS", ""))
MCP_RATE_LIMITER = mcp_lib.McpRateLimiter(
    max_per_min=int(os.environ.get("MCP_RATE_LIMIT_PER_MIN", str(mcp_lib.DEFAULT_RATE_LIMIT_PER_MIN)) or mcp_lib.DEFAULT_RATE_LIMIT_PER_MIN),
    heavy_max_per_min=int(os.environ.get("MCP_HEAVY_RATE_LIMIT_PER_MIN", str(mcp_lib.DEFAULT_HEAVY_RATE_LIMIT_PER_MIN)) or mcp_lib.DEFAULT_HEAVY_RATE_LIMIT_PER_MIN),
)


def tail_view_enabled():
    """Return True when Tail View is enabled (ON by default; opt out with TAIL_VIEW_ENABLED=0)."""
    return bool(TAIL_VIEW_ENABLED)


def airspace_enabled():
    """Return True when Airspace Zones is enabled (ON by default; opt out with AIRSPACE_ENABLED=0)."""
    return bool(AIRSPACE_ENABLED)


def mcp_enabled():
    """Return True when the experimental /mcp endpoint is enabled (opt-in; always off in DEMO_MODE)."""
    return bool(MCP_ENABLED and not DEMO_MODE)


def clip_demo_airspace_bbox(bbox):
    """In DEMO_MODE, bound /api/airspace requests to a fixed window around HOME_LAT/HOME_LON to prevent
    per-visitor upstream FAA cache-busting DoS. Returns clipped (w, s, e, n) or None when outside demo area."""
    w, s, e, n = bbox
    dw = max(-180.0, HOME_LON - DEMO_AIRSPACE_RADIUS_DEG)
    de = min(180.0, HOME_LON + DEMO_AIRSPACE_RADIUS_DEG)
    ds = max(-90.0, HOME_LAT - DEMO_AIRSPACE_RADIUS_DEG)
    dn = min(90.0, HOME_LAT + DEMO_AIRSPACE_RADIUS_DEG)
    if e <= dw or w >= de or n <= ds or s >= dn:
        return None
    cw, cs, ce, cn = max(w, dw), max(s, ds), min(e, de), min(n, dn)
    if ce <= cw or cn <= cs:
        return None
    return (cw, cs, ce, cn)
_RAW_PUBLIC_BASE_URL = os.environ.get("PUBLIC_BASE_URL", "").strip()
PUBLIC_BASE_URL = parse_public_base_url(_RAW_PUBLIC_BASE_URL)
DEMO_ACK_VERSION = "2026-12-14"
DEMO_REPO_URL = "https://github.com/jashsanghvi9/OverMyHouse-Live"


def parse_units(raw):
    return "metric" if (raw or "").strip().lower() in ("metric", "si", "km") else "imperial"


def is_us_nexrad_coverage(lat, lon):
    return 18.0 <= lat <= 72.0 and -170.0 <= lon <= -64.0


def parse_radar_provider(raw, lat, lon):
    val = (raw or "auto").strip().lower()
    if val in ("rainviewer", "global", "rv"):
        return "rainviewer"
    if val in ("nexrad", "us", "iem"):
        return "nexrad"
    return "nexrad" if is_us_nexrad_coverage(lat, lon) else "rainviewer"


UNITS = parse_units(os.environ.get("UNITS", "imperial"))
RADAR_DEFAULT = parse_radar_provider(os.environ.get("RADAR_PROVIDER", "auto"), HOME_LAT, HOME_LON)
RAINVIEWER_URL = "https://api.rainviewer.com/public/weather-maps.json"
RAINVIEWER_HOST = "https://tilecache.rainviewer.com"
RAINVIEWER_TTL_SEC = 300
RAINVIEWER_MAX_STALE_SEC = 1800
radar_lock = threading.Lock()
radar_cache = {"t": 0.0, "data": None, "error": None}
HA_PUSH = os.environ.get("HA_PUSH", "0") == "1"
HA_URL = os.environ.get("HA_URL", "")
HA_TOKEN = read_secret_env("HA_TOKEN")
METAR_STATIONS = [s.strip().upper() for s in os.environ.get("METAR_STATIONS", "").split(",") if re.fullmatch(r"[A-Za-z0-9]{3,5}", s.strip())]
SSE_MAX_CLIENTS = int(os.environ.get("SSE_MAX_CLIENTS", "16"))
UA = os.environ.get("APP_USER_AGENT", "overmyhouse-live/3.1.2 (self-hosted home sky observatory)").strip()
DFW_LAT, DFW_LON = dfw_flow.DFW_LAT, dfw_flow.DFW_LON
NM_PER_MI = 0.868976


_world_airports_cache = None


def load_world_airports():
    """Load bundled public-domain world_airports.json (IATA & ICAO lookup)."""
    global _world_airports_cache
    if _world_airports_cache is not None:
        return _world_airports_cache
    by_iata, icao_to_iata = {}, {}
    p = Path(__file__).parent / "world_airports.json"
    if p.is_file():
        try:
            raw = json.loads(p.read_text("utf-8")).get("airports") or {}
            for iata, rec in raw.items():
                if not isinstance(rec, list) or len(rec) < 4:
                    continue
                code = str(iata).strip().upper()
                icao = str(rec[4]).strip().upper() if len(rec) >= 5 and rec[4] else ""
                by_iata[code] = {
                    "code": code,
                    "lat": float(rec[0]),
                    "lon": float(rec[1]),
                    "name": str(rec[2])[:60],
                    "runway_hdg": float(rec[3]) % 360.0 if rec[3] is not None else None,
                    "icao": icao,
                }
                if icao:
                    icao_to_iata[icao] = code
        except Exception:
            pass
    _world_airports_cache = (by_iata, icao_to_iata)
    return _world_airports_cache


def lookup_world_airport(code):
    """Find a bundled major airport by 3-letter IATA (e.g. LHR) or 4-letter ICAO (e.g. EGLL)."""
    key = (code or "").strip().upper()
    if not key:
        return None
    by_iata, icao_to_iata = load_world_airports()
    if key in by_iata:
        return dict(by_iata[key])
    iata = icao_to_iata.get(key)
    return dict(by_iata[iata]) if iata and iata in by_iata else None


MAX_HOME_AIRPORTS = 5
MAX_HOME_AIRPORT_RADIUS_MI = 60.0


def build_hubs_config(env, home_lat, home_lon):
    """Build up to MAX_HOME_AIRPORTS local-metro home-airport configs (within 60 mi of home) from env vars.
    HOME_AIRPORT_CODE accepts a single code or comma-separated IATA/ICAO codes (e.g. JFK,LGA,EWR).
    Optional HOME_AIRPORT_LAT/LON/NAME/RUNWAY_HDG overrides apply to the first (primary) hub."""
    raw_code = (env.get("HOME_AIRPORT_CODE") or "").strip().upper()
    if raw_code in ("NONE", "OFF", "0", "FALSE"):
        return [], {}
    if raw_code:
        tokens = [t.strip() for t in raw_code.split(",") if t.strip()]
        if not tokens or (len(tokens) == 1 and tokens[0] in ("NONE", "OFF", "0", "FALSE")):
            return [], {}
        raw_elev = (env.get("HOME_ELEV_M") or "").strip()
        try:
            elev_m = float(raw_elev) if raw_elev else 200.0
            elev_ft = round(elev_m * 3.28084) if math.isfinite(elev_m) else 0
        except ValueError:
            elev_ft = 0
        lat_s = (env.get("HOME_AIRPORT_LAT") or "").strip()
        lon_s = (env.get("HOME_AIRPORT_LON") or "").strip()
        name_ovr = (env.get("HOME_AIRPORT_NAME") or "").strip()
        hdg_s = (env.get("HOME_AIRPORT_RUNWAY_HDG") or "").strip()
        hubs = []
        seen = set()
        airports = {}
        for idx, tok in enumerate(tokens):
            if len(hubs) >= MAX_HOME_AIRPORTS:
                break
            is_primary = (idx == 0)
            if tok in ("DFW", "KDFW") and (not is_primary or (not lat_s and not lon_s)):
                dist_mi = dfw_flow._haversine_mi(home_lat, home_lon, DFW_LAT, DFW_LON)
                if dist_mi > MAX_HOME_AIRPORT_RADIUS_MI:
                    log(f"HOME_AIRPORT_CODE: skipping DFW ({dist_mi:.0f} mi > {MAX_HOME_AIRPORT_RADIUS_MI:.0f} mi local-sky limit)")
                    continue
                hub = dict(dfw_flow.DFW_HUB)
                hub["icao"] = "KDFW"
                if is_primary and name_ovr:
                    hub["name"] = name_ovr[:60]
                if is_primary and hdg_s:
                    hub["runway_hdg"] = float(hdg_s) % 360.0
                if hub["code"] in seen:
                    continue
                seen.add(hub["code"])
                hubs.append(hub)
                airports[hub["code"]] = (hub["lat"], hub["lon"], hub["name"])
                if len(tokens) == 1:
                    airports["DAL"] = (32.8471, -96.8518, "Dallas Love")
                continue
            preset = lookup_world_airport(tok)
            if is_primary and lat_s and lon_s:
                lat, lon = float(lat_s), float(lon_s)
            elif preset is not None:
                lat, lon = preset["lat"], preset["lon"]
            else:
                continue
            code = (preset["code"] if preset else tok)[:5]
            dist_mi = dfw_flow._haversine_mi(home_lat, home_lon, lat, lon)
            if dist_mi > MAX_HOME_AIRPORT_RADIUS_MI:
                log(f"HOME_AIRPORT_CODE: skipping {code} ({dist_mi:.0f} mi > {MAX_HOME_AIRPORT_RADIUS_MI:.0f} mi local-sky limit)")
                continue
            if code in seen:
                continue
            name = (name_ovr if (is_primary and name_ovr) else (preset["name"] if preset else code)).strip()[:60]
            rwy_hdg = (float(hdg_s) % 360.0) if (is_primary and hdg_s) else (preset["runway_hdg"] if preset else None)
            hub = {"code": code, "lat": lat, "lon": lon, "name": name, "runway_hdg": rwy_hdg, "elev_ft": elev_ft}
            if preset and preset.get("icao"):
                hub["icao"] = preset["icao"]
            seen.add(code)
            hubs.append(hub)
            airports[code] = (lat, lon, name)
        return hubs, airports
    # No HOME_AIRPORT_CODE set: auto-enable DFW preset only when HOME_LAT/LON is in the DFW Metroplex
    if dfw_flow._haversine_mi(home_lat, home_lon, DFW_LAT, DFW_LON) <= 60.0:
        dfw = dict(dfw_flow.DFW_HUB)
        dfw["icao"] = "KDFW"
        return [dfw], {
            "DFW": (DFW_LAT, DFW_LON, "Dallas/Fort Worth"),
            "DAL": (32.8471, -96.8518, "Dallas Love"),
        }
    return [], {}


def build_hub_config(env, home_lat, home_lon):
    """Build primary home-airport config from env vars (backwards-compatible wrapper over build_hubs_config)."""
    hubs, airports = build_hubs_config(env, home_lat, home_lon)
    return (hubs[0] if hubs else None), airports


HUBS, AIRPORTS = build_hubs_config(os.environ, HOME_LAT, HOME_LON)
HUB = HUBS[0] if HUBS else None
HELI_TYPES = {"R22", "R44", "R66", "B06", "B407", "B412", "B429", "B505", "B206", "B212", "B222", "EC30", "EC35", "EC45",
              "EC55", "AS50", "AS55", "AS65", "S76", "S92", "UH60", "H60", "AW09", "A109", "A119", "A139", "A169", "A189",
              "MD52", "MD60", "MD90", "H125", "H130", "H135", "H145", "H160", "H175", "H225", "BK17", "EXPL", "B47G", "CH47", "V22"}
HEAVY_TYPES = {"B744", "B748", "B762", "B763", "B764", "B772", "B773", "B77L", "B77W", "B788", "B789", "B78X",
               "A332", "A333", "A338", "A339", "A342", "A343", "A345", "A346", "A359", "A35K", "A388", "MD11", "DC10", "C5M", "C17"}
MIL_TYPES = {"C130", "C30J", "C17", "C5M", "K35R", "KC46", "T38", "T6", "T45", "F16", "F18", "F18H", "F18S", "F35",
             "P8", "V22", "UH60", "H60", "CH47", "B52", "B1", "E3CF", "E6", "C40", "C32", "C37", "C21", "U2", "A10"}
MIL_PREFIXES = ("RCH", "SAM", "CNV", "PAT", "REACH", "SPAR", "EXEC", "AF1", "NAVY", "ARMY", "USAF", "COAST", "TEXAN", "VIPER", "HAWK")
BIZ_TYPES = {"C25A", "C25B", "C25C", "C25M", "C500", "C501", "C510", "C525", "C550", "C560", "C56X", "C650", "C680",
             "C68A", "C700", "C750", "CL30", "CL35", "CL60", "GLEX", "GL5T", "GL7T", "GLF2", "GLF3", "GLF4", "GLF5",
             "GLF6", "G150", "G280", "GA5C", "GA6C", "E50P", "E55P", "E545", "E550", "LJ31", "LJ35", "LJ40", "LJ45",
             "LJ60", "LJ75", "H25B", "H25C", "HA4T", "BE40", "PRM1", "FA10", "FA20", "FA50", "FA7X", "FA8X", "F900",
             "F2TH", "HDJT", "SF50", "PC24", "EA50"}
BIZ_OPERATORS = {"EJA", "EJM", "LXJ", "XOJ", "VJA", "TWY", "JTL", "WUP", "DPJ", "FLX", "NJE", "PJI", "KOW", "JSX"}
EMERGENCY_SQUAWKS = {"7700", "7600", "7500"}
IATA_TO_ICAO = {
    "AA": "AAL", "UA": "UAL", "DL": "DAL", "WN": "SWA", "NK": "NKS", "F9": "FFT", "B6": "JBU", "AS": "ASA",
    "HA": "HAL", "G4": "AAY", "SY": "SCX", "AC": "ACA", "WS": "WJA", "BA": "BAW", "VS": "VIR", "LH": "DLH",
    "AF": "AFR", "KL": "KLM", "EK": "UAE", "QR": "QTR", "EY": "ETD", "TK": "THY", "AM": "AMX", "AV": "AVA",
    "CM": "CMP", "LA": "LAN", "JL": "JAL", "NH": "ANA", "KE": "KAL", "OZ": "AAR", "CX": "CPA", "SQ": "SIA",
    "QF": "QFA", "AI": "AIC", "EI": "EIN", "IB": "IBE", "LX": "SWR", "OS": "AUA", "SK": "SAS", "AY": "FIN",
    "TP": "TAP", "VY": "VLG", "FR": "RYR", "U2": "EZY", "MX": "MXY", "Y4": "VOI", "VB": "VIV", "AR": "ARG",
    "CA": "CCA", "MU": "CES", "CZ": "CSN", "BR": "EVA", "CI": "CAL", "ET": "ETH", "SV": "SVA", "MS": "MSR",
    "9K": "KAP", "OO": "SKW", "YX": "RPA", "MQ": "ENY", "9E": "EDV", "QX": "QXE", "YV": "ASH", "ZW": "AWI",
    "G7": "GJS", "C5": "UCA", "EV": "ASQ", "PT": "PDT", "AX": "LOF", "5X": "UPS", "FX": "FDX", "3S": "GEC",
}

SOURCES = [
    ("adsb.lol", "https://api.adsb.lol/v2", "ac",
     lambda b, la, lo, nm: f"{b}/point/{la}/{lo}/{nm}",
     {"callsign": "{b}/callsign/{v}", "hex": "{b}/hex/{v}", "reg": "{b}/reg/{v}"}),
    ("adsb.fi", "https://opendata.adsb.fi/api/v2", "aircraft",
     lambda b, la, lo, nm: f"{b}/lat/{la}/lon/{lo}/dist/{nm}",
     {"callsign": "{b}/callsign/{v}", "hex": "{b}/hex/{v}", "reg": "{b}/registration/{v}"}),
    ("airplanes.live", "https://api.airplanes.live/v2", "ac",
     lambda b, la, lo, nm: f"{b}/point/{la}/{lo}/{nm}",
     {"callsign": "{b}/callsign/{v}", "hex": "{b}/hex/{v}", "reg": "{b}/reg/{v}"}),
]


def order_sources(sources, lol_api_key):
    """Public feed priority. With an adsb.lol API key, adsb.lol stays first. Without a key, adsb.fi goes
    first so fresh starts do not burn adsb.lol's free per-IP daily quota; adsb.lol stays available as a
    fallback. Relative order of the other feeds is preserved."""
    srcs = list(sources)
    if lol_api_key:
        return srcs
    fi = [x for x in srcs if x[0] == "adsb.fi"]
    return fi + [x for x in srcs if x[0] != "adsb.fi"]


SOURCES = order_sources(SOURCES, ADSB_LOL_API_KEY)
FEED_429_COOLDOWN_SEC = 300.0   # a feed that answered HTTP 429 is skipped this long (then retried)
feed_cooldown_until = {}       # feed name -> time until which it is skipped after an HTTP 429

lock = threading.RLock()
fetch_lock = threading.Lock()
poll_event = threading.Event()
poll_done = threading.Event()
force_refresh = False
state_cond = threading.Condition()
state_ver = 0
sse_clients = 0
watch_life = {}      # watch_id -> {"saw_airborne": bool, "landed_at": float | None}
def infer_all_hub_flows(hubs, wx_stations=None, aircraft=None):
    """Infer runway flow state for every configured home airport (keyed by hub code)."""
    out = {}
    for h in (hubs or ()):
        code = h.get("code")
        if code:
            out[code] = dfw_flow.infer_hub_flow(h, wx_stations, aircraft)
    return out


hub_flows = infer_all_hub_flows(HUBS)
dfw_flow_state = hub_flows.get(HUB["code"]) if HUB else None


def classify_best_hub_approach(lat, lon, alt, gs, track, vr, hubs=None, flows=None, route_to=None, ground=False):
    """Classify an aircraft's approach across all configured home airports and pick the best match."""
    hlist = hubs if hubs is not None else HUBS
    fmap = flows if flows is not None else hub_flows
    if not hlist:
        app = dfw_flow.classify_hub_approach(lat, lon, alt, gs, track, vr, hub=None, flow=None, route_to=route_to, ground=ground)
        return {**app, "app_hub": None}
    if len(hlist) == 1:
        h = hlist[0]
        app = dfw_flow.classify_hub_approach(
            lat, lon, alt, gs, track, vr, hub=h, flow=fmap.get(h["code"]), route_to=route_to, ground=ground
        )
        return {**app, "app_hub": h["code"] if (app["landing_dfw"] or app["toward_dfw"]) else None}
    rt_u = (route_to or "").strip().upper()
    best_app, best_code, best_rank = None, None, None
    primary_app = None
    for idx, h in enumerate(hlist):
        code = h["code"]
        app = dfw_flow.classify_hub_approach(
            lat, lon, alt, gs, track, vr, hub=h, flow=fmap.get(code), route_to=route_to, ground=ground
        )
        if idx == 0:
            primary_app = app
        d = app["d_dfw"] if app["d_dfw"] is not None else 9999.0
        rank = (
            1 if app["landing_dfw"] else 0,
            1 if (rt_u and rt_u == code) else 0,
            1 if app["toward_dfw"] else 0,
            -d,
        )
        if best_rank is None or rank > best_rank:
            best_rank, best_app, best_code = rank, app, code
    if best_app and (best_app["landing_dfw"] or best_app["toward_dfw"]):
        return {**best_app, "app_hub": best_code}
    return {**(primary_app or best_app), "app_hub": None}
cache = {"t": 0.0, "source": None, "ok": False, "aircraft": {}, "error": None}
sdr_stats = {
    "prev_msgs": None, "prev_t": 0.0, "msg_rate": None,
    "max_range_mi": None, "peak_range_mi": None,
    "rssi_best": None, "rssi_avg": None,
    "ac_total": 0, "ac_pos": 0,
}
trails = {}          # hex -> deque[(lat, lon, t)]
overhead_log = []    # recent overhead passes within OVERHEAD_RADIUS_MI (newest/updated tracked in place)
daily_passes = []    # rolling 24h compact overhead pass log for daily stats (max 500 entries)
DAILY_STATS_TTL_SEC = 86400.0
DAILY_STATS_MAX = 500
daily_stats_dirty = False
daily_stats_saved_at = 0.0
lookups = {}         # watch id -> {"t": float, "ac": raw or None}
sticky = 0
poll_now = POLL_BASE_SEC   # current shared poll interval; backs off to 5-10 s on 429 or errors
ok_streak = 0
limited_flag = False
feed_rate_limited = False  # sticky: a 429 backoff is active; cleared once healthy polls recover the interval
tail_leases = {}     # Tail View lease id -> (expiry time, requested interval s); empty = normal POLL_BASE_SEC


if _RAW_PUBLIC_BASE_URL and not PUBLIC_BASE_URL:
    log("WARNING: PUBLIC_BASE_URL is invalid and ignored (expected http:// or https:// hostname[:port], e.g. https://example.com)")


def ensure_data_dir(data_dir=None):
    """Ensure DATA_DIR exists when writable; fail softly so empty/read-only /data never crashes."""
    target = DATA_DIR if data_dir is None else Path(data_dir)
    try:
        target.mkdir(parents=True, exist_ok=True)
        return True
    except OSError as e:
        log(f"data dir {target} unavailable ({type(e).__name__}); running with in-memory caches only")
        return False


last_activity = time.time()


def haversine_mi(la1, lo1, la2, lo2):
    p1, p2 = math.radians(la1), math.radians(la2)
    dphi, dl = p2 - p1, math.radians(lo2 - lo1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(a))


def bearing(la1, lo1, la2, lo2):
    p1, p2, dl = math.radians(la1), math.radians(la2), math.radians(lo2 - lo1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def angdiff(a, b):
    return abs((a - b + 180) % 360 - 180)


def notify_state():
    global state_ver
    with state_cond:
        state_ver += 1
        state_cond.notify_all()


def adsb_headers(url, extra=None):
    """Build outbound HTTP headers, attaching x-api-key ONLY for api.adsb.lol."""
    hdrs = {"User-Agent": UA, "Accept": "application/json"}
    if extra:
        hdrs.update(extra)
    if ADSB_LOL_API_KEY and urllib.parse.urlsplit(url).hostname == "api.adsb.lol":
        hdrs["x-api-key"] = ADSB_LOL_API_KEY
    return hdrs


def http_json(url, timeout=8):
    _, data = http_pool.POOL.request_json(
        url, headers=adsb_headers(url), timeout=timeout
    )
    return data if data is not None else {}


def classify_kind(cat, ac_type, callsign, reg):
    c = (cat or "").upper()
    t = (ac_type or "").upper()
    if c == "A7" or t in HELI_TYPES:
        return "heli"
    if c in ("A4", "A5") or t in HEAVY_TYPES:
        return "heavy"
    if c == "A1" or routes_lib.is_ga(callsign, reg):
        return "ga"
    return "jet"


def is_military(raw, ac_type, callsign):
    db_flags = raw.get("dbFlags")
    if isinstance(db_flags, int) and (db_flags & 1):
        return True
    t = (ac_type or "").upper()
    if t in MIL_TYPES:
        return True
    cs = (callsign or "").upper()
    return any(cs.startswith(p) for p in MIL_PREFIXES)


def is_private_jet(ac_type, callsign):
    t = (ac_type or "").upper()
    if t in BIZ_TYPES:
        return True
    cs = (callsign or "").upper()
    return len(cs) >= 4 and cs[:3] in BIZ_OPERATORS and cs[3].isdigit()


def norm_ac(raw, flow=None, route_to=None):
    lat, lon = raw.get("lat"), raw.get("lon")
    if lat is None or lon is None:
        return None
    alt = raw.get("alt_baro")
    ground = alt == "ground"
    alt = None if ground or not isinstance(alt, (int, float)) else int(alt)
    gs = raw.get("gs")
    track = raw.get("track", raw.get("true_heading"))
    vr = raw.get("baro_rate", raw.get("geom_rate"))
    d_home = haversine_mi(HOME_LAT, HOME_LON, lat, lon)
    if flow is not None and HUB:
        active_flows = {**hub_flows, HUB["code"]: flow}
    else:
        active_flows = hub_flows
    app = classify_best_hub_approach(lat, lon, alt, gs, track, vr, hubs=HUBS, flows=active_flows, route_to=route_to, ground=ground)
    callsign = (raw.get("flight") or "").strip()
    reg = raw.get("r") or ""
    ac_type = raw.get("t") or ""
    category = (raw.get("category") or "").strip().upper()
    squawk = str(raw.get("squawk") or "").strip()
    em = str(raw.get("emergency") or "").strip().lower()
    if em in ("none", ""):
        em = "emergency" if squawk == "7700" else "radio" if squawk == "7600" else "hijack" if squawk == "7500" else ""
    rssi = raw.get("rssi")
    msgs = raw.get("messages")
    mil = is_military(raw, ac_type, callsign)
    biz = (not mil) and is_private_jet(ac_type, callsign)
    return {
        "hex": (raw.get("hex") or "").upper().lstrip("~"),
        "callsign": callsign,
        "reg": reg, "type": ac_type, "category": category,
        "kind": classify_kind(category, ac_type, callsign, reg),
        "mil": mil, "biz": biz,
        "squawk": squawk, "emergency": em,
        "rssi": round(float(rssi), 1) if isinstance(rssi, (int, float)) else None,
        "msgs": int(msgs) if isinstance(msgs, (int, float)) and msgs >= 0 else None,
        "lat": lat, "lon": lon, "alt": alt, "ground": ground,
        "gs": round(gs) if isinstance(gs, (int, float)) else None,
        "track": round(track) if isinstance(track, (int, float)) else None,
        "vrate": int(vr) if isinstance(vr, (int, float)) else None,
        "d_home": round(d_home, 1), "d_dfw": round(app["d_dfw"], 1) if app["d_dfw"] is not None else None,
        "toward_dfw": app["toward_dfw"], "landing_dfw": app["landing_dfw"],
        "dfw_phase": app["phase"], "eta_min": app["eta_min"], "app_hub": app.get("app_hub"),
        "seen_pos": raw.get("seen_pos", 0) or 0,
    }


EXTERNAL_COORD_PAD_MI = 8.0   # compensates for up to ~4.9 mi diagonal offset from 0.1° (~10 km) rounding


def external_query_coords(lat=None, lon=None):
    """Round home coordinates to 0.1° (~10 km) for external ADS-B and METAR provider queries."""
    la = HOME_LAT if lat is None else float(lat)
    lo = HOME_LON if lon is None else float(lon)
    return round(la, 1), round(lo, 1)


def external_fetch_nm(radius_mi=None):
    """Widen external ADS-B fetch radius to keep full exact-home coverage after 0.1° rounding."""
    r_mi = FETCH_RADIUS_MI if radius_mi is None else float(radius_mi)
    return round((r_mi + EXTERNAL_COORD_PAD_MI) * NM_PER_MI)


SDR_MAX_VALID_RANGE_MI = 450.0   # ignore corrupted/bogus ADS-B positions beyond realistic radio horizon


def update_sdr_stats(data, lst, now=None):
    """Compute live Local SDR receiver telemetry (message rate, max/peak range, RSSI summary)."""
    now = time.time() if now is None else float(now)
    raw_msgs = data.get("messages") if isinstance(data, dict) else None
    msgs = int(raw_msgs) if isinstance(raw_msgs, (int, float)) and raw_msgs >= 0 else None
    dists, rssis = [], []
    ac_total = 0
    ac_pos = 0
    for raw in lst:
        if not isinstance(raw, dict):
            continue
        la, lo = raw.get("lat"), raw.get("lon")
        if isinstance(la, (int, float)) and isinstance(lo, (int, float)):
            d_mi = haversine_mi(HOME_LAT, HOME_LON, la, lo)
            if d_mi > SDR_MAX_VALID_RANGE_MI:
                continue
            ac_pos += 1
            dists.append(d_mi)
        ac_total += 1
        r = raw.get("rssi")
        if isinstance(r, (int, float)) and r > -49.0:
            rssis.append(float(r))
    max_r = round(max(dists), 1) if dists else None
    rssi_best = round(max(rssis), 1) if rssis else None
    rssi_avg = round(sum(rssis) / len(rssis), 1) if rssis else None
    with lock:
        rate = sdr_stats["msg_rate"]
        if msgs is not None:
            if sdr_stats["prev_msgs"] is not None:
                dt = now - sdr_stats["prev_t"]
                if dt >= 0.5:
                    if msgs >= sdr_stats["prev_msgs"]:
                        rate = round((msgs - sdr_stats["prev_msgs"]) / dt, 1)
                    else:
                        rate = None
            sdr_stats["prev_msgs"] = msgs
            sdr_stats["prev_t"] = now
        peak = sdr_stats["peak_range_mi"]
        if max_r is not None:
            peak = max_r if peak is None else max(peak, max_r)
        sdr_stats.update(
            msg_rate=rate,
            max_range_mi=max_r,
            peak_range_mi=peak,
            rssi_best=rssi_best,
            rssi_avg=rssi_avg,
            ac_total=ac_total,
            ac_pos=ac_pos,
        )


def sdr_public():
    """Public SDR telemetry snapshot for /api/state (None when using public ADS-B feeds)."""
    if cache["source"] != "local-adsb":
        return None
    return {
        "active": True,
        "msg_rate": sdr_stats["msg_rate"],
        "max_range_mi": sdr_stats["max_range_mi"],
        "peak_range_mi": sdr_stats["peak_range_mi"],
        "rssi_best": sdr_stats["rssi_best"],
        "rssi_avg": sdr_stats["rssi_avg"],
        "ac_total": sdr_stats["ac_total"],
        "ac_pos": sdr_stats["ac_pos"],
    }


def fetch_area():
    global sticky
    global limited_flag
    err = None
    if LOCAL_ADSB_URL:
        try:
            data = http_json(LOCAL_ADSB_URL, timeout=4)
            lst = data.get("aircraft") if isinstance(data, dict) else None
            if not isinstance(lst, list) and isinstance(data, dict):
                lst = data.get("ac")
            if isinstance(lst, list):
                update_sdr_stats(data, lst)
                return "local-adsb", lst
        except Exception as e:
            err = f"local-adsb: {type(e).__name__}"
            if LOCAL_ADSB_ONLY:
                log(f"feed {err} (LOCAL_ADSB_ONLY=1; not falling back to public feeds)")
                raise RuntimeError(err)
            log(f"feed {err}; falling back to public feeds")
    q_lat, q_lon = external_query_coords()
    nm = external_fetch_nm()
    order = [(sticky + i) % len(SOURCES) for i in range(len(SOURCES))]
    t_now = time.time()
    ready = [idx for idx in order if feed_cooldown_until.get(SOURCES[idx][0], 0.0) <= t_now]
    cooling = [idx for idx in order if idx not in ready]
    saw_429 = bool(cooling)   # a feed skipped on its 429 cooldown counts as rate-limited for this poll
    # Feeds on a 429 cooldown are skipped; only if every ready feed fails are they tried as a last resort.
    for idx in ready + cooling:
        name, base, key, point, _ = SOURCES[idx]
        try:
            data = http_json(point(base, f"{q_lat:.1f}", f"{q_lon:.1f}", nm))
            lst = data.get(key)
            if not isinstance(lst, list):
                raise ValueError("unexpected reply")
            sticky = idx
            feed_cooldown_until.pop(name, None)
            # Success: a 429 from another feed on this poll does NOT mark the poll rate-limited.
            return name, lst
        except Exception as e:  # try next feed
            if isinstance(e, urllib.error.HTTPError) and e.code == 429:
                saw_429 = True
                feed_cooldown_until[name] = time.time() + FEED_429_COOLDOWN_SEC
            err = f"{name}: {type(e).__name__}" + (f" {e.code}" if isinstance(e, urllib.error.HTTPError) else "")
            log(f"feed {err}")
    # No feed delivered data: only now does a 429 make the poll count as rate-limited.
    limited_flag = saw_429
    raise RuntimeError(err or "no sources")


def lookup_remote(kind, value):
    for i in range(len(SOURCES)):
        idx = (sticky + i) % len(SOURCES)
        name, base, key, _, paths = SOURCES[idx]
        try:
            data = http_json(paths[kind].format(b=base, v=value), timeout=6)
            lst = data.get(key) or []
            return lst[0] if lst else None
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
        except Exception:
            pass
    return None


# ---- settings (room rotation, shared by every device and the projector) -------
SETTINGS_FILE = DATA_DIR / "settings.json"
settings_lock = threading.Lock()
_settings_cache = {"sig": None, "data": {"rot": 0.0, "toll_pref": "tolls"}}


def _file_sig(path):
    try:
        st = path.stat()
        return (str(path), st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def load_settings():
    with settings_lock:
        sig = _file_sig(SETTINGS_FILE)
        if sig is None:
            _settings_cache.update(sig=None, data={"rot": 0.0, "toll_pref": "tolls"})
            return dict(_settings_cache["data"])
        if sig == _settings_cache["sig"]:
            return dict(_settings_cache["data"])
        try:
            d = json.loads(SETTINGS_FILE.read_text("utf-8"))
            parsed = {"rot": float(d.get("rot", 0)) % 360,
                      "toll_pref": "no_tolls" if d.get("toll_pref") == "no_tolls" else "tolls"}
        except Exception:
            parsed = {"rot": 0.0, "toll_pref": "tolls"}
        _settings_cache.update(sig=sig, data=parsed)
        return dict(parsed)


def save_settings(d):
    with settings_lock:
        atomic_write_json(SETTINGS_FILE, d)
        parsed = {"rot": float(d.get("rot", 0)) % 360,
                  "toll_pref": "no_tolls" if d.get("toll_pref") == "no_tolls" else "tolls"}
        _settings_cache.update(sig=_file_sig(SETTINGS_FILE), data=parsed)
    notify_state()


# ---- drive time to DFW: fetched in-app from a source the user picks once in the UI -------------------
# Providers: "none" (default, panel hidden), "home_assistant" (two sensors, e.g. Waze), "tomtom" (live traffic,
# no Home Assistant needed) and "osrm" (free, no key, no traffic). Config lives in DATA_DIR/drive_config.json
# (mode 0600, never in git or the image). Secrets are write-only: the API reports only whether one is set.
DRIVE_PROVIDERS = ("none", "home_assistant", "tomtom", "osrm")
DRIVE_CONFIG_FILE = DATA_DIR / "drive_config.json"
DRIVE_FILE = DATA_DIR / "drive.json"   # DEPRECATED: legacy file pushed by host/drive_sync.py; read only when provider is "none"
DRIVE_HTTP_TIMEOUT = float(os.environ.get("DRIVE_HTTP_TIMEOUT", "8"))
DRIVE_IDLE_SEC = float(os.environ.get("DRIVE_IDLE_SEC", "1800"))   # metered APIs pause when nobody has viewed the app
DRIVE_STALE_SEC = 900
TOMTOM_URL = "https://api.tomtom.com/routing/1/calculateRoute/{o_lat:.5f},{o_lon:.5f}:{d_lat:.5f},{d_lon:.5f}/json"
ENTITY_RE = re.compile(r"[a-z_][a-z0-9_]{0,63}\.[a-z0-9_]{1,127}")
TOKEN_RE = re.compile(r"[A-Za-z0-9._\-]{8,1024}")
TOMTOM_KEY_RE = re.compile(r"[A-Za-z0-9]{16,64}")
drive_config_lock = threading.Lock()
_drive_config_cache = {"sig": None, "data": None}
drive_wake = threading.Event()
drive = {"t": 0.0, "fetching": False, "source": None, "traffic": False, "tolls": None, "no_tolls": None,
         "plain": None, "updated": None, "provider": "none", "last_attempt": None, "last_error": None}


def drive_config_defaults():
    dest_lat = HUB["lat"] if HUB else HOME_LAT
    dest_lon = HUB["lon"] if HUB else HOME_LON
    return {"provider": "none", "interval_min": 3,
            "origin": {"lat": HOME_LAT, "lon": HOME_LON}, "dest": {"lat": dest_lat, "lon": dest_lon},
            "ha": {"url": "", "token": "", "tolls_entity": "sensor.waze_drive_to_dfw_tolls",
                   "no_tolls_entity": "sensor.waze_drive_to_dfw_no_tolls"},
            "tomtom": {"key": ""}}


def _env_drive_config():
    """Optional env overrides (DRIVE_PROVIDER, DRIVE_HA_URL, DRIVE_HA_TOKEN, DRIVE_TOMTOM_KEY); the UI is the main path."""
    cfg = drive_config_defaults()
    p = os.environ.get("DRIVE_PROVIDER", "").strip()
    if p in DRIVE_PROVIDERS:
        cfg["provider"] = p
    cfg["ha"]["url"] = os.environ.get("DRIVE_HA_URL", "").strip().rstrip("/")
    cfg["ha"]["token"] = read_secret_env("DRIVE_HA_TOKEN")
    cfg["tomtom"]["key"] = read_secret_env("DRIVE_TOMTOM_KEY")
    return cfg


def _valid_url(u):
    from urllib.parse import urlsplit
    if not isinstance(u, str) or len(u) > 200:
        raise ValueError("URL is too long")
    s = urlsplit(u.strip())
    if s.scheme not in ("http", "https") or not s.hostname or s.username or s.password or s.query or s.fragment:
        raise ValueError("URL must look like http://host:8123 or https://host (no login, query or #)")
    return u.strip().rstrip("/")


def _valid_point(p, name):
    lat, lon = float(p["lat"]), float(p["lon"])
    if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError(f"{name} latitude/longitude is out of range")
    return {"lat": round(lat, 5), "lon": round(lon, 5)}


def normalize_drive_config(d, base=None):
    """Validate user input on top of the current config. Blank secrets keep the stored value. Raises ValueError."""
    cfg = json.loads(json.dumps(base or drive_config_defaults()))
    if not isinstance(d, dict):
        raise ValueError("bad request")
    if "provider" in d:
        if d["provider"] not in DRIVE_PROVIDERS:
            raise ValueError("Unknown drive time source")
        cfg["provider"] = d["provider"]
    if "interval_min" in d:
        iv = int(d["interval_min"])
        if not 1 <= iv <= 60:
            raise ValueError("Refresh interval must be 1 to 60 minutes")
        cfg["interval_min"] = iv
    for k in ("origin", "dest"):
        if isinstance(d.get(k), dict):
            cfg[k] = _valid_point(d[k], "Home" if k == "origin" else "Destination")
    ha = d.get("ha") if isinstance(d.get("ha"), dict) else {}
    if "url" in ha:
        cfg["ha"]["url"] = _valid_url(ha["url"]) if str(ha["url"]).strip() else ""
    for k in ("tolls_entity", "no_tolls_entity"):
        if k in ha:
            v = str(ha[k]).strip()
            if v and not ENTITY_RE.fullmatch(v):
                raise ValueError("Entity ids look like sensor.waze_drive_to_dfw_tolls")
            cfg["ha"][k] = v
    if ha.get("clear_token"):
        cfg["ha"]["token"] = ""
    elif str(ha.get("token") or "").strip():
        tok = str(ha["token"]).strip()
        if not TOKEN_RE.fullmatch(tok):
            raise ValueError("That does not look like a Home Assistant long-lived token")
        cfg["ha"]["token"] = tok
    tt = d.get("tomtom") if isinstance(d.get("tomtom"), dict) else {}
    if tt.get("clear_key"):
        cfg["tomtom"]["key"] = ""
    elif str(tt.get("key") or "").strip():
        key = str(tt["key"]).strip()
        if not TOMTOM_KEY_RE.fullmatch(key):
            raise ValueError("That does not look like a TomTom API key")
        cfg["tomtom"]["key"] = key
    if cfg["provider"] == "home_assistant":
        if not cfg["ha"]["url"] or not cfg["ha"]["token"]:
            raise ValueError("Home Assistant needs a URL and a long-lived token")
        if not (cfg["ha"]["tolls_entity"] or cfg["ha"]["no_tolls_entity"]):
            raise ValueError("Home Assistant needs at least one sensor entity id")
    if cfg["provider"] == "tomtom" and not cfg["tomtom"]["key"]:
        raise ValueError("TomTom needs an API key")
    return cfg


def load_drive_config():
    with drive_config_lock:
        sig = _file_sig(DRIVE_CONFIG_FILE)
        if sig is None:
            return _env_drive_config()
        if sig == _drive_config_cache["sig"] and _drive_config_cache["data"] is not None:
            return json.loads(json.dumps(_drive_config_cache["data"]))
        try:
            raw = json.loads(DRIVE_CONFIG_FILE.read_text("utf-8"))
            cfg = normalize_drive_config(raw, drive_config_defaults())
        except Exception as e:
            log(f"drive: config file unreadable ({type(e).__name__}); drive times off")
            cfg = drive_config_defaults()
        _drive_config_cache.update(sig=sig, data=cfg)
        return json.loads(json.dumps(cfg))


def save_drive_config(cfg):
    with drive_config_lock:
        atomic_write_json(DRIVE_CONFIG_FILE, cfg, mode=0o600)
        _drive_config_cache.update(sig=_file_sig(DRIVE_CONFIG_FILE), data=json.loads(json.dumps(cfg)))
    drive_wake.set()


def _last4(s):
    return s[-4:] if s and len(s) >= 16 else ""


def drive_config_public(cfg):
    """What GET /api/drive-config returns: never the token or key, only whether one is set."""
    return {"provider": cfg["provider"], "providers": list(DRIVE_PROVIDERS), "interval_min": cfg["interval_min"],
            "origin": cfg["origin"], "dest": cfg["dest"],
            "ha": {"url": cfg["ha"]["url"], "tolls_entity": cfg["ha"]["tolls_entity"],
                   "no_tolls_entity": cfg["ha"]["no_tolls_entity"],
                   "token_set": bool(cfg["ha"]["token"]), "token_last4": _last4(cfg["ha"]["token"])},
            "tomtom": {"key_set": bool(cfg["tomtom"]["key"]), "key_last4": _last4(cfg["tomtom"]["key"])},
            "status": drive_status()}


class DriveError(Exception):
    pass


def _safe_err(e, secrets=()):
    """Short error text with any secret scrubbed (TomTom puts the key in the URL)."""
    if isinstance(e, urllib.error.HTTPError):
        msg = f"HTTP {e.code}"
    elif isinstance(e, urllib.error.URLError):
        msg = f"cannot connect ({type(e.reason).__name__})"
    elif isinstance(e, DriveError):
        msg = str(e)
    else:
        msg = type(e).__name__
    for s in secrets:
        if s:
            msg = msg.replace(s, "***")
    return msg[:160]


def _get_json(url, headers=None, timeout=None):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout or DRIVE_HTTP_TIMEOUT) as r:
        return json.loads(r.read(1_000_000).decode("utf-8", "replace"))


def parse_ha_state(st):
    """Minutes from a Home Assistant sensor state (Waze reports minutes). None when unknown/unavailable."""
    v = (st or {}).get("state")
    if v in (None, "", "unknown", "unavailable"):
        return None
    m = float(v)
    unit = ((st.get("attributes") or {}).get("unit_of_measurement") or "min").lower()
    if unit in ("s", "sec", "seconds"):
        m /= 60.0
    elif unit in ("h", "hr", "hours"):
        m *= 60.0
    if not math.isfinite(m) or not 0 < m < 24 * 60:
        raise DriveError("sensor value out of range")
    return m


def parse_tomtom(d):
    secs = float(d["routes"][0]["summary"]["travelTimeInSeconds"])
    if not math.isfinite(secs) or not 0 < secs < 86400:
        raise DriveError("route time out of range")
    return secs / 60.0


def fetch_drive_ha(cfg, get=None):
    get = get or _get_json
    ha = cfg["ha"]
    out, errs = {}, []
    for key, ent in (("tolls", ha["tolls_entity"]), ("no_tolls", ha["no_tolls_entity"])):
        out[key] = None
        if not ent:
            continue
        try:
            out[key] = parse_ha_state(get(f"{ha['url']}/api/states/{ent}", {"Authorization": "Bearer " + ha["token"]}))
        except Exception as e:
            errs.append(f"{ent}: {_safe_err(e, (ha['token'],))}")
    if out["tolls"] is None and out["no_tolls"] is None:
        raise DriveError("; ".join(errs) or "sensors unavailable")
    return {"source": "home_assistant", "traffic": True, "plain": None, **out}, ("; ".join(errs) or None)


def fetch_drive_tomtom(cfg, get=None):
    get = get or _get_json
    key, o, d = cfg["tomtom"]["key"], cfg["origin"], cfg["dest"]
    base = TOMTOM_URL.format(o_lat=o["lat"], o_lon=o["lon"], d_lat=d["lat"], d_lon=d["lon"])
    from urllib.parse import urlencode
    out, errs = {}, []
    for k, extra in (("tolls", {}), ("no_tolls", {"avoid": "tollRoads"})):
        q = urlencode({"key": key, "traffic": "true", "travelMode": "car", "routeType": "fastest", **extra})
        try:
            out[k] = parse_tomtom(get(f"{base}?{q}"))
        except Exception as e:
            out[k] = None
            errs.append(f"{k}: {_safe_err(e, (key,))}")
    if out["tolls"] is None and out["no_tolls"] is None:
        raise DriveError("; ".join(errs))
    return {"source": "tomtom", "traffic": True, "plain": None, **out}, ("; ".join(errs) or None)


def fetch_drive_osrm(cfg, get=None):
    get = get or _get_json
    o, d = cfg["origin"], cfg["dest"]
    r = get(f"https://router.project-osrm.org/route/v1/driving/{o['lon']},{o['lat']};{d['lon']},{d['lat']}?overview=false")
    return {"source": "osrm", "traffic": False, "tolls": None, "no_tolls": None,
            "plain": float(r["routes"][0]["duration"]) / 60.0}, None


def read_legacy_drive_file():
    """DEPRECATED path for legacy drive.json sync: honored only while provider is "none" and the file is fresh."""
    try:
        d = json.loads(DRIVE_FILE.read_text("utf-8"))
        up = float(d["updated"])
        if time.time() - up < DRIVE_STALE_SEC and (d.get("tolls") is not None or d.get("no_tolls") is not None):
            return {"source": "file", "traffic": True, "tolls": d.get("tolls"), "no_tolls": d.get("no_tolls"),
                    "plain": None, "updated": up}
    except Exception:
        pass
    return None


DRIVE_FETCHERS = {"home_assistant": fetch_drive_ha, "tomtom": fetch_drive_tomtom, "osrm": fetch_drive_osrm}
drive_by_hub = {}   # hub code -> drive dict for multi-hub drive times


def _watched_secondary_hubs():
    """Return set of secondary hub codes currently targeted by an active airborne watched flight."""
    if len(HUBS) <= 1:
        return set()
    sec_codes = {h["code"] for h in HUBS[1:] if h.get("code")}
    if not sec_codes:
        return set()
    wanted = set()
    with lock:
        ac = dict(cache["aircraft"])
    for item in load_watch():
        hit = match_local(candidates(item["query"]), ac)
        if not hit or hit.get("ground"):
            continue   # never spend metered TomTom calls on flights not airborne or already landed
        if hit.get("app_hub") in sec_codes:
            wanted.add(hit["app_hub"])
            continue
        cs = hit.get("callsign") or callsign_of_query(item["query"])
        rg = hit.get("reg") or ""
        rt = resolve_route(cs, rg, hit["lat"], hit["lon"])
        rt_to = (rt.get("to") or "").upper() if rt else ""
        if rt_to in sec_codes:
            wanted.add(rt_to)
    return wanted


def _fetch_secondary_hubs(cfg, targets, now, get):
    prov = cfg["provider"]
    fetched_any = False
    for h in targets:
        code = h.get("code")
        if not code or h.get("lat") is None or h.get("lon") is None:
            continue
        prev = drive_by_hub.get(code) or {}
        drive_by_hub[code] = {**prev, "provider": prov, "last_attempt": now}
        sub_cfg = {**cfg, "dest": {"lat": h["lat"], "lon": h["lon"]}}
        try:
            sub_new, sub_warn = DRIVE_FETCHERS[prov](sub_cfg, get)
            drive_by_hub[code] = {**sub_new, "provider": prov, "updated": now, "last_attempt": now, "last_error": sub_warn}
            fetched_any = True
        except Exception as e:
            secrets = (cfg["ha"]["token"], cfg["tomtom"]["key"])
            err = _safe_err(e, secrets)
            drive_by_hub[code]["last_error"] = err
            log(f"drive: {prov} refresh for {code} failed ({err}); keeping last good values")
    return fetched_any


def drive_tick(cfg, now=None, get=None, active_since=None):
    """One poll step. Keeps the last good values on failure and records the error (never a secret)."""
    now = now or time.time()
    prov = cfg["provider"]
    if prov != drive["provider"]:
        drive.update(provider=prov, source=None, traffic=False, tolls=None, no_tolls=None, plain=None,
                     updated=None, last_attempt=None, last_error=None)
        drive_by_hub.clear()
        log(f"drive: provider {prov}")
    if prov == "none":
        new = read_legacy_drive_file()
        if new:
            drive.update(new, last_error=None)
        drive["last_attempt"] = now
        return False
    interval_sec = cfg["interval_min"] * 60
    if (prov == "tomtom" and drive["updated"] and active_since is not None
            and now - active_since > DRIVE_IDLE_SEC):
        return False   # nobody is looking; save the metered free tier
    if drive["last_attempt"] and now - drive["last_attempt"] < interval_sec:
        # Between primary ticks, fetch any newly watched secondary hub not attempted within interval_sec
        if len(HUBS) > 1 and prov == "tomtom":
            watched_sec = _watched_secondary_hubs()
            missing = [
                h for h in HUBS[1:]
                if h.get("code") in watched_sec
                and not (drive_by_hub.get(h["code"], {}).get("last_attempt") and now - drive_by_hub[h["code"]]["last_attempt"] < interval_sec)
            ]
            if missing:
                return _fetch_secondary_hubs(cfg, missing, now, get)
        return False
    drive["last_attempt"] = now
    ok = False
    try:
        new, warn = DRIVE_FETCHERS[prov](cfg, get)
        drive.update(new, updated=now, last_error=warn)
        if HUB and HUB.get("code"):
            drive_by_hub[HUB["code"]] = dict(drive)
        ok = True
    except Exception as e:
        secrets = (cfg["ha"]["token"], cfg["tomtom"]["key"])
        drive["last_error"] = _safe_err(e, secrets)
        log(f"drive: {prov} refresh failed ({drive['last_error']}); keeping last good values")
    # Secondary hubs: refresh all for free OSRM; for metered TomTom, only when an airborne watched flight targets that hub
    if len(HUBS) > 1 and prov in ("tomtom", "osrm"):
        sec_targets = HUBS[1:] if prov == "osrm" else [h for h in HUBS[1:] if h["code"] in _watched_secondary_hubs()]
        if sec_targets:
            _fetch_secondary_hubs(cfg, sec_targets, now, get)
    return ok


def drive_loop():
    while True:
        forced = drive_wake.is_set()   # config was just saved: fetch now instead of waiting for the interval
        drive_wake.clear()
        try:
            cfg = load_drive_config()
            if forced:
                drive["last_attempt"] = None
            drive_tick(cfg, active_since=last_activity)
        except Exception as e:
            log(f"drive: loop error ({type(e).__name__})")
        drive_wake.wait(timeout=15)


def drive_status():
    return {"provider": drive["provider"], "source": drive["source"], "last_success": drive["updated"],
            "last_attempt": drive["last_attempt"], "last_error": drive["last_error"]}


def _format_drive_entry(entry, pref, now, max_age):
    fresh = bool(entry.get("updated")) and now - entry["updated"] < max_age
    t, n, p = (entry.get("tolls"), entry.get("no_tolls"), entry.get("plain")) if fresh else (None, None, None)
    use = (t if pref == "tolls" else n)
    if use is None:
        use = n if t is None else t
    if use is None:
        use = p
    return {"source": entry.get("source") if fresh else None, "traffic": bool(entry.get("traffic")) and fresh,
            "tolls_min": None if t is None else round(t), "no_tolls_min": None if n is None else round(n),
            "plain_min": None if p is None else round(p), "use_min": None if use is None else round(use),
            "pref": pref, "age_s": None if not entry.get("updated") else round(now - entry["updated"])}


def drive_public(pref, now=None):
    now = now or time.time()
    max_age = max(DRIVE_STALE_SEC, 4 * 60 * load_drive_config()["interval_min"])
    out = _format_drive_entry(drive, pref, now, max_age)
    if len(HUBS) > 1:
        by_hub = {}
        for h in HUBS:
            c = h.get("code")
            if not c:
                continue
            ent = drive_by_hub.get(c) or (drive if HUB and c == HUB.get("code") else None)
            if ent:
                fmt = _format_drive_entry(ent, pref, now, max_age)
                if fmt["use_min"] is not None:
                    by_hub[c] = fmt
        if by_hub:
            out["by_hub"] = by_hub
    return out


def drive_for_hub_min(hub_code, pref, now=None):
    """Return usable drive time in minutes for a specific hub code (or primary hub when unset)."""
    now = now or time.time()
    max_age = max(DRIVE_STALE_SEC, 4 * 60 * load_drive_config()["interval_min"])
    code = (hub_code or "").upper()
    primary_code = (HUB["code"] if HUB else "").upper()
    if code and code in drive_by_hub:
        return _format_drive_entry(drive_by_hub[code], pref, now, max_age)["use_min"]
    if not code or code == primary_code:
        return _format_drive_entry(drive, pref, now, max_age)["use_min"]
    return None


US_CARRIERS = {"AA", "UA", "DL", "WN", "NK", "F9", "B6", "AS", "HA", "G4", "SY", "OO", "YX", "MQ", "9E", "QX", "YV",
               "ZW", "G7", "C5", "EV", "PT", "AX", "5X", "FX", "3S"}
TERMINAL_D = {"EK", "QR", "BA", "LH", "AF", "KL", "TK", "JL", "KE", "QF", "IB", "EI", "EY", "AM", "AV"}
TERMINAL_E = {"WN", "DL", "UA", "NK"}
ICAO_TO_IATA = {v: k for k, v in IATA_TO_ICAO.items()}


def carrier_of(query):
    m = re.fullmatch(r"([A-Z0-9]{2})(\d{1,4}[A-Z]?)", query)
    if m and m.group(1) in IATA_TO_ICAO:
        return m.group(1)
    m = re.fullmatch(r"([A-Z]{3})\d{1,4}[A-Z]{0,2}", query)
    if m and m.group(1) in ICAO_TO_IATA:
        return ICAO_TO_IATA[m.group(1)]
    return None


def leave_hint(item, hit, pref, rt=None):
    """Leave-by = landing ETA + time to deplane/bags - drive time. International: 60 min, otherwise 35."""
    car = carrier_of(item["query"]) or (carrier_of(hit["callsign"]) if hit and hit.get("callsign") else None)
    intl = bool(car) and car not in US_CARRIERS
    rt_to = (rt.get("to") or "").upper() if isinstance(rt, dict) else ""
    hub_codes = {h["code"] for h in HUBS if h.get("code")}
    target_code = (
        (hit.get("app_hub") if hit else None)
        or (rt_to if rt_to in hub_codes else None)
        or (HUB["code"] if HUB else "")
    )
    is_dfw = target_code == "DFW"
    terminal = ("D" if car in TERMINAL_D else "E" if car in TERMINAL_E else None) if is_dfw else None
    out = {"intl": intl, "terminal": terminal, "buffer_min": 60 if intl else 35,
           "leave_by": None, "leave_in_min": None, "drive_min": None, "airport": target_code or None,
           "drive_note": None}
    dm = drive_for_hub_min(target_code, pref)
    if hit is None or hit["ground"] or hit["eta_min"] is None:
        return out
    if dm is None:
        primary_code = (HUB["code"] if HUB else "").upper()
        if target_code and primary_code and target_code != primary_code and drive.get("source") in ("home_assistant", "file"):
            out["drive_note"] = f"No drive time for {target_code} with this provider"
        return out
    leave_in = hit["eta_min"] + out["buffer_min"] - dm
    out.update(drive_min=dm, leave_in_min=leave_in, leave_by=int(time.time() + leave_in * 60))
    return out


# ---- watch list -------------------------------------------------------------
WATCH_FILE = DATA_DIR / "watched.json"
watch_lock = threading.RLock()
_watch_cache = {"sig": None, "data": []}


def load_watch():
    with watch_lock:
        sig = _file_sig(WATCH_FILE)
        if sig is None:
            _watch_cache.update(sig=None, data=[])
            return []
        if sig == _watch_cache["sig"]:
            return [dict(i) for i in _watch_cache["data"]]
        try:
            items = json.loads(WATCH_FILE.read_text("utf-8"))
            if not isinstance(items, list):
                items = []
        except Exception:
            items = []
        _watch_cache.update(sig=sig, data=items)
        return [dict(i) for i in items]


def save_watch(items):
    with watch_lock:
        atomic_write_json(WATCH_FILE, items, indent=1)
        _watch_cache.update(sig=_file_sig(WATCH_FILE), data=[dict(i) for i in items])
    notify_state()


def norm_query(q):
    return re.sub(r"[\s_-]+", "", q or "").upper()[:12]


def candidates(q):
    """Return list of (kind, value) lookups for what the user typed."""
    out = []
    m = re.fullmatch(r"([A-Z0-9]{2})(\d{1,4}[A-Z]?)", q)
    if m and m.group(1) in IATA_TO_ICAO:
        out.append(("callsign", IATA_TO_ICAO[m.group(1)] + m.group(2)))
    if re.fullmatch(r"[A-Z]{3}\d{1,4}[A-Z]{0,2}", q):
        out.append(("callsign", q))
    if re.fullmatch(r"[0-9A-F]{6}", q):
        out.append(("hex", q))
    if re.fullmatch(r"[A-Z0-9]{3,8}", q) and not out or re.fullmatch(r"N\d[A-Z0-9]{0,4}", q):
        out.append(("reg", q))
    if not out:
        out.append(("callsign", q))
    return out


def match_local(cands, aircraft):
    for kind, v in cands:
        for ac in aircraft.values():
            if kind == "callsign" and ac["callsign"].upper() == v:
                return ac
            if kind == "hex" and ac["hex"] == v:
                return ac
            if kind == "reg" and ac["reg"].replace("-", "").upper() == v:
                return ac
    return None


def fmt_ft(n):
    return f"{n:,} ft"


def watch_status(item, ac):
    who = item.get("label") or item["query"]
    fl = item["query"]
    if ac is None:
        return "not_found", f"{who}'s flight {fl} isn't airborne or in range of the feeds yet. Still watching."
    if ac["ground"]:
        return "ground", f"{who} is on {fl}, which shows on the ground right now (not airborne yet, or already landed). Still watching."
    bits = [f"now {ac['d_home']:.0f} mi from home"]
    if ac["alt"] is not None:
        bits.append(fmt_ft(ac["alt"]))
    if ac["gs"] is not None:
        bits.append(f"{ac['gs']} kt")
    hub_code = (ac.get("app_hub") if ac else None) or (HUB["code"] if HUB else "")
    if hub_code and (ac["landing_dfw"] or ac["toward_dfw"]):
        bits.append(f"heading to {hub_code}")
        if ac["eta_min"] is not None:
            bits.append("landing in ~1 min" if ac["eta_min"] <= 1 else f"landing in ~{ac['eta_min']} min")
        status = "landing" if ac["landing_dfw"] else "inbound"
    else:
        if hub_code and ac.get("d_dfw") is not None:
            bits.append(f"{ac['d_dfw']:.0f} mi from {hub_code}, not heading to it")
        status = "airborne"
    return status, f"{who} is on {fl}, " + ", ".join(bits) + " (ETA is approximate)."


def record_overhead(ac, now):
    """Track aircraft passing within OVERHEAD_RADIUS_MI of home (rolling 30-min log, deduplicated per pass)."""
    for hx, a in ac.items():
        if a.get("ground") or a.get("alt") is None or a.get("d_home") is None:
            continue
        if a["d_home"] > OVERHEAD_RADIUS_MI:
            continue
        dz_m = max(0.0, a["alt"] * 0.3048 - HOME_ELEV_M)
        horiz_m = max(1.0, a["d_home"] * 1609.344)
        el_deg = round(math.degrees(math.atan2(dz_m, horiz_m)))
        existing = None
        for p in reversed(overhead_log):
            if p["hex"] == hx and now - p["last_at"] <= 300:
                existing = p
                break
        if existing is not None:
            existing["last_at"] = now
            for k in ("callsign", "reg", "type", "category", "kind", "squawk", "emergency"):
                if a.get(k):
                    existing[k] = a[k]
            if a.get("mil"):
                existing["mil"] = True
            if a.get("biz"):
                existing["biz"] = True
            if a.get("landing_dfw"):
                existing["landing_dfw"] = True
            if a["d_home"] < existing["min_d_mi"]:
                existing.update(
                    min_d_mi=a["d_home"], max_el_deg=max(existing["max_el_deg"], el_deg),
                    alt=a["alt"], gs=a["gs"], vrate=a["vrate"], track=a["track"],
                    lat=a["lat"], lon=a["lon"], d_dfw=a["d_dfw"], closest_at=now,
                )
            elif el_deg > existing["max_el_deg"]:
                existing["max_el_deg"] = el_deg
        else:
            overhead_log.append({
                "hex": hx, "callsign": a.get("callsign") or "", "reg": a.get("reg") or "",
                "type": a.get("type") or "", "category": a.get("category") or "",
                "kind": a.get("kind") or "jet", "mil": bool(a.get("mil")), "biz": bool(a.get("biz")),
                "squawk": a.get("squawk") or "",
                "emergency": a.get("emergency") or "",
                "min_d_mi": a["d_home"], "max_el_deg": el_deg,
                "alt": a["alt"], "gs": a["gs"], "vrate": a["vrate"], "track": a["track"],
                "lat": a["lat"], "lon": a["lon"], "d_dfw": a["d_dfw"],
                "landing_dfw": bool(a.get("landing_dfw")),
                "first_at": now, "closest_at": now, "last_at": now,
            })
    overhead_log[:] = [p for p in overhead_log if now - p["last_at"] <= OVERHEAD_TTL_SEC][-OVERHEAD_MAX:]
    _record_daily_passes(overhead_log, now)


def _daily_stats_path():
    return DATA_DIR / "daily_stats.json"


def load_daily_stats():
    """Load rolling 24h overhead passes from DATA_DIR/daily_stats.json (best-effort)."""
    now = time.time()
    try:
        p = _daily_stats_path()
        if not p.is_file():
            return
        raw = json.loads(p.read_text("utf-8"))
        if isinstance(raw, list):
            kept = [x for x in raw if isinstance(x, dict) and now - float(x.get("last_at", 0)) <= DAILY_STATS_TTL_SEC]
            with lock:
                daily_passes[:] = kept[-DAILY_STATS_MAX:]
    except Exception:
        pass


def save_daily_stats():
    """Persist rolling 24h overhead passes atomically to DATA_DIR/daily_stats.json."""
    global daily_stats_dirty, daily_stats_saved_at
    if READ_ONLY or DEMO_MODE:
        return
    with lock:
        snap = [dict(d) for d in daily_passes[-DAILY_STATS_MAX:]]
    try:
        atomic_write_json(_daily_stats_path(), snap)
        with lock:
            daily_stats_dirty = False
            daily_stats_saved_at = time.time()
    except OSError:
        pass


def _record_daily_passes(passes, now):
    """Mirror deduplicated overhead passes into the rolling 24h daily_passes ring. Caller holds lock."""
    global daily_stats_dirty, daily_stats_saved_at
    for p in passes:
        hx = p.get("hex") or ""
        if not hx:
            continue
        existing = None
        for d in reversed(daily_passes):
            if d.get("hex") == hx and abs(float(d.get("first_at", 0)) - float(p.get("first_at", 0))) <= 300:
                existing = d
                break
        if existing is not None:
            changed = False
            for k in ("callsign", "reg", "type", "kind", "mil", "biz", "landing_dfw"):
                if p.get(k) and existing.get(k) != p.get(k):
                    existing[k] = p[k]
                    changed = True
            if float(p.get("min_d_mi", 99)) < float(existing.get("min_d_mi", 99)):
                existing["min_d_mi"] = p["min_d_mi"]
                existing["alt"] = p.get("alt")
                existing["gs"] = p.get("gs")
                existing["closest_at"] = p.get("closest_at", now)
                changed = True
            if int(p.get("max_el_deg") or 0) > int(existing.get("max_el_deg") or 0):
                existing["max_el_deg"] = p["max_el_deg"]
                changed = True
            existing["last_at"] = p.get("last_at", now)
            if changed:
                daily_stats_dirty = True
        else:
            daily_passes.append({
                "hex": hx,
                "callsign": p.get("callsign") or "",
                "reg": p.get("reg") or "",
                "type": p.get("type") or "",
                "kind": p.get("kind") or "jet",
                "mil": bool(p.get("mil")),
                "biz": bool(p.get("biz")),
                "landing_dfw": bool(p.get("landing_dfw")),
                "min_d_mi": p.get("min_d_mi"),
                "max_el_deg": p.get("max_el_deg"),
                "alt": p.get("alt"),
                "gs": p.get("gs"),
                "first_at": p.get("first_at", now),
                "closest_at": p.get("closest_at", now),
                "last_at": p.get("last_at", now),
            })
            daily_stats_dirty = True
    daily_passes[:] = [d for d in daily_passes if now - float(d.get("last_at", 0)) <= DAILY_STATS_TTL_SEC][-DAILY_STATS_MAX:]
    if daily_stats_dirty and not (READ_ONLY or DEMO_MODE) and now - daily_stats_saved_at >= 120.0:
        daily_stats_saved_at = now
        threading.Thread(target=save_daily_stats, daemon=True).start()


def build_daily_stats(hours=24, now=None):
    """Aggregate rolling 24h overhead pass statistics & highlights."""
    now = time.time() if now is None else now
    hrs = max(1, min(24, int(hours or 24)))
    cutoff = now - hrs * 3600.0
    with lock:
        items = [dict(d) for d in daily_passes if float(d.get("last_at", 0)) >= cutoff]

    unique_hexes = {d["hex"] for d in items if d.get("hex")}
    by_kind = {"commercial": 0, "private": 0, "military": 0, "helicopter": 0, "ga": 0}
    airlines = {}
    models = {}
    notable = []

    def _brief(d):
        cs = d.get("callsign") or d.get("reg") or d.get("hex")
        own = resolve_owner(d["hex"], auto=False) if d.get("hex") else None
        return {
            "hex": d.get("hex"),
            "callsign": cs,
            "reg": d.get("reg") or "",
            "type": d.get("type") or "",
            "airline": mcp_lib.airline_name(d.get("callsign") or "") or None,
            "model": mcp_lib.aircraft_model_name(d.get("type") or "") or None,
            "owner": (own.get("short") or own.get("name")) if isinstance(own, dict) else None,
            "alt_ft": d.get("alt"),
            "gs_kt": d.get("gs"),
            "min_distance_mi": round(float(d["min_d_mi"]), 2) if d.get("min_d_mi") is not None else None,
            "max_elevation_deg": d.get("max_el_deg"),
            "mil": bool(d.get("mil")),
            "biz": bool(d.get("biz")),
            "kind": d.get("kind") or "jet",
            "at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(d.get("closest_at") or now))),
        }

    for d in items:
        k = d.get("kind") or "jet"
        if d.get("mil"):
            by_kind["military"] += 1
        elif k == "heli":
            by_kind["helicopter"] += 1
        elif d.get("biz"):
            by_kind["private"] += 1
        elif k == "ga":
            by_kind["ga"] += 1
        else:
            by_kind["commercial"] += 1

        al = mcp_lib.airline_name(d.get("callsign") or "")
        if al:
            airlines[al] = airlines.get(al, 0) + 1
        mdl = mcp_lib.aircraft_model_name(d.get("type") or "") or (d.get("type") or "")
        if mdl:
            models[mdl] = models.get(mdl, 0) + 1
        if d.get("mil") or k == "heli" or d.get("biz"):
            notable.append(_brief(d))

    with_alt = [d for d in items if d.get("alt") is not None]
    with_gs = [d for d in items if d.get("gs") is not None]
    with_dist = [d for d in items if d.get("min_d_mi") is not None]

    lowest = _brief(min(with_alt, key=lambda d: d["alt"])) if with_alt else None
    highest = _brief(max(with_alt, key=lambda d: d["alt"])) if with_alt else None
    fastest = _brief(max(with_gs, key=lambda d: d["gs"])) if with_gs else None
    closest = _brief(min(with_dist, key=lambda d: float(d["min_d_mi"]))) if with_dist else None

    top_airlines = [{"airline": k, "passes": v} for k, v in sorted(airlines.items(), key=lambda kv: (-kv[1], kv[0]))[:6]]
    top_models = [{"model": k, "passes": v} for k, v in sorted(models.items(), key=lambda kv: (-kv[1], kv[0]))[:6]]

    return {
        "window_hours": hrs,
        "radius_mi": OVERHEAD_RADIUS_MI,
        "total_passes": len(items),
        "unique_aircraft": len(unique_hexes),
        "by_category": by_kind,
        "lowest_pass": lowest,
        "highest_pass": highest,
        "fastest_pass": fastest,
        "closest_pass": closest,
        "top_airlines": top_airlines,
        "top_models": top_models,
        "notable_passes": notable[-10:][::-1],
        "updated_at": round(now),
    }


def recent_overhead_public(ac, watched_hexes, now):
    """Return recent overhead passes sorted most-recent first, enriched with live route/GA hints."""
    items = [p for p in overhead_log if now - p["last_at"] <= OVERHEAD_TTL_SEC]
    items.sort(key=lambda p: p["closest_at"], reverse=True)
    out = []
    for p in items[:20]:
        ga, hint = attach_ga(p)
        rt = resolve_route(p.get("callsign") or "", p.get("reg") or "", p["lat"], p["lon"])
        live_ac = ac.get(p["hex"])
        out.append({
            **p,
            "d_home": p["min_d_mi"],
            "ga": ga, "hint": hint, "route": rt,
            "owner": resolve_owner(p["hex"], auto=True),
            "watched": p["hex"] in watched_hexes,
            "active": bool(live_ac and not live_ac.get("ground") and live_ac.get("d_home", 99) <= OVERHEAD_RADIUS_MI),
            "live": bool(live_ac),
        })
    return out


def _lease_expiry(entry):
    return entry[0] if isinstance(entry, tuple) else entry


def _lease_interval(entry):
    return entry[1] if isinstance(entry, tuple) else TAIL_POLL_SEC


def _prune_tail_leases(now):
    """Drop expired leases. Caller holds lock."""
    for k in [k for k, e in tail_leases.items() if _lease_expiry(e) <= now]:
        del tail_leases[k]


def tail_lease_count(now=None):
    """Number of unexpired Tail View leases (expired ones are dropped). Always 0 in DEMO_MODE."""
    if DEMO_MODE:
        return 0
    now = time.time() if now is None else now
    with lock:
        _prune_tail_leases(now)
        return len(tail_leases)


def clamp_tail_interval(value):
    """Clamp a requested Tail View refresh interval to [TAIL_POLL_SEC, POLL_BASE_SEC] (normally 2..10 s).
    Missing, non-numeric, boolean or non-finite values fall back to TAIL_POLL_SEC."""
    lo = float(TAIL_POLL_SEC)
    hi = max(lo, float(POLL_BASE_SEC))
    if value is None or isinstance(value, bool):
        return lo
    if isinstance(value, str):
        try:
            value = float(value.strip())
        except ValueError:
            return lo
    elif not isinstance(value, (int, float)):
        return lo
    n = float(value)
    if not math.isfinite(n):
        return lo
    return min(hi, max(lo, n))


def tail_active_interval(now=None):
    """Fastest (minimum) requested interval across unexpired Tail View leases, or None when none is active."""
    if DEMO_MODE:
        return None
    now = time.time() if now is None else now
    with lock:
        _prune_tail_leases(now)
        if not tail_leases:
            return None
        return min(clamp_tail_interval(_lease_interval(e)) for e in tail_leases.values())


def effective_poll_sec():
    """Live shared poll interval: POLL_BASE_SEC normally, min(POLL_BASE_SEC, fastest active Tail View
    lease interval) while at least one Tail View lease is active. While backing off after a 429 or feed
    errors (poll_now > POLL_BASE_SEC) the backed-off poll_now wins, so a lease never overrides the backoff."""
    iv = tail_active_interval()
    with lock:
        if poll_now > POLL_BASE_SEC or iv is None:
            return poll_now
        return min(POLL_BASE_SEC, iv)


def tail_lease_update(lease_id, release=False, now=None, interval_s=None):
    """Acquire/refresh (or release) a Tail View poll lease with an optional refresh interval.
    Returns (ok, active_count, woke). woke is True when this call made the active Tail View interval
    faster (first lease, or a faster request than the current fastest) while not backing off."""
    if DEMO_MODE or not isinstance(lease_id, str) or not TAIL_LEASE_ID_RE.fullmatch(lease_id):
        return False, tail_lease_count(now), False
    now = time.time() if now is None else now
    interval = clamp_tail_interval(interval_s)
    woke = False
    with lock:
        _prune_tail_leases(now)
        before_n = len(tail_leases)
        before_iv = min((clamp_tail_interval(_lease_interval(e)) for e in tail_leases.values()), default=None)
        if release:
            tail_leases.pop(lease_id, None)
        else:
            if lease_id not in tail_leases and len(tail_leases) >= TAIL_LEASE_MAX:
                return False, before_n, False
            tail_leases[lease_id] = (now + TAIL_LEASE_TTL_SEC, interval)
        after_n = len(tail_leases)
        after_iv = min((clamp_tail_interval(_lease_interval(e)) for e in tail_leases.values()), default=None)
        faster = after_iv is not None and (before_iv is None or after_iv < before_iv)
        if faster and poll_now <= POLL_BASE_SEC:
            woke = True
    if woke:
        poll_event.set()
    elif before_n != after_n or before_iv != after_iv:
        notify_state()
    return True, after_n, woke


def refresh(force=False):
    """Poll the feeds if the cache is older than the current poll interval. Network I/O runs outside lock."""
    global poll_now, ok_streak, limited_flag, force_refresh, feed_rate_limited
    with fetch_lock:
        now = time.time()
        with lock:
            if not force and not force_refresh and now - cache["t"] < effective_poll_sec():
                return
            force_refresh = False
        limited_flag = False
        fetched_ok = False
        src, err_str, ac = None, None, None
        try:
            src, lst = fetch_area()
            ac = {}
            for raw in lst:
                n = norm_ac(raw)
                if n and n["hex"]:
                    ac[n["hex"]] = n
            fetched_ok = True
        except Exception as e:
            err_str = str(e)
            with lock:
                ac = dict(cache["aircraft"])
        # watched planes that are outside the area feed (also outside lock)
        for item in load_watch():
            cands = candidates(item["query"])
            if match_local(cands, ac):
                continue
            hit = lookups.get(item["id"])
            if hit and now - hit["t"] < 5:
                found = hit["ac"]
            else:
                found = None
                for kind, v in cands:
                    raw = lookup_remote(kind, v)
                    if raw:
                        found = norm_ac(raw)
                        break
                lookups[item["id"]] = {"t": now, "ac": found}
            if found and found["seen_pos"] < 120:
                ac[found["hex"]] = dict(found, outside=True)
        done_t = time.time()
        with lock:
            cache["t"] = done_t
            if fetched_ok:
                cache.update(source=src, ok=True, aircraft=ac, error=None)
                # A 429 from one feed that a fallback covered is not a rate-limited poll: the 429'd feed is
                # on cooldown and fresh data arrived, so the shared poll keeps its normal interval.
                ok_streak += 1
                if poll_now > POLL_BASE_SEC and ok_streak >= 5:
                    new = max(POLL_BASE_SEC, poll_now - 1.0)
                    log(f"feeds healthy: speeding shared poll {poll_now:.1f}s -> {new:.1f}s")
                    poll_now, ok_streak = new, 0
                    if poll_now <= POLL_BASE_SEC:
                        feed_rate_limited = False
                if poll_now <= POLL_BASE_SEC:
                    feed_rate_limited = False
            else:
                cache.update(ok=False, error=err_str, aircraft=ac)
                ok_streak = 0
                if limited_flag:
                    feed_rate_limited = True
                new = min(POLL_MAX_SEC, max(5.0, poll_now * 1.5))
                if new != poll_now:
                    log(f"feeds failing ({err_str}): slowing shared poll {poll_now:.1f}s -> {new:.1f}s")
                    poll_now = new
            for hx, a in ac.items():
                dq = trails.setdefault(hx, deque(maxlen=360))
                if not dq or (dq[-1][0], dq[-1][1]) != (a["lat"], a["lon"]):
                    dq.append((a["lat"], a["lon"], done_t, a["alt"]))
            for hx in [h for h, d in trails.items() if done_t - d[-1][2] > 900]:
                del trails[hx]
            record_overhead(ac, done_t)
            global dfw_flow_state, hub_flows
            hub_flows = infer_all_hub_flows(HUBS, wx["stations"], ac.values())
            dfw_flow_state = hub_flows.get(HUB["code"]) if HUB else None
        poll_done.set()
        notify_state()


def poll_loop():
    """Background poller: keeps /api/state instant and pauses automatically when nobody has the page open."""
    while True:
        poll_event.wait(timeout=1.0)
        poll_event.clear()
        if time.time() - last_activity > 45 and sse_clients <= 0 and not force_refresh:
            continue
        if force_refresh or time.time() - cache["t"] >= effective_poll_sec():
            refresh()



# ---- routes (adsb.lol routeset, then adsbdb / VRS standing data), local fields, METAR ----
def load_nearby_airports(home_lat, home_lon):
    """Load optional user-mounted DATA_DIR/nearby_airports.json, else bundled file filtered within 80 mi."""
    try:
        custom = DATA_DIR / "nearby_airports.json"
        src = custom if custom.is_file() else (Path(__file__).parent / "nearby_airports.json")
        items = json.loads(src.read_text("utf-8")).get("airports") or []
        return [a for a in items if a.get("lat") is not None and a.get("lon") is not None
                and haversine_mi(home_lat, home_lon, float(a["lat"]), float(a["lon"])) <= 80.0]
    except Exception:
        return []


NEARBY = load_nearby_airports(HOME_LAT, HOME_LON)
ROUTE_FILE = DATA_DIR / "routes.json"
route_mem = {}
route_q, route_qset = [], set()
route_lock = threading.Lock()
route_dirty = False
routeset_until = 0.0
wx = {"t": 0.0, "fetching": False, "stations": {}}
WX_TTL = 600


def _prune_route_cache_locked(now=None):
    """Drop expired entries and cap route_mem to ROUTE_MEM_MAX (evicting oldest first). Caller holds route_lock."""
    now = time.time() if now is None else now
    expired = [k for k, v in route_mem.items()
               if now - float(v.get("t", 0)) > (routes_lib.TTL_HIT if v.get("data") else routes_lib.TTL_MISS)]
    for k in expired:
        del route_mem[k]
    if len(route_mem) > ROUTE_MEM_MAX:
        drop = sorted(route_mem.items(), key=lambda kv: float(kv[1].get("t", 0)))[:len(route_mem) - ROUTE_MEM_MAX]
        for k, _ in drop:
            del route_mem[k]


def prune_route_cache(now=None):
    with route_lock:
        _prune_route_cache_locked(now)


def load_route_cache():
    try:
        raw = json.loads(ROUTE_FILE.read_text("utf-8"))
        now = time.time()
        with route_lock:
            for k, v in raw.items():
                if now - float(v.get("t", 0)) < routes_lib.TTL_HIT:
                    route_mem[k] = v
            _prune_route_cache_locked(now)
    except Exception:
        pass


def save_route_cache():
    global route_dirty
    try:
        with route_lock:
            _prune_route_cache_locked()
            snap = dict(route_mem)
            route_dirty = False
        with _file_lock(ROUTE_FILE):
            merged = _merge_disk_cache(
                ROUTE_FILE, snap, routes_lib.TTL_HIT, routes_lib.TTL_MISS, ROUTE_MEM_MAX
            )
            atomic_write_json(ROUTE_FILE, merged)
    except Exception as e:
        log(f"route cache save failed ({type(e).__name__})")


def cached_route(cs):
    e = route_mem.get(cs)
    if not e:
        return "miss"
    ttl = routes_lib.TTL_HIT if e.get("data") else routes_lib.TTL_MISS
    if time.time() - e["t"] > ttl:
        return "miss"
    return e.get("data")


def enqueue_routes(keys):
    with route_lock:
        for cs in keys:
            if not cs or cs in route_qset:
                continue
            if cached_route(cs) != "miss":
                continue
            route_qset.add(cs)
            route_q.append(cs)


def remember_route(cs, data):
    global route_dirty
    with route_lock:
        now = time.time()
        route_mem[cs] = {"t": now, "data": data}
        route_dirty = True
        route_qset.discard(cs)
        if cs in route_q:
            route_q.remove(cs)
        if len(route_mem) > ROUTE_MEM_MAX:
            _prune_route_cache_locked(now)


def _strip_route(rt):
    if not rt:
        return None
    out = {k: rt[k] for k in ("short", "long", "from", "to", "from_city", "to_city",
                              "from_name", "to_name", "via", "uncertain", "source") if k in rt}
    # Destination airport coordinates (from the route data, else the bundled OurAirports catalog) so the
    # flight detail can show the distance from the aircraft to its destination.
    apts = rt.get("airports") or []
    dest = apts[-1] if apts and isinstance(apts[-1], dict) else None
    lat = lon = None
    if dest is not None:
        lat, lon = dest.get("lat"), dest.get("lon")
    if not (_finite_coord(lat, 90) and _finite_coord(lon, 180)):
        apt = lookup_world_airport(str(rt.get("to") or ""))
        lat, lon = (apt.get("lat"), apt.get("lon")) if apt else (None, None)
    if _finite_coord(lat, 90) and _finite_coord(lon, 180):
        out["to_lat"], out["to_lon"] = round(float(lat), 5), round(float(lon), 5)
    # Multi-leg (A→B→C) and round-trip (A→B→A) routes: expose the ordered stops (code + coordinates)
    # so the client can work out which leg is being flown and point "To <DEST>" at that leg's end.
    if len(apts) >= 3:
        stops = []
        for apt in apts:
            if not isinstance(apt, dict):
                continue
            slat, slon = apt.get("lat"), apt.get("lon")
            if not (_finite_coord(slat, 90) and _finite_coord(slon, 180)):
                w = lookup_world_airport(str(apt.get("code") or ""))
                slat, slon = (w.get("lat"), w.get("lon")) if w else (None, None)
            if _finite_coord(slat, 90) and _finite_coord(slon, 180):
                stops.append({"code": str(apt.get("code") or "")[:8], "lat": round(float(slat), 5),
                              "lon": round(float(slon), 5), "city": str(apt.get("city") or "")[:60],
                              "name": str(apt.get("name") or "")[:80]})
        if len(stops) == len(apts) and len(stops) >= 3:
            out["stops"] = stops
    if out.get("uncertain"):
        # Off-corridor / implausible standing route (e.g. PHL->MCO shown over Texas): never expose the
        # stale city pair. Clients only learn that the live route is unavailable.
        return {"uncertain": True, "source": out.get("source", "")}
    return out


def _finite_coord(v, limit):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and abs(v) <= limit


def resolve_route_full(callsign, reg, lat, lon):
    keys = routes_lib.lookup_keys(callsign, reg)
    enqueue_routes(keys)
    for k in keys:
        hit = cached_route(k)
        if hit != "miss":
            return hit
    return None


def resolve_route(callsign, reg, lat, lon):
    return _strip_route(resolve_route_full(callsign, reg, lat, lon))


def build_track(hx):
    """Full recorded local ADS-B track + origin/destination airport coordinates for a selected aircraft."""
    hx = (hx or "").upper().lstrip("~")
    with lock:
        a = cache["aircraft"].get(hx)
        if a is None:
            for p in reversed(overhead_log):
                if p["hex"] == hx:
                    a = p
                    break
        dq = list(trails.get(hx, []))
    default_alt = (a.get("alt") or 0) if a else 0
    trail = [[round(p[0], 4), round(p[1], 4), p[3] if p[3] is not None else default_alt, round(p[2], 1)] for p in dq]
    rt_full = resolve_route_full(a.get("callsign") or "", a.get("reg") or "", a["lat"], a["lon"]) if a else None
    route_pts = []
    if rt_full and rt_full.get("airports") and not rt_full.get("uncertain"):
        for apt in rt_full["airports"]:
            if apt.get("lat") is not None and apt.get("lon") is not None:
                route_pts.append({
                    "code": apt.get("code") or "",
                    "name": apt.get("name") or "",
                    "city": apt.get("city") or "",
                    "lat": round(float(apt["lat"]), 4),
                    "lon": round(float(apt["lon"]), 4),
                })
    owner = resolve_owner(hx, auto=True, priority=True)
    return {
        "hex": hx,
        "trail": trail,
        "route": _strip_route(rt_full),
        "route_pts": route_pts if len(route_pts) >= 2 else [],
        "owner": owner,
    }


def hydrate_flight_for_mcp(hx, callsign, reg, lat, lon, timeout_s=2.5):
    """Best-effort, time-bounded synchronous route & owner lookup for MCP get_flight_details.

    Only performs network lookups when the entry is a cache miss, populates the shared
    route/owner caches on success, and never blocks longer than timeout_s.
    """
    hx_ok = owners_lib.valid_hex(hx)
    keys = routes_lib.lookup_keys(callsign, reg)
    need_route = bool(keys) and all(cached_route(k) == "miss" for k in keys)
    need_owner = bool(hx_ok) and cached_owner(hx_ok) == "miss"
    if not need_route and not need_owner:
        return False

    q_lat, q_lon = (lat, lon) if (lat is not None and lon is not None) else external_query_coords()
    done = {"route": False, "owner": False}
    threads = []

    if need_route:
        def _do_route():
            cs = keys[0]
            try:
                if fetch_routeset([(cs, q_lat, q_lon)]):
                    done["route"] = cached_route(cs) not in ("miss", None)
                    return
                data = fetch_vrs(cs, q_lat, q_lon)
                if data is None:
                    data = fetch_adsbdb(cs, q_lat, q_lon)
                remember_route(cs, data)
                done["route"] = data is not None
            except Exception:
                pass
        t_rt = threading.Thread(target=_do_route, daemon=True)
        t_rt.start()
        threads.append(t_rt)

    if need_owner:
        def _do_owner():
            try:
                rec, cacheable = fetch_owner(hx_ok)
                if cacheable:
                    remember_owner(hx_ok, rec)
                done["owner"] = rec is not None
            except Exception:
                pass
        t_ow = threading.Thread(target=_do_owner, daemon=True)
        t_ow.start()
        threads.append(t_ow)

    deadline = time.monotonic() + max(0.2, float(timeout_s))
    for t in threads:
        rem = deadline - time.monotonic()
        if rem > 0:
            t.join(timeout=rem)
    return bool(done["route"] or done["owner"])


def mcp_watch_flight(identifier, label=""):
    """Add or update a watched flight from MCP watch_flight (blocked in READ_ONLY/DEMO_MODE)."""
    if READ_ONLY or DEMO_MODE:
        raise PermissionError("Write tools are disabled (READ_ONLY or DEMO_MODE is active).")
    q = norm_query(str(identifier or ""))
    lbl = re.sub(r"[<>]", "", str(label or "").strip())[:40]
    if not re.fullmatch(r"[A-Z0-9]{2,12}", q):
        raise ValueError("Enter a flight number like AA1234 or AAL1234, a tail number, or a 6-character ICAO hex.")
    with watch_lock:
        items = load_watch()
        existing = [i for i in items if i["query"] != q]
        if len(existing) >= 20:
            raise ValueError("Watch list is full (20).")
        item = {"id": uuid.uuid4().hex[:8], "query": q, "label": lbl, "added": int(time.time())}
        items = existing + [item]
        save_watch(items)
    global force_refresh, last_activity
    last_activity = time.time()
    with lock:
        force_refresh = True
    poll_done.clear()
    poll_event.set()
    poll_done.wait(timeout=1.5)
    return item, items


def mcp_unwatch_flight(identifier):
    """Remove watched flight(s) matching id, query, or label from MCP unwatch_flight."""
    if READ_ONLY or DEMO_MODE:
        raise PermissionError("Write tools are disabled (READ_ONLY or DEMO_MODE is active).")
    raw = str(identifier or "").strip()
    if not raw:
        raise ValueError("identifier must be a non-empty string")
    q_norm = norm_query(raw)
    low = raw.lower()
    with watch_lock:
        items = load_watch()
        kept, removed = [], []
        for it in items:
            if (
                it.get("id", "").lower() == low
                or it.get("query", "").upper() == q_norm
                or (it.get("label") and it["label"].strip().lower() == low)
            ):
                removed.append(it)
            else:
                kept.append(it)
        if removed:
            save_watch(kept)
    if removed:
        notify_state()
    return removed, kept


def fetch_routeset(planes):
    global routeset_until
    if time.time() < routeset_until or not planes:
        return False
    try:
        body = {"planes": [{"callsign": cs, "lat": float(lat or 0), "lng": float(lon or 0)} for cs, lat, lon in planes[:100]]}
        code, items = http_pool.POOL.request_json(
            "https://api.adsb.lol/api/0/routeset", method="POST",
            body=json.dumps(body).encode(),
            headers=adsb_headers("https://api.adsb.lol/api/0/routeset", {"Content-Type": "application/json"}),
            timeout=12, max_bytes=2_000_000,
        )
        if not items:
            routeset_until = time.time() + 900
            log(f"routeset returned empty (HTTP {code}); backing off 15 min and using fallbacks")
            return False
        if not isinstance(items, list):
            return False
        by = {}
        for it in items:
            if isinstance(it, dict) and it.get("callsign"):
                by[it["callsign"].strip().upper()] = it
        n_hit = 0
        for cs, lat, lon in planes:
            it = by.get(cs)
            parsed = routes_lib.parse_routeset_item(it, lat, lon) if it else None
            if parsed:
                n_hit += 1
            remember_route(cs, parsed)
        log(f"routeset: {len(planes)} requested, {n_hit} with a route")
        return True
    except urllib.error.HTTPError as e:
        if e.code == 429:
            routeset_until = time.time() + 900
            log("routeset 429: backing off 15 min")
        else:
            log(f"routeset HTTP {e.code}")
        return False
    except Exception as e:
        log(f"routeset failed ({type(e).__name__})")
        return False


def fetch_vrs(cs, lat, lon):
    try:
        d = http_json(f"https://vrs-standing-data.adsb.lol/routes/{cs[:2]}/{cs}.json", timeout=6)
        if isinstance(d, dict):
            d["_source"] = "vrs"
            return routes_lib.parse_routeset_item(d, lat, lon)
    except urllib.error.HTTPError as e:
        if e.code != 404:
            log(f"vrs {cs}: HTTP {e.code}")
    except Exception as e:
        log(f"vrs {cs}: {type(e).__name__}")
    return None


def fetch_adsbdb(cs, lat, lon):
    try:
        return routes_lib.parse_adsbdb(http_json(f"https://api.adsbdb.com/v0/callsign/{urllib.request.quote(cs)}", timeout=8), lat, lon)
    except urllib.error.HTTPError as e:
        if e.code != 404:
            log(f"adsbdb {cs}: HTTP {e.code}")
    except Exception as e:
        log(f"adsbdb {cs}: {type(e).__name__}")
    return None


def route_worker():
    last_save = 0.0
    while True:
        time.sleep(1.0)
        with route_lock:
            batch = route_q[:40]; del route_q[:40]
        if not batch:
            continue
        with lock:
            pos = { (a.get("callsign") or "").upper(): (a["lat"], a["lon"]) for a in cache["aircraft"].values() if a.get("callsign") }
        fallback_pos = external_query_coords()
        planes = [(cs, *(pos.get(cs) or fallback_pos)) for cs in batch]
        if not fetch_routeset(planes):
            for cs, lat, lon in planes:
                if cached_route(cs) != "miss":
                    continue
                data = None
                if routes_lib.lookup_keys(cs):
                    data = fetch_vrs(cs, lat, lon)
                    time.sleep(0.15)
                    if data is None:
                        data = fetch_adsbdb(cs, lat, lon)
                        time.sleep(0.25)
                remember_route(cs, data)
        now = time.time()
        if now - last_save > 30:
            save_route_cache()
            last_save = now


# ---- aircraft registered owner lookup (adsbdb.com primary, hexdb.io fallback) ----
OWNER_FILE = DATA_DIR / "aircraft_owners.json"
owner_mem = {}
owner_q, owner_qset = [], set()
owner_lock = threading.Lock()
owner_wake = threading.Event()
owner_dirty = False
owner_backoff = {"adsbdb": 0.0, "hexdb": 0.0}


def _prune_owner_cache_locked(now=None):
    """Drop expired entries and cap owner_mem to OWNER_MEM_MAX. Caller holds owner_lock."""
    now = time.time() if now is None else now
    expired = [k for k, v in owner_mem.items()
               if now - float(v.get("t", 0)) > (owners_lib.TTL_HIT if v.get("data") else owners_lib.TTL_MISS)]
    for k in expired:
        del owner_mem[k]
    if len(owner_mem) > OWNER_MEM_MAX:
        drop = sorted(owner_mem.items(), key=lambda kv: float(kv[1].get("t", 0)))[:len(owner_mem) - OWNER_MEM_MAX]
        for k, _ in drop:
            del owner_mem[k]


def prune_owner_cache(now=None):
    with owner_lock:
        _prune_owner_cache_locked(now)


def load_owner_cache():
    try:
        raw = json.loads(OWNER_FILE.read_text("utf-8"))
        now = time.time()
        with owner_lock:
            for k, v in raw.items():
                hx = owners_lib.valid_hex(k)
                if hx and isinstance(v, dict) and now - float(v.get("t", 0)) < owners_lib.TTL_HIT:
                    owner_mem[hx] = v
            _prune_owner_cache_locked(now)
    except Exception:
        pass


def save_owner_cache():
    global owner_dirty
    try:
        with owner_lock:
            _prune_owner_cache_locked()
            snap = dict(owner_mem)
            owner_dirty = False
        with _file_lock(OWNER_FILE):
            merged = _merge_disk_cache(
                OWNER_FILE, snap, owners_lib.TTL_HIT, owners_lib.TTL_MISS, OWNER_MEM_MAX,
                key_norm=owners_lib.valid_hex,
            )
            atomic_write_json(OWNER_FILE, merged)
    except Exception as e:
        log(f"owner cache save failed ({type(e).__name__})")


def cached_owner(hx):
    hx = owners_lib.valid_hex(hx)
    if not hx:
        return None
    e = owner_mem.get(hx)
    if not e:
        return "miss"
    ttl = owners_lib.TTL_HIT if e.get("data") else owners_lib.TTL_MISS
    if time.time() - float(e.get("t", 0)) > ttl:
        return "miss"
    return e.get("data")


def enqueue_owner(hx, priority=False):
    hx = owners_lib.valid_hex(hx)
    if not hx:
        return
    with owner_lock:
        if cached_owner(hx) != "miss":
            return
        if hx in owner_qset:
            if priority and hx in owner_q:
                owner_q.remove(hx)
                owner_q.insert(0, hx)
                owner_wake.set()
            return
        owner_qset.add(hx)
        if priority:
            owner_q.insert(0, hx)
        else:
            owner_q.append(hx)
        owner_wake.set()


def remember_owner(hx, data):
    global owner_dirty
    hx = owners_lib.valid_hex(hx)
    if not hx:
        return
    with owner_lock:
        now = time.time()
        owner_mem[hx] = {"t": now, "data": data}
        owner_dirty = True
        owner_qset.discard(hx)
        if hx in owner_q:
            owner_q.remove(hx)
        if len(owner_mem) > OWNER_MEM_MAX:
            _prune_owner_cache_locked(now)


def resolve_owner(hx, auto=False, priority=False):
    hx = owners_lib.valid_hex(hx)
    if not hx:
        return None
    hit = cached_owner(hx)
    if hit != "miss":
        return hit
    if auto:
        enqueue_owner(hx, priority=priority)
    return None


def fetch_owner_adsbdb(hx):
    if time.time() < owner_backoff["adsbdb"]:
        return "skip"
    try:
        data = http_json(f"https://api.adsbdb.com/v0/aircraft/{hx}", timeout=7)
        return owners_lib.parse_adsbdb_aircraft(data)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        if e.code == 429:
            owner_backoff["adsbdb"] = time.time() + 600
            log("owner adsbdb 429: backing off 10 min")
            return "skip"
        log(f"owner adsbdb {hx}: HTTP {e.code}")
        return "err"
    except Exception as e:
        log(f"owner adsbdb {hx}: {type(e).__name__}")
        return "err"


def fetch_owner_hexdb(hx):
    if time.time() < owner_backoff["hexdb"]:
        return "skip"
    try:
        data = http_json(f"https://hexdb.io/api/v1/aircraft/{hx}", timeout=7)
        return owners_lib.parse_hexdb_aircraft(data)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        if e.code == 429:
            owner_backoff["hexdb"] = time.time() + 600
            log("owner hexdb 429: backing off 10 min")
            return "skip"
        log(f"owner hexdb {hx}: HTTP {e.code}")
        return "err"
    except Exception as e:
        log(f"owner hexdb {hx}: {type(e).__name__}")
        return "err"


def fetch_owner(hx):
    """Look up aircraft registered owner via adsbdb.com with hexdb.io fallback.

    Returns (record_or_None, should_cache). Only caches misses when at least one
    upstream source answered definitively (200/404) so transient outages retry later.
    """
    res1 = fetch_owner_adsbdb(hx)
    if isinstance(res1, dict):
        return res1, True
    res2 = fetch_owner_hexdb(hx)
    if isinstance(res2, dict):
        return res2, True
    answered = (res1 is None) or (res2 is None)
    return None, answered


def owner_worker():
    last_save = 0.0
    while True:
        owner_wake.wait(timeout=1.5)
        owner_wake.clear()
        resolved_any = False
        while True:
            with owner_lock:
                hx = owner_q.pop(0) if owner_q else None
                if hx:
                    owner_qset.discard(hx)
            if not hx:
                break
            if cached_owner(hx) != "miss":
                continue
            rec, cacheable = fetch_owner(hx)
            if cacheable:
                remember_owner(hx, rec)
                if rec:
                    resolved_any = True
            time.sleep(0.35)
        if resolved_any:
            notify_state()
        now = time.time()
        if owner_dirty and now - last_save > 60:
            save_owner_cache()
            last_save = now


def wx_brief(raw):
    if not raw:
        return None
    clouds = raw.get("clouds") or []
    if clouds:
        c = ", ".join(f"{x.get('cover')} {int(x['base']):,} ft" if x.get("base") else str(x.get("cover") or "") for x in clouds)
    else:
        c = raw.get("cover") or ""
    gust = f"G{raw['wgst']}" if raw.get("wgst") else ""
    wind = f"{raw['wdir']}° {raw.get('wspd')}{gust} kt" if raw.get("wdir") is not None else None
    temp_c = raw.get("temp")
    return {
        "station": raw.get("icaoId"), "raw": raw.get("rawOb") or "",
        "wind": wind, "wdir": raw.get("wdir"), "wspd": raw.get("wspd"),
        "vis": (str(raw.get("visib")) + " SM") if raw.get("visib") is not None else None,
        "clouds": c, "temp_f": None if temp_c is None else round(temp_c * 9 / 5 + 32),
        "flt": raw.get("fltCat"), "when": raw.get("obsTime"),
        "brief": " · ".join(x for x in [raw.get("fltCat"), wind, c] if x),
    }


def metar_url():
    if METAR_STATIONS:
        return "https://aviationweather.gov/api/data/metar?ids=" + ",".join(METAR_STATIONS) + "&format=json"
    ids = []
    for a in NEARBY:
        m = a.get("metar")
        if m and m not in ids:
            ids.append(m)
    if ids or len(HUBS) > 1:
        for h in HUBS:
            icao = h.get("icao")
            if icao and icao not in ids:
                ids.append(icao)
    if ids:
        return "https://aviationweather.gov/api/data/metar?ids=" + ",".join(ids) + "&format=json"
    # Auto-discover METAR stations around general area (~10 km rounded) anywhere on Earth
    q_lat, q_lon = external_query_coords()
    la0, la1 = max(-89.0, q_lat - 0.55), min(89.0, q_lat + 0.55)
    lo0, lo1 = max(-179.9, q_lon - 0.65), min(179.9, q_lon + 0.65)
    return f"https://aviationweather.gov/api/data/metar?bbox={la0:.2f},{lo0:.2f},{la1:.2f},{lo1:.2f}&format=json"


def refresh_wx():
    global dfw_flow_state, hub_flows
    try:
        _, data = http_pool.POOL.request_json(
            metar_url(),
            headers={"User-Agent": UA, "Accept": "application/json"}, timeout=8, max_bytes=200_000
        )
        st = {}
        for item in (data or [])[:12]:
            p = wx_brief(item)
            if p and p["station"]:
                st[p["station"]] = p
        wx["stations"] = st
        with lock:
            hub_flows = infer_all_hub_flows(HUBS, wx["stations"], cache["aircraft"].values())
            dfw_flow_state = hub_flows.get(HUB["code"]) if HUB else None
    except Exception as e:
        log(f"metar failed ({type(e).__name__})")
    finally:
        wx["t"] = time.time()
        wx["fetching"] = False


def maybe_refresh_wx():
    if not wx["fetching"] and time.time() - wx["t"] > WX_TTL:
        wx["fetching"] = True
        threading.Thread(target=refresh_wx, daemon=True).start()


def nearby_public():
    out = []
    for a in NEARBY:
        sta = a.get("metar")
        w = wx["stations"].get(sta) if sta else None
        item = {k: a[k] for k in ("code", "ident", "name", "city", "lat", "lon", "elev_ft", "metar", "runways") if k in a}
        item["d_home"] = round(haversine_mi(HOME_LAT, HOME_LON, a["lat"], a["lon"]), 1)
        if w:
            item["weather"] = dict(w)
            if a.get("metar_note"):
                item["weather"]["note"] = a["metar_note"]
        elif a.get("metar_note"):
            item["weather"] = {"note": a["metar_note"]}
        out.append(item)
    return out


def callsign_of_query(q):
    for kind, v in candidates(norm_query(q)):
        if kind == "callsign":
            return v
    return norm_query(q)


def attach_ga(ac):
    ga = routes_lib.is_ga(ac.get("callsign") or "", ac.get("reg") or "")
    if not ga:
        return False, None
    alt = ac.get("alt")
    if ac.get("ground"):
        best = None
        for a in NEARBY:
            nm = haversine_mi(ac["lat"], ac["lon"], a["lat"], a["lon"]) * 0.868976
            if best is None or nm < best[0]:
                best = (nm, a)
        if best and best[0] <= 3:
            alt = best[1]["elev_ft"]
    return True, routes_lib.nearby_hint(ac.get("lat"), ac.get("lon"), alt, ac.get("vrate") or 0, NEARBY)


def parse_rainviewer_payload(raw):
    """Validate RainViewer weather-maps.json and return normalized tile metadata."""
    if not isinstance(raw, dict):
        return None
    host = str(raw.get("host") or "").strip().rstrip("/")
    if host != RAINVIEWER_HOST:
        return None
    past = (raw.get("radar") or {}).get("past") or []
    frames = []
    for item in past:
        if not isinstance(item, dict):
            continue
        path = str(item.get("path") or "").strip()
        ts = item.get("time")
        if not isinstance(ts, (int, float)) or not re.fullmatch(r"/v2/radar/[A-Za-z0-9_-]{1,64}", path):
            continue
        frames.append({
            "time": int(ts),
            "tile_url": f"{host}{path}/256/{{z}}/{{x}}/{{y}}/2/1_1.png",
        })
    if not frames:
        return None
    latest = frames[-1]
    return {
        "ok": True,
        "provider": "rainviewer",
        "default_provider": RADAR_DEFAULT,
        "tile_url": latest["tile_url"],
        "time": latest["time"],
        "max_native_zoom": 7,
        "frames": frames[-6:],
    }


def get_rainviewer_radar(now=None, get=None):
    """Fetch and cache the latest RainViewer global radar index (5-min TTL)."""
    now = time.time() if now is None else now
    get = get or _get_json
    with radar_lock:
        if radar_cache["data"] and now - radar_cache["t"] < RAINVIEWER_TTL_SEC:
            return dict(radar_cache["data"])
    err = None
    parsed = None
    try:
        raw = get(RAINVIEWER_URL, timeout=6.0)
        parsed = parse_rainviewer_payload(raw)
        if not parsed:
            err = "invalid RainViewer payload"
    except Exception as e:
        err = f"{type(e).__name__}"
    with radar_lock:
        if parsed:
            radar_cache["t"] = now
            radar_cache["data"] = parsed
            radar_cache["error"] = None
            return dict(parsed)
        radar_cache["error"] = err
        if radar_cache["data"] and now - radar_cache["t"] < RAINVIEWER_MAX_STALE_SEC:
            stale = dict(radar_cache["data"])
            stale["stale"] = True
            return stale
    return {"ok": False, "provider": "rainviewer", "default_provider": RADAR_DEFAULT, "error": err or "unavailable"}


def build_meta():
    maybe_refresh_wx()
    return {
        "home": {"lat": HOME_LAT, "lon": HOME_LON, "elev_m": HOME_ELEV_M, "tz": HOME_TZ},
        "home_tz": HOME_TZ,
        "hub": HUB,
        "hubs": HUBS,
        "read_only": bool(READ_ONLY or DEMO_MODE),
        "demo_mode": DEMO_MODE,
        "tail_view_enabled": tail_view_enabled(),
        "airspace_enabled": airspace_enabled(),
        "mcp_enabled": mcp_enabled(),
        "mcp_token_set": bool(MCP_TOKEN),
        "units": UNITS,
        "radar_default": RADAR_DEFAULT,
        "airports": {k: {"lat": v[0], "lon": v[1], "name": v[2]} for k, v in AIRPORTS.items()},
        "nearby": nearby_public(),
        "dfw_flow": dfw_flow_state,
        "hub_flows": hub_flows,
        "default_radius_mi": DEFAULT_RADIUS_MI, "max_radius_mi": FETCH_RADIUS_MI,
        "overhead_radius_mi": OVERHEAD_RADIUS_MI,
    }


def _update_watch_life(item, hit, now):
    wid = item["id"]
    life = watch_life.setdefault(wid, {"saw_airborne": False, "landed_at": None})
    if hit is not None:
        if not hit["ground"]:
            life["saw_airborne"] = True
            life["landed_at"] = None
        elif life["saw_airborne"] and life["landed_at"] is None:
            life["landed_at"] = now
    landed_min = None if life["landed_at"] is None else max(0, round((now - life["landed_at"]) / 60))
    stale = bool(
        (landed_min is not None and landed_min >= 20)
        or (hit is None and item.get("added") and now - float(item["added"]) >= 86400)
    )
    return landed_min, stale


def build_state(compact=False):
    maybe_refresh_wx()
    settings = load_settings()
    pref = settings["toll_pref"]
    if cache["t"] == 0.0 or time.time() - cache["t"] >= effective_poll_sec():
        poll_event.set()
    if cache["t"] == 0.0:
        poll_done.wait(timeout=2.5)
    now = time.time()
    with lock:
        ac = cache["aircraft"]
        flows_snap = dict(hub_flows)
        hubs_by_code = {h["code"]: h for h in HUBS}
        watched = []
        hexes = set()
        watch_items = load_watch()
        valid_ids = {i["id"] for i in watch_items}
        for wid in [k for k in watch_life if k not in valid_ids]:
            del watch_life[wid]
        for item in watch_items:
            cands = candidates(item["query"])
            hit = match_local(cands, ac)
            cs = (hit or {}).get("callsign") or callsign_of_query(item["query"])
            rg = (hit or {}).get("reg") or ""
            lat, lon = (hit["lat"], hit["lon"]) if hit else (HOME_LAT, HOME_LON)
            rt = resolve_route(cs, rg, lat, lon)
            rt_to = (rt.get("to") or "").upper() if rt else ""
            if hit is not None and rt_to in hubs_by_code and (not hit.get("landing_dfw") or hit.get("app_hub") != rt_to):
                target_hub = hubs_by_code[rt_to]
                app = dfw_flow.classify_hub_approach(
                    hit["lat"], hit["lon"], hit["alt"], hit["gs"], hit["track"], hit["vrate"],
                    hub=target_hub, flow=flows_snap.get(rt_to), route_to=rt_to, ground=hit["ground"]
                )
                hit = {**hit,
                       "d_dfw": round(app["d_dfw"], 1) if app["d_dfw"] is not None else None,
                       "toward_dfw": app["toward_dfw"], "landing_dfw": app["landing_dfw"],
                       "dfw_phase": app["phase"], "eta_min": app["eta_min"],
                       "app_hub": rt_to if (app["landing_dfw"] or app["toward_dfw"]) else None}
            status, msg = watch_status(item, hit)
            landed_min, stale = _update_watch_life(item, hit, now)
            if hit:
                hexes.add(hit["hex"])
            ga, hint = attach_ga(hit) if hit else (routes_lib.is_ga(cs, rg), None)
            watched.append({**item, "status": status, "message": msg, "hex": hit["hex"] if hit else None,
                            "eta_min": hit["eta_min"] if hit else None, **leave_hint(item, hit, pref, rt=rt),
                            "route": rt, "ga": ga, "hint": hint,
                            "owner": resolve_owner(hit["hex"], auto=True) if hit else None,
                            "dfw_phase": (hit or {}).get("dfw_phase") or "",
                            "landed_min": landed_min, "stale": stale,
                            "reg": (hit or {}).get("reg") or "", "ac_type": (hit or {}).get("type") or "",
                            "callsign": cs,
                            "alt": hit["alt"] if hit else None, "gs": hit["gs"] if hit else None,
                            "vrate": hit["vrate"] if hit else None, "d_home": hit["d_home"] if hit else None,
                            "lat": hit["lat"] if hit else None, "lon": hit["lon"] if hit else None})
        out = []
        for a in ac.values():
            dq = trails.get(a["hex"], ())
            recent = list(dq)[-30:] if len(dq) > 30 else dq
            t = [[round(p[0], 4), round(p[1], 4), p[3] if p[3] is not None else (a["alt"] or 0)] for p in recent]
            ga, hint = attach_ga(a)
            rt = resolve_route(a.get("callsign") or "", a.get("reg") or "", a["lat"], a["lon"])
            is_w = a["hex"] in hexes
            auto_own = owners_lib.should_auto_lookup({**a, "ga": ga, "watched": is_w}, OVERHEAD_RADIUS_MI)
            owner = resolve_owner(a["hex"], auto=auto_own)
            item_out = {**a, "trail": t, "watched": is_w, "route": rt, "ga": ga, "hint": hint, "owner": owner}
            rt_to = (rt.get("to") or "").upper() if rt else ""
            if rt_to in hubs_by_code and (not a.get("landing_dfw") or a.get("app_hub") != rt_to):
                target_hub = hubs_by_code[rt_to]
                app = dfw_flow.classify_hub_approach(
                    a["lat"], a["lon"], a["alt"], a["gs"], a["track"], a["vrate"],
                    hub=target_hub, flow=flows_snap.get(rt_to), route_to=rt_to, ground=a["ground"]
                )
                item_out.update(d_dfw=round(app["d_dfw"], 1) if app["d_dfw"] is not None else None,
                                toward_dfw=app["toward_dfw"], landing_dfw=app["landing_dfw"],
                                dfw_phase=app["phase"], eta_min=app["eta_min"],
                                app_hub=rt_to if (app["landing_dfw"] or app["toward_dfw"]) else None)
            out.append(item_out)
        state = {
            "home": {"lat": HOME_LAT, "lon": HOME_LON, "elev_m": HOME_ELEV_M, "tz": HOME_TZ},
            "home_tz": HOME_TZ,
            "hub": HUB, "hubs": HUBS, "read_only": bool(READ_ONLY or DEMO_MODE), "demo_mode": DEMO_MODE, "units": UNITS,
            "settings": settings, "drive": drive_public(pref),
            "dfw_flow": dfw_flow_state,
            "hub_flows": flows_snap,
            "default_radius_mi": DEFAULT_RADIUS_MI, "max_radius_mi": FETCH_RADIUS_MI,
            "overhead_radius_mi": OVERHEAD_RADIUS_MI,
            "source": cache["source"], "feed_ok": cache["ok"], "feed_error": cache["error"],
            "feed_backoff": poll_now > POLL_BASE_SEC,
            "feed_limited": bool(feed_rate_limited and poll_now > POLL_BASE_SEC),
            "poll_base_s": POLL_BASE_SEC,
            "sdr": sdr_public(),
            "age_s": round(now - cache["t"], 1) if cache["t"] > 0 else 0.0, "poll_s": effective_poll_sec(), "now": now,
            "aircraft": out, "watched": watched,
            "overhead": recent_overhead_public(ac, hexes, now),
        }
        if not compact:
            state["airports"] = {k: {"lat": v[0], "lon": v[1], "name": v[2]} for k, v in AIRPORTS.items()}
            state["nearby"] = nearby_public()
        return state


# ---- optional Home Assistant sensor (off unless HA_PUSH=1 plus URL and a token) ---------
def ha_push_loop():
    global last_activity
    last = None
    while True:
        time.sleep(15)
        try:
            last_activity = time.time()
            st = build_state()
            w = st["watched"]
            order = ["landing", "inbound", "airborne", "ground", "not_found"]
            state = min((x["status"] for x in w), key=order.index) if w else "none"
            attrs = {"flights": [{"label": x.get("label"), "flight": x["query"], "status": x["status"],
                                  "eta_min": x["eta_min"]} for x in w], "friendly_name": "Watched flight status"}
            sig = json.dumps([state, attrs["flights"]], sort_keys=True)
            if sig != last:
                req = urllib.request.Request(
                    HA_URL.rstrip("/") + "/api/states/sensor.watched_flight_status",
                    data=json.dumps({"state": state, "attributes": attrs}).encode(), method="POST",
                    headers={"Authorization": "Bearer " + HA_TOKEN, "Content-Type": "application/json"})
                urllib.request.urlopen(req, timeout=8).read()
                last = sig
        except Exception:
            pass


def render_demo_ui():
    """Return the accessible welcome <dialog> and corner badge HTML only when DEMO_MODE=1."""
    if not DEMO_MODE:
        return ""
    repo = DEMO_REPO_URL
    return (
        '<button type="button" id="demo-badge" class="demo-badge" '
        'aria-haspopup="dialog" aria-controls="demo-modal" title="About this public demo">'
        'Demo · NYC · read-only</button>\n'
        f'    <dialog id="demo-modal" class="demo-modal" data-ack-version="{DEMO_ACK_VERSION}" '
        'aria-labelledby="demo-modal-title" aria-describedby="demo-modal-lead">\n'
        '      <div class="demo-card">\n'
        '        <div class="demo-kicker"><span class="demo-dot" aria-hidden="true"></span>Public Demo · NYC / JFK</div>\n'
        '        <h2 id="demo-modal-title">Welcome to OverMyHouse</h2>\n'
        '        <p id="demo-modal-lead" class="demo-lead">This is a public demo of OverMyHouse, a self-hosted app that shows the planes above your home.</p>\n'
        '        <ul class="demo-points">\n'
        '          <li>It\u2019s fixed on New York (JFK) and read-only: settings, location and anything you change are disabled or won\u2019t be saved.</li>\n'
        '          <li><strong>Not for safety use:</strong> Flight, weather and radar data come from public community sources and can be delayed, incomplete or wrong. Not for navigation, aviation or safety use.</li>\n'
        '          <li>Not affiliated with the FAA, any airline or airport.</li>\n'
        '          <li><strong>Privacy:</strong> this demo doesn\u2019t use your location, sets no cookies and has no analytics.</li>\n'
        f'          <li>Want it for your own home? Install it from Unraid Community Apps or <a href="{repo}#readme" target="_blank" rel="noopener noreferrer">GitHub</a>.</li>\n'
        '        </ul>\n'
        '        <p class="demo-credits">Data: '
        '<a href="https://www.adsb.lol" target="_blank" rel="noopener noreferrer">adsb.lol</a> '
        '(<a href="https://opendatacommons.org/licenses/odbl/" target="_blank" rel="noopener noreferrer">ODbL 1.0</a>) · '
        '<a href="https://adsb.fi" target="_blank" rel="noopener noreferrer">adsb.fi</a> (ODbL) · '
        '<a href="https://airplanes.live" target="_blank" rel="noopener noreferrer">airplanes.live</a> · '
        '<a href="https://aviationweather.gov" target="_blank" rel="noopener noreferrer">aviationweather.gov</a> (NOAA/NWS) · '
        '<a href="https://www.rainviewer.com" target="_blank" rel="noopener noreferrer">RainViewer</a> · '
        '<a href="https://ourairports.com" target="_blank" rel="noopener noreferrer">OurAirports</a> (Public Domain) · '
        '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">&copy; OpenStreetMap</a> · '
        f'<a href="{repo}#disclaimer" target="_blank" rel="noopener noreferrer">Full disclaimer</a></p>\n'
        '        <div class="demo-actions">\n'
        '          <button type="button" id="demo-accept" class="dlg-btn primary demo-accept" autofocus>I understand \u2014 show me the sky</button>\n'
        '        </div>\n'
        '      </div>\n'
        '    </dialog>'
    )


def request_origin(headers, conn_scheme="http"):
    """Build a safe scheme://host origin for og:url & og:image.

    Precedence:
    1. PUBLIC_BASE_URL (if configured) — always wins, ignores all request headers.
    2. TRUST_PROXY=1 — reads X-Forwarded-Host / X-Forwarded-Proto (falling back to Host / conn_scheme).
    3. Default (TRUST_PROXY=0) — reads only plain Host + actual connection scheme.
    """
    if PUBLIC_BASE_URL:
        return PUBLIC_BASE_URL
    if not headers:
        return ""
    scheme = conn_scheme if conn_scheme in ("http", "https") else "http"
    if TRUST_PROXY:
        raw_host = (headers.get("X-Forwarded-Host") or headers.get("Host") or "").split(",", 1)[0].strip()
        raw_proto = (headers.get("X-Forwarded-Proto") or "").split(",", 1)[0].strip().lower()
        if raw_proto in ("http", "https"):
            scheme = raw_proto
    else:
        raw_host = headers.get("Host") or ""
    host = valid_host(raw_host)
    return f"{scheme}://{host}" if host else ""


def render_og_url_meta(headers=None, conn_scheme="http"):
    """Render HTML-escaped og:url, og:image, and twitter:image tags so shared links preview cleanly."""
    origin = request_origin(headers, conn_scheme=conn_scheme)
    img_url = html_lib.escape(f"{origin}/og-preview.png" if origin else "/og-preview.png", quote=True)
    lines = []
    if origin:
        og_url = html_lib.escape(f"{origin}/", quote=True)
        lines.append(f'  <meta property="og:url" content="{og_url}">')
    lines.extend([
        f'  <meta property="og:image" content="{img_url}">',
        '  <meta property="og:image:width" content="1200">',
        '  <meta property="og:image:height" content="630">',
        '  <meta property="og:image:alt" content="OverMyHouse live flight radar and sky observatory">',
        f'  <meta name="twitter:image" content="{img_url}">',
    ])
    return "\n".join(lines)


def render_index_html(raw_bytes, headers=None, conn_scheme="http"):
    """Inject OG preview URLs and optional DEMO_MODE markup; keep self-hosted HTML clean when demo is off."""
    text = raw_bytes.decode("utf-8")
    text = text.replace("<!-- OG_URL_META -->", render_og_url_meta(headers, conn_scheme=conn_scheme))
    return text.replace("<!-- DEMO_UI -->", render_demo_ui()).encode("utf-8")


# ---- HTTP -------------------------------------------------------------------
CSP_BASE = ("default-src 'none'; script-src 'self'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; "
            "img-src 'self' data: https://tile.openstreetmap.org https://mesonet.agron.iastate.edu https://tilecache.rainviewer.com; connect-src 'self'; "
            "manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
CSP = ("default-src 'none'; script-src 'self'; "
       "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
       "font-src 'self' https://fonts.gstatic.com; "
       "img-src 'self' data: blob: https://tile.openstreetmap.org https://mesonet.agron.iastate.edu https://tilecache.rainviewer.com https://tiles.openfreemap.org https://s3.amazonaws.com/elevation-tiles-prod/; "
       "connect-src 'self' https://tiles.openfreemap.org https://s3.amazonaws.com/elevation-tiles-prod/; "
       "worker-src 'self' blob:; child-src 'self' blob:; "
       "manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")


_FA_HOST_LABEL_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$")
_FA_ASCII_DIGITS_RE = re.compile(r"^[0-9]+$")
_FA_BAD_CHARS_RE = re.compile(r"[\x00-\x1f\x7f;\s*\[\]]")


def _valid_frame_ancestor_origin(tok: str):
    """Validate and normalize a single http:// or https:// origin (hostname or IPv4 + optional :port).

    CSP host-source syntax does not support bracketed IPv6 literals, so those are rejected.
    Never raises on malformed input; returns None so bad tokens are dropped with a warning.
    """
    if not tok or _FA_BAD_CHARS_RE.search(tok):
        return None
    low = tok.lower()
    if not (low.startswith("http://") or low.startswith("https://")):
        return None
    try:
        parsed = urllib.parse.urlsplit(tok)
        if parsed.scheme.lower() not in ("http", "https"):
            return None
        if parsed.path or parsed.query or parsed.fragment:
            return None
        if parsed.username is not None or parsed.password is not None:
            return None
        netloc = parsed.netloc
        if not netloc or "@" in netloc or "/" in netloc or "?" in netloc or "#" in netloc:
            return None
        port = None
        if ":" in netloc:
            host_raw, port_raw = netloc.rsplit(":", 1)
            if ":" in host_raw or not _FA_ASCII_DIGITS_RE.fullmatch(port_raw):
                return None
            port = int(port_raw)
        else:
            host_raw = netloc
        if not host_raw or len(host_raw) > 253:
            return None
        try:
            ip = ipaddress.IPv4Address(host_raw)
            host_norm = str(ip)
        except ValueError:
            labels = host_raw.split(".")
            if labels[-1].isdigit() or any(not _FA_HOST_LABEL_RE.match(lbl) for lbl in labels):
                return None
            host_norm = host_raw.lower()
        if port is not None and not (1 <= port <= 65535):
            return None
        return f"{parsed.scheme.lower()}://{host_norm}" + (f":{port}" if port is not None else "")
    except ValueError:
        return None


def parse_frame_ancestors(raw: str) -> str:
    """Parse FRAME_ANCESTORS into a safe CSP frame-ancestors value.

    Accepts space- or comma-separated tokens. Allows only 'self', 'none', or
    strictly validated http:// / https:// origins (scheme + host/IP + optional
    :port). Invalid tokens are dropped with a warning. If 'none' is set alone,
    returns "'none'"; otherwise always prepends 'self' (deduplicated).
    """
    if not raw or not str(raw).strip():
        return "'self'"
    tokens = [t for t in re.split(r"[ \t,]+", str(raw).strip(" \t,")) if t]
    if not tokens:
        return "'self'"
    has_none = False
    has_self = False
    origins = []
    seen = set()
    for tok in tokens:
        low = tok.lower()
        if low == "'self'":
            has_self = True
            continue
        if low == "'none'":
            has_none = True
            continue
        norm = _valid_frame_ancestor_origin(tok)
        if norm is None:
            log(f"WARNING: FRAME_ANCESTORS ignored invalid token {repr(tok)[:80]}")
            continue
        if norm not in seen:
            seen.add(norm)
            origins.append(norm)
    if has_none and not has_self and not origins:
        return "'none'"
    if has_none and (has_self or origins):
        log("WARNING: FRAME_ANCESTORS ignored 'none' because other origins were also specified")
    return " ".join(["'self'", *origins])


_frame_ancestors_cache = ("", "'self'")


def frame_ancestors_value() -> str:
    """Resolve the active CSP frame-ancestors directive value (locked to 'self' in DEMO_MODE)."""
    global _frame_ancestors_cache
    if DEMO_MODE:
        return "'self'"
    raw = os.environ.get("FRAME_ANCESTORS", "")
    cached_raw, cached_val = _frame_ancestors_cache
    if raw != cached_raw:
        cached_val = parse_frame_ancestors(raw)
        _frame_ancestors_cache = (raw, cached_val)
    return cached_val


# Warm cache at import/startup so any invalid FRAME_ANCESTORS tokens are logged once on boot.
frame_ancestors_value()


def active_csp(cockpit_requested=False):
    """Return the tightly scoped CSP for Tail View when enabled; fall back to CSP_BASE when opted out."""
    base = CSP if (tail_view_enabled() or (not DEMO_MODE and cockpit_requested)) else CSP_BASE
    fa = frame_ancestors_value()
    if fa == "'self'":
        return base
    return base[:-len("'self'")] + fa


class PayloadTooLarge(Exception):
    pass
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json",
         ".webmanifest": "application/manifest+json", ".woff2": "font/woff2",
         ".txt": "text/plain; charset=utf-8", ".png": "image/png"}


class H(BaseHTTPRequestHandler):
    server_version = "overmyhouse"
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send(self, code, body, ctype, extra=None, csp=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Security-Policy", csp or active_csp())
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "origin")
        self.send_header("Cache-Control", "no-store" if ctype == "application/json" else "no-cache")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def js(self, code, obj):
        self.send(code, json.dumps(obj).encode(), "application/json")

    def stream_events(self):
        global sse_clients, last_activity
        with state_cond:
            if sse_clients >= SSE_MAX_CLIENTS:
                return self.js(503, {"error": "too many streams"})
            sse_clients += 1
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Content-Security-Policy", active_csp())
            self.end_headers()
            self.close_connection = True
            seen_ver = -1
            while True:
                last_activity = time.time()
                with state_cond:
                    if seen_ver == state_ver:
                        state_cond.wait(timeout=15.0)
                    cur_ver = state_ver
                if cur_ver != seen_ver:
                    seen_ver = cur_ver
                    payload = json.dumps(build_state(compact=True)).encode("utf-8")
                    self.wfile.write(b"event: state\ndata: " + payload + b"\n\n")
                else:
                    self.wfile.write(b": keepalive\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with state_cond:
                sse_clients = max(0, sse_clients - 1)

    def do_GET(self):
        global last_activity
        path, _, query = self.path.partition("?")
        if path in ("/healthz", "/health"):
            with lock:
                ac_n = len(cache["aircraft"])
                ovr_n = len(overhead_log)
            with route_lock:
                rt_n, rq_n = len(route_mem), len(route_q)
            with owner_lock:
                ow_n, oq_n = len(owner_mem), len(owner_q)
            return self.js(200, {
                "ok": True, "feed_ok": cache["ok"], "source": cache["source"],
                "aircraft_count": ac_n, "watched_count": len(load_watch()),
                "overhead_count": ovr_n, "route_cache_size": rt_n, "route_queue_size": rq_n,
                "owner_cache_size": ow_n, "owner_queue_size": oq_n,
                "sse_clients": sse_clients, "dfw_flow": dfw_flow_state["flow"] if dfw_flow_state else None,
                "hub": HUB["code"] if HUB else None, "hubs": [h["code"] for h in HUBS], "read_only": bool(READ_ONLY or DEMO_MODE), "units": UNITS,
                "radar_default": RADAR_DEFAULT,
                "local_adsb": bool(LOCAL_ADSB_URL), "local_adsb_only": LOCAL_ADSB_ONLY,
                "adsb_lol_key_set": bool(ADSB_LOL_API_KEY),
                "mcp_enabled": mcp_enabled(),
                "mcp_token_set": bool(MCP_TOKEN),
                "poll_s": poll_now, "drive_source": drive["source"], "drive": drive_status(),
                "uptime_s": round(time.time() - START_TIME),
            })
        if path == "/mcp":
            if not mcp_enabled():
                return self.js(404, {"error": "not found"})
            return self.send(
                405,
                json.dumps({"error": "method not allowed; use POST /mcp"}).encode(),
                "application/json",
                {"Allow": "POST", "MCP-Protocol-Version": mcp_lib.DEFAULT_PROTOCOL_VERSION},
            )
        if path == "/api/meta":
            last_activity = time.time()
            return self.js(200, build_meta())
        if path == "/api/satellites":
            last_activity = time.time()
            return self.js(200, satellites_lib.get_satellites(DATA_DIR, ua=UA))
        if path == "/api/airspace":
            return self.airspace(query)
        if path == "/api/radar":
            last_activity = time.time()
            return self.js(200, get_rainviewer_radar())
        if path == "/api/weather":
            last_activity = time.time()
            qs = urllib.parse.parse_qs(query)
            hub_code = HUB["code"] if HUB else ""
            req_ap = "" if DEMO_MODE else (qs.get("airport") or [""])[0]
            norm_req = airport_wait_lib.normalize_airport_code(req_ap)
            if norm_req:
                return self.js(200, weather_alerts_lib.get_weather_bundle(
                    HOME_LAT, HOME_LON, airport_code=norm_req, ua=UA,
                ))
            hub_codes = [h["code"] for h in HUBS if h.get("code")]
            return self.js(200, weather_alerts_lib.get_weather_bundle(
                HOME_LAT, HOME_LON, airport_code=hub_code, airport_codes=hub_codes or None, ua=UA,
            ))
        if path == "/api/airport-wait":
            last_activity = time.time()
            qs = urllib.parse.parse_qs(query)
            hub_code = HUB["code"] if HUB else ""
            req_raw = "" if DEMO_MODE else ((qs.get("code") or qs.get("airport") or [""])[0])
            req_norm = airport_wait_lib.normalize_airport_code(req_raw)
            if req_norm or len(HUBS) <= 1:
                ap_code = req_norm or hub_code
                data = airport_wait_lib.get_airport_wait(ap_code, ua=UA)
                if ap_code:
                    faa = weather_alerts_lib.get_faa_status(ap_code, ua=UA)
                    data["faa_alerts"] = faa.get("alerts") or []
                    data["faa_ok"] = bool(faa.get("ok"))
                else:
                    data["faa_alerts"] = []
                    data["faa_ok"] = True
                if ap_code:
                    data["airports"] = [dict(data)]
                return self.js(200, data)
            # Multi-hub default: fetch TSA wait + FAA status for each configured home airport
            hub_codes = [h["code"] for h in HUBS if h.get("code")]
            faa_all = weather_alerts_lib.get_faa_status(airport_codes=hub_codes, ua=UA)
            faa_by_ap = faa_all.get("by_airport") or {}
            faa_ok = bool(faa_all.get("ok"))
            entries = []
            for code in hub_codes:
                item = airport_wait_lib.get_airport_wait(code, ua=UA)
                faa_key = weather_alerts_lib._norm_faa_code(code)
                item["faa_alerts"] = list(faa_by_ap.get(faa_key) or [])
                item["faa_ok"] = faa_ok
                entries.append(item)
            primary = dict(entries[0]) if entries else {"ok": True, "airport": "", "supported": False, "faa_alerts": [], "faa_ok": True}
            primary["airports"] = entries
            return self.js(200, primary)
        if path == "/api/aviation-wx":
            last_activity = time.time()
            qs = urllib.parse.parse_qs(query)
            hub_code = HUB["code"] if HUB else ""
            req_ap = "" if DEMO_MODE else (qs.get("airport") or [""])[0]
            ap_code = airport_wait_lib.normalize_airport_code(req_ap) or hub_code
            return self.js(200, weather_alerts_lib.get_aviation_weather(
                HOME_LAT, HOME_LON, airport_code=ap_code, ua=UA,
            ))
        if path == "/api/daily-stats":
            last_activity = time.time()
            qs = urllib.parse.parse_qs(query)
            try:
                hrs = int((qs.get("hours") or ["24"])[0])
            except ValueError:
                hrs = 24
            return self.js(200, build_daily_stats(hours=hrs))
        if path == "/api/events":
            last_activity = time.time()
            return self.stream_events()
        if path == "/api/state":
            last_activity = time.time()
            compact = "compact=1" in query
            return self.js(200, build_state(compact=compact))
        if path == "/api/watch":
            return self.js(200, load_watch())
        if path == "/api/drive-config":
            return self.js(200, drive_config_public(load_drive_config()))
        m = re.fullmatch(r"/api/track/([0-9A-Fa-f]{4,8})", path)
        if m:
            return self.js(200, build_track(m.group(1)))
        rel = "index.html" if path == "/" else path.lstrip("/")
        f = (STATIC / rel).resolve()
        if STATIC.resolve() not in f.parents or not f.is_file():
            return self.js(404, {"error": "not found"})
        raw = f.read_bytes()
        csp = None
        if rel == "index.html":
            raw = render_index_html(raw, self.headers)
            qs_params = urllib.parse.parse_qs(query)
            # ?tail=1 opts this page load into Tail View (and its scoped tile CSP) when TAIL_VIEW_ENABLED=0.
            # ?tail=0 hides Tail View in the browser; the CSP stays as configured.
            tail_req = "1" in qs_params.get("tail", [])
            csp = active_csp(cockpit_requested=tail_req)
        self.send(200, raw, TYPES.get(f.suffix, "application/octet-stream"), csp=csp)

    def airspace(self, query):
        """GET /api/airspace?bbox=w,s,e,n: FAA airspace zones (US only). 404 when opted out."""
        global last_activity
        if not airspace_enabled():
            return self.js(404, {"error": "not found"})
        last_activity = time.time()
        raw = (urllib.parse.parse_qs(query).get("bbox") or [""])[0]
        try:
            bbox = airspace_lib.parse_bbox(raw)
            if DEMO_MODE:
                clipped = clip_demo_airspace_bbox(bbox)
                if clipped is None:
                    return self.js(200, airspace_lib.demo_out_of_bounds_payload(bbox))
                bbox = clipped
            return self.js(200, airspace_lib.get_airspace(bbox, DATA_DIR, ua=UA, log=log))
        except airspace_lib.BadBBox as e:
            return self.js(400, {"error": str(e)})
        except Exception as e:  # never 500 to the map
            log(f"airspace: unexpected error ({type(e).__name__})")
            return self.js(200, airspace_lib.unavailable_payload())

    def deny(self, msg="forbidden"):
        """403 that also closes the connection, so an unread request body can't be parsed as the next request
        (tailscale serve / Traefik reuse upstream connections)."""
        self.send(403, json.dumps({"error": msg}).encode(), "application/json", {"Connection": "close"})

    def reject_too_large(self):
        self.close_connection = True
        self.send(413, json.dumps({"error": "payload too large"}).encode(), "application/json", {"Connection": "close"})

    def body_json(self):
        raw_cl = self.headers.get("Content-Length")
        if raw_cl is not None and raw_cl.strip():
            try:
                n = int(raw_cl.strip())
            except ValueError:
                raise ValueError("bad content-length")
            if n < 0:
                raise ValueError("bad content-length")
        else:
            n = 0
        if n > 4096:
            self.close_connection = True   # rest of an oversized body is never read
            raise PayloadTooLarge()
        raw = self.rfile.read(n) if n > 0 else b""
        if self.headers.get("X-Requested-With") != "overhead":
            raise PermissionError
        return json.loads(raw or b"{}")

    def same_origin(self):
        """Block cross-site writes: Origin (or Referer) netloc must match an allowed host."""
        allowed = set()
        h = valid_host((self.headers.get("Host") or "").strip()).lower()
        if h:
            allowed.add(h)
        if PUBLIC_BASE_URL:
            pub_host = urllib.parse.urlsplit(PUBLIC_BASE_URL).netloc.lower()
            if pub_host:
                allowed.add(pub_host)
        if TRUST_PROXY:
            xfh = valid_host((self.headers.get("X-Forwarded-Host") or "").split(",", 1)[0].strip()).lower()
            if xfh:
                allowed.add(xfh)
        src = self.headers.get("Origin") or self.headers.get("Referer") or ""
        try:
            netloc = urllib.parse.urlsplit(src).netloc.lower()
            return bool(netloc) and netloc in allowed
        except Exception:
            return False

    def _mcp_client_ip(self):
        if TRUST_PROXY:
            xff = (self.headers.get("X-Forwarded-For") or "").split(",", 1)[0].strip()
            if xff:
                return xff
        return (self.client_address[0] if self.client_address else "") or "unknown"

    def _reject_mcp_too_large(self, content_length=0):
        # Drain moderate oversized bodies (up to 64 KB) before closing so HTTP clients
        # reliably receive the 413 JSON response instead of hitting a TCP RST mid-write.
        drain = min(max(0, int(content_length or 0)), 65536)
        if drain:
            try:
                self.rfile.read(drain)
            except Exception:
                pass
        self.close_connection = True
        self.send(
            413,
            json.dumps({"error": "payload too large", "max_bytes": mcp_lib.MAX_BODY_BYTES}).encode(),
            "application/json",
            {"Connection": "close", "MCP-Protocol-Version": mcp_lib.DEFAULT_PROTOCOL_VERSION},
        )
        try:
            self.wfile.flush()
        except Exception:
            pass

    def handle_mcp_post(self):
        """POST /mcp: stateless MCP Streamable HTTP JSON-RPC 2.0 endpoint."""
        global last_activity
        if not mcp_enabled():
            self.close_connection = True
            return self.send(404, json.dumps({"error": "not found"}).encode(), "application/json", {"Connection": "close"})
        host_hdr = (self.headers.get("Host") or "").strip()
        if not host_hdr or not valid_host(host_hdr) or not mcp_lib.is_allowed_mcp_host(
            host_hdr, allowed_hosts=MCP_ALLOWED_HOSTS, public_base_url=PUBLIC_BASE_URL,
        ):
            self.close_connection = True
            return self.deny("forbidden host")
        if self.headers.get("Origin") and not self.same_origin():
            self.close_connection = True
            return self.deny("forbidden origin")
        if not mcp_lib.check_bearer_token(self.headers.get("Authorization"), MCP_TOKEN):
            self.close_connection = True
            return self.send(
                401,
                json.dumps({"error": "unauthorized"}).encode(),
                "application/json",
                {"WWW-Authenticate": "Bearer", "Connection": "close"},
            )
        raw_cl = self.headers.get("Content-Length")
        if raw_cl is not None and raw_cl.strip():
            try:
                n = int(raw_cl.strip())
            except ValueError:
                self.close_connection = True
                return self.send(400, json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Bad Content-Length"}}).encode(), "application/json", {"Connection": "close"})
            if n < 0:
                self.close_connection = True
                return self.send(400, json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Bad Content-Length"}}).encode(), "application/json", {"Connection": "close"})
        else:
            n = 0
        if n > mcp_lib.MAX_BODY_BYTES:
            return self._reject_mcp_too_large(n)
        raw = self.rfile.read(n) if n > 0 else b""
        try:
            msg = json.loads(raw.decode("utf-8"))
        except Exception:
            return self.send(
                400,
                json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}).encode(),
                "application/json",
                {"MCP-Protocol-Version": mcp_lib.DEFAULT_PROTOCOL_VERSION},
            )
        client_ip = self._mcp_client_ip()
        heavy = mcp_lib.is_expensive_mcp_request(msg)
        allowed, retry_after = MCP_RATE_LIMITER.check(client_ip, heavy=heavy)
        if not allowed:
            return self.send(
                429,
                json.dumps({"error": "rate limit exceeded", "retry_after_s": retry_after}).encode(),
                "application/json",
                {"Retry-After": str(retry_after), "MCP-Protocol-Version": mcp_lib.DEFAULT_PROTOCOL_VERSION},
            )
        last_activity = time.time()
        hub_code = HUB["code"] if HUB else ""

        def _mcp_weather(req_ap=""):
            req_norm = "" if DEMO_MODE else airport_wait_lib.normalize_airport_code(req_ap)
            if req_norm:
                return weather_alerts_lib.get_weather_bundle(HOME_LAT, HOME_LON, airport_code=req_norm, ua=UA)
            hub_codes = [h["code"] for h in HUBS if h.get("code")]
            return weather_alerts_lib.get_weather_bundle(
                HOME_LAT, HOME_LON, airport_code=hub_code, airport_codes=hub_codes or None, ua=UA,
            )

        def _mcp_wait(req_ap=""):
            req_norm = "" if DEMO_MODE else airport_wait_lib.normalize_airport_code(req_ap)
            if req_norm or len(HUBS) <= 1:
                ap = req_norm or hub_code
                data = airport_wait_lib.get_airport_wait(ap, ua=UA)
                if ap:
                    faa = weather_alerts_lib.get_faa_status(ap, ua=UA)
                    data["faa_alerts"] = faa.get("alerts") or []
                    data["faa_ok"] = bool(faa.get("ok"))
                else:
                    data["faa_alerts"] = []
                    data["faa_ok"] = True
                return data
            hub_codes = [h["code"] for h in HUBS if h.get("code")]
            faa_all = weather_alerts_lib.get_faa_status(hub_code, airport_codes=hub_codes, ua=UA)
            faa_by_ap = faa_all.get("by_airport") or {}
            faa_ok = bool(faa_all.get("ok"))
            entries = []
            for code in hub_codes:
                item = airport_wait_lib.get_airport_wait(code, ua=UA)
                faa_key = weather_alerts_lib._norm_faa_code(code)
                item["faa_alerts"] = list(faa_by_ap.get(faa_key) or [])
                item["faa_ok"] = faa_ok
                entries.append(item)
            primary = dict(entries[0]) if entries else {"ok": True, "airport": "", "supported": False, "faa_alerts": [], "faa_ok": True}
            primary["airports"] = entries
            return primary

        def _mcp_aviation_wx(req_ap="", radius_mi=75.0):
            # Resolve 3-letter IATA (e.g. LHR -> EGLL) or 4-letter ICAO via the bundled world airport
            # catalog. Never blindly prefix "K" and never silently fall back to the home hub for an
            # unknown code. PIREPs are centred on the requested airport, not always on home.
            code = re.sub(r"[^A-Za-z0-9]", "", str(req_ap or "")).upper()
            if not code:
                return weather_alerts_lib.get_aviation_weather(
                    HOME_LAT, HOME_LON, airport_code=hub_code, radius_mi=radius_mi, ua=UA,
                )
            rec = lookup_world_airport(code)
            if rec is None or not rec.get("icao"):
                shown = mcp_lib._echo(code)
                return {
                    "ok": False,
                    "unknown_airport": True,
                    "error": (
                        f"Unknown airport code '{shown}'. Use a 3-letter IATA code (e.g. LHR, JFK) or a "
                        "4-letter ICAO code (e.g. EGLL, KJFK) from the built-in world airport catalog, "
                        "or omit 'airport' for the home airport."
                    ),
                    "airport_requested": shown,
                    "icao": "",
                    "taf": None,
                    "pireps": [],
                    "pirep_count": 0,
                }
            data = weather_alerts_lib.get_aviation_weather(
                rec["lat"], rec["lon"], airport_code=rec["icao"], radius_mi=radius_mi, ua=UA,
            )
            data = dict(data)
            data["airport"] = {"iata": rec.get("code"), "icao": rec.get("icao"), "name": rec.get("name")}
            data["center"] = {"lat": rec["lat"], "lon": rec["lon"]}
            return data

        provider = {
            "get_state": lambda: build_state(compact=True),
            "get_track": build_track,
            "hydrate_flight": hydrate_flight_for_mcp,
            "get_wx_stations": lambda: dict(wx.get("stations") or {}),
            "get_home": lambda: {"lat": HOME_LAT, "lon": HOME_LON, "elev_m": HOME_ELEV_M},
            "get_satellites": lambda: satellites_lib.get_satellites(DATA_DIR, ua=UA),
            "get_weather": _mcp_weather,
            "get_airport_wait": _mcp_wait,
            "get_aviation_weather": _mcp_aviation_wx,
            "get_daily_stats": lambda hours=24: build_daily_stats(hours=hours),
            "is_read_only": lambda: bool(READ_ONLY or DEMO_MODE),
            "watch_flight": mcp_watch_flight,
            "unwatch_flight": mcp_unwatch_flight,
            "get_base_url": lambda: request_origin(self.headers),
            "airspace_enabled": airspace_enabled,
            "get_airspace": lambda bbox: airspace_lib.get_airspace(bbox, DATA_DIR, ua=UA, log=log),
        }
        status, resp = mcp_lib.handle_jsonrpc(msg, provider)
        extra = {"MCP-Protocol-Version": mcp_lib.DEFAULT_PROTOCOL_VERSION}
        if resp is None:
            return self.send(status, b"", "application/json", extra)
        return self.send(status, json.dumps(resp).encode("utf-8"), "application/json", extra)

    def do_POST(self):
        if self.path.split("?", 1)[0] == "/mcp":
            return self.handle_mcp_post()
        if READ_ONLY or DEMO_MODE:
            return self.deny("Disabled in demo" if DEMO_MODE else "read-only mode")
        if self.path.split("?", 1)[0] == "/api/tail-lease":
            # Tail View poll lease: {"id"|"client_id": "<client id>", "interval_s": 2|4|10, "release": true|false}.
            # interval_s is optional (default TAIL_POLL_SEC). Hard-blocked (403) in DEMO_MODE.
            if DEMO_MODE:
                return self.deny("Disabled in demo")
            if not self.same_origin():
                return self.deny()
            try:
                d = self.body_json()
            except PayloadTooLarge:
                return self.reject_too_large()
            except PermissionError:
                return self.deny()
            except Exception:
                return self.js(400, {"error": "bad request"})
            if not isinstance(d, dict):
                return self.js(400, {"error": "bad request"})
            lease_id = d.get("id") if d.get("id") is not None else d.get("client_id")
            release = d.get("release") is True
            interval = clamp_tail_interval(d.get("interval_s"))
            ok, n, _woke = tail_lease_update(lease_id, release=release, interval_s=interval)
            if not ok:
                return self.js(400, {"error": "bad lease id"})
            active_iv = tail_active_interval()
            return self.js(200, {"ok": True, "active": n > 0, "ttl_s": TAIL_LEASE_TTL_SEC,
                                 "interval_s": interval,
                                 "active_interval_s": active_iv if active_iv is not None else POLL_BASE_SEC,
                                 "poll_s": effective_poll_sec()})
        if self.path.split("?", 1)[0] == "/api/drive-config":
            if not self.same_origin():
                return self.deny()
            try:
                d = self.body_json()
                cfg = normalize_drive_config(d, load_drive_config())
            except PayloadTooLarge:
                return self.reject_too_large()
            except PermissionError:
                return self.deny()
            except ValueError as e:
                msg = str(e) if str(e) and not str(e).startswith(("could not", "invalid literal")) else "bad request"
                return self.js(400, {"error": msg})
            except Exception:
                return self.js(400, {"error": "bad request"})
            try:
                save_drive_config(cfg)
            except OSError:
                return self.js(503, {"error": "data directory is not writable"})
            return self.js(200, drive_config_public(cfg))
        if self.path.split("?", 1)[0] == "/api/settings":
            try:
                d = self.body_json()
                cur = load_settings()
                if "rot" in d:
                    rot = float(d["rot"])
                    if not math.isfinite(rot):
                        raise ValueError
                    cur["rot"] = round(rot % 360, 1)
                if "toll_pref" in d:
                    if d["toll_pref"] not in ("tolls", "no_tolls"):
                        raise ValueError
                    cur["toll_pref"] = d["toll_pref"]
            except PayloadTooLarge:
                return self.reject_too_large()
            except PermissionError:
                return self.js(403, {"error": "forbidden"})
            except Exception:
                return self.js(400, {"error": "bad request"})
            try:
                save_settings(cur)
            except OSError:
                return self.js(503, {"error": "data directory is not writable"})
            return self.js(200, load_settings())
        if self.path.split("?", 1)[0] != "/api/watch":
            return self.js(404, {"error": "not found"})
        try:
            d = self.body_json()
        except PayloadTooLarge:
            return self.reject_too_large()
        except PermissionError:
            return self.js(403, {"error": "forbidden"})
        except Exception:
            return self.js(400, {"error": "bad request"})
        q = norm_query(str(d.get("query", "")))
        label = re.sub(r"[<>]", "", str(d.get("label", "")).strip())[:40]
        if not re.fullmatch(r"[A-Z0-9]{2,12}", q):
            return self.js(400, {"error": "Enter a flight number like AA1234 or AAL1234, a tail number, or a 6-character ICAO hex."})
        with watch_lock:
            items = load_watch()
            if len(items) >= 20:
                return self.js(400, {"error": "Watch list is full (20)."})
            items = [i for i in items if i["query"] != q]
            items.append({"id": uuid.uuid4().hex[:8], "query": q, "label": label, "added": int(time.time())})
            try:
                save_watch(items)
            except OSError:
                return self.js(503, {"error": "data directory is not writable"})
        global force_refresh, last_activity
        last_activity = time.time()
        with lock:
            force_refresh = True
        poll_done.clear()
        poll_event.set()
        poll_done.wait(timeout=1.5)
        self.js(200, items)

    def _mcp_method_not_allowed(self):
        """Unsupported HTTP method on /mcp -> JSON 405 with Allow: POST (never the default 501 HTML page)."""
        if not mcp_enabled():
            self.close_connection = True
            return self.send(404, json.dumps({"error": "not found"}).encode(), "application/json", {"Connection": "close"})
        self.close_connection = True
        return self.send(
            405,
            json.dumps({"error": "method not allowed; use POST /mcp"}).encode(),
            "application/json",
            {"Allow": "POST", "MCP-Protocol-Version": mcp_lib.DEFAULT_PROTOCOL_VERSION, "Connection": "close"},
        )

    def do_PUT(self):
        if self.path.split("?", 1)[0] == "/mcp":
            return self._mcp_method_not_allowed()
        return self._mcp_method_not_allowed_other("PUT")

    def do_PATCH(self):
        if self.path.split("?", 1)[0] == "/mcp":
            return self._mcp_method_not_allowed()
        return self._mcp_method_not_allowed_other("PATCH")

    def do_OPTIONS(self):
        # No CORS is offered (cross-origin browser requests are rejected), so an OPTIONS preflight
        # gets the same JSON 405 + Allow: POST as GET/DELETE instead of a 204 CORS response.
        if self.path.split("?", 1)[0] == "/mcp":
            return self._mcp_method_not_allowed()
        return self._mcp_method_not_allowed_other("OPTIONS")

    def _mcp_method_not_allowed_other(self, method):
        # Paths other than /mcp keep the previous behaviour (501 Unsupported method).
        self.send_error(501, "Unsupported method (%r)" % method)

    def do_DELETE(self):
        if self.path.split("?", 1)[0] == "/mcp":
            if not mcp_enabled():
                return self.js(404, {"error": "not found"})
            return self.send(
                405,
                json.dumps({"error": "method not allowed; stateless MCP server"}).encode(),
                "application/json",
                {"Allow": "POST", "MCP-Protocol-Version": mcp_lib.DEFAULT_PROTOCOL_VERSION},
            )
        if READ_ONLY or DEMO_MODE:
            return self.deny("Disabled in demo" if DEMO_MODE else "read-only mode")
        m = re.fullmatch(r"/api/watch/([0-9a-f]{8})", self.path.split("?", 1)[0])
        if not m:
            return self.js(404, {"error": "not found"})
        try:
            self.body_json()
        except PermissionError:
            return self.js(403, {"error": "forbidden"})
        except Exception:
            pass
        with watch_lock:
            items = [i for i in load_watch() if i["id"] != m.group(1)]
            try:
                save_watch(items)
            except OSError:
                return self.js(503, {"error": "data directory is not writable"})
        notify_state()
        self.js(200, items)


if __name__ == "__main__":
    ensure_data_dir()
    load_route_cache()
    load_owner_cache()
    load_daily_stats()
    threading.Thread(target=poll_loop, daemon=True).start()
    threading.Thread(target=route_worker, daemon=True).start()
    threading.Thread(target=owner_worker, daemon=True).start()
    threading.Thread(target=drive_loop, daemon=True).start()
    if HA_PUSH and HA_URL and HA_TOKEN:
        threading.Thread(target=ha_push_loop, daemon=True).start()
    ThreadingHTTPServer.daemon_threads = True
    httpd = ThreadingHTTPServer(("0.0.0.0", PORT), H)

    def _graceful_shutdown(signum, _frame):
        log(f"received signal {signum}; flushing caches and shutting down")
        if route_dirty:
            save_route_cache()
        if owner_dirty:
            save_owner_cache()
        if daily_stats_dirty:
            save_daily_stats()
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, _graceful_shutdown)
    try:
        httpd.serve_forever()
    finally:
        if route_dirty:
            save_route_cache()
        if owner_dirty:
            save_owner_cache()
        if daily_stats_dirty:
            save_daily_stats()
        http_pool.POOL.close_all()
        httpd.server_close()
