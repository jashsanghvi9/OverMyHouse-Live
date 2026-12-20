"""Tests for the experimental Airspace zones backend (airspace.py) and GET /api/airspace.

Offline only: saved FAA ArcGIS responses (public NYC/JFK-area and DFW-area records) live in
tests/airspace_fixtures/. Run: python3 tests/airspace.test.py
"""
import json, os, sys, tempfile, threading, time, unittest, urllib.error, urllib.parse, urllib.request
from pathlib import Path

os.environ.setdefault("HOME_LAT", "40.6413")
os.environ.setdefault("HOME_LON", "-73.7781")
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="airspace-test-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import airspace as A

FIX = Path(__file__).resolve().parent / "airspace_fixtures"


def fixture(name):
    return json.loads((FIX / name).read_text("utf-8"))


LAYER_FIXTURES = {
    "Class_Airspace": "class_nyc.json",
    "Special_Use_Airspace": "sua_nynj.json",
    "Prohibited_Areas": "prohibited_nyc.json",
    "National_Defense_Airspace_TFR_Areas": "nda_dfw.json",
}

JFK_BBOX = (-73.95, 40.55, -73.65, 40.75)
DFW_BBOX = (-97.2, 32.7, -96.9, 33.0)
SEATTLE_BBOX = (-122.5, 47.4, -122.2, 47.7)
LONDON_BBOX = (-0.5, 51.3, 0.3, 51.7)
PACIFIC_BBOX = (-140.0, 10.0, -137.5, 12.5)


class FakeFAA:
    """Stands in for the network: answers each layer query with its fixture, or fails on demand."""

    def __init__(self):
        self.calls = []
        self.fail = False
        self.bad = False

    def __call__(self, url):
        self.calls.append(url)
        if self.fail:
            raise urllib.error.URLError("FAA unreachable (test)")
        if self.bad:
            return {"error": {"code": 500, "message": "boom"}}
        for service, name in LAYER_FIXTURES.items():
            if f"/{service}/FeatureServer/0/query?" in url:
                return fixture(name)
        raise AssertionError("unexpected url " + url)


class Clock:
    def __init__(self, t=1_800_000_000.0):
        self.t = t

    def __call__(self):
        return self.t


def kinds(features):
    return sorted({f["properties"]["kind"] for f in features})


def by_name(features, name):
    return [f for f in features if f["properties"]["name"] == name]


