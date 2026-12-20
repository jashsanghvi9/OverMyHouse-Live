"""Airspace zones backend (stdlib only, gated by AIRSPACE_ENABLED in server.py; ON by default).

Fetches FAA airspace for a map viewport from the free, keyless FAA ArcGIS FeatureServer layers
(Class B/C/D, special use airspace, prohibited areas, long-term national defense TFR areas),
normalizes it into one GeoJSON FeatureCollection with plain-English properties, and caches it
per fixed grid tile in memory and under DATA_DIR/airspace/ so nearby viewports share entries.

The browser never calls the FAA: it only calls GET /api/airspace?bbox=west,south,east,north.
FAA data covers the US and its territories only; other areas return coverage "none".
Informational only. Not for navigation.
"""
import concurrent.futures, hashlib, itertools, json, math, os, re, threading, time, urllib.parse
from collections import OrderedDict
from pathlib import Path

ARCGIS_BASE = "https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/ArcGIS/rest/services"

GRID_DEG = 1.0               # bboxes snap outward to this grid; one cache entry per grid tile
MAX_SPAN_DEG = 4.0           # max snapped width/height per request (bigger -> 400)
TTL_SEC = 24 * 3600          # refresh each tile at most once a day
MAX_STALE_SEC = 14 * 86400   # keep serving a cached tile this long if the source is failing
FETCH_TIMEOUT_SEC = 10.0
MAX_RESPONSE_BYTES = 6_000_000
MEM_MAX_TILES = 48           # in-memory LRU (container mem_limit is 100m)
MEM_MAX_BYTES = 8_000_000
DISK_MAX_TILES = 200         # on-disk LRU under DATA_DIR/airspace/
DISK_MAX_BYTES = 20_000_000
COLD_TILE_BUDGET = 4         # max tiles fetched from the FAA inside one request
FETCH_WORKERS = 4            # max tiles fetched at the same time (one shared pool)
REQUEST_TIME_BUDGET_SEC = 15.0  # stop waiting for this request's fetches after this long
PAGE_SIZE = 2000             # ArcGIS records per page when a response is truncated
MAX_PAGES = 6                # more pages than this -> treat the tile as failed, never cache as complete
BACKOFF_MIN_SEC = 60
BACKOFF_MAX_SEC = 1800
CACHE_VERSION = 1

ATTRIBUTION = "Airspace: FAA"
NOTE = "Informational only. Not for navigation."
NO_COVERAGE_NOTE = "No airspace data for this area (FAA data covers the US only)"
STALE_NOTE = "Airspace data may be out of date"
PARTIAL_NOTE = "Airspace data is still loading"

_SUA_FIELDS = ("GLOBAL_ID,NAME,TYPE_CODE,LOWER_DESC,LOWER_VAL,LOWER_UOM,LOWER_CODE,"
               "UPPER_DESC,UPPER_VAL,UPPER_UOM,UPPER_CODE,TIMESOFUSE,CONT_AGENT,REMARKS")
LAYERS = (
    {"id": "class", "service": "Class_Airspace", "where": "CLASS IN ('B','C','D')",
     "fields": ("GLOBAL_ID,NAME,CLASS,LOCAL_TYPE,TYPE_CODE,LOWER_DESC,LOWER_VAL,LOWER_UOM,LOWER_CODE,"
                "UPPER_DESC,UPPER_VAL,UPPER_UOM,UPPER_CODE,WKHR_CODE,WKHR_RMK")},
    {"id": "sua", "service": "Special_Use_Airspace", "where": "1=1", "fields": _SUA_FIELDS},
    {"id": "prohibited", "service": "Prohibited_Areas", "where": "1=1", "fields": _SUA_FIELDS},
    {"id": "nda", "service": "National_Defense_Airspace_TFR_Areas", "where": "1=1",
     "fields": "GLOBAL_ID,NAME,TYPE_CODE,LOCAL_TYPE,WKHR_CODE,WKHR_RMK"},
)

