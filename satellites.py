"""CelesTrak bright satellite GP orbital element cache (stdlib only).

Fetches the public CelesTrak 'visual' GP JSON at most twice daily (12h TTL),
extracts curated iconic naked-eye spacecraft (ISS, Tiangong, Hubble), and
persists them atomically to DATA_DIR/satellites.json so restarts stay warm.
"""
import itertools, json, os, threading, time, urllib.request
from pathlib import Path

CELESTRAK_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=json"
TTL_SEC = 12 * 3600
MAX_STALE_SEC = 7 * 86400
FAIL_COOLDOWN_SEC = 900

CATALOG = {
    25544: {"name": "ISS", "full_name": "International Space Station", "kind": "station", "color": "#5ef2d6", "priority": 1},
    48274: {"name": "Tiangong", "full_name": "Tiangong Space Station (CSS)", "kind": "station", "color": "#80e5ff", "priority": 2},
    20580: {"name": "Hubble", "full_name": "Hubble Space Telescope", "kind": "telescope", "color": "#c9a8ff", "priority": 3},
}

_lock = threading.Lock()
_mem = {"fetched_at": 0.0, "last_attempt": 0.0, "satellites": [], "error": None, "loaded_disk": False}


def parse_gp_records(raw):
    """Extract and validate curated satellite orbital elements from a CelesTrak GP JSON list."""
    if not isinstance(raw, list):
        return []
    out = []
    seen = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            cid = int(item.get("NORAD_CAT_ID"))
        except (TypeError, ValueError):
            continue
        meta = CATALOG.get(cid)
        if not meta or cid in seen:
            continue
        epoch = str(item.get("EPOCH") or "").strip()
        if not epoch or "T" not in epoch:
            continue
        if not epoch.endswith("Z") and "+" not in epoch[10:]:
            epoch += "Z"
        try:
            rec = {
                "id": cid,
                "name": meta["name"],
                "full_name": meta["full_name"],
                "kind": meta["kind"],
                "color": meta["color"],
                "priority": meta["priority"],
                "epoch": epoch,
                "inclination": float(item["INCLINATION"]),
                "ra_of_asc_node": float(item["RA_OF_ASC_NODE"]),
                "eccentricity": float(item["ECCENTRICITY"]),
                "arg_of_pericenter": float(item["ARG_OF_PERICENTER"]),
                "mean_anomaly": float(item["MEAN_ANOMALY"]),
                "mean_motion": float(item["MEAN_MOTION"]),
                "mean_motion_dot": float(item.get("MEAN_MOTION_DOT") or 0.0),
            }
        except (KeyError, TypeError, ValueError):
            continue
        if not (0.0 <= rec["eccentricity"] < 0.25 and 10.0 <= rec["mean_motion"] <= 18.0):
            continue
        seen.add(cid)
        out.append(rec)
    out.sort(key=lambda r: r["priority"])
    return out


def _cache_path(data_dir):
    return Path(data_dir) / "satellites.json"


def _load_disk(data_dir):
    p = _cache_path(data_dir)
    if not p.is_file():
        return 0.0, []
    try:
        d = json.loads(p.read_text("utf-8"))
        fetched = float(d.get("fetched_at") or 0.0)
        sats = d.get("satellites")
        if isinstance(sats, list) and sats:
            return fetched, sats
    except Exception:
        pass
    return 0.0, []


_tmp_seq = itertools.count(1)


def _save_disk(data_dir, fetched_at, sats):
    tmp = None
    fd = None
    try:
        p = _cache_path(data_dir)
        p.parent.mkdir(parents=True, exist_ok=True)
        text = json.dumps({"fetched_at": fetched_at, "satellites": sats})
        tmp = p.parent / f".{p.name}.{os.getpid()}.{threading.get_ident()}.{next(_tmp_seq)}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        f = os.fdopen(fd, "w", encoding="utf-8")
        fd = None
        with f:
            f.write(text)
        os.replace(tmp, p)
    except Exception:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        if tmp is not None:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass


def _default_get(url, ua, timeout=10.0):
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read(1_500_000).decode("utf-8", "replace"))


def get_satellites(data_dir, ua="overmyhouse-live/1.0", now=None, get=None):
    """Return cached curated satellite GP elements, refreshing from CelesTrak every 12h."""
    now = time.time() if now is None else now
    with _lock:
        if not _mem["loaded_disk"]:
            f_at, sats = _load_disk(data_dir)
            if sats:
                _mem["fetched_at"] = f_at
                _mem["satellites"] = sats
            _mem["loaded_disk"] = True
        fresh = _mem["satellites"] and (now - _mem["fetched_at"] < TTL_SEC)
        cooling = _mem["last_attempt"] and (now - _mem["last_attempt"] < FAIL_COOLDOWN_SEC)
        if fresh or cooling:
            stale = bool(_mem["satellites"]) and (now - _mem["fetched_at"] >= TTL_SEC)
            return {
                "ok": bool(_mem["satellites"]),
                "source": "celestrak",
                "fetched_at": _mem["fetched_at"],
                "stale": stale,
                "satellites": list(_mem["satellites"]),
                **({"error": _mem["error"]} if not _mem["satellites"] and _mem["error"] else {}),
            }

    err = None
    parsed = []
    try:
        raw = get(CELESTRAK_URL) if get is not None else _default_get(CELESTRAK_URL, ua)
        parsed = parse_gp_records(raw)
        if not parsed:
            err = "empty CelesTrak catalog"
    except Exception as e:
        err = type(e).__name__

    with _lock:
        _mem["last_attempt"] = now
        if parsed:
            _mem["fetched_at"] = now
            _mem["satellites"] = parsed
            _mem["error"] = None
            _save_disk(data_dir, now, parsed)
            return {
                "ok": True,
                "source": "celestrak",
                "fetched_at": now,
                "stale": False,
                "satellites": list(parsed),
            }
        _mem["error"] = err
        if _mem["satellites"] and (now - _mem["fetched_at"] < MAX_STALE_SEC):
            return {
                "ok": True,
                "source": "celestrak",
                "fetched_at": _mem["fetched_at"],
                "stale": True,
                "satellites": list(_mem["satellites"]),
            }
        return {"ok": False, "source": "celestrak", "fetched_at": 0.0, "stale": False, "satellites": [], "error": err or "unavailable"}


def reset_cache():
    """Reset in-memory satellite cache (used in unit tests)."""
    with _lock:
        _mem.update({"fetched_at": 0.0, "last_attempt": 0.0, "satellites": [], "error": None, "loaded_disk": False})