class ParsingTests(unittest.TestCase):
    def test_class_layer_keeps_only_b_c_d(self):
        feats = A.parse_layer("class", fixture("class_nyc.json"))
        self.assertEqual(kinds(feats), ["class_b", "class_c", "class_d"])
        self.assertFalse([f for f in feats if "CLASS E" in f["properties"]["name"]])
        b = [f for f in feats if f["properties"]["kind"] == "class_b"][0]["properties"]
        self.assertEqual(b["rules"], "Class B: ATC clearance required before entering.")
        self.assertIn("LAANC", b["drone_note"])
        self.assertEqual(b["times"], "Continuous (24 hours)")
        self.assertEqual(b["source"], "Airspace: FAA")
        teb = by_name(feats, "TETERBORO CLASS D")[0]["properties"]
        self.assertEqual(teb["floor"]["text"], "Surface")
        self.assertEqual(teb["ceiling"], {"value": 2500, "unit": "FT", "ref": "MSL", "text": "2,500 ft MSL"})
        self.assertEqual(teb["rules"], "Class D: two-way radio contact with the tower required.")
        isp = by_name(feats, "LONG ISLAND MACARTHUR AIRPORT CLASS C")[0]["properties"]
        self.assertEqual(isp["times"], "Legal description references NOTAM")
        for f in feats:
            self.assertIn(f["geometry"]["type"], ("Polygon", "MultiPolygon"))
            self.assertTrue(f["id"].startswith("class:"))

    def test_sua_layer_kinds_times_agency(self):
        feats = A.parse_layer("sua", fixture("sua_nynj.json"))
        self.assertEqual(kinds(feats), ["alert", "danger", "moa", "prohibited", "restricted", "warning"])
        r = by_name(feats, "R-5001B")[0]["properties"]
        self.assertEqual(r["kind"], "restricted")
        self.assertEqual(r["floor"]["text"], "4,000 ft MSL")
        self.assertEqual(r["ceiling"]["text"], "8,000 ft MSL")
        self.assertIn("SUNRISE FRI - SUNSET SUN", r["times"])
        self.assertEqual(r["agency"], "U.S. AIR FORCE, MCGUIRE RADAR APPROACH CONTROL")
        self.assertIn("hazardous", r["rules"])
        moa = by_name(feats, "ABEL EAST MOA")[0]["properties"]
        self.assertEqual(moa["ceiling"]["text"], "up to but not including 13,000 ft MSL")
        self.assertIn("VFR traffic may fly through with caution", moa["rules"])
        p75 = by_name(feats, "P-75")[0]["properties"]
        self.assertEqual(p75["rules"], "Prohibited area: no aircraft, including drones.")
        self.assertEqual(p75["ceiling"]["text"], "1,000 ft AGL")
        r4001a = by_name(feats, "R-4001A")[0]["properties"]
        self.assertEqual(r4001a["ceiling"]["ref"], "UNLTD")
        self.assertEqual(r4001a["remarks"], "EXCLUDES R-4001C")
        self.assertNotIn("drone_note", r4001a)

    def test_prohibited_and_nda_layers(self):
        pro = A.parse_layer("prohibited", fixture("prohibited_nyc.json"))
        self.assertEqual([f["properties"]["name"] for f in pro], ["P-75"])
        nda = A.parse_layer("nda", fixture("nda_dfw.json"))
        self.assertEqual(len(nda), 1)
        p = nda[0]["properties"]
        self.assertEqual(p["kind"], "nda_tfr")
        self.assertEqual(p["times"], "BY NOTAM")
        self.assertIn("Check NOTAMs", p["rules"])
        self.assertEqual(p["ceiling"]["text"], "See NOTAM")

    def test_bad_payloads_raise(self):
        for bad in (None, [], "x", {"error": {"code": 400}}, {"type": "Feature"}, {"type": "FeatureCollection"}):
            with self.assertRaises(ValueError):
                A.parse_layer("sua", bad)

    def test_bad_features_are_skipped(self):
        payload = {"type": "FeatureCollection", "features": [
            None, {"properties": {"TYPE_CODE": "R"}, "geometry": None},
            {"properties": {"TYPE_CODE": "ZZZ"}, "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [0, 1], [0, 0]]]}},
            {"properties": {"TYPE_CODE": "R", "NAME": None, "LOWER_VAL": None, "UPPER_VAL": "abc"},
             "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [1, 0], [0, 1], [0, 0]]]}},
        ]}
        feats = A.parse_layer("sua", payload)
        self.assertEqual(len(feats), 1)
        p = feats[0]["properties"]
        self.assertEqual(p["name"], "Restricted")
        self.assertEqual(p["floor"]["text"], "Unknown")
        self.assertEqual(p["ceiling"]["text"], "Unknown")
        self.assertEqual(p["agency"], "")

    def test_prohibited_dedupes_across_layers(self):
        merged = A.merge_features([A.parse_layer("sua", fixture("sua_nynj.json")),
                                   A.parse_layer("prohibited", fixture("prohibited_nyc.json"))])
        self.assertEqual(len(by_name(merged, "P-75")), 1)


class AltitudeTests(unittest.TestCase):
    def test_surface(self):
        self.assertEqual(A.normalize_alt(0, "FT", "SFC")["text"], "Surface")
        self.assertEqual(A.normalize_alt("0", "FT", "SFC")["ref"], "SFC")

    def test_msl(self):
        self.assertEqual(A.normalize_alt(7000, "FT", "MSL"), {"value": 7000, "unit": "FT", "ref": "MSL", "text": "7,000 ft MSL"})
        self.assertEqual(A.normalize_alt("10000", "FT", None)["text"], "10,000 ft MSL")

    def test_agl(self):
        self.assertEqual(A.normalize_alt("1000", "FT", "SFC")["text"], "1,000 ft AGL")
        self.assertEqual(A.normalize_alt(1200, "FT", "AGL")["ref"], "AGL")

    def test_flight_levels(self):
        self.assertEqual(A.normalize_alt("180", "FL", "STD"), {"value": 180, "unit": "FL", "ref": "STD", "text": "FL180"})
        self.assertEqual(A.normalize_alt("310", None, "STD")["text"], "FL310")
        self.assertEqual(A.normalize_alt("85", "FL", "STD")["text"], "FL085")

    def test_sentinels_and_missing(self):
        self.assertEqual(A.normalize_alt("-9998", None, "UNLTD")["text"], "Unlimited")
        self.assertEqual(A.normalize_alt(-9998, None, None)["ref"], "UNLTD")
        self.assertEqual(A.normalize_alt(-9998, None, None, "AA")["text"], "up to but not including FL180")
        self.assertEqual(A.normalize_alt(None)["text"], "Unknown")
        self.assertEqual(A.normalize_alt("n/a", "FT", "MSL")["value"], None)
        self.assertEqual(A.normalize_alt(float("nan"))["text"], "Unknown")


class BBoxTests(unittest.TestCase):
    def test_parse_valid(self):
        self.assertEqual(A.parse_bbox("-74.1,40.5,-73.5,40.9"), (-74.1, 40.5, -73.5, 40.9))

    def test_parse_invalid(self):
        for raw in ("", "1,2,3", "1,2,3,4,5", "a,b,c,d", "nan,1,2,3", "inf,1,2,3", "-74,41,-73,40",
                    "-73,40,-74,41", "-190,40,-73,41", "-74,-91,-73,41", "1,1,1,1", "1" * 300, None):
            with self.assertRaises(A.BadBBox, msg=repr(raw)):
                A.parse_bbox(raw)

    def test_snap_outward_and_tiles(self):
        snapped = A.snap_bbox((-73.95, 40.55, -73.65, 40.75))
        self.assertEqual(snapped, (-74.0, 40.0, -73.0, 41.0))
        self.assertEqual(A.tiles_for(snapped), [(-74.0, 40.0, -73.0, 41.0)])
        two = A.snap_bbox((-74.2, 40.5, -73.5, 40.9))
        self.assertEqual(len(A.tiles_for(two)), 2)
        self.assertEqual(A.tile_key((-74.0, 40.0, -73.0, 41.0)), "-74.00_+40.00_1.00")

    def test_size_limit(self):
        self.assertEqual(len(A.tiles_for(A.snap_bbox((-100.0, 30.0, -96.0, 34.0)))), 16)
        # Review point 1: the cap applies to the requested span, so a 4 deg viewport off the grid
        # (which snaps to 5 deg) is accepted.
        self.assertEqual(A.snap_bbox((-97.5, 32.5, -93.5, 33.5)), (-98.0, 32.0, -93.0, 34.0))
        self.assertEqual(len(A.tiles_for(A.snap_bbox((-97.5, 32.5, -93.5, 36.5)))), 25)
        self.assertEqual(A.snap_bbox((-100.0, 30.0, -96.0, 34.0)), (-100.0, 30.0, -96.0, 34.0))
        with self.assertRaises(A.BadBBox):
            A.snap_bbox((-100.5, 30.0, -96.0, 34.0))
        with self.assertRaises(A.BadBBox):
            A.snap_bbox((-97.5, 32.5, -93.4, 33.5))
        with self.assertRaises(A.BadBBox):
            A.snap_bbox((-125.0, 24.0, -66.0, 50.0))

    def test_coverage(self):
        for b in (JFK_BBOX, DFW_BBOX, SEATTLE_BBOX, (-158.1, 21.2, -157.6, 21.5), (-66.2, 18.3, -65.9, 18.5),
                  (-150.1, 61.0, -149.7, 61.3), (144.6, 13.3, 144.9, 13.6)):
            self.assertTrue(A.in_us_coverage(b), b)
        for b in (LONDON_BBOX, PACIFIC_BBOX, (2.2, 48.8, 2.5, 49.0), (139.6, 35.5, 139.9, 35.8)):
            self.assertFalse(A.in_us_coverage(b), b)


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="airspace-cache-")
        self.faa = FakeFAA()
        self.clock = Clock()
        self.cache = A.AirspaceCache(self.tmp.name, fetch=self.faa, clock=self.clock)

    def tearDown(self):
        self.tmp.cleanup()

    def test_jfk_returns_normalized_zones(self):
        out = self.cache.get(JFK_BBOX)
        self.assertEqual(out["type"], "FeatureCollection")
        self.assertEqual(out["coverage"], "us")
        self.assertEqual(out["status"], "ok")
        self.assertFalse(out["stale"])
        self.assertEqual(out["fetched_at"], self.clock.t)
        self.assertEqual(out["attribution"], "Airspace: FAA")
        self.assertEqual(out["note"], "Informational only. Not for navigation.")
        self.assertEqual(out["bbox"], [-74.0, 40.0, -73.0, 41.0])
        self.assertIn("class_b", kinds(out["features"]))
        self.assertIn("nda_tfr", kinds(out["features"]))
        self.assertEqual(len(by_name(out["features"], "P-75")), 1)
        self.assertEqual(len(self.faa.calls), 4)
        for url in self.faa.calls:
            q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
            self.assertEqual(q["maxAllowableOffset"], ["0.0005"])
            self.assertEqual(q["f"], ["geojson"])
            self.assertEqual(q["geometry"], ["-74,40,-73,41"])
            self.assertTrue(url.startswith(A.ARCGIS_BASE + "/"))
        self.assertIn("CLASS IN ('B','C','D')", [urllib.parse.parse_qs(urllib.parse.urlsplit(u).query)["where"][0] for u in self.faa.calls][0])

    def test_other_us_areas(self):
        for b in (DFW_BBOX, SEATTLE_BBOX):
            out = self.cache.get(b)
            self.assertEqual(out["coverage"], "us")
            self.assertEqual(out["status"], "ok")

    def test_multi_tile_merges_and_dedupes(self):
        out = self.cache.get((-74.2, 40.5, -73.5, 40.9))
        self.assertEqual(len(self.faa.calls), 8)
        ids = [f["id"] for f in out["features"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_outside_us_is_coverage_none_without_fetching(self):
        for b in (LONDON_BBOX, PACIFIC_BBOX):
            out = self.cache.get(b)
            self.assertEqual(out["coverage"], "none")
            self.assertEqual(out["features"], [])
            self.assertEqual(out["message"], "No airspace data for this area (FAA data covers the US only)")
        self.assertEqual(self.faa.calls, [])

    def test_cache_hit_and_nearby_viewports_share_tiles(self):
        self.cache.get(JFK_BBOX)
        self.cache.get((-73.9, 40.6, -73.7, 40.8))
        self.clock.t += 3600
        self.cache.get(JFK_BBOX)
        self.assertEqual(len(self.faa.calls), 4)

    def test_expiry_refetches(self):
        self.cache.get(JFK_BBOX)
        self.clock.t += A.TTL_SEC + 1
        out = self.cache.get(JFK_BBOX)
        self.assertEqual(len(self.faa.calls), 8)
        self.assertEqual(out["fetched_at"], self.clock.t)
        self.assertFalse(out["stale"])

    def test_stale_fallback_then_unavailable_after_max_stale(self):
        first = self.cache.get(JFK_BBOX)
        self.faa.fail = True
        self.clock.t += A.TTL_SEC + 1
        out = self.cache.get(JFK_BBOX)
        self.assertTrue(out["stale"])
        self.assertEqual(out["status"], "stale")
        self.assertEqual(out["message"], "Airspace data may be out of date")
        self.assertEqual(out["fetched_at"], first["fetched_at"])
        self.assertEqual(len(out["features"]), len(first["features"]))
        self.clock.t = first["fetched_at"] + A.MAX_STALE_SEC + 1
        gone = self.cache.get(JFK_BBOX)
        self.assertEqual(gone["status"], "unavailable")
        self.assertEqual(gone["features"], [])

    def test_source_failure_without_cache_is_unavailable(self):
        self.faa.fail = True
        out = self.cache.get(JFK_BBOX)
        self.assertEqual(out["status"], "unavailable")
        self.assertEqual(out["coverage"], "us")
        self.assertEqual(out["features"], [])

    def test_bad_source_data_counts_as_failure(self):
        self.faa.bad = True
        out = self.cache.get(JFK_BBOX)
        self.assertEqual(out["status"], "unavailable")

    def test_backoff_after_failure(self):
        self.faa.fail = True
        self.cache.get(JFK_BBOX)
        n = len(self.faa.calls)
        self.cache.get(JFK_BBOX)
        self.assertEqual(len(self.faa.calls), n)  # inside backoff: no new fetch
        self.faa.fail = False
        self.clock.t += A.BACKOFF_MIN_SEC + 1
        self.assertEqual(self.cache.get(JFK_BBOX)["status"], "ok")

    def test_parallel_failures_in_one_request_back_off_once(self):
        # hola-bot review 24: 4 tiles failing together must not escalate the backoff to ~8 min.
        self.faa.fail = True
        out = self.cache.get((-100.0, 30.0, -96.0, 34.0))  # 16 cold tiles, 4 fetched in parallel
        self.assertEqual(out["status"], "unavailable")
        self.assertEqual(self.cache.fail_streak, 1)
        self.assertAlmostEqual(self.cache.backoff_until - self.clock.t, A.BACKOFF_MIN_SEC, delta=1)

    def test_backoff_still_escalates_across_requests(self):
        self.faa.fail = True
        self.cache.get(JFK_BBOX)
        self.assertEqual(self.cache.fail_streak, 1)
        self.clock.t += A.BACKOFF_MIN_SEC + 1
        self.cache.get(JFK_BBOX)
        self.assertEqual(self.cache.fail_streak, 2)
        self.assertAlmostEqual(self.cache.backoff_until - self.clock.t, 2 * A.BACKOFF_MIN_SEC, delta=1)
        self.faa.fail = False
        self.clock.t += 2 * A.BACKOFF_MIN_SEC + 1
        self.assertEqual(self.cache.get(JFK_BBOX)["status"], "ok")
        self.assertEqual(self.cache.fail_streak, 0)

    def test_disk_cache_survives_restart(self):
        self.cache.get(JFK_BBOX)
        files = list((Path(self.tmp.name) / "airspace").glob("tile_*.json"))
        self.assertEqual(len(files), 1)
        fresh = A.AirspaceCache(self.tmp.name, fetch=self.faa, clock=self.clock)
        out = fresh.get(JFK_BBOX)
        self.assertEqual(out["status"], "ok")
        self.assertEqual(len(self.faa.calls), 4)

    def test_memory_and_disk_are_bounded(self):
        orig = (A.MEM_MAX_TILES, A.DISK_MAX_TILES)
        A.MEM_MAX_TILES, A.DISK_MAX_TILES = 2, 3
        try:
            for i in range(5):
                self.cache.get((-100.0 + i, 35.2, -99.5 + i, 35.8))
                self.clock.t += 1
            self.assertLessEqual(len(self.cache.mem), 2)
            files = list((Path(self.tmp.name) / "airspace").glob("tile_*.json"))
            self.assertLessEqual(len(files), 3)
        finally:
            A.MEM_MAX_TILES, A.DISK_MAX_TILES = orig

    def test_unwritable_data_dir_still_serves(self):
        blocker = Path(self.tmp.name) / "file"
        blocker.write_text("x")
        cache = A.AirspaceCache(blocker, fetch=self.faa, clock=self.clock)
        self.assertEqual(cache.get(JFK_BBOX)["status"], "ok")

    def test_oversized_bbox_raises(self):
        with self.assertRaises(A.BadBBox):
            self.cache.get((-110.0, 30.0, -100.0, 40.0))
        self.assertEqual(self.faa.calls, [])


# 4 deg x 4 deg view, not aligned to the 1 deg grid: snaps to 5 x 5 = 25 tiles.
BIG_BBOX = (-97.5, 32.5, -93.5, 36.5)


class BudgetTests(unittest.TestCase):
    """Review points 1 and 2: unaligned 4 deg views, cold-fetch budget, concurrency cap, partial results."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="airspace-budget-")
        self.faa = FakeFAA()
        self.clock = Clock()
        self.cache = A.AirspaceCache(self.tmp.name, fetch=self.faa, clock=self.clock)

    def tearDown(self):
        self.tmp.cleanup()

    def tiles_fetched(self):
        return len(self.faa.calls) / len(A.LAYERS)

    def test_unaligned_4deg_view_is_not_400(self):
        out = self.cache.get((-97.5, 32.5, -93.5, 33.5))  # 4 deg wide, snaps to 5 deg
        self.assertEqual(out["bbox"], [-98.0, 32.0, -93.0, 34.0])
        self.assertEqual(out["coverage"], "us")
        with self.assertRaises(A.BadBBox):
            self.cache.get((-97.6, 32.5, -93.5, 33.5))  # 4.1 deg requested

    def test_cold_big_view_returns_partial_then_completes(self):
        out = self.cache.get(BIG_BBOX)
        self.assertEqual(out["status"], "partial")
        self.assertTrue(out["partial"])
        self.assertEqual(out["pending_tiles"], 25 - A.COLD_TILE_BUDGET)
        self.assertEqual(out["message"].split(";")[0], "Airspace data is still loading")
        self.assertEqual(self.tiles_fetched(), A.COLD_TILE_BUDGET)
        self.assertTrue(out["features"])  # partial results are returned, not an empty layer
        rounds = 1
        while out["partial"] and rounds < 10:
            out = self.cache.get(BIG_BBOX)
            rounds += 1
        self.assertEqual(rounds, 7)  # 25 tiles / 4 per request
        self.assertEqual(out["status"], "ok")
        self.assertFalse(out["partial"])
        self.assertEqual(out["pending_tiles"], 0)
        self.assertEqual(self.tiles_fetched(), 25)
        ids = [f["id"] for f in out["features"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_small_views_are_complete_in_one_request(self):
        out = self.cache.get(JFK_BBOX)
        self.assertEqual(out["status"], "ok")
        self.assertFalse(out["partial"])
        out = self.cache.get((-100.0, 30.0, -96.0, 34.0))  # 4x4 aligned = 16 tiles, 12 still cold
        self.assertEqual(out["status"], "partial")

    def test_concurrency_is_capped(self):
        lock = threading.Lock()
        state = {"now": 0, "max": 0}

        def slow(url):
            with lock:
                state["now"] += 1
                state["max"] = max(state["max"], state["now"])
            try:
                time.sleep(0.05)
                return self.faa(url)
            finally:
                with lock:
                    state["now"] -= 1

        self.cache.fetch = slow
        orig = A.COLD_TILE_BUDGET
        A.COLD_TILE_BUDGET = 16
        try:
            self.cache.get((-100.0, 30.0, -96.0, 34.0))
        finally:
            A.COLD_TILE_BUDGET = orig
        self.assertGreater(state["max"], 1)
        self.assertLessEqual(state["max"], A.FETCH_WORKERS * 1)  # one layer call at a time per tile

    def test_time_budget_returns_partial_and_background_fetch_finishes(self):
        release = threading.Event()

        def blocked(url):
            release.wait(5)
            return self.faa(url)

        self.cache.fetch = blocked
        orig = A.REQUEST_TIME_BUDGET_SEC
        A.REQUEST_TIME_BUDGET_SEC = 0.2
        try:
            t0 = time.monotonic()
            out = self.cache.get(JFK_BBOX)
            self.assertLess(time.monotonic() - t0, 3)
        finally:
            A.REQUEST_TIME_BUDGET_SEC = orig
        self.assertEqual(out["status"], "partial")
        self.assertTrue(out["partial"])
        release.set()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            out = self.cache.get(JFK_BBOX)
            if not out["partial"]:
                break
            time.sleep(0.05)
        self.assertEqual(out["status"], "ok")

    def test_pending_tiles_do_not_start_backoff_or_report_unavailable(self):
        out = self.cache.get(BIG_BBOX)
        self.assertNotEqual(out["status"], "unavailable")
        self.assertEqual(self.cache.fail_streak, 0)


class TruncationTests(unittest.TestCase):
    """Review point 3: ArcGIS exceededTransferLimit means the response is truncated; page with resultOffset."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="airspace-trunc-")
        self.calls = []
        self.always_truncated = False
        self.clock = Clock()

    def tearDown(self):
        self.tmp.cleanup()

    def fetch(self, url):
        self.calls.append(url)
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
        if "/Special_Use_Airspace/" in url:
            if self.always_truncated:
                d = fixture("sua_truncated_page1.json")
                return d
            return fixture("sua_truncated_page2.json" if "resultOffset" in q else "sua_truncated_page1.json")
        for service, name in LAYER_FIXTURES.items():
            if f"/{service}/FeatureServer/0/query?" in url:
                return fixture(name)
        raise AssertionError(url)

    def test_fixture_flags_truncation(self):
        self.assertTrue(A.is_truncated(fixture("sua_truncated_page1.json")))
        self.assertFalse(A.is_truncated(fixture("sua_truncated_page2.json")))
        self.assertTrue(A.is_truncated({"exceededTransferLimit": True}))
        self.assertFalse(A.is_truncated(fixture("sua_nynj.json")))

    def test_truncated_layer_is_paged_and_complete(self):
        cache = A.AirspaceCache(self.tmp.name, fetch=self.fetch, clock=self.clock)
        out = cache.get(JFK_BBOX)
        self.assertEqual(out["status"], "ok")
        expected = {f["properties"]["name"] for f in A.parse_layer("sua", fixture("sua_nynj.json"))}
        got = {f["properties"]["name"] for f in out["features"]}
        self.assertTrue(expected <= got, expected - got)
        sua_calls = [u for u in self.calls if "/Special_Use_Airspace/" in u]
        self.assertEqual(len(sua_calls), 2)
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(sua_calls[1]).query)
        self.assertEqual(q["resultOffset"], [str(len(fixture("sua_truncated_page1.json")["features"]))])
        self.assertEqual(q["resultRecordCount"], [str(A.PAGE_SIZE)])
        self.assertEqual(q["orderByFields"], ["OBJECTID"])
        # cached as complete: second request does not refetch
        n = len(self.calls)
        cache.get(JFK_BBOX)
        self.assertEqual(len(self.calls), n)

    def test_never_ending_truncation_is_not_cached_as_complete(self):
        self.always_truncated = True
        cache = A.AirspaceCache(self.tmp.name, fetch=self.fetch, clock=self.clock)
        out = cache.get(JFK_BBOX)
        self.assertEqual(out["status"], "unavailable")
        sua_calls = [u for u in self.calls if "/Special_Use_Airspace/" in u]
        self.assertEqual(len(sua_calls), A.MAX_PAGES)
        self.assertEqual(list((Path(self.tmp.name) / "airspace").glob("tile_*.json")), [])
        self.assertEqual(len(cache.mem), 0)


class EndpointTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import server as S
        from http.server import ThreadingHTTPServer
        cls.S = S
        cls.faa = FakeFAA()
        cls.tmp = tempfile.TemporaryDirectory(prefix="airspace-endpoint-")
        A._default = A.AirspaceCache(cls.tmp.name, fetch=cls.faa)
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        A._default = None
        cls.tmp.cleanup()

    def setUp(self):
        self.saved = (self.S.AIRSPACE_ENABLED, self.S.DEMO_MODE)
        self.faa.calls.clear()
        self.faa.fail = False

    def tearDown(self):
        self.S.AIRSPACE_ENABLED, self.S.DEMO_MODE = self.saved

    def get(self, path):
        try:
            with urllib.request.urlopen(self.base + path, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_default_is_on(self):
        self.assertTrue(self.S.AIRSPACE_ENABLED)  # graduated ON by default when env flag unset

    def test_disabled_returns_404_and_never_fetches(self):
        self.S.AIRSPACE_ENABLED, self.S.DEMO_MODE = False, False
        code, body = self.get("/api/airspace?bbox=-73.95,40.55,-73.65,40.75")
        self.assertEqual(code, 404)
        self.assertEqual(self.faa.calls, [])
        self.assertFalse(self.get("/api/meta")[1]["airspace_enabled"])

    def test_demo_mode_enabled_and_bounded_to_demo_region(self):
        orig_lat, orig_lon = self.S.HOME_LAT, self.S.HOME_LON
        try:
            self.S.HOME_LAT, self.S.HOME_LON = 40.7128, -74.0060
            self.S.AIRSPACE_ENABLED, self.S.DEMO_MODE = True, True
            self.assertTrue(self.S.airspace_enabled())
            self.assertTrue(self.get("/api/meta")[1]["airspace_enabled"])
            # Distant US bbox in DEMO_MODE returns coverage=none with 0 upstream FAA calls
            code, body = self.get("/api/airspace?bbox=-122.6,37.6,-122.2,37.9")
            self.assertEqual((code, body["coverage"]), (200, "none"))
            self.assertEqual(self.faa.calls, [])
            # NYC demo bbox serves cached FAA zones
            code, body = self.get("/api/airspace?bbox=-73.95,40.55,-73.65,40.75")
            self.assertEqual((code, body["coverage"]), (200, "us"))
            self.assertIn("class_b", kinds(body["features"]))
        finally:
            self.S.HOME_LAT, self.S.HOME_LON = orig_lat, orig_lon

    def test_enabled_serves_zones_and_meta_flag(self):
        self.S.AIRSPACE_ENABLED, self.S.DEMO_MODE = True, False
        self.assertTrue(self.get("/api/meta")[1]["airspace_enabled"])
        code, body = self.get("/api/airspace?bbox=-73.95,40.55,-73.65,40.75")
        self.assertEqual(code, 200)
        self.assertEqual(body["coverage"], "us")
        self.assertIn("class_b", kinds(body["features"]))
        code, body = self.get("/api/airspace?bbox=-0.5,51.3,0.3,51.7")
        self.assertEqual((code, body["coverage"]), (200, "none"))

    def test_page_never_references_airspace_scripts(self):
        # Phase 2: the layer scripts are lazy-loaded by app.js only when /api/meta enables them,
        # so a disabled or demo install downloads nothing extra.
        with urllib.request.urlopen(self.base + "/", timeout=10) as r:
            html = r.read().decode("utf-8")
        self.assertNotIn("airspace", html.lower())
        app = (Path(__file__).resolve().parent.parent / "static" / "app.js").read_text("utf-8")
        self.assertIn("metaCache && metaCache.airspace_enabled", app)

    def test_unaligned_4deg_bbox_is_not_400(self):
        self.S.AIRSPACE_ENABLED, self.S.DEMO_MODE = True, False
        code, body = self.get("/api/airspace?bbox=-97.5,32.5,-93.5,33.5")
        self.assertEqual(code, 200)
        self.assertEqual(body["bbox"], [-98.0, 32.0, -93.0, 34.0])

    def test_bad_bbox_is_400(self):
        self.S.AIRSPACE_ENABLED, self.S.DEMO_MODE = True, False
        for q in ("", "?bbox=", "?bbox=1,2,3", "?bbox=-110,30,-100,40", "?bbox=x,y,z,w"):
            code, body = self.get("/api/airspace" + q)
            self.assertEqual(code, 400, q)
            self.assertIn("error", body)

    def test_unexpected_error_is_never_500(self):
        self.S.AIRSPACE_ENABLED, self.S.DEMO_MODE = True, False
        orig = A.AirspaceCache.get
        A.AirspaceCache.get = lambda self, bbox: 1 / 0
        try:
            code, body = self.get("/api/airspace?bbox=-97.2,32.7,-96.9,33.0")
        finally:
            A.AirspaceCache.get = orig
        self.assertEqual((code, body["status"]), (200, "unavailable"))


if __name__ == "__main__":
    unittest.main()