# Generous boxes (west, south, east, north) around FAA coverage: CONUS + nearby offshore warning
# areas, Alaska (both sides of the antimeridian), Hawaii, Puerto Rico/USVI, Guam/CNMI, American Samoa.
US_COVERAGE_BOXES = (
    (-131.0, 22.0, -63.0, 51.0),
    (-180.0, 50.0, -128.0, 73.0),
    (170.0, 50.0, 180.0, 73.0),
    (-162.0, 17.0, -153.0, 24.0),
    (-68.5, 16.5, -63.5, 19.5),
    (143.5, 12.5, 147.0, 21.0),
    (-172.0, -15.5, -168.0, -10.5),
)

SUA_KINDS = {"R": "restricted", "P": "prohibited", "MOA": "moa", "W": "warning", "A": "alert", "D": "danger"}
CLASS_KINDS = {"B": "class_b", "C": "class_c", "D": "class_d"}

RULES = {
    "class_b": "Class B: ATC clearance required before entering.",
    "class_c": "Class C: two-way radio contact with ATC required before entering.",
    "class_d": "Class D: two-way radio contact with the tower required.",
    "restricted": ("Restricted area: entry only with permission of the controlling agency when active. "
                   "Flying may be hazardous when active."),
    "prohibited": "Prohibited area: no aircraft, including drones.",
    "moa": "MOA: military training. VFR traffic may fly through with caution; check whether it is active.",
    "warning": ("Warning area: hazardous military activity possible, usually offshore. "
                "Use caution and check whether it is active."),
    "alert": "Alert area: high volume of pilot training or unusual aerial activity. Use extra caution.",
    "danger": "Danger area: activity dangerous to aircraft may take place.",
    "nda_tfr": ("Long-term security TFR (national defense airspace): flight restrictions apply when "
                "activated by NOTAM, drones included. Check NOTAMs before flying."),
}
DRONE_NOTE = "Drone note: in controlled airspace, drones need LAANC or FAA authorization (recreational flyers too)."
SENTINELS = (-9998, -9999)


class BadBBox(ValueError):
    """Invalid or oversized bbox (the API answers 400)."""


# ---- bbox -------------------------------------------------------------------
def parse_bbox(raw):
    """Parse "west,south,east,north" (degrees) into floats; raise BadBBox when invalid."""
    if not isinstance(raw, str) or not raw.strip() or len(raw) > 200:
        raise BadBBox("bbox must be west,south,east,north")
    parts = raw.split(",")
    if len(parts) != 4:
        raise BadBBox("bbox must be west,south,east,north")
    try:
        w, s, e, n = (float(p) for p in parts)
    except ValueError:
        raise BadBBox("bbox values must be numbers") from None
    if not all(math.isfinite(v) for v in (w, s, e, n)):
        raise BadBBox("bbox values must be finite")
    if not (-180.0 <= w <= 180.0 and -180.0 <= e <= 180.0 and -90.0 <= s <= 90.0 and -90.0 <= n <= 90.0):
        raise BadBBox("bbox out of range")
    if w >= e or s >= n:
        raise BadBBox("bbox must have west < east and south < north (antimeridian-crossing boxes are not supported)")
    return w, s, e, n


def snap_bbox(bbox, grid=GRID_DEG, max_span=MAX_SPAN_DEG):
    """Snap a bbox outward to the grid; raise BadBBox when the requested box is larger than max_span.

    The cap applies to the requested span, so a max_span-wide viewport that is not grid-aligned is
    accepted even though its snapped span can be up to max_span + grid.
    """
    w, s, e, n = bbox
    if e - w > max_span + 1e-9 or n - s > max_span + 1e-9:
        raise BadBBox(f"bbox too large (max {max_span:g} degrees per side)")
    sw = max(-180.0, math.floor(w / grid) * grid)
    ss = max(-90.0, math.floor(s / grid) * grid)
    se = min(180.0, math.ceil(e / grid) * grid)
    sn = min(90.0, math.ceil(n / grid) * grid)
    return sw, ss, se, sn


def tiles_for(snapped, grid=GRID_DEG):
    """Grid tiles (west, south, east, north) covering a snapped bbox."""
    w, s, e, n = snapped
    nx, ny = int(round((e - w) / grid)), int(round((n - s) / grid))
    return [(w + i * grid, s + j * grid, w + (i + 1) * grid, s + (j + 1) * grid)
            for j in range(ny) for i in range(nx)]


def tile_key(tile):
    return f"{tile[0]:+.2f}_{tile[1]:+.2f}_{tile[2] - tile[0]:.2f}"


def in_us_coverage(bbox):
    """True when the bbox touches the generous FAA coverage boxes."""
    w, s, e, n = bbox
    return any(w < bx_e and e > bx_w and s < bx_n and n > bx_s for bx_w, bx_s, bx_e, bx_n in US_COVERAGE_BOXES)


# ---- normalization ----------------------------------------------------------
def _num(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    try:
        f = float(str(v).strip().replace(",", ""))
    except ValueError:
        return None
    return f if math.isfinite(f) else None


def _txt(v, limit=400):
    if v is None:
        return ""
    s = re.sub(r"\s+", " ", str(v)).strip()
    return s[:limit]


def normalize_alt(val, uom=None, code=None, desc=None):
    """Return {"value", "unit", "ref", "text"} for an FAA altitude (value/UOM/code), handling sentinels.

    ref is SFC, MSL, AGL, STD (flight level), UNLTD, or None when unknown.
    """
    v = _num(val)
    uom = _txt(uom).upper()
    code = _txt(code).upper()
    desc = _txt(desc).upper()
    if code in ("UNLTD", "UNL") or (v is not None and int(v) in SENTINELS):
        if desc == "AA":
            return {"value": 18000, "unit": "FT", "ref": "MSL", "text": "up to but not including FL180"}
        return {"value": None, "unit": None, "ref": "UNLTD", "text": "Unlimited"}
    if v is None:
        return {"value": None, "unit": None, "ref": None, "text": "Unknown"}
    if uom == "FL" or code == "STD":
        fl = int(round(v if v < 1000 else v / 100.0))
        return {"value": fl, "unit": "FL", "ref": "STD", "text": f"FL{fl:03d}"}
    feet = int(round(v * 3.28084)) if uom == "M" else int(round(v))
    if code == "SFC" and feet <= 0:
        return {"value": 0, "unit": "FT", "ref": "SFC", "text": "Surface"}
    if code in ("SFC", "AGL"):  # FAA uses SFC with a positive value for heights above ground
        return {"value": feet, "unit": "FT", "ref": "AGL", "text": f"{feet:,} ft AGL"}
    if code == "MSL" or (code == "" and feet > 0):
        return {"value": feet, "unit": "FT", "ref": "MSL", "text": f"{feet:,} ft MSL"}
    if feet == 0:
        return {"value": 0, "unit": "FT", "ref": "SFC", "text": "Surface"}
    return {"value": feet, "unit": "FT", "ref": None, "text": f"{feet:,} ft"}


def _class_times(p):
    rmk = _txt(p.get("WKHR_RMK"))
    code = _txt(p.get("WKHR_CODE")).upper()
    if code == "H24":
        return "Continuous (24 hours)" + (f"; {rmk}" if rmk else "")
    if rmk:
        return rmk
    if code == "NOTAM":
        return "Hours may change by NOTAM"
    return ""


def kind_for(layer_id, p):
    """Map a source record to our kind, or None to drop it."""
    if layer_id == "class":
        return CLASS_KINDS.get(_txt(p.get("CLASS")).upper())
    if layer_id == "sua":
        return SUA_KINDS.get(_txt(p.get("TYPE_CODE")).upper())
    if layer_id == "prohibited":
        return "prohibited"
    if layer_id == "nda":
        return "nda_tfr"
    return None


def _valid_geometry(g):
    return (isinstance(g, dict) and g.get("type") in ("Polygon", "MultiPolygon")
            and isinstance(g.get("coordinates"), list) and len(g["coordinates"]) > 0)


def normalize_feature(layer_id, feat):
    """Normalize one ArcGIS GeoJSON feature into our feature, or None when it is not wanted/valid."""
    if not isinstance(feat, dict):
        return None
    p = feat.get("properties") or {}
    g = feat.get("geometry")
    if not isinstance(p, dict) or not _valid_geometry(g):
        return None
    kind = kind_for(layer_id, p)
    if not kind:
        return None
    name = _txt(p.get("NAME"), 160) or kind.replace("_", " ").title()
    if layer_id == "nda":
        floor = {"value": 0, "unit": "FT", "ref": "SFC", "text": "Surface"}
        ceiling = {"value": None, "unit": None, "ref": None, "text": "See NOTAM"}
        times = _txt(p.get("WKHR_RMK")) or "By NOTAM"
        agency = ""
    else:
        floor = normalize_alt(p.get("LOWER_VAL"), p.get("LOWER_UOM"), p.get("LOWER_CODE"), p.get("LOWER_DESC"))
        ceiling = normalize_alt(p.get("UPPER_VAL"), p.get("UPPER_UOM"), p.get("UPPER_CODE"), p.get("UPPER_DESC"))
        if _txt(p.get("UPPER_DESC")).upper() == "TNI" and ceiling["ref"] not in (None, "UNLTD"):
            ceiling["text"] = "up to but not including " + ceiling["text"]
        times = _class_times(p) if layer_id == "class" else _txt(p.get("TIMESOFUSE"))
        agency = _txt(p.get("CONT_AGENT"), 160)
    props = {
        "kind": kind,
        "name": name,
        "floor": floor,
        "ceiling": ceiling,
        "times": times,
        "agency": agency,
        "rules": RULES[kind],
        "source": ATTRIBUTION,
    }
    remarks = _txt(p.get("REMARKS"))
    if remarks:
        props["remarks"] = remarks
    if kind in ("class_b", "class_c", "class_d"):
        props["drone_note"] = DRONE_NOTE
    gid = _txt(p.get("GLOBAL_ID"), 64)
    if gid:
        fid = gid
    else:
        fid = hashlib.sha1(json.dumps([kind, name, g], sort_keys=True).encode()).hexdigest()[:16]
    return {"type": "Feature", "id": f"{layer_id}:{fid}", "geometry": g, "properties": props}


def is_truncated(payload):
    """True when ArcGIS says the response hit its record limit (exceededTransferLimit)."""
    if not isinstance(payload, dict):
        return False
    if payload.get("exceededTransferLimit") is True:
        return True
    props = payload.get("properties")
    return isinstance(props, dict) and props.get("exceededTransferLimit") is True


def parse_layer(layer_id, payload):
    """Validate an ArcGIS GeoJSON response and normalize its features; raise ValueError on bad data."""
    if not isinstance(payload, dict):
        raise ValueError("response is not a JSON object")
    if "error" in payload:
        raise ValueError("source returned an error")
    if payload.get("type") != "FeatureCollection" or not isinstance(payload.get("features"), list):
        raise ValueError("response is not a GeoJSON FeatureCollection")
    out = []
    for f in payload["features"]:
        nf = normalize_feature(layer_id, f)
        if nf:
            out.append(nf)
    return out


def merge_features(feature_lists):
    """Merge tiles/layers: dedupe by feature id, and prohibited areas by name (SUA P vs Prohibited_Areas)."""
    out, seen_ids, seen_prohibited = [], set(), set()
    for feats in feature_lists:
        for f in feats:
            fid = f.get("id")
            if fid in seen_ids:
                continue
            p = f["properties"]
            if p["kind"] == "prohibited":
                key = p["name"].upper()
                if key in seen_prohibited:
                    continue
                seen_prohibited.add(key)
            seen_ids.add(fid)
            out.append(f)
    return out


def query_url(layer, tile, offset=0):
    w, s, e, n = tile
    q = {
        "where": layer["where"],
        "geometry": f"{w:g},{s:g},{e:g},{n:g}",
        "geometryType": "esriGeometryEnvelope",
        "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects",
        "outFields": layer["fields"],
        "returnGeometry": "true",
        "outSR": "4326",
        "f": "geojson",
        "maxAllowableOffset": "0.0005",
        "geometryPrecision": "4",
        "orderByFields": "OBJECTID",  # stable order so resultOffset paging never skips or repeats records
    }
    if offset:
        q["resultOffset"] = str(int(offset))
        q["resultRecordCount"] = str(PAGE_SIZE)
    return f"{ARCGIS_BASE}/{layer['service']}/FeatureServer/0/query?" + urllib.parse.urlencode(q)


# ---- cache ------------------------------------------------------------------
def _default_fetch_factory(ua):
    import http_pool

    def fetch(url):
        status, data = http_pool.POOL.request_json(
            url, headers={"User-Agent": ua, "Accept": "application/geo+json, application/json"},
            timeout=FETCH_TIMEOUT_SEC, max_bytes=MAX_RESPONSE_BYTES)
        if status != 200:
            raise ValueError(f"HTTP {status}")
        return data
    return fetch


_tmp_seq = itertools.count(1)


class AirspaceCache:
    """Per-tile cache: memory LRU + bounded disk LRU, daily refresh, 14-day stale fallback, backoff."""

    def __init__(self, data_dir=None, fetch=None, ua="overmyhouse-live/1.0", clock=time.time, log=None):
        self.dir = Path(data_dir) / "airspace" if data_dir is not None else None
        self.fetch = fetch or _default_fetch_factory(ua)
        self.clock = clock
        self.log = log or (lambda msg: None)
        self.lock = threading.Lock()
        self.mem = OrderedDict()  # key -> {"fetched_at", "features", "bytes"}
        self.mem_bytes = 0
        self.inflight = {}        # key -> threading.Event
        self.fail_streak = 0
        self.backoff_until = 0.0
        self.fetch_count = 0
        self.pool = None          # shared ThreadPoolExecutor, created on first use

    def _pool(self):
        with self.lock:
            if self.pool is None:
                self.pool = concurrent.futures.ThreadPoolExecutor(
                    max_workers=FETCH_WORKERS, thread_name_prefix="airspace")
            return self.pool

    # disk helpers (best effort; read-only or missing /data just means memory-only)
    def _path(self, key):
        return self.dir / f"tile_{key}.json" if self.dir else None

    def _disk_load(self, key):
        p = self._path(key)
        if not p or not p.is_file():
            return None
        try:
            d = json.loads(p.read_text("utf-8"))
            if d.get("v") != CACHE_VERSION or not isinstance(d.get("features"), list):
                return None
            os.utime(p)  # LRU touch
            return {"fetched_at": float(d.get("fetched_at") or 0.0), "features": d["features"]}
        except (OSError, ValueError, TypeError):
            return None

    def _disk_save(self, key, entry, text):
        p = self._path(key)
        if not p:
            return
        tmp = None
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.parent / f".{p.name}.{os.getpid()}.{threading.get_ident()}.{next(_tmp_seq)}.tmp"
            tmp.write_text(text, "utf-8")
            os.replace(tmp, p)
            tmp = None
            self._disk_prune()
        except OSError as e:
            self.log(f"airspace: cache write skipped ({type(e).__name__})")
        finally:
            if tmp is not None:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass

    def _disk_prune(self):
        try:
            files = [(f.stat().st_mtime, f.stat().st_size, f) for f in self.dir.glob("tile_*.json")]
        except OSError:
            return
        files.sort(key=lambda t: t[0], reverse=True)  # newest first
        total = 0
        for i, (_, size, f) in enumerate(files):
            total += size
            if i >= DISK_MAX_TILES or total > DISK_MAX_BYTES:
                try:
                    f.unlink()
                except OSError:
                    pass

    def _mem_put(self, key, entry, nbytes):
        old = self.mem.pop(key, None)
        if old:
            self.mem_bytes -= old["bytes"]
        entry = dict(entry, bytes=nbytes)
        self.mem[key] = entry
        self.mem_bytes += nbytes
        while self.mem and (len(self.mem) > MEM_MAX_TILES or self.mem_bytes > MEM_MAX_BYTES):
            _, ev = self.mem.popitem(last=False)
            self.mem_bytes -= ev["bytes"]

    def _get_cached(self, key):
        with self.lock:
            e = self.mem.get(key)
            if e:
                self.mem.move_to_end(key)
                return e
        d = self._disk_load(key)
        if d:
            with self.lock:
                self._mem_put(key, d, len(json.dumps(d["features"])))
            return d
        return None

    def _fetch_layer(self, layer, tile):
        """Fetch one layer for a tile, paging with resultOffset while ArcGIS reports truncation."""
        feats, offset = [], 0
        for _ in range(MAX_PAGES):
            self.fetch_count += 1
            payload = self.fetch(query_url(layer, tile, offset))
            page = parse_layer(layer["id"], payload)
            feats.extend(page)
            if not is_truncated(payload):
                return feats
            got = len(payload.get("features") or [])
            if got == 0:
                break
            offset += got
        raise ValueError(f"{layer['service']} result still truncated after paging")

    def _fetch_tile(self, tile):
        return merge_features([self._fetch_layer(layer, tile) for layer in LAYERS])

    def _plan(self, tile, fetch_ok):
        """Decide what to do with a tile without fetching.

        Returns (key, cached, action, ev) with action one of "fresh", "fetch" (this request owns the
        fetch), "wait" (another request is fetching it), "skip" (no fetch allowed or backing off).
        """
        key = tile_key(tile)
        now = self.clock()
        cached = self._get_cached(key)
        if cached and now - cached["fetched_at"] < TTL_SEC:
            return key, cached, "fresh", None
        with self.lock:
            backing_off = now < self.backoff_until
            ev = self.inflight.get(key)
            if ev is not None:
                return key, cached, "wait", ev
            if backing_off or not fetch_ok:
                return key, cached, "skip", None
            self.inflight[key] = threading.Event()
        return key, cached, "fetch", None

    def _run_fetch(self, tile, key, cached, now):
        """Fetch a tile this request owns (see _plan) and store it. Returns (entry or None, state)."""
        try:
            feats = self._fetch_tile(tile)
            entry = {"fetched_at": now, "features": feats}
            text = json.dumps({"v": CACHE_VERSION, "fetched_at": now, "features": feats}, separators=(",", ":"))
            with self.lock:
                self._mem_put(key, entry, len(text))
                self.fail_streak = 0
                self.backoff_until = 0.0
            self._disk_save(key, entry, text)
            return entry, "fresh"
        except Exception as e:  # network, HTTP, JSON or schema failure: never crash the map
            with self.lock:
                # Parallel tile fetches in one request fail together: only the first failure outside an
                # active backoff window bumps the streak, so one bad request backs off 60 s, not ~8 min.
                t = self.clock()
                if t >= self.backoff_until:
                    self.fail_streak += 1
                    delay = min(BACKOFF_MAX_SEC, BACKOFF_MIN_SEC * (2 ** (self.fail_streak - 1)))
                    self.backoff_until = t + delay
                    bumped = True
                else:
                    delay, bumped = round(self.backoff_until - t), False
            if bumped:
                self.log(f"airspace: FAA fetch failed ({type(e).__name__}); backing off {delay}s")
            return self._fallback(cached, now)
        finally:
            with self.lock:
                done = self.inflight.pop(key, None)
            if done is not None:
                done.set()

    def _settle(self, key, cached, action, ev=None, deadline=None):
        """Result for a tile this request did not fetch itself. Returns (entry or None, state).

        "wait": another request is fetching the tile; wait for it (bounded by deadline), then use the cache.
        "skip"/"pending": no fetch here; use stale fallback if any, otherwise "pending" (client should ask
        again) when the tile was left for a later request, or "missing" when the source is failing.
        """
        if action == "wait" and ev is not None:
            timeout = FETCH_TIMEOUT_SEC * len(LAYERS) + 5
            if deadline is not None:
                timeout = max(0.0, min(timeout, deadline - time.monotonic()))
            ev.wait(timeout)
            cached = self._get_cached(key) or cached
            if cached and self.clock() - cached["fetched_at"] < TTL_SEC:
                return cached, "fresh"
            if not ev.is_set():
                entry, state = self._fallback(cached, self.clock())
                return entry, ("pending" if state == "missing" else state)
        entry, state = self._fallback(cached, self.clock())
        if state == "missing" and action == "pending":
            return None, "pending"
        return entry, state

    @staticmethod
    def _fallback(cached, now):
        if cached and now - cached["fetched_at"] < MAX_STALE_SEC:
            return cached, "stale"
        return None, "missing"

    def tile(self, tile):
        """Return (entry or None, state) for one tile: "fresh", "stale", "missing" or "pending"."""
        key, cached, action, ev = self._plan(tile, True)
        if action == "fresh":
            return cached, "fresh"
        if action == "fetch":
            return self._run_fetch(tile, key, cached, self.clock())
        return self._settle(key, cached, action, ev)

    def get(self, bbox):
        """Return the /api/airspace payload for an already-parsed bbox (raises BadBBox when oversized).

        At most COLD_TILE_BUDGET tiles are fetched from the FAA per request, FETCH_WORKERS at a time,
        and the request waits at most REQUEST_TIME_BUDGET_SEC for them. Tiles left over are reported
        with status "partial" (partial: true) so the client can ask again.
        """
        snapped = snap_bbox(bbox)
        base = {"type": "FeatureCollection", "bbox": list(snapped), "attribution": ATTRIBUTION, "note": NOTE}
        if not in_us_coverage(snapped):
            return dict(base, features=[], coverage="none", status="ok", stale=False, partial=False,
                        fetched_at=None, message=NO_COVERAGE_NOTE)
        deadline = time.monotonic() + REQUEST_TIME_BUDGET_SEC
        plans = []  # (tile, key, cached, action, ev)
        budget = COLD_TILE_BUDGET
        for t in tiles_for(snapped):
            key, cached, action, ev = self._plan(t, budget > 0)
            if action == "fetch":
                budget -= 1
            elif action == "skip" and budget <= 0:
                action = "pending"  # left for a later request, not a source failure
            plans.append((t, key, cached, action, ev))
        results = {}
        futures = {}
        now = self.clock()
        for i, (t, key, cached, action, ev) in enumerate(plans):
            if action == "fetch":
                futures[self._pool().submit(self._run_fetch, t, key, cached, now)] = i
        for i, (t, key, cached, action, ev) in enumerate(plans):
            if action == "fresh":
                results[i] = (cached, "fresh")
            elif action != "fetch":
                results[i] = self._settle(key, cached, action, ev, deadline)
        for fut, i in futures.items():
            t, key, cached, action, ev = plans[i]
            try:
                results[i] = fut.result(timeout=max(0.0, deadline - time.monotonic()))
            except concurrent.futures.TimeoutError:
                entry, state = self._fallback(cached, self.clock())
                results[i] = (entry, "pending" if state == "missing" else state)
            except Exception as e:  # defensive: _run_fetch already handles fetch errors
                self.log(f"airspace: tile worker failed ({type(e).__name__})")
                results[i] = self._fallback(cached, self.clock())
        lists, states, times = [], [], []
        for i in range(len(plans)):
            entry, state = results[i]
            states.append(state)
            if entry:
                lists.append(entry["features"])
                times.append(entry["fetched_at"])
        with self.lock:
            backing_off = self.clock() < self.backoff_until
        if backing_off:  # the source just failed: asking again soon won't help, report what we have
            states = ["missing" if x == "pending" else x for x in states]
        pending = states.count("pending")
        if all(s == "missing" for s in states):
            return dict(base, features=[], coverage="us", status="unavailable", stale=True, partial=False,
                        pending_tiles=0, fetched_at=None, message="Airspace data unavailable right now")
        stale = any(s in ("stale", "missing") for s in states)
        out = dict(base, features=merge_features(lists), coverage="us", stale=stale,
                   partial=pending > 0, pending_tiles=pending, fetched_at=min(times) if times else None)
        if pending:
            out["status"] = "partial"
            out["message"] = PARTIAL_NOTE + ("; " + STALE_NOTE.lower() if stale else "")
        elif stale:
            out["status"] = "stale"
            out["message"] = STALE_NOTE
        else:
            out["status"] = "ok"
        return out


_default = None
_default_lock = threading.Lock()


DEMO_OUT_OF_BOUNDS_NOTE = "Airspace data in demo mode is limited to the demo area"


def demo_out_of_bounds_payload(bbox):
    w, s, e, n = bbox
    return {"type": "FeatureCollection", "bbox": [w, s, e, n], "features": [], "coverage": "none",
            "status": "ok", "stale": False, "partial": False, "fetched_at": None,
            "attribution": ATTRIBUTION, "note": NOTE, "message": DEMO_OUT_OF_BOUNDS_NOTE}


def get_airspace(raw_bbox, data_dir, ua="overmyhouse-live/1.0", log=None):
    """Entry point used by server.py. Raises BadBBox for a 400; otherwise always returns a payload."""
    global _default
    bbox = raw_bbox if isinstance(raw_bbox, tuple) and len(raw_bbox) == 4 else parse_bbox(raw_bbox)
    with _default_lock:
        if _default is None:
            _default = AirspaceCache(data_dir, ua=ua, log=log)
        cache = _default
    return cache.get(bbox)


def unavailable_payload():
    return {"type": "FeatureCollection", "features": [], "coverage": "us", "status": "unavailable",
            "stale": True, "partial": False, "fetched_at": None, "attribution": ATTRIBUTION, "note": NOTE,
            "message": "Airspace data unavailable right now"}
