"""Unit tests for server.py classification, squawk/emergency parsing, leave_hint fallback, and CSP.
Run: python3 tests/server.test.py"""
import importlib.util, json, os, sys, tempfile, time, unittest
from pathlib import Path

os.environ.setdefault("HOME_LAT", "32.8998")
os.environ.setdefault("HOME_LON", "-97.0403")
os.environ.setdefault("DATA_DIR", tempfile.mkdtemp(prefix="overhead-test-"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import server as S
import routes as R

_ds_path = Path(__file__).resolve().parent.parent / "host" / "drive_sync.py"
drive_sync = None
if _ds_path.is_file():
    _ds_spec = importlib.util.spec_from_file_location("drive_sync", _ds_path)
    drive_sync = importlib.util.module_from_spec(_ds_spec)
    _ds_spec.loader.exec_module(drive_sync)


class ServerTests(unittest.TestCase):
    def test_classify_kind(self):
        self.assertEqual(S.classify_kind("A7", "B407", "N123HP", "N123HP"), "heli")
        self.assertEqual(S.classify_kind("", "R44", "N440AB", "N440AB"), "heli")
        self.assertEqual(S.classify_kind("A5", "B77W", "UAE221", "A6-EWH"), "heavy")
        self.assertEqual(S.classify_kind("", "A388", "UAE221", ""), "heavy")
        self.assertEqual(S.classify_kind("A1", "C172", "N703CX", "N703CX"), "ga")
        self.assertEqual(S.classify_kind("A3", "B738", "AAL1234", "N123AA"), "jet")

    def test_norm_ac_metadata_and_emergency(self):
        ac = S.norm_ac({
            "hex": "a1b2c3", "flight": "UAE221 ", "r": "A6-EWH", "t": "B77W",
            "category": "A5", "squawk": "7700", "lat": 33.1, "lon": -96.9,
            "alt_baro": 6200, "gs": 240, "track": 215, "baro_rate": -900,
        })
        self.assertEqual(ac["kind"], "heavy")
        self.assertEqual(ac["category"], "A5")
        self.assertEqual(ac["squawk"], "7700")
        self.assertEqual(ac["emergency"], "emergency")
        self.assertTrue(ac["landing_dfw"])

        normal = S.norm_ac({
            "hex": "abc123", "flight": "N123AB", "r": "N123AB", "t": "C172",
            "category": "A1", "squawk": "1200", "lat": 33.2, "lon": -96.7,
            "alt_baro": 2500, "gs": 105, "track": 90, "baro_rate": 0,
        })
        self.assertEqual(normal["kind"], "ga")
        self.assertEqual(normal["emergency"], "")

    def test_leave_hint_uses_matched_callsign_for_tail_watch(self):
        S.drive.update(source="waze", tolls=25.0, no_tolls=35.0, plain=None, updated=1e12)
        item = {"id": "12345678", "query": "A6EWH", "label": "Friend"}
        hit = {"callsign": "UAE221", "ground": False, "eta_min": 20}
        hint = S.leave_hint(item, hit, "tolls")
        self.assertTrue(hint["intl"])
        self.assertEqual(hint["terminal"], "D")
        self.assertEqual(hint["buffer_min"], 60)
        self.assertEqual(hint["drive_min"], 25)
        self.assertEqual(hint["leave_in_min"], 55)

    def test_csp_allows_google_fonts(self):
        self.assertIn("https://fonts.googleapis.com", S.CSP)
        self.assertIn("https://fonts.gstatic.com", S.CSP)

    def test_cross_track_clamped(self):
        # Coincident & extreme points should never raise math domain errors
        a = {"lat": 33.0, "lon": -97.0}
        b = {"lat": 33.0, "lon": -97.0}
        self.assertIsNotNone(R._cross_track_mi(33.0, -97.0, a, b))
        self.assertIsNotNone(R._cross_track_mi(-33.0, 83.0, a, {"lat": 34.0, "lon": -97.0}))

    def test_overhead_pass_tracking_dedup_and_expiry(self):
        S.overhead_log.clear()
        t0 = 1_700_000_000.0
        far = S.norm_ac({"hex": "FAR001", "flight": "AAL999", "lat": S.HOME_LAT + 0.35, "lon": S.HOME_LON, "alt_baro": 10000, "gs": 300, "track": 180})
        gnd = S.norm_ac({"hex": "GND001", "flight": "N111GG", "lat": S.HOME_LAT, "lon": S.HOME_LON, "alt_baro": "ground", "gs": 10, "track": 90})
        near1 = S.norm_ac({"hex": "OVR001", "flight": "N407TX", "r": "N407TX", "t": "B407", "category": "A7",
                           "lat": S.HOME_LAT + 0.02, "lon": S.HOME_LON, "alt_baro": 2000, "gs": 115, "track": 180, "baro_rate": 0})
        S.record_overhead({far["hex"]: far, gnd["hex"]: gnd, near1["hex"]: near1}, t0)
        self.assertEqual(len(S.overhead_log), 1)
        self.assertEqual(S.overhead_log[0]["hex"], "OVR001")
        d1 = S.overhead_log[0]["min_d_mi"]

        # Same plane gets closer 20s later -> updates in place, no duplicate
        near2 = S.norm_ac({"hex": "OVR001", "flight": "N407TX", "r": "N407TX", "t": "B407", "category": "A7",
                           "lat": S.HOME_LAT + 0.001, "lon": S.HOME_LON, "alt_baro": 2000, "gs": 115, "track": 180, "baro_rate": 0})
        S.record_overhead({near2["hex"]: near2}, t0 + 20)
        self.assertEqual(len(S.overhead_log), 1)
        self.assertLess(S.overhead_log[0]["min_d_mi"], d1)
        self.assertGreater(S.overhead_log[0]["max_el_deg"], 45)

        # Public view when still active overhead vs after leaving area
        pub_active = S.recent_overhead_public({near2["hex"]: near2}, set(), t0 + 25)
        self.assertTrue(pub_active[0]["active"])
        self.assertTrue(pub_active[0]["live"])
        pub_gone = S.recent_overhead_public({}, set(), t0 + 60)
        self.assertFalse(pub_gone[0]["active"])
        self.assertFalse(pub_gone[0]["live"])

        # Same plane returns 10 minutes later -> separate pass entry
        S.record_overhead({near2["hex"]: near2}, t0 + 620)
        self.assertEqual(len(S.overhead_log), 2)

        # Expiry after OVERHEAD_TTL_SEC
        S.record_overhead({}, t0 + S.OVERHEAD_TTL_SEC + 700)
        self.assertEqual(len(S.overhead_log), 0)

    def test_route_cache_prunes_expired_and_caps_size(self):
        orig_max = S.ROUTE_MEM_MAX
        try:
            S.ROUTE_MEM_MAX = 3
            with S.route_lock:
                S.route_mem.clear()
                now = 1_700_000_000.0
                S.route_mem["OLD_MISS"] = {"t": now - R.TTL_MISS - 10, "data": None}
                S.route_mem["OLD_HIT"] = {"t": now - R.TTL_HIT - 10, "data": {"short": "A→B"}}
                S.route_mem["FRESH1"] = {"t": now - 50, "data": {"short": "A→B"}}
                S.route_mem["FRESH2"] = {"t": now - 40, "data": {"short": "C→D"}}
                S.route_mem["FRESH3"] = {"t": now - 30, "data": {"short": "E→F"}}
                S.route_mem["FRESH4"] = {"t": now - 10, "data": {"short": "G→H"}}
            S.prune_route_cache(now)
            self.assertNotIn("OLD_MISS", S.route_mem)
            self.assertNotIn("OLD_HIT", S.route_mem)
            self.assertEqual(len(S.route_mem), 3)
            self.assertNotIn("FRESH1", S.route_mem)  # oldest fresh evicted to honor cap
            self.assertIn("FRESH4", S.route_mem)
        finally:
            S.ROUTE_MEM_MAX = orig_max
            with S.route_lock:
                S.route_mem.clear()

    def test_settings_and_watch_cached_in_memory(self):
        S.save_settings({"rot": 45.0, "toll_pref": "no_tolls"})
        self.assertEqual(S.load_settings(), {"rot": 45.0, "toll_pref": "no_tolls"})
        S.save_watch([{"id": "11112222", "query": "EK221", "label": "Mom", "added": 1}])
        got = S.load_watch()
        self.assertEqual(len(got), 1)
        self.assertEqual(got[0]["query"], "EK221")
        # Mutating returned copy does not corrupt internal cache
        got[0]["query"] = "MUTATED"
        self.assertEqual(S.load_watch()[0]["query"], "EK221")

    @unittest.skipIf(drive_sync is None, "legacy host/drive_sync.py not present")
    def test_drive_sync_skips_overwrite_when_both_sensors_fail(self):
        tmp_dir = Path(tempfile.mkdtemp(prefix="drive-sync-test-"))
        out_file = tmp_dir / "drive.json"
        good = {"updated": 1000.0, "tolls": 22.5, "no_tolls": 31.0}
        self.assertTrue(drive_sync.write_drive(out_file, good))
        self.assertEqual(json.loads(out_file.read_text("utf-8")), good)

        # Transient HA outage: both sensors None -> must NOT overwrite good drive.json
        bad = {"updated": 1200.0, "tolls": None, "no_tolls": None}
        self.assertFalse(drive_sync.write_drive(out_file, bad))
        self.assertEqual(json.loads(out_file.read_text("utf-8")), good)

        # Partial reading (one sensor live) -> allowed to update
        partial = {"updated": 1300.0, "tolls": 25.0, "no_tolls": None}
        self.assertTrue(drive_sync.write_drive(out_file, partial))
        self.assertEqual(json.loads(out_file.read_text("utf-8")), partial)

    def test_build_track_returns_full_trail_and_route_pts(self):
        from collections import deque
        now = 1_700_000_000.0
        ac = S.norm_ac({
            "hex": "8964A1", "flight": "UAE221", "r": "A6-EWH", "t": "B77W",
            "lat": 33.11, "lon": -96.88, "alt_baro": 7800, "gs": 255, "track": 222,
        })
        dq = deque(maxlen=360)
        for i in range(45):
            dq.append((33.3 - i * 0.004, -96.6 - i * 0.006, now - (45 - i) * 5, 18000 - i * 200))
        with S.lock:
            S.cache["aircraft"]["8964A1"] = ac
            S.trails["8964A1"] = dq
        with S.route_lock:
            S.route_mem["UAE221"] = {
                "t": S.time.time(),
                "data": R.format_route([
                    {"code": "DXB", "name": "Dubai International", "city": "Dubai", "lat": 25.2528, "lon": 55.3644},
                    {"code": "DFW", "name": "Dallas/Fort Worth", "city": "Dallas-Fort Worth", "lat": 32.8998, "lon": -97.0403},
                ], True, "adsb.lol"),
            }
        try:
            tr = S.build_track("8964a1")
            self.assertEqual(tr["hex"], "8964A1")
            self.assertEqual(len(tr["trail"]), 45)  # full recorded track, not capped at 30
            self.assertEqual(len(tr["route_pts"]), 2)
            self.assertEqual(tr["route_pts"][0]["code"], "DXB")
            self.assertEqual(tr["route_pts"][1]["code"], "DFW")
        finally:
            with S.lock:
                S.cache["aircraft"].pop("8964A1", None)
                S.trails.pop("8964A1", None)
            with S.route_lock:
                S.route_mem.pop("UAE221", None)


class DriveSourceTests(unittest.TestCase):
    """In-app drive time source: config validation, secret redaction, keep-last-good and persistence."""

    def setUp(self):
        S.DRIVE_CONFIG_FILE.unlink(missing_ok=True)
        S._drive_config_cache.update(sig=None, data=None)
        S.drive.update(provider="none", source=None, traffic=False, tolls=None, no_tolls=None, plain=None,
                       updated=None, last_attempt=None, last_error=None)

    def ha_cfg(self, **kw):
        d = {"provider": "home_assistant", "ha": {"url": "http://ha.example:8123/", "token": "SECRETTOKEN.abc_def-1234wxyz"}}
        d.update(kw)
        return S.normalize_drive_config(d, S.drive_config_defaults())

    def test_default_is_off_and_hides_drive(self):
        cfg = S.load_drive_config()
        self.assertEqual(cfg["provider"], "none")
        self.assertEqual(cfg["origin"], {"lat": S.HOME_LAT, "lon": S.HOME_LON})
        S.drive_tick(cfg, now=1000.0)
        self.assertIsNone(S.drive_public("tolls", now=1000.0)["use_min"])

    def test_validation_rejects_bad_input(self):
        base = S.drive_config_defaults()
        bad = [
            {"provider": "evil"},
            {"provider": "home_assistant", "ha": {"url": "ftp://ha:8123", "token": "x" * 20}},
            {"provider": "home_assistant", "ha": {"url": "http://user:pw@ha:8123", "token": "x" * 20}},
            {"provider": "home_assistant", "ha": {"url": "http://ha:8123"}},           # no token
            {"ha": {"tolls_entity": "sensor.ok; rm -rf /"}},
            {"ha": {"token": "has spaces in it!!"}},
            {"provider": "tomtom"},                                                      # no key
            {"tomtom": {"key": "short"}},
            {"interval_min": 0}, {"interval_min": 61}, {"interval_min": "abc"},
            {"origin": {"lat": 91, "lon": 0}}, {"dest": {"lat": "nan", "lon": 0}},
        ]
        for d in bad:
            with self.assertRaises((ValueError, TypeError, KeyError), msg=str(d)):
                S.normalize_drive_config(d, base)
        cfg = self.ha_cfg()
        self.assertEqual(cfg["ha"]["url"], "http://ha.example:8123")

    def test_blank_secret_keeps_saved_value_and_clear_removes_it(self):
        cfg = self.ha_cfg()
        again = S.normalize_drive_config({"provider": "home_assistant", "ha": {"url": "https://ha2", "token": ""}}, cfg)
        self.assertEqual(again["ha"]["token"], cfg["ha"]["token"])
        self.assertEqual(again["ha"]["url"], "https://ha2")
        off = S.normalize_drive_config({"provider": "none", "ha": {"clear_token": True}}, again)
        self.assertEqual(off["ha"]["token"], "")

    def test_public_config_never_returns_secrets(self):
        cfg = self.ha_cfg()
        cfg["tomtom"]["key"] = "ABCDEFGHIJKLMNOPqrst1234"
        pub = S.drive_config_public(cfg)
        blob = json.dumps(pub)
        self.assertNotIn(cfg["ha"]["token"], blob)
        self.assertNotIn(cfg["tomtom"]["key"], blob)
        self.assertNotIn("SECRETTOKEN", blob)
        self.assertTrue(pub["ha"]["token_set"])
        self.assertEqual(pub["ha"]["token_last4"], "wxyz")
        self.assertTrue(pub["tomtom"]["key_set"])
        self.assertNotIn("token", pub["ha"])
        self.assertNotIn("key", pub["tomtom"])

    def test_config_persists_with_0600_and_reloads(self):
        cfg = self.ha_cfg(interval_min=7)
        S.save_drive_config(cfg)
        self.assertEqual(os.stat(S.DRIVE_CONFIG_FILE).st_mode & 0o777, 0o600)
        S._drive_config_cache.update(sig=None, data=None)
        again = S.load_drive_config()
        self.assertEqual(again["provider"], "home_assistant")
        self.assertEqual(again["interval_min"], 7)
        self.assertEqual(again["ha"]["token"], cfg["ha"]["token"])
        S.DRIVE_CONFIG_FILE.write_text("{not json", "utf-8")
        self.assertEqual(S.load_drive_config()["provider"], "none")   # corrupt file -> off, no crash

    def test_parse_ha_and_tomtom(self):
        self.assertEqual(S.parse_ha_state({"state": "34", "attributes": {"unit_of_measurement": "min"}}), 34.0)
        self.assertIsNone(S.parse_ha_state({"state": "unavailable"}))
        self.assertEqual(S.parse_ha_state({"state": "1800", "attributes": {"unit_of_measurement": "s"}}), 30.0)
        with self.assertRaises(ValueError):
            S.parse_ha_state({"state": "abc"})
        with self.assertRaises(S.DriveError):
            S.parse_ha_state({"state": "-5"})
        self.assertEqual(S.parse_tomtom({"routes": [{"summary": {"travelTimeInSeconds": 2040}}]}), 34.0)
        with self.assertRaises(Exception):
            S.parse_tomtom({"routes": []})

    def test_ha_fetch_sends_token_only_as_header(self):
        cfg = self.ha_cfg()
        calls = []

        def fake_get(url, headers=None):
            calls.append((url, headers))
            return {"state": "34" if url.endswith("_tolls") and "no_tolls" not in url else "46"}
        self.assertTrue(S.drive_tick(cfg, now=5000.0, get=fake_get))
        self.assertEqual(len(calls), 2)
        for url, headers in calls:
            self.assertNotIn(cfg["ha"]["token"], url)
            self.assertEqual(headers["Authorization"], "Bearer " + cfg["ha"]["token"])
        pub = S.drive_public("no_tolls", now=5010.0)
        self.assertEqual((pub["tolls_min"], pub["no_tolls_min"], pub["use_min"]), (34, 46, 46))
        self.assertTrue(pub["traffic"])
        self.assertEqual(pub["source"], "home_assistant")

    def test_failure_keeps_last_good_values_and_redacts_error(self):
        cfg = S.normalize_drive_config({"provider": "tomtom", "tomtom": {"key": "KEYKEYKEYKEYKEY12345"}},
                                       S.drive_config_defaults())
        good = lambda url, headers=None: {"routes": [{"summary": {"travelTimeInSeconds": 1800 if "avoid" not in url else 2400}}]}
        self.assertTrue(S.drive_tick(cfg, now=10_000.0, get=good, active_since=10_000.0))
        self.assertEqual((S.drive["tolls"], S.drive["no_tolls"]), (30.0, 40.0))

        def boom(url, headers=None):
            raise S.DriveError("failed calling " + url)    # error text includes the key-bearing URL
        later = 10_000.0 + cfg["interval_min"] * 60 + 1
        self.assertFalse(S.drive_tick(cfg, now=later, get=boom, active_since=later))
        self.assertEqual((S.drive["tolls"], S.drive["no_tolls"]), (30.0, 40.0))   # kept
        self.assertEqual(S.drive["updated"], 10_000.0)
        self.assertIn("***", S.drive["last_error"])
        self.assertNotIn("KEYKEYKEYKEYKEY12345", S.drive["last_error"])
        self.assertNotIn("KEYKEYKEYKEYKEY12345", json.dumps(S.drive_status()))
        self.assertEqual(S.drive_public("tolls", now=later + 5)["use_min"], 30)
        # very old values are hidden instead of shown as live
        self.assertIsNone(S.drive_public("tolls", now=10_000.0 + 3600)["use_min"])

    def test_interval_and_idle_pause(self):
        cfg = S.normalize_drive_config({"provider": "tomtom", "interval_min": 5, "tomtom": {"key": "KEYKEYKEYKEYKEY12345"}},
                                       S.drive_config_defaults())
        n = []
        good = lambda url, headers=None: n.append(url) or {"routes": [{"summary": {"travelTimeInSeconds": 1800}}]}
        S.drive_tick(cfg, now=0.5, get=good, active_since=0.5)
        S.drive_tick(cfg, now=60.0, get=good, active_since=60.0)          # too soon
        self.assertEqual(len(n), 2)
        S.drive_tick(cfg, now=4000.0, get=good, active_since=0.5)         # nobody viewing for an hour
        self.assertEqual(len(n), 2)
        S.drive_tick(cfg, now=4001.0, get=good, active_since=4000.0)      # someone opened the page
        self.assertEqual(len(n), 4)

    def test_legacy_file_used_only_when_off(self):
        S.DRIVE_FILE.write_text(json.dumps({"updated": time.time(), "tolls": 31, "no_tolls": 44}), "utf-8")
        try:
            S.drive_tick(S.load_drive_config())
            self.assertEqual(S.drive_public("tolls")["use_min"], 31)
            self.assertEqual(S.drive["source"], "file")
            cfg = S.normalize_drive_config({"provider": "osrm"}, S.drive_config_defaults())
            S.drive_tick(cfg, get=lambda url, headers=None: {"routes": [{"duration": 1500}]})
            pub = S.drive_public("tolls")
            self.assertEqual((pub["source"], pub["plain_min"], pub["tolls_min"], pub["traffic"]), ("osrm", 25, None, False))
        finally:
            S.DRIVE_FILE.unlink(missing_ok=True)

    def test_post_requires_same_origin(self):
        class FakeHandler:
            same_origin = S.H.same_origin
            def __init__(self, headers):
                self.headers = headers
        ok = FakeHandler({"Host": "overmyhouse.example.net:8795", "Origin": "https://overmyhouse.example.net:8795"})
        self.assertTrue(ok.same_origin())
        self.assertFalse(FakeHandler({"Host": "overmyhouse.example.net:8795", "Origin": "https://evil.example"}).same_origin())
        self.assertFalse(FakeHandler({"Host": "overmyhouse.example.net:8795"}).same_origin())
        self.assertTrue(FakeHandler({"Host": "127.0.0.1:8795", "Referer": "http://127.0.0.1:8795/?kiosk=1"}).same_origin())


    def test_rejected_post_does_not_poison_keepalive_connection(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            port = srv.server_address[1]
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            body = json.dumps({"provider": "osrm"})
            c.request("POST", "/api/drive-config", body, {"Content-Type": "application/json",
                      "X-Requested-With": "overhead", "Origin": "https://evil.example"})
            r = c.getresponse(); r.read()
            self.assertEqual(r.status, 403)
            c.close()
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            c.request("POST", "/api/watch", body, {"Content-Type": "application/json"})   # missing custom header
            r = c.getresponse(); r.read()
            self.assertEqual(r.status, 403)
            c.request("GET", "/api/watch")                                                 # same connection
            r = c.getresponse(); r.read()
            self.assertEqual(r.status, 200)
            c.close()
        finally:
            srv.shutdown(); srv.server_close()


class RoadmapTests(unittest.TestCase):
    def test_dfw_flow_wind_and_traffic_inference(self):
        import dfw_flow
        south = dfw_flow.infer_dfw_flow({"KADS": {"wdir": 180, "wspd": 12}}, [])
        self.assertEqual(south["flow"], "south")
        self.assertEqual(south["source"], "wind")
        self.assertEqual(len(south["corridors"]), 5)

        north = dfw_flow.infer_dfw_flow({"KADS": {"wdir": 350, "wspd": 10}}, [])
        self.assertEqual(north["flow"], "north")
        self.assertEqual(north["source"], "wind")

        # Low descending traffic landing north overrides stale/light wind
        ac = [
            {"ground": False, "alt": 3200, "track": 355, "vrate": -700, "d_dfw": 6.0, "lat": 32.82, "lon": -97.02},
            {"ground": False, "alt": 4100, "track": 358, "vrate": -800, "d_dfw": 9.0, "lat": 32.78, "lon": -97.06},
        ]
        tr = dfw_flow.infer_dfw_flow({"KADS": {"wdir": 180, "wspd": 8}}, ac)
        self.assertEqual(tr["flow"], "north")
        self.assertEqual(tr["source"], "traffic")

    def test_dfw_downwind_base_final_keep_eta_alive(self):
        import dfw_flow
        # South flow: plane flying NORTH (downwind) east of DFW at 7,000 ft descending -> still tracked with ETA!
        dw = dfw_flow.classify_dfw_approach(32.95, -96.88, 7000, 230, 355, -700, flow="south", route_to="DFW")
        self.assertEqual(dw["phase"], "downwind")
        self.assertTrue(dw["toward_dfw"])
        self.assertTrue(dw["landing_dfw"])
        self.assertIsNotNone(dw["eta_min"])

        # Base leg north-east of DFW turning west toward centerline
        bs = dfw_flow.classify_dfw_approach(33.12, -96.88, 5200, 210, 265, -600, flow="south")
        self.assertEqual(bs["phase"], "base")
        self.assertTrue(bs["landing_dfw"])
        self.assertIsNotNone(bs["eta_min"])

        # Final approach aligned south on 17C
        fn = dfw_flow.classify_dfw_approach(33.05, -97.023, 3000, 160, 176, -750, flow="south")
        self.assertEqual(fn["phase"], "final")
        self.assertTrue(fn["landing_dfw"])

    def test_touchdown_eta_physics_downwind_descent_decel_and_elevation(self):
        import dfw_flow
        # 1. High-altitude downwind close to DFW (e.g. 11,675 ft, 243 kt, flying north on south flow):
        #    must account for downwind extension + base + final + deceleration + descent floor (>= 10 min, never 4 min)
        hi_dw = dfw_flow.classify_dfw_approach(32.92, -96.90, 11675, 243, 355, -800, flow="south", route_to="DFW")
        self.assertEqual(hi_dw["phase"], "downwind")
        self.assertGreaterEqual(hi_dw["eta_min"], 10)
        self.assertLessEqual(hi_dw["eta_min"], 18)

        # 2. High cruise inbound far out (24,000 ft, 420 kt, ~55 mi north of DFW):
        #    descent floor keeps ETA realistic (>= 14 min) even at high groundspeed
        hi_in = dfw_flow.classify_dfw_approach(33.70, -97.04, 24000, 420, 180, -1200, flow="south", route_to="DFW")
        self.assertEqual(hi_in["phase"], "inbound")
        self.assertGreaterEqual(hi_in["eta_min"], 14)

        # 3. Opposite-end inbound (approaching from south while landing south -> must fly around to north approach):
        #    adds turn-around pad so ETA exceeds straight-line approach from the same distance on the approach side
        opp = dfw_flow.classify_dfw_approach(32.65, -97.04, 7000, 230, 0, -700, flow="south", route_to="DFW")
        same = dfw_flow.classify_dfw_approach(33.15, -97.04, 7000, 230, 180, -700, flow="south", route_to="DFW")
        self.assertEqual(opp["phase"], "inbound")
        self.assertGreater(opp["eta_min"], same["eta_min"])

        # 4. Short final (2 mi out, 140 kt, 1,200 ft MSL -> 1 min, accurate and not inflated)
        sf = dfw_flow.classify_dfw_approach(32.93, -97.04, 1200, 140, 176, -700, flow="south")
        self.assertEqual(sf["phase"], "final")
        self.assertIn(sf["eta_min"], (1, 2))

        # 5. Slow GA aircraft (95 kt, ~5 mi final, 1,800 ft -> ~3 min, never artificially sped up to 145 kt)
        ga = dfw_flow.classify_dfw_approach(32.97, -97.04, 1800, 95, 176, -500, flow="south")
        self.assertEqual(ga["phase"], "final")
        self.assertEqual(ga["eta_min"], 3)

        # 6. High-elevation hub (DEN at 5,434 ft MSL): plane at 6,500 ft MSL on ~3 mi final is only ~1,066 ft AGL,
        #    so ETA must stay 1-2 min instead of being penalized for MSL altitude
        den = {"code": "DEN", "lat": 39.8561, "lon": -104.6737, "name": "Denver Intl", "runway_hdg": 170.0, "elev_ft": 5434}
        den_fin = dfw_flow.classify_hub_approach(39.90, -104.68, 6500, 145, 170, -700, hub=den, flow={"final_hdg": 170.0})
        self.assertEqual(den_fin["phase"], "final")
        self.assertIn(den_fin["eta_min"], (1, 2))

    def test_watch_landed_and_stale_lifecycle(self):
        S.watch_life.clear()
        item = {"id": "aa11bb22", "query": "EK221", "label": "Mom", "added": 1000}
        # Airborne first
        lm, stale = S._update_watch_life(item, {"ground": False}, 2000.0)
        self.assertIsNone(lm)
        self.assertFalse(stale)
        # Transitions to ground -> latches touchdown time
        lm, stale = S._update_watch_life(item, {"ground": True}, 2600.0)
        self.assertEqual(lm, 0)
        self.assertFalse(stale)
        # 25 minutes later -> marked landed & stale for clean dismissal
        lm, stale = S._update_watch_life(item, {"ground": True}, 2600.0 + 25 * 60)
        self.assertEqual(lm, 25)
        self.assertTrue(stale)

    def test_meta_and_compact_state_split(self):
        meta = S.build_meta()
        self.assertIn("airports", meta)
        self.assertIn("nearby", meta)
        self.assertIn("dfw_flow", meta)
        with S.lock:
            S.cache["t"] = S.time.time()
        compact = S.build_state(compact=True)
        self.assertNotIn("airports", compact)
        self.assertNotIn("nearby", compact)
        full = S.build_state(compact=False)
        self.assertIn("airports", full)
        self.assertIn("nearby", full)

    def test_http_pool_keepalive_and_local_adsb_rssi(self):
        import http_pool, threading
        from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
        conns_seen = []

        class MockADSB(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            def log_message(self, *a): pass
            def do_GET(self):
                conns_seen.append(self.client_address)
                body = json.dumps({"aircraft": [
                    {"hex": "a1b2c3", "flight": "AAL100", "lat": 33.1, "lon": -96.8,
                     "alt_baro": 5000, "gs": 220, "track": 180, "rssi": -11.4}
                ]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        srv = ThreadingHTTPServer(("127.0.0.1", 0), MockADSB)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        pool = http_pool.HttpPool(max_per_host=2)
        orig_url, orig_pool = S.LOCAL_ADSB_URL, http_pool.POOL
        try:
            url = f"http://127.0.0.1:{srv.server_address[1]}/data/aircraft.json"
            http_pool.POOL = pool
            S.LOCAL_ADSB_URL = url
            src1, lst1 = S.fetch_area()
            src2, lst2 = S.fetch_area()
            self.assertEqual(src1, "local-adsb")
            self.assertEqual(src2, "local-adsb")
            self.assertEqual(len(conns_seen), 2)
            # Same client ephemeral port proves the pooled TCP socket was reused!
            self.assertEqual(conns_seen[0], conns_seen[1])
            ac = S.norm_ac(lst1[0])
            self.assertEqual(ac["rssi"], -11.4)
        finally:
            S.LOCAL_ADSB_URL = orig_url
            http_pool.POOL = orig_pool
            pool.close_all()
            srv.shutdown(); srv.server_close()

    def test_military_and_private_jet_classification(self):
        # dbFlags bit 0 marks military regardless of type/callsign
        self.assertTrue(S.is_military({"dbFlags": 1}, "B738", "SAM12"))
        # Known military airframe type or callsign prefix
        self.assertTrue(S.is_military({}, "C17", "N12345"))
        self.assertTrue(S.is_military({}, "B737", "RCH401"))
        self.assertFalse(S.is_military({}, "B738", "AAL100"))

        # Business jet by airframe type or operator callsign
        self.assertTrue(S.is_private_jet("GLF6", "N650GA"))
        self.assertTrue(S.is_private_jet("C56X", "N123AB"))
        self.assertTrue(S.is_private_jet("CL35", "EJA421"))
        self.assertTrue(S.is_private_jet("", "LXJ312"))
        self.assertFalse(S.is_private_jet("B738", "AAL100"))
        self.assertFalse(S.is_private_jet("C172", "N172SP"))

        # norm_ac sets mil / biz cleanly and never marks military aircraft as biz
        mil_ac = S.norm_ac({"hex": "ae1234", "flight": "RCH22", "t": "GLF5", "dbFlags": 1,
                            "lat": 33.1, "lon": -96.8, "alt_baro": 18000, "gs": 420, "track": 90})
        self.assertTrue(mil_ac["mil"])
        self.assertFalse(mil_ac["biz"])

        biz_ac = S.norm_ac({"hex": "a99999", "flight": "EJA512", "r": "N512QS", "t": "C68A",
                            "lat": 33.1, "lon": -96.8, "alt_baro": 9000, "gs": 280, "track": 180})
        self.assertFalse(biz_ac["mil"])
        self.assertTrue(biz_ac["biz"])

        airline_ac = S.norm_ac({"hex": "a11111", "flight": "AAL224", "t": "A321",
                                "lat": 33.1, "lon": -96.8, "alt_baro": 6000, "gs": 240, "track": 180})
        self.assertFalse(airline_ac["mil"])
        self.assertFalse(airline_ac["biz"])

    def test_csp_allows_nexrad_weather_tiles(self):
        self.assertIn("https://mesonet.agron.iastate.edu", S.CSP)


class OwnerLookupTests(unittest.TestCase):
    def setUp(self):
        with S.owner_lock:
            S.owner_mem.clear()
            S.owner_q.clear()
            S.owner_qset.clear()
            S.owner_dirty = False
        S.owner_backoff.update(adsbdb=0.0, hexdb=0.0)
        S.OWNER_FILE.unlink(missing_ok=True)

    def tearDown(self):
        S.OWNER_FILE.unlink(missing_ok=True)

    def test_owner_formatting_trustees_and_short_names(self):
        import owners
        self.assertEqual(owners.format_owner_name("SPACE EXPLORATION TECHNOLOGIES CORP"),
                         "Space Exploration Technologies Corp")
        self.assertEqual(owners.format_owner_name("TVPX AIRCRAFT SOLUTIONS INC TRUSTEE"),
                         "TVPX Aircraft Solutions Inc Trustee")
        self.assertEqual(owners.format_owner_name("BANK OF UTAH TRUSTEE"),
                         "Bank of Utah Trustee")
        self.assertEqual(owners.format_owner_name("O'BRIEN AVIATION LLC"),
                         "O'Brien Aviation LLC")
        self.assertEqual(owners.format_owner_name("MCDONNELL FLIGHT SERVICES"),
                         "McDonnell Flight Services")
        # Mixed-case curated strings are preserved as-is
        self.assertEqual(owners.format_owner_name("NetJets Aviation"), "NetJets Aviation")
        # Useless placeholders return None
        for bad in ("", "UNKNOWN", "PRIVATE", "N/A", "NONE", "  ---  "):
            self.assertIsNone(owners.format_owner_name(bad))

        self.assertTrue(owners.is_trustee("TVPX Aircraft Solutions Inc Trustee"))
        self.assertTrue(owners.is_trustee("Bank of Utah"))
        self.assertFalse(owners.is_trustee("Space Exploration Technologies Corp"))

        self.assertEqual(owners.short_owner_name("NetJets Sales Inc"), "NetJets Sales")
        self.assertEqual(owners.short_owner_name("TVPX Aircraft Solutions Inc Trustee"), "TVPX Aircraft Solutions")
        self.assertTrue(len(owners.short_owner_name("Space Exploration Technologies Corp", max_len=24)) <= 24)

    def test_parse_adsbdb_and_hexdb_payloads(self):
        import owners
        ad = owners.parse_adsbdb_aircraft({
            "response": {
                "aircraft": {
                    "type": "G650ER",
                    "manufacturer": "Gulfstream",
                    "registered_owner": "TVPX AIRCRAFT SOLUTIONS INC TRUSTEE",
                    "registered_owner_country_name": "United States",
                    "registered_owner_country_iso_name": "US",
                }
            }
        })
        self.assertEqual(ad["name"], "TVPX Aircraft Solutions Inc Trustee")
        self.assertEqual(ad["short"], "TVPX Aircraft Solutions")
        self.assertTrue(ad["trustee"])
        self.assertEqual(ad["country_iso"], "US")
        self.assertEqual(ad["manufacturer"], "Gulfstream")
        self.assertEqual(ad["source"], "adsbdb")

        # Unknown string response returns None
        self.assertIsNone(owners.parse_adsbdb_aircraft({"response": "unknown aircraft"}))

        hx = owners.parse_hexdb_aircraft({
            "ModeS": "A88801",
            "Manufacturer": "Bell",
            "Type": "407",
            "RegisteredOwners": "CITY OF DALLAS",
        })
        self.assertEqual(hx["name"], "City of Dallas")
        self.assertFalse(hx["trustee"])
        self.assertEqual(hx["source"], "hexdb")

    def test_should_auto_lookup_prioritizes_private_ga_mil_watched_and_overhead(self):
        import owners
        self.assertTrue(owners.should_auto_lookup({"hex": "A88801", "biz": True, "d_home": 20.0}))
        self.assertTrue(owners.should_auto_lookup({"hex": "AE1234", "mil": True, "d_home": 20.0}))
        self.assertTrue(owners.should_auto_lookup({"hex": "A99C10", "kind": "ga", "d_home": 18.0}))
        self.assertTrue(owners.should_auto_lookup({"hex": "A77F01", "kind": "heli", "d_home": 18.0}))
        self.assertTrue(owners.should_auto_lookup({"hex": "A11111", "watched": True, "d_home": 40.0}))
        self.assertTrue(owners.should_auto_lookup({"hex": "A11111", "kind": "jet", "d_home": 2.1}))
        # Distant routine commercial jet should wait for on-demand click
        self.assertFalse(owners.should_auto_lookup({"hex": "A11111", "kind": "jet", "d_home": 15.0}))
        # Non-ICAO TIS-B hexes and invalid hex strings are never looked up
        self.assertFalse(owners.should_auto_lookup({"hex": "~2A1234", "biz": True, "d_home": 1.0}))
        self.assertFalse(owners.should_auto_lookup({"hex": "A77H01", "kind": "heli", "d_home": 1.0}))

    def test_fetch_owner_fallback_and_cache_persistence(self):
        import urllib.error
        orig_http = S.http_json
        calls = []

        def fake_http(url, timeout=8):
            calls.append(url)
            if "adsbdb.com" in url:
                raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
            if "hexdb.io" in url:
                return {"RegisteredOwners": "BELL TEXTRON INC", "Manufacturer": "Bell", "Type": "429"}
            raise AssertionError(url)

        S.http_json = fake_http
        try:
            rec, cacheable = S.fetch_owner("A77F01")
        finally:
            S.http_json = orig_http
        self.assertTrue(cacheable)
        self.assertEqual(rec["name"], "Bell Textron Inc")
        self.assertEqual(rec["source"], "hexdb")
        self.assertEqual(len(calls), 2)

        # Persist, clear memory, reload, and verify priority enqueue via build_track
        S.remember_owner("A77F01", rec)
        S.save_owner_cache()
        with S.owner_lock:
            S.owner_mem.clear()
        S.load_owner_cache()
        self.assertEqual(S.cached_owner("A77F01")["name"], "Bell Textron Inc")

        # Clicking an uncached hex via build_track puts it at the front of owner_q
        S.enqueue_owner("A00001", priority=False)
        tr = S.build_track("A11111")
        self.assertIsNone(tr["owner"])
        with S.owner_lock:
            self.assertEqual(S.owner_q[0], "A11111")
        # Clicking cached hex returns owner immediately
        tr2 = S.build_track("A77F01")
        self.assertEqual(tr2["owner"]["name"], "Bell Textron Inc")


class PortabilityConfigTests(unittest.TestCase):
    def test_build_hub_config_modes(self):
        # 1. Near DFW with no env vars -> auto DFW preset
        hub, apts = S.build_hub_config({}, 32.8998, -97.0403)
        self.assertEqual(hub["code"], "DFW")
        self.assertIn("DFW", apts)
        self.assertIn("DAL", apts)

        # 2. Far from DFW (NYC) with no env vars -> pure overhead mode (no phantom DFW)
        hub, apts = S.build_hub_config({}, 40.7128, -74.0060)
        self.assertIsNone(hub)
        self.assertEqual(apts, {})

        # 3. Explicitly disabled even near DFW
        hub, apts = S.build_hub_config({"HOME_AIRPORT_CODE": "none"}, 32.8998, -97.0403)
        self.assertIsNone(hub)
        self.assertEqual(apts, {})

        # 4. Custom international/US hub with runway heading
        hub, apts = S.build_hub_config({
            "HOME_AIRPORT_CODE": "jfk",
            "HOME_AIRPORT_LAT": "40.6413",
            "HOME_AIRPORT_LON": "-73.7781",
            "HOME_AIRPORT_NAME": "John F. Kennedy Intl",
            "HOME_AIRPORT_RUNWAY_HDG": "220",
        }, 40.7128, -74.0060)
        self.assertEqual(hub["code"], "JFK")
        self.assertEqual(hub["runway_hdg"], 220.0)
        self.assertIn("JFK", apts)

    def test_generic_hub_flow_and_rotated_runway_approach(self):
        import dfw_flow
        lhr = {"code": "LHR", "lat": 51.4700, "lon": -0.4543, "name": "London Heathrow", "runway_hdg": 270.0}
        # Westerly wind (260° 14 kt) -> land RWY 27 (heading 270°)
        fl_w = dfw_flow.infer_hub_flow(lhr, {"EGLL": {"wdir": 260, "wspd": 14}})
        self.assertEqual(fl_w["final_hdg"], 270.0)
        self.assertEqual(fl_w["runways"], ["27"])
        # Easterly wind (085° 12 kt) -> land RWY 09 (heading 090°)
        fl_e = dfw_flow.infer_hub_flow(lhr, {"EGLL": {"wdir": 85, "wspd": 12}})
        self.assertEqual(fl_e["final_hdg"], 90.0)
        self.assertEqual(fl_e["runways"], ["09"])

        # Plane 8 mi east of LHR descending heading 270° -> final approach for RWY 27!
        fin = dfw_flow.classify_hub_approach(51.4700, -0.27, 2600, 155, 270, -700, hub=lhr, flow=fl_w, route_to="LHR")
        self.assertEqual(fin["phase"], "final")
        self.assertTrue(fin["landing_dfw"])
        self.assertIsNotNone(fin["eta_min"])

        # Disabled hub returns clean nulls
        none_res = dfw_flow.classify_hub_approach(51.47, -0.27, 2600, 155, 270, -700, hub=None)
        self.assertIsNone(none_res["d_dfw"])
        self.assertFalse(none_res["landing_dfw"])

    def test_nearby_filter_and_metar_bbox_fallback(self):
        # Bundled fields are filtered out when home is far away (London)
        self.assertEqual(S.load_nearby_airports(51.5074, -0.1278), [])
        # Custom DATA_DIR/nearby_airports.json override loads local fields within 80 mi
        custom = S.DATA_DIR / "nearby_airports.json"
        custom.write_text(json.dumps({"airports": [
            {"code": "LGA", "lat": 40.7772, "lon": -73.8726, "elev_ft": 21, "metar": "KLGA"},
            {"code": "LAX", "lat": 33.9425, "lon": -118.408, "elev_ft": 125, "metar": "KLAX"},
        ]}), "utf-8")
        try:
            near_nyc = S.load_nearby_airports(40.7128, -74.0060)
            self.assertEqual([a["code"] for a in near_nyc], ["LGA"])
        finally:
            custom.unlink(missing_ok=True)

        orig_stations, orig_nearby = S.METAR_STATIONS, S.NEARBY
        try:
            S.METAR_STATIONS = ["KJFK", "KLGA"]
            self.assertIn("ids=KJFK,KLGA", S.metar_url())
            S.METAR_STATIONS = []
            S.NEARBY = []
            self.assertIn("bbox=", S.metar_url())
        finally:
            S.METAR_STATIONS = orig_stations
            S.NEARBY = orig_nearby

    def test_same_origin_proxy_header_and_read_only_block(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer

        class FakeHandler:
            same_origin = S.H.same_origin
            def __init__(self, headers):
                self.headers = headers

        orig_ro, orig_tp, orig_pub = S.READ_ONLY, S.TRUST_PROXY, S.PUBLIC_BASE_URL
        orig_data_dir, orig_drive_file = S.DATA_DIR, S.DRIVE_CONFIG_FILE
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory(prefix="omh-same-origin-") as td:
                S.DATA_DIR = Path(td)
                S.DRIVE_CONFIG_FILE = Path(td) / "drive_config.json"
                S._drive_config_cache.update(sig=None, data=None)
                port = srv.server_address[1]
                body = json.dumps({"provider": "none"})

                def post_drive(headers):
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("POST", "/api/drive-config", body, {
                        "Content-Type": "application/json",
                        "X-Requested-With": "overhead",
                        **headers,
                    })
                    r = c.getresponse(); raw = r.read(); c.close()
                    return r.status, json.loads(raw)

                # 1. TRUST_PROXY off (default): forged Origin + X-Forwarded-Host must return 403
                S.READ_ONLY = False
                S.TRUST_PROXY = False
                S.PUBLIC_BASE_URL = ""
                forged = FakeHandler({
                    "Host": "127.0.0.1:8080", "X-Forwarded-Host": "evil.example",
                    "Origin": "https://evil.example",
                })
                self.assertFalse(forged.same_origin())
                st, _ = post_drive({"X-Forwarded-Host": "evil.example", "Origin": "https://evil.example"})
                self.assertEqual(st, 403)

                # 2. TRUST_PROXY=1 with matching X-Forwarded-Host + Origin must return 200
                S.TRUST_PROXY = True
                proxied = FakeHandler({
                    "Host": "127.0.0.1:8080", "X-Forwarded-Host": "flights.example.com",
                    "Origin": "https://flights.example.com",
                })
                self.assertTrue(proxied.same_origin())
                st, _ = post_drive({"X-Forwarded-Host": "flights.example.com", "Origin": "https://flights.example.com"})
                self.assertEqual(st, 200)

                # 3. PUBLIC_BASE_URL set (even with TRUST_PROXY off): Origin matching public host must return 200
                S.TRUST_PROXY = False
                S.PUBLIC_BASE_URL = "https://public.example.com"
                st, _ = post_drive({"Origin": "https://public.example.com"})
                self.assertEqual(st, 200)
                st, _ = post_drive({"X-Forwarded-Host": "evil.example", "Origin": "https://evil.example"})
                self.assertEqual(st, 403)

                # 4. READ_ONLY=1 blocks writes with 403
                S.PUBLIC_BASE_URL = ""
                S.READ_ONLY = True
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                c.request("POST", "/api/watch", json.dumps({"query": "AA100"}),
                          {"Content-Type": "application/json", "X-Requested-With": "overhead"})
                r = c.getresponse(); resp = json.loads(r.read())
                self.assertEqual(r.status, 403)
                self.assertEqual(resp["error"], "read-only mode")
                c.close()
        finally:
            S.READ_ONLY, S.TRUST_PROXY, S.PUBLIC_BASE_URL = orig_ro, orig_tp, orig_pub
            S.DATA_DIR, S.DRIVE_CONFIG_FILE = orig_data_dir, orig_drive_file
            S._drive_config_cache.update(sig=None, data=None)
            srv.shutdown(); srv.server_close()

    def test_units_env_parsing_and_meta(self):
        self.assertEqual(S.parse_units("metric"), "metric")
        self.assertEqual(S.parse_units("SI"), "metric")
        self.assertEqual(S.parse_units("km"), "metric")
        self.assertEqual(S.parse_units("imperial"), "imperial")
        self.assertEqual(S.parse_units(""), "imperial")
        self.assertEqual(S.parse_units("bogus"), "imperial")
        orig_units = S.UNITS
        try:
            S.UNITS = "metric"
            self.assertEqual(S.build_meta()["units"], "metric")
        finally:
            S.UNITS = orig_units

    def test_satellites_celestrak_parse_disk_cache_and_stale_fallback(self):
        import satellites as SAT
        sample = [
            {"NORAD_CAT_ID": 99999, "OBJECT_NAME": "IGNORE ME", "EPOCH": "2026-12-13T20:00:00",
             "INCLINATION": 51.6, "RA_OF_ASC_NODE": 100.0, "ECCENTRICITY": 0.0007,
             "ARG_OF_PERICENTER": 120.0, "MEAN_ANOMALY": 200.0, "MEAN_MOTION": 15.5},
            {"NORAD_CAT_ID": 25544, "OBJECT_NAME": "ISS (ZARYA)", "EPOCH": "2026-12-13T20:08:02.501376",
             "INCLINATION": 51.6312, "RA_OF_ASC_NODE": 130.959, "ECCENTRICITY": 0.00071206,
             "ARG_OF_PERICENTER": 126.1271, "MEAN_ANOMALY": 234.0378, "MEAN_MOTION": 15.49864811,
             "MEAN_MOTION_DOT": 0.00015},
            {"NORAD_CAT_ID": 48274, "OBJECT_NAME": "CSS (TIANHE)", "EPOCH": "2026-12-13T22:42:18.551520",
             "INCLINATION": 41.4711, "RA_OF_ASC_NODE": 309.5147, "ECCENTRICITY": 0.00066816,
             "ARG_OF_PERICENTER": 71.6202, "MEAN_ANOMALY": 288.5363, "MEAN_MOTION": 15.60364537},
            {"NORAD_CAT_ID": 20580, "OBJECT_NAME": "HST", "EPOCH": "2026-12-13T23:24:35.256384",
             "INCLINATION": 28.4738, "RA_OF_ASC_NODE": 290.0755, "ECCENTRICITY": 0.00020239,
             "ARG_OF_PERICENTER": 351.7152, "MEAN_ANOMALY": 8.3411, "MEAN_MOTION": 15.32618643},
        ]
        parsed = SAT.parse_gp_records(sample)
        self.assertEqual([r["name"] for r in parsed], ["ISS", "Tiangong", "Hubble"])
        self.assertTrue(parsed[0]["epoch"].endswith("Z"))

        with tempfile.TemporaryDirectory() as td:
            SAT.reset_cache()
            calls = {"n": 0}
            def fake_ok(url):
                calls["n"] += 1
                return sample
            def fake_fail(url):
                calls["n"] += 1
                raise OSError("celestrak offline")
            try:
                r1 = SAT.get_satellites(td, now=10000.0, get=fake_ok)
                r2 = SAT.get_satellites(td, now=20000.0, get=fake_ok)  # within 12h TTL
                self.assertTrue(r1["ok"] and r2["ok"])
                self.assertEqual(calls["n"], 1)
                self.assertTrue((Path(td) / "satellites.json").is_file())

                # Cold restart reads disk cache without hitting CelesTrak
                SAT.reset_cache()
                r3 = SAT.get_satellites(td, now=25000.0, get=fake_fail)
                self.assertTrue(r3["ok"])
                self.assertFalse(r3["stale"])
                self.assertEqual(calls["n"], 1)

                # After 12h TTL expires and CelesTrak fails, serves stale cache up to 7d
                r4 = SAT.get_satellites(td, now=10000.0 + SAT.TTL_SEC + 60, get=fake_fail)
                self.assertTrue(r4["ok"] and r4["stale"])
                self.assertEqual(calls["n"], 2)
            finally:
                SAT.reset_cache()

    def test_rainviewer_provider_parsing_and_validation(self):
        # Auto chooses NEXRAD in US coverage and RainViewer globally
        self.assertEqual(S.parse_radar_provider("auto", 40.7128, -74.0060), "nexrad")
        self.assertEqual(S.parse_radar_provider("auto", 51.5072, -0.1276), "rainviewer")
        self.assertEqual(S.parse_radar_provider("auto", 35.6762, 139.6503), "rainviewer")
        self.assertEqual(S.parse_radar_provider("rainviewer", 40.7128, -74.0060), "rainviewer")
        self.assertEqual(S.parse_radar_provider("nexrad", 51.5072, -0.1276), "nexrad")

        # Strict payload validation (host & path allowlist)
        good = S.parse_rainviewer_payload({
            "host": "https://tilecache.rainviewer.com",
            "radar": {"past": [
                {"time": 1700000000, "path": "/v2/radar/abc123"},
                {"time": 1700000600, "path": "/v2/radar/def456"},
            ]},
        })
        self.assertIsNotNone(good)
        self.assertTrue(good["ok"])
        self.assertEqual(good["time"], 1700000600)
        self.assertEqual(good["tile_url"], "https://tilecache.rainviewer.com/v2/radar/def456/256/{z}/{x}/{y}/2/1_1.png")
        self.assertEqual(good["max_native_zoom"], 7)

        # Reject evil host or traversal path
        self.assertIsNone(S.parse_rainviewer_payload({
            "host": "https://evil.example",
            "radar": {"past": [{"time": 1700000000, "path": "/v2/radar/abc123"}]},
        }))
        self.assertIsNone(S.parse_rainviewer_payload({
            "host": "https://tilecache.rainviewer.com",
            "radar": {"past": [{"time": 1700000000, "path": "/v2/radar/../evil"}]},
        }))
        self.assertIn("https://tilecache.rainviewer.com", S.CSP)

    def test_rainviewer_caching_and_stale_fallback(self):
        orig_cache = dict(S.radar_cache)
        calls = {"n": 0}
        def fake_ok(url, timeout=6.0, headers=None):
            calls["n"] += 1
            return {
                "host": "https://tilecache.rainviewer.com",
                "radar": {"past": [{"time": 1700001200, "path": "/v2/radar/feed99"}]},
            }
        def fake_fail(url, timeout=6.0, headers=None):
            calls["n"] += 1
            raise OSError("network down")
        try:
            S.radar_cache.update({"t": 0.0, "data": None, "error": None})
            r1 = S.get_rainviewer_radar(now=1000.0, get=fake_ok)
            r2 = S.get_rainviewer_radar(now=1100.0, get=fake_ok)  # within 300s TTL -> cached
            self.assertTrue(r1["ok"] and r2["ok"])
            self.assertEqual(calls["n"], 1)
            # After TTL expires and upstream fails, serves stale cached frame up to 30m
            r3 = S.get_rainviewer_radar(now=1400.0, get=fake_fail)
            self.assertTrue(r3["ok"])
            self.assertTrue(r3.get("stale"))
            self.assertEqual(calls["n"], 2)
        finally:
            S.radar_cache.update(orig_cache)

    def test_adsb_good_citizen_polling_key_scoping_and_local_only(self):
        # Gentle 10s default for public feeds; fast 2s for local home receiver
        self.assertEqual(S.default_poll_sec({}, ""), 10.0)
        self.assertEqual(S.default_poll_sec({}, "http://ultrafeeder/data/aircraft.json"), 2.0)
        self.assertEqual(S.default_poll_sec({"POLL_SEC": "15"}, ""), 15.0)
        self.assertEqual(S.default_poll_sec({"POLL_SEC": "0.2"}, ""), 1.0)

        # x-api-key header sent ONLY to api.adsb.lol, never to other hosts
        orig_key = S.ADSB_LOL_API_KEY
        try:
            S.ADSB_LOL_API_KEY = "secret-feeder-key"
            h_lol = S.adsb_headers("https://api.adsb.lol/v2/point/40/-74/50")
            h_rte = S.adsb_headers("https://api.adsb.lol/api/0/routeset", {"Content-Type": "application/json"})
            h_fi = S.adsb_headers("https://opendata.adsb.fi/api/v2/lat/40/lon/-74/dist/50")
            h_loc = S.adsb_headers("http://ultrafeeder:80/data/aircraft.json")
            self.assertEqual(h_lol.get("x-api-key"), "secret-feeder-key")
            self.assertEqual(h_rte.get("x-api-key"), "secret-feeder-key")
            self.assertNotIn("x-api-key", h_fi)
            self.assertNotIn("x-api-key", h_loc)
        finally:
            S.ADSB_LOL_API_KEY = orig_key

        # LOCAL_ADSB_ONLY=1 prevents fallback to public feeds when local receiver fails
        orig_url, orig_only, orig_http = S.LOCAL_ADSB_URL, S.LOCAL_ADSB_ONLY, S.http_json
        called = []
        def fake_http(url, timeout=8):
            called.append(url)
            raise OSError("receiver offline")
        try:
            S.LOCAL_ADSB_URL = "http://127.0.0.1:1/data/aircraft.json"
            S.LOCAL_ADSB_ONLY = True
            S.http_json = fake_http
            with self.assertRaises(RuntimeError):
                S.fetch_area()
            self.assertEqual(called, ["http://127.0.0.1:1/data/aircraft.json"])
        finally:
            S.LOCAL_ADSB_URL, S.LOCAL_ADSB_ONLY, S.http_json = orig_url, orig_only, orig_http

    def test_world_airport_one_var_lookup_and_overrides(self):
        by_iata, icao_to_iata = S.load_world_airports()
        self.assertGreaterEqual(len(by_iata), 1000)
        for code, rec in by_iata.items():
            self.assertEqual(len(code), 3)
            self.assertTrue(-90.0 <= rec["lat"] <= 90.0)
            self.assertTrue(-180.0 <= rec["lon"] <= 180.0)
            self.assertTrue(bool(rec["name"]))
            if rec["runway_hdg"] is not None:
                self.assertTrue(0.0 <= rec["runway_hdg"] < 360.0)

        # Single-var IATA lookup (London Heathrow)
        hub_lhr, apts_lhr = S.build_hub_config({"HOME_AIRPORT_CODE": "LHR"}, 51.5072, -0.1276)
        self.assertIsNotNone(hub_lhr)
        self.assertEqual(hub_lhr["code"], "LHR")
        self.assertAlmostEqual(hub_lhr["lat"], 51.4707, places=2)
        self.assertIn("Heathrow", hub_lhr["name"])
        self.assertIsNotNone(hub_lhr["runway_hdg"])
        self.assertIn("LHR", apts_lhr)

        # Single-var ICAO lookup resolves cleanly to canonical IATA code (EGLL -> LHR, RJTT -> HND)
        hub_icao, _ = S.build_hub_config({"HOME_AIRPORT_CODE": "EGLL"}, 51.5072, -0.1276)
        self.assertEqual(hub_icao["code"], "LHR")
        hub_hnd, _ = S.build_hub_config({"HOME_AIRPORT_CODE": "RJTT"}, 35.6762, 139.6503)
        self.assertEqual(hub_hnd["code"], "HND")

        # Manual overrides still win over bundled preset
        hub_ovr, _ = S.build_hub_config(
            {"HOME_AIRPORT_CODE": "JFK", "HOME_AIRPORT_NAME": "My JFK", "HOME_AIRPORT_RUNWAY_HDG": "224"},
            40.7128, -74.0060,
        )
        self.assertEqual(hub_ovr["name"], "My JFK")
        self.assertEqual(hub_ovr["runway_hdg"], 224.0)

        # DFW / KDFW still activates full 5-runway DFW preset
        hub_dfw, apts_dfw = S.build_hub_config({"HOME_AIRPORT_CODE": "KDFW"}, 33.0, -96.8)
        self.assertEqual(hub_dfw["code"], "DFW")
        self.assertIn("DAL", apts_dfw)

        # Unlisted small airport without lat/lon stays off; with lat/lon works
        self.assertEqual(S.build_hub_config({"HOME_AIRPORT_CODE": "ZZZ"}, 40.0, -74.0), (None, {}))
        hub_custom, _ = S.build_hub_config(
            {"HOME_AIRPORT_CODE": "ZZZ", "HOME_AIRPORT_LAT": "40.5", "HOME_AIRPORT_LON": "-74.5"},
            40.0, -74.0,
        )
        self.assertEqual(hub_custom["code"], "ZZZ")

    def test_multi_home_airports_config_and_cap(self):
        # Comma-separated IATA/ICAO mix with whitespace, duplicates, and unknown code
        hubs, apts = S.build_hubs_config(
            {"HOME_AIRPORT_CODE": " jfk , KLGA, ewr , KJFK , ZZZ "},
            40.7128, -74.0060,
        )
        self.assertEqual([h["code"] for h in hubs], ["JFK", "LGA", "EWR"])
        self.assertEqual(set(apts.keys()), {"JFK", "LGA", "EWR"})
        self.assertEqual(hubs[0].get("icao"), "KJFK")
        self.assertEqual(hubs[1].get("icao"), "KLGA")
        self.assertEqual(hubs[2].get("icao"), "KEWR")

        # Hard cap at MAX_HOME_AIRPORTS (5) when 6+ airports are within 60 mi
        hubs6, apts6 = S.build_hubs_config(
            {"HOME_AIRPORT_CODE": "LAX,BUR,LGB,SNA,ONT,SBD"},
            34.0522, -118.2437,
        )
        self.assertEqual(len(hubs6), S.MAX_HOME_AIRPORTS)
        self.assertEqual([h["code"] for h in hubs6], ["LAX", "BUR", "LGB", "SNA", "ONT"])
        self.assertEqual(len(apts6), 5)

        # 60-mile local-metro radius cap: DFW + DAL kept, OKC (>60 mi) dropped
        hubs_local, apts_local = S.build_hubs_config(
            {"HOME_AIRPORT_CODE": "DFW,DAL,OKC"},
            33.1507, -96.8236,
        )
        self.assertEqual([h["code"] for h in hubs_local], ["DFW", "DAL"])
        self.assertEqual(set(apts_local.keys()), {"DFW", "DAL"})

        # All configured hubs >60 mi away -> clean fallback to no hub
        hubs_far, apts_far = S.build_hubs_config(
            {"HOME_AIRPORT_CODE": "OKC,AUS"},
            33.1507, -96.8236,
        )
        self.assertEqual(hubs_far, [])
        self.assertEqual(apts_far, {})
        self.assertEqual(S.build_hub_config({"HOME_AIRPORT_CODE": "OKC"}, 33.1507, -96.8236), (None, {}))

        # DFW + second airport (e.g. DAL) keeps both as hubs
        hubs_tx, apts_tx = S.build_hubs_config(
            {"HOME_AIRPORT_CODE": "DFW,DAL"},
            32.8998, -97.0403,
        )
        self.assertEqual([h["code"] for h in hubs_tx], ["DFW", "DAL"])
        self.assertEqual(set(apts_tx.keys()), {"DFW", "DAL"})

        # Primary overrides apply only to the first hub
        hubs_ovr, _ = S.build_hubs_config(
            {"HOME_AIRPORT_CODE": "JFK,LGA", "HOME_AIRPORT_NAME": "Primary JFK"},
            40.7128, -74.0060,
        )
        self.assertEqual(hubs_ovr[0]["name"], "Primary JFK")
        self.assertNotEqual(hubs_ovr[1]["name"], "Primary JFK")

        # metar_url() includes all configured hubs' ICAOs when >1 hub and METAR_STATIONS is unset
        orig_hubs, orig_nearby, orig_metar = S.HUBS, S.NEARBY, S.METAR_STATIONS
        try:
            S.HUBS = hubs
            S.NEARBY = []
            S.METAR_STATIONS = []
            url = S.metar_url()
            self.assertIn("ids=KJFK,KLGA,KEWR", url)
        finally:
            S.HUBS, S.NEARBY, S.METAR_STATIONS = orig_hubs, orig_nearby, orig_metar

        # /api/meta and /api/state expose hubs alongside primary hub
        meta = S.build_meta()
        self.assertIn("hubs", meta)
        self.assertIn("hub_flows", meta)
        self.assertIsInstance(meta["hubs"], list)
        st = S.build_state(compact=True)
        self.assertIn("hubs", st)
        self.assertIn("hub_flows", st)
        self.assertEqual(st["hubs"], meta["hubs"])

    def test_multi_hub_flows_and_best_approach_classification(self):
        hubs, _ = S.build_hubs_config({"HOME_AIRPORT_CODE": "JFK,LGA,EWR"}, 40.7128, -74.0060)
        flows = S.infer_all_hub_flows(hubs)
        self.assertEqual(set(flows.keys()), {"JFK", "LGA", "EWR"})
        for code in ("JFK", "LGA", "EWR"):
            self.assertIn("flow", flows[code])
            self.assertIn("label", flows[code])

        # Aircraft descending directly onto LGA (secondary hub) is tagged app_hub="LGA"
        lga = hubs[1]
        app_lga = S.classify_best_hub_approach(
            lga["lat"] - 0.04, lga["lon"] - 0.04, 1500, 140, 45, -700,
            hubs=hubs, flows=flows, route_to="LGA", ground=False,
        )
        self.assertTrue(app_lga["landing_dfw"])
        self.assertEqual(app_lga["app_hub"], "LGA")

        # Aircraft descending onto JFK (primary hub) is tagged app_hub="JFK"
        jfk = hubs[0]
        app_jfk = S.classify_best_hub_approach(
            jfk["lat"] - 0.04, jfk["lon"] - 0.04, 1500, 140, 45, -700,
            hubs=hubs, flows=flows, route_to="JFK", ground=False,
        )
        self.assertTrue(app_jfk["landing_dfw"])
        self.assertEqual(app_jfk["app_hub"], "JFK")

        # High cruise aircraft flying away from all hubs gets app_hub=None
        app_far = S.classify_best_hub_approach(
            41.5, -73.0, 36000, 470, 45, 0,
            hubs=hubs, flows=flows, route_to="LHR", ground=False,
        )
        self.assertFalse(app_far["landing_dfw"])
        self.assertFalse(app_far["toward_dfw"])
        self.assertIsNone(app_far["app_hub"])

        # Per-hub METAR wind preference: JFK and LGA pick their own station wind
        wx_multi = {
            "KJFK": {"wdir": 220, "wspd": 12},
            "KLGA": {"wdir": 40, "wspd": 14},
            "KEWR": {"wdir": 290, "wspd": 10},
        }
        flows_wx = S.infer_all_hub_flows(hubs, wx_multi)
        self.assertEqual(flows_wx["JFK"]["wind_dir"], 220)
        self.assertEqual(flows_wx["LGA"]["wind_dir"], 40)
        self.assertEqual(flows_wx["EWR"]["wind_dir"], 290)

        # watch_status uses ac["app_hub"] instead of hardcoding primary HUB["code"]
        st_lbl, msg = S.watch_status(
            {"query": "DAL123", "label": "Mom"},
            {"ground": False, "d_home": 8.0, "alt": 3200, "gs": 160,
             "landing_dfw": True, "toward_dfw": True, "eta_min": 5, "app_hub": "LGA"},
        )
        self.assertEqual(st_lbl, "landing")
        self.assertIn("heading to LGA", msg)

    def test_ground_and_high_altitude_cruise_not_tagged_as_approaching(self):
        hubs, _ = S.build_hubs_config({"HOME_AIRPORT_CODE": "DFW,DAL"}, 33.1507, -96.8236)
        flows = S.infer_all_hub_flows(hubs)

        # Parked aircraft on ground at DFW / Addison with heading 0° (e.g. AAL568 DFW->CLT)
        for lat, lon, rt_to in (
            (32.8998, -97.0403, "CLT"),
            (32.9686, -96.8364, None),
            (32.8471, -96.8518, "DAL"),
        ):
            app_gnd = S.classify_best_hub_approach(
                lat, lon, None, 0, 0, 0,
                hubs=hubs, flows=flows, route_to=rt_to, ground=True,
            )
            self.assertFalse(app_gnd["toward_dfw"])
            self.assertFalse(app_gnd["landing_dfw"])
            self.assertEqual(app_gnd["phase"], "")
            self.assertIsNone(app_gnd["app_hub"])

        # High-altitude overflying cruise jets (FL350 / FL330) heading directly toward DFW/DAL
        for alt in (35000, 33000):
            app_hi = S.classify_best_hub_approach(
                33.15, -97.04, alt, 460, 180, 0,
                hubs=hubs, flows=flows, route_to=None, ground=False,
            )
            self.assertFalse(app_hi["toward_dfw"])
            self.assertFalse(app_hi["landing_dfw"])
            self.assertEqual(app_hi["phase"], "")
            self.assertIsNone(app_hi["app_hub"])

    def test_multi_hub_drive_time_and_leave_hint(self):
        orig_hubs, orig_hub = S.HUBS, S.HUB
        orig_drive = dict(S.drive)
        orig_by_hub = dict(S.drive_by_hub)
        try:
            hubs, _ = S.build_hubs_config({"HOME_AIRPORT_CODE": "DFW,DAL"}, 33.1507, -96.8236)
            S.HUBS, S.HUB = hubs, hubs[0]
            S.drive.update(provider="none", source=None, traffic=False, tolls=None, no_tolls=None,
                           plain=None, updated=None, last_attempt=None, last_error=None)
            S.drive_by_hub.clear()

            # OSRM refreshes primary (DFW) and secondary (DAL) with distinct drive times
            cfg = S.drive_config_defaults()
            cfg["provider"] = "osrm"
            cfg["dest"] = {"lat": hubs[0]["lat"], "lon": hubs[0]["lon"]}
            def fake_osrm(url, headers=None):
                dest_part = url.split(";", 1)[-1]
                secs = 2400.0 if str(hubs[1]["lon"]) in dest_part else 1500.0
                return {"routes": [{"duration": secs}]}

            now = time.time()
            ok = S.drive_tick(cfg, now=now, get=fake_osrm)
            self.assertTrue(ok)
            dp = S.drive_public("tolls", now=now)
            self.assertEqual(dp["use_min"], 25)
            self.assertIn("by_hub", dp)
            self.assertEqual(dp["by_hub"]["DFW"]["use_min"], 25)
            self.assertEqual(dp["by_hub"]["DAL"]["use_min"], 40)

            # Watched flight approaching DAL uses DAL's 40m drive time and omits DFW Terminal D/E guess
            hit_dal = {"ground": False, "eta_min": 20, "callsign": "SWA100", "app_hub": "DAL"}
            lh_dal = S.leave_hint({"query": "WN100"}, hit_dal, "tolls", rt={"from": "HOU", "to": "DAL"})
            self.assertEqual(lh_dal["airport"], "DAL")
            self.assertEqual(lh_dal["drive_min"], 40)
            self.assertIsNone(lh_dal["terminal"])
            self.assertEqual(lh_dal["leave_in_min"], 20 + 35 - 40)

            # Watched flight approaching DFW uses DFW's 25m drive time and keeps DFW Terminal E guess for WN
            hit_dfw = {"ground": False, "eta_min": 20, "callsign": "SWA200", "app_hub": "DFW"}
            lh_dfw = S.leave_hint({"query": "WN200"}, hit_dfw, "tolls", rt={"from": "HOU", "to": "DFW"})
            self.assertEqual(lh_dfw["airport"], "DFW")
            self.assertEqual(lh_dfw["drive_min"], 25)
            self.assertEqual(lh_dfw["terminal"], "E")
            self.assertEqual(lh_dfw["leave_in_min"], 20 + 35 - 25)
            self.assertIsNone(lh_dfw["drive_note"])

            # Home Assistant provider: primary DFW works, secondary DAL does not borrow DFW time and explains why
            S.drive.update(provider="home_assistant", source="home_assistant", traffic=True,
                           tolls=22.0, no_tolls=28.0, plain=None, updated=now, last_attempt=now, last_error=None)
            S.drive_by_hub.clear()
            lh_ha_dal = S.leave_hint({"query": "WN100"}, hit_dal, "tolls", rt={"from": "HOU", "to": "DAL"})
            self.assertIsNone(lh_ha_dal["drive_min"])
            self.assertIsNone(lh_ha_dal["leave_by"])
            self.assertEqual(lh_ha_dal["drive_note"], "No drive time for DAL with this provider")
            lh_ha_dfw = S.leave_hint({"query": "WN200"}, hit_dfw, "tolls", rt={"from": "HOU", "to": "DFW"})
            self.assertEqual(lh_ha_dfw["drive_min"], 22)
            self.assertIsNone(lh_ha_dfw["drive_note"])

            # TomTom gating + immediate fetch for newly watched airborne secondary hub (no primary refetch)
            orig_load_watch = S.load_watch
            orig_ac = dict(S.cache["aircraft"])
            try:
                cfg_tt = S.drive_config_defaults()
                cfg_tt["provider"] = "tomtom"
                cfg_tt["interval_min"] = 5
                cfg_tt["tomtom"]["key"] = "test-key"
                cfg_tt["dest"] = {"lat": hubs[0]["lat"], "lon": hubs[0]["lon"]}
                tt_calls = []

                def fake_tomtom(url, headers=None):
                    tt_calls.append(url)
                    secs = 2400.0 if f"{hubs[1]['lat']:.5f}" in url else 1500.0
                    return {"routes": [{"summary": {"travelTimeInSeconds": secs}}]}

                # 1) No active airborne watch (only a grounded watch at DAL): fetches ONLY primary DFW
                S.load_watch = lambda: [{"id": "w1", "query": "WN100"}]
                S.cache["aircraft"] = {
                    "A1": {"hex": "A1", "callsign": "SWA100", "reg": "", "ground": True,
                           "lat": hubs[1]["lat"], "lon": hubs[1]["lon"], "app_hub": "DAL"}
                }
                self.assertEqual(S._watched_secondary_hubs(), set())
                self.assertTrue(S.drive_tick(cfg_tt, now=now, get=fake_tomtom, active_since=now))
                self.assertEqual(len(tt_calls), 2)  # tolls + no_tolls for DFW only
                self.assertNotIn("DAL", S.drive_by_hub)

                # 2) Flight becomes airborne heading to DAL +60s later (inside 5-min interval):
                #    fetches ONLY DAL immediately without refetching primary DFW
                tt_calls.clear()
                S.cache["aircraft"] = {
                    "A1": {"hex": "A1", "callsign": "SWA100", "reg": "", "ground": False,
                           "lat": hubs[1]["lat"] + 0.1, "lon": hubs[1]["lon"], "app_hub": "DAL"}
                }
                self.assertEqual(S._watched_secondary_hubs(), {"DAL"})
                self.assertTrue(S.drive_tick(cfg_tt, now=now + 60, get=fake_tomtom, active_since=now + 60))
                self.assertEqual(len(tt_calls), 2)  # tolls + no_tolls for DAL only
                self.assertTrue(all(f"{hubs[1]['lat']:.5f}" in u for u in tt_calls))
                self.assertEqual(S.drive_for_hub_min("DAL", "tolls", now=now + 60), 40)

                # 3) Failing secondary-hub TomTom fetch records last_attempt and does NOT retry 15s later
                S.drive_by_hub.pop("DAL", None)
                fail_calls = []
                def failing_dal(url, headers=None):
                    fail_calls.append(url)
                    raise OSError("429 rate limited")
                self.assertFalse(S.drive_tick(cfg_tt, now=now + 70, get=failing_dal, active_since=now + 70))
                self.assertEqual(len(fail_calls), 2)
                fail_calls.clear()
                self.assertFalse(S.drive_tick(cfg_tt, now=now + 85, get=failing_dal, active_since=now + 85))
                self.assertEqual(len(fail_calls), 0)
            finally:
                S.load_watch = orig_load_watch
                S.cache["aircraft"] = orig_ac
        finally:
            S.HUBS, S.HUB = orig_hubs, orig_hub
            S.drive.clear(); S.drive.update(orig_drive)
            S.drive_by_hub.clear(); S.drive_by_hub.update(orig_by_hub)

    def test_clean_start_empty_and_unwritable_data_dir(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer
        import satellites as SAT

        orig = (
            S.DATA_DIR, S.ROUTE_FILE, S.OWNER_FILE, S.SETTINGS_FILE, S.WATCH_FILE,
            S.DRIVE_CONFIG_FILE, S.DRIVE_FILE, S.fetch_area, dict(S.cache),
        )
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory(prefix="omh-empty-data-") as base:
                empty_dir = Path(base) / "fresh_data"   # starts non-existent / empty
                S.DATA_DIR = empty_dir
                S.ROUTE_FILE = empty_dir / "routes.json"
                S.OWNER_FILE = empty_dir / "aircraft_owners.json"
                S.SETTINGS_FILE = empty_dir / "settings.json"
                S.WATCH_FILE = empty_dir / "watched.json"
                S.DRIVE_CONFIG_FILE = empty_dir / "drive_config.json"
                S.DRIVE_FILE = empty_dir / "drive.json"
                S._settings_cache.update(sig=None, data={"rot": 0.0, "toll_pref": "tolls"})
                S._watch_cache.update(sig=None, data=[])
                S._drive_config_cache.update(sig=None, data=None)
                S.fetch_area = lambda: ("adsb.lol", [{
                    "hex": "a12345", "flight": "JBU101 ", "r": "N101JB", "t": "A321",
                    "lat": S.HOME_LAT + 0.05, "lon": S.HOME_LON - 0.05,
                    "alt_baro": 8500, "gs": 260, "track": 120, "baro_rate": -500,
                }])

                # Clean start with empty DATA_DIR: no crash, caches empty, feed serves aircraft
                self.assertTrue(S.ensure_data_dir())
                S.load_route_cache()
                S.load_owner_cache()
                S.refresh(force=True)

                port = srv.server_address[1]
                for ep in ("/health", "/healthz"):
                    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    c.request("GET", ep)
                    r = c.getresponse()
                    body = json.loads(r.read())
                    c.close()
                    self.assertEqual(r.status, 200)
                    self.assertTrue(body["ok"])
                    self.assertTrue(body["feed_ok"])
                    self.assertEqual(body["aircraft_count"], 1)

                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                c.request("GET", "/api/state")
                r = c.getresponse()
                st = json.loads(r.read())
                c.close()
                self.assertEqual(r.status, 200)
                self.assertTrue(st["feed_ok"])
                self.assertEqual(len(st["aircraft"]), 1)
                self.assertEqual(st["aircraft"][0]["callsign"], "JBU101")

                # Cache files are created on first use and settings persist on a normal disk volume
                S.remember_route("JBU101", {"short": "BOS→JFK"})
                S.save_route_cache()
                S.remember_owner("A12345", {"name": "JetBlue Airways", "short": "JetBlue Airways", "trustee": False})
                S.save_owner_cache()
                SAT.reset_cache()
                SAT.get_satellites(empty_dir, now=10000.0, get=lambda _u: [{
                    "NORAD_CAT_ID": 25544, "EPOCH": "2026-12-14T00:00:00Z",
                    "INCLINATION": 51.6, "RA_OF_ASC_NODE": 100.0, "ECCENTRICITY": 0.0007,
                    "ARG_OF_PERICENTER": 120.0, "MEAN_ANOMALY": 200.0, "MEAN_MOTION": 15.5,
                }])
                self.assertTrue(S.ROUTE_FILE.is_file())
                self.assertTrue(S.OWNER_FILE.is_file())
                self.assertTrue((empty_dir / "satellites.json").is_file())

                S.save_settings({"rot": 135.0, "toll_pref": "no_tolls"})
                S._settings_cache.update(sig=None, data={"rot": 0.0, "toll_pref": "tolls"})
                self.assertEqual(S.load_settings(), {"rot": 135.0, "toll_pref": "no_tolls"})

                # Unwritable DATA_DIR (child of a regular file): fail softly, never crash
                blocker = Path(base) / "not_a_dir"
                blocker.write_text("x", "utf-8")
                bad_dir = blocker / "sub"
                S.DATA_DIR = bad_dir
                S.ROUTE_FILE = bad_dir / "routes.json"
                S.OWNER_FILE = bad_dir / "aircraft_owners.json"
                self.assertFalse(S.ensure_data_dir())
                S.save_route_cache()   # logs softly, must not raise
                S.save_owner_cache()   # logs softly, must not raise
                SAT.reset_cache()
                sat_res = SAT.get_satellites(bad_dir, now=20000.0, get=lambda _u: [{
                    "NORAD_CAT_ID": 25544, "EPOCH": "2026-12-14T00:00:00Z",
                    "INCLINATION": 51.6, "RA_OF_ASC_NODE": 100.0, "ECCENTRICITY": 0.0007,
                    "ARG_OF_PERICENTER": 120.0, "MEAN_ANOMALY": 200.0, "MEAN_MOTION": 15.5,
                }])
                self.assertTrue(sat_res["ok"])
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                c.request("GET", "/health")
                r = c.getresponse(); body = json.loads(r.read()); c.close()
                self.assertEqual(r.status, 200)
                self.assertTrue(body["ok"])
        finally:
            (
                S.DATA_DIR, S.ROUTE_FILE, S.OWNER_FILE, S.SETTINGS_FILE, S.WATCH_FILE,
                S.DRIVE_CONFIG_FILE, S.DRIVE_FILE, S.fetch_area, orig_cache,
            ) = orig
            with S.lock:
                S.cache.clear()
                S.cache.update(orig_cache)
            S._settings_cache.update(sig=None, data={"rot": 0.0, "toll_pref": "tolls"})
            S._watch_cache.update(sig=None, data=[])
            S._drive_config_cache.update(sig=None, data=None)
            SAT.reset_cache()
            srv.shutdown(); srv.server_close()

    def test_external_provider_coordinate_rounding_preserves_local_precision(self):
        orig_url, orig_http, orig_sticky = S.LOCAL_ADSB_URL, S.http_json, S.sticky
        orig_stations, orig_nearby = S.METAR_STATIONS, S.NEARBY
        urls = []

        def fake_http(url, timeout=8):
            urls.append(url)
            return {"ac": [], "aircraft": []}

        try:
            S.LOCAL_ADSB_URL = ""
            S.sticky = 0
            S.http_json = fake_http
            src, _ = S.fetch_area()
            self.assertEqual(src, S.SOURCES[0][0])
            self.assertEqual(len(urls), 1)
            q_lat, q_lon = S.external_query_coords()
            self.assertEqual((q_lat, q_lon), (round(S.HOME_LAT, 1), round(S.HOME_LON, 1)))
            expected_nm = round((S.FETCH_RADIUS_MI + S.EXTERNAL_COORD_PAD_MI) * S.NM_PER_MI)
            if src == "adsb.fi":
                self.assertIn(f"/lat/{q_lat:.1f}/lon/{q_lon:.1f}/dist/{expected_nm}", urls[0])
            else:
                self.assertIn(f"/point/{q_lat:.1f}/{q_lon:.1f}/{expected_nm}", urls[0])
            # Exact 4-decimal home coordinates must NOT be sent to public ADS-B feeds
            self.assertNotIn(f"{S.HOME_LAT:.4f}", urls[0])
            self.assertNotIn(f"{S.HOME_LON:.4f}", urls[0])

            # METAR auto-discovery bbox is centered on the 0.1° rounded coords, never exact home coords
            S.METAR_STATIONS = []
            S.NEARBY = []
            m_url = S.metar_url()
            self.assertIn(f"bbox={q_lat - 0.55:.2f},{q_lon - 0.65:.2f},{q_lat + 0.55:.2f},{q_lon + 0.65:.2f}", m_url)
            self.assertNotIn(f"{S.HOME_LAT:.4f}", m_url)

            # Local calculations and /api/meta still use exact HOME_LAT / HOME_LON
            meta = S.build_meta()
            self.assertEqual(meta["home"]["lat"], S.HOME_LAT)
            self.assertEqual(meta["home"]["lon"], S.HOME_LON)
            ac_here = S.norm_ac({
                "hex": "abc123", "flight": "TEST1", "lat": S.HOME_LAT, "lon": S.HOME_LON,
                "alt_baro": 3000, "gs": 120, "track": 90,
            })
            self.assertEqual(ac_here["d_home"], 0.0)
        finally:
            S.LOCAL_ADSB_URL, S.http_json, S.sticky = orig_url, orig_http, orig_sticky
            S.METAR_STATIONS, S.NEARBY = orig_stations, orig_nearby

    def test_demo_mode_html_modal_badge_and_no_cookies(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer

        orig_demo, orig_ro = S.DEMO_MODE, S.READ_ONLY
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            port = srv.server_address[1]

            def fetch(method, path, body=None, headers=None):
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                c.request(method, path, body, headers or {})
                r = c.getresponse()
                data = r.read().decode("utf-8", "replace")
                hdrs = {k.lower(): v for k, v in r.getheaders()}
                c.close()
                return r.status, hdrs, data

            # 1. DEMO_MODE off (default): no modal/badge in HTML, link-preview meta tags present, no cookies
            S.DEMO_MODE = False
            S.READ_ONLY = False
            st, hdrs, html = fetch("GET", "/")
            self.assertEqual(st, 200)
            self.assertNotIn("set-cookie", hdrs)
            self.assertIn("<title>OverMyHouse", html)
            self.assertIn('property="og:title"', html)
            self.assertIn('property="og:description"', html)
            self.assertNotIn('id="demo-modal"', html)
            self.assertNotIn('id="demo-badge"', html)
            self.assertNotIn("<!-- DEMO_UI -->", html)

            for ep in ("/health", "/healthz"):
                st_h, hdrs_h, body_h = fetch("GET", ep)
                self.assertEqual(st_h, 200)
                self.assertNotIn("set-cookie", hdrs_h)
                self.assertTrue(json.loads(body_h)["ok"])

            # 2. DEMO_MODE on + READ_ONLY on: modal + badge + credits present, meta tags intact, no cookies
            S.DEMO_MODE = True
            S.READ_ONLY = True
            st, hdrs, html = fetch("GET", "/")
            self.assertEqual(st, 200)
            self.assertNotIn("set-cookie", hdrs)
            self.assertIn("<title>OverMyHouse", html)
            self.assertIn('property="og:title"', html)
            self.assertIn('property="og:description"', html)
            self.assertIn('<dialog id="demo-modal"', html)
            self.assertIn('id="demo-badge"', html)
            self.assertIn("Demo · NYC · read-only", html)
            self.assertIn("I understand — show me the sky", html)
            self.assertIn("Not for navigation, aviation or safety use", html)
            self.assertIn("Not affiliated with the FAA", html)
            for credit in ("adsb.lol", "adsb.fi", "airplanes.live", "aviationweather.gov", "rainviewer.com", "ourairports.com", "#disclaimer"):
                self.assertIn(credit, html)

            # /api/meta reports demo_mode and sets no cookies; writes return "Disabled in demo"
            st_m, hdrs_m, body_m = fetch("GET", "/api/meta")
            self.assertEqual(st_m, 200)
            self.assertNotIn("set-cookie", hdrs_m)
            self.assertTrue(json.loads(body_m)["demo_mode"])

            st_p, hdrs_p, body_p = fetch(
                "POST", "/api/settings", json.dumps({"rot": 90}),
                {"Content-Type": "application/json", "X-Requested-With": "overhead"},
            )
            self.assertEqual(st_p, 403)
            self.assertNotIn("set-cookie", hdrs_p)
            self.assertEqual(json.loads(body_p)["error"], "Disabled in demo")

            # /health and /healthz unchanged and cookie-free in demo mode
            for ep in ("/health", "/healthz"):
                st_h, hdrs_h, body_h = fetch("GET", ep)
                self.assertEqual(st_h, 200)
                self.assertNotIn("set-cookie", hdrs_h)
                self.assertTrue(json.loads(body_h)["ok"])
        finally:
            S.DEMO_MODE, S.READ_ONLY = orig_demo, orig_ro
            srv.shutdown(); srv.server_close()

    def test_og_preview_meta_image_footer_credit_and_no_latest_ci(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer

        orig_pub, orig_tp = S.PUBLIC_BASE_URL, S.TRUST_PROXY
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            port = srv.server_address[1]

            def get_root(headers=None):
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                c.request("GET", "/", headers=headers or {})
                r = c.getresponse()
                html = r.read().decode("utf-8")
                hdrs = {k.lower(): v for k, v in r.getheaders()}
                c.close()
                return r.status, hdrs, html

            # 1. Default (TRUST_PROXY=False, PUBLIC_BASE_URL=""): ignore forged X-Forwarded-Host / Proto!
            S.PUBLIC_BASE_URL = ""
            S.TRUST_PROXY = False
            st, hdrs, html = get_root({
                "Host": "home.local:8795",
                "X-Forwarded-Host": "evil.example",
                "X-Forwarded-Proto": "https",
            })
            self.assertEqual(st, 200)
            self.assertNotIn("set-cookie", hdrs)
            self.assertNotIn("evil.example", html)
            self.assertIn('<meta property="og:url" content="http://home.local:8795/">', html)
            self.assertIn('<meta property="og:image" content="http://home.local:8795/og-preview.png">', html)
            self.assertIn('<meta name="twitter:image" content="http://home.local:8795/og-preview.png">', html)
            self.assertIn('name="twitter:card" content="summary_large_image"', html)
            self.assertIn("OverMyHouse by Jash Sanghvi", html)
            self.assertNotIn("<!-- OG_URL_META -->", html)

            # 2. PUBLIC_BASE_URL set: always wins and ignores ALL request headers (even forged Host)
            S.PUBLIC_BASE_URL = S.parse_public_base_url("https://overmyhouse.jashsanghvi.com/")
            S.TRUST_PROXY = False
            st, _, html = get_root({
                "Host": "forged-host.example",
                "X-Forwarded-Host": "evil.example",
                "X-Forwarded-Proto": "http",
            })
            self.assertEqual(st, 200)
            self.assertNotIn("forged-host.example", html)
            self.assertNotIn("evil.example", html)
            self.assertIn('<meta property="og:url" content="https://overmyhouse.jashsanghvi.com/">', html)
            self.assertIn('<meta property="og:image" content="https://overmyhouse.jashsanghvi.com/og-preview.png">', html)

            # 3. TRUST_PROXY=True (and PUBLIC_BASE_URL unset): honors validated X-Forwarded-Host & Proto
            S.PUBLIC_BASE_URL = ""
            S.TRUST_PROXY = True
            st, _, html = get_root({
                "Host": "127.0.0.1:8080",
                "X-Forwarded-Host": "proxy.example.com",
                "X-Forwarded-Proto": "https",
            })
            self.assertEqual(st, 200)
            self.assertIn('<meta property="og:url" content="https://proxy.example.com/">', html)
            self.assertIn('<meta property="og:image" content="https://proxy.example.com/og-preview.png">', html)

            # 4. Strict host validation rejects spaces, quotes, angle brackets, slashes, bad ports
            for bad in (
                'evil.com"><script>',
                "evil.com/path",
                "evil.com\\bad",
                "bad host.com",
                "evil.com'x",
                "evil.com:99999",
                "evil.com:0",
            ):
                self.assertEqual(S.valid_host(bad), "", msg=bad)
                self.assertEqual(S.request_origin({"Host": bad, "X-Forwarded-Host": bad}), "", msg=bad)
            self.assertEqual(S.parse_public_base_url("javascript:alert(1)"), "")
            self.assertEqual(S.parse_public_base_url("https://user:pass@evil.com"), "")
            self.assertEqual(S.parse_public_base_url("https://example.com/subpath"), "")

            # 5. /og-preview.png serves valid PNG without cookies
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            c.request("GET", "/og-preview.png")
            r = c.getresponse()
            png = r.read()
            hdrs_p = {k.lower(): v for k, v in r.getheaders()}
            c.close()
            self.assertEqual(r.status, 200)
            self.assertEqual(hdrs_p.get("content-type"), "image/png")
            self.assertNotIn("set-cookie", hdrs_p)
            self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
        finally:
            S.PUBLIC_BASE_URL, S.TRUST_PROXY = orig_pub, orig_tp
            srv.shutdown(); srv.server_close()

        ci_yml = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "ci-release.yml"
        if ci_yml.is_file():
            txt = ci_yml.read_text("utf-8")
            self.assertIn("latest=false", txt)

    def test_local_sdr_telemetry_stats_and_range_tracking(self):
        orig_sdr = dict(S.sdr_stats)
        orig_src = S.cache.get("source")
        try:
            S.sdr_stats.update(
                prev_msgs=None, prev_t=0.0, msg_rate=None,
                max_range_mi=None, peak_range_mi=None,
                rssi_best=None, rssi_avg=None, ac_total=0, ac_pos=0,
            )
            ac1 = S.norm_ac({
                "hex": "a1b2c3", "flight": "AAL100", "lat": S.HOME_LAT + 1.0, "lon": S.HOME_LON,
                "alt_baro": 32000, "gs": 450, "track": 90, "rssi": -14.2, "messages": 412,
            })
            self.assertEqual(ac1["rssi"], -14.2)
            self.assertEqual(ac1["msgs"], 412)

            lst1 = [
                {"hex": "a1b2c3", "lat": S.HOME_LAT + 1.0, "lon": S.HOME_LON, "rssi": -14.2},
                {"hex": "d4e5f6", "lat": S.HOME_LAT + 0.1, "lon": S.HOME_LON, "rssi": -6.8},
                {"hex": "bad999", "lat": S.HOME_LAT + 13.0, "lon": S.HOME_LON, "rssi": -22.0},  # > 450 mi bogus position
                {"hex": "112233", "rssi": -49.5},   # positionless + dummy noise RSSI
            ]
            S.update_sdr_stats({"messages": 1000}, lst1, now=1000.0)
            self.assertIsNone(S.sdr_stats["msg_rate"])
            # Bogus ~900 mi position is skipped entirely (excluded from range, ac_pos, ac_total, and RSSI stats)
            self.assertEqual(S.sdr_stats["ac_total"], 3)
            self.assertEqual(S.sdr_stats["ac_pos"], 2)
            self.assertAlmostEqual(S.sdr_stats["max_range_mi"], 69.1, delta=0.5)
            self.assertEqual(S.sdr_stats["rssi_best"], -6.8)
            self.assertAlmostEqual(S.sdr_stats["rssi_avg"], -10.5, delta=0.1)

            # Second poll 2s later with closer aircraft -> msg_rate computed, peak_range preserved
            lst2 = [{"hex": "d4e5f6", "lat": S.HOME_LAT + 0.2, "lon": S.HOME_LON, "rssi": -8.0}]
            S.update_sdr_stats({"messages": 1360}, lst2, now=1002.0)
            self.assertEqual(S.sdr_stats["msg_rate"], 180.0)
            self.assertLess(S.sdr_stats["max_range_mi"], S.sdr_stats["peak_range_mi"])
            self.assertAlmostEqual(S.sdr_stats["peak_range_mi"], 69.1, delta=0.5)

            # Counter reset on receiver restart clears msg_rate safely instead of going negative
            S.update_sdr_stats({"messages": 40}, lst2, now=1004.0)
            self.assertIsNone(S.sdr_stats["msg_rate"])

            # Public payload only appears when source == local-adsb
            S.cache["source"] = "local-adsb"
            pub = S.sdr_public()
            self.assertIsNotNone(pub)
            self.assertTrue(pub["active"])
            self.assertAlmostEqual(pub["peak_range_mi"], 69.1, delta=0.5)
            S.cache["source"] = "adsb.lol"
            self.assertIsNone(S.sdr_public())
        finally:
            S.sdr_stats.clear()
            S.sdr_stats.update(orig_sdr)
            S.cache["source"] = orig_src

    def test_unraid_template_separates_required_and_optional_with_guides(self):
        import xml.etree.ElementTree as ET
        tpl = Path(__file__).resolve().parent.parent / "templates" / "overmyhouse-live.xml"
        root = ET.parse(tpl).getroot()
        configs = root.findall("Config")
        always = [c for c in configs if c.attrib.get("Display") == "always"]
        advanced = [c for c in configs if c.attrib.get("Display") == "advanced"]
        self.assertEqual(len(always), 4)
        for c in always:
            self.assertEqual(c.attrib.get("Required"), "true", c.attrib.get("Name"))
            self.assertIn("REQUIRED", c.attrib.get("Description", ""))
        self.assertGreaterEqual(len(advanced), 10)
        for c in advanced:
            self.assertEqual(c.attrib.get("Required"), "false", c.attrib.get("Name"))
            self.assertIn("OPTIONAL", c.attrib.get("Description", ""))

    def test_subpath_relative_assets_and_stripprefix_proxy(self):
        import http.client, re, threading, urllib.parse
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        root_dir = Path(__file__).resolve().parent.parent
        static_dir = root_dir / "static"

        # 1. Static assets, manifest, fonts.css, and JS must use relative URLs (no root-anchored paths)
        manifest = json.loads((static_dir / "manifest.json").read_text("utf-8"))
        self.assertEqual(manifest["start_url"], "./")
        self.assertEqual(manifest["icons"][0]["src"], "icon.svg")

        index_html = (static_dir / "index.html").read_text("utf-8")
        self.assertIsNone(re.search(r'(?:href|src)="/', index_html))
        fonts_css = (static_dir / "vendor" / "fonts.css").read_text("utf-8")
        self.assertNotIn("url(/", fonts_css)
        for js_path in sorted(static_dir.glob("*.js")):
            js_txt = js_path.read_text("utf-8")
            self.assertIsNone(
                re.search(r"""(?:fetch|EventSource|api)\([^)]*["'`]/api/""", js_txt),
                msg=f"Root-anchored /api/ call found in {js_path.name}",
            )

        # 2. Works both at / and behind a simulated Traefik StripPrefix('/flights') proxy at /flights/
        backend = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        b_port = backend.server_address[1]
        threading.Thread(target=backend.serve_forever, daemon=True).start()

        class StripPrefixProxy(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass
            def do_GET(self):
                if not self.path.startswith("/flights/"):
                    self.send_response(404); self.end_headers(); return
                stripped = self.path[len("/flights"):]
                c = http.client.HTTPConnection("127.0.0.1", b_port, timeout=5)
                c.request("GET", stripped, headers={"Host": f"127.0.0.1:{b_port}"})
                r = c.getresponse()
                body = r.read()
                ctype = r.getheader("Content-Type", "application/octet-stream")
                c.close()
                self.send_response(r.status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        proxy = ThreadingHTTPServer(("127.0.0.1", 0), StripPrefixProxy)
        p_port = proxy.server_address[1]
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        try:
            for host_port, base_path in ((b_port, "/"), (p_port, "/flights/")):
                c = http.client.HTTPConnection("127.0.0.1", host_port, timeout=5)
                c.request("GET", base_path)
                r = c.getresponse(); html = r.read().decode("utf-8"); c.close()
                self.assertEqual(r.status, 200)
                base_url = f"http://127.0.0.1:{host_port}{base_path}"
                # Check every linked asset + relative API endpoints resolve and return 200
                refs = re.findall(r'(?:href|src)="([^"]+)"', html)
                local_refs = [u for u in refs if not u.startswith(("http://", "https://", "?", "#"))]
                self.assertGreaterEqual(len(local_refs), 10)
                for rel in local_refs + ["api/meta", "api/state"]:
                    resolved = urllib.parse.urlsplit(urllib.parse.urljoin(base_url, rel))
                    self.assertTrue(resolved.path.startswith(base_path), msg=f"{rel} -> {resolved.path}")
                    c = http.client.HTTPConnection("127.0.0.1", host_port, timeout=5)
                    c.request("GET", resolved.path)
                    r = c.getresponse(); r.read(); c.close()
                    self.assertEqual(r.status, 200, msg=f"GET {resolved.path} failed")
        finally:
            proxy.shutdown(); proxy.server_close()
            backend.shutdown(); backend.server_close()

    def test_atomic_writes_unique_temp_cleanup_and_disk_cache_merge(self):
        import concurrent.futures, stat

        with tempfile.TemporaryDirectory(prefix="omh-safe-writes-") as td:
            d = Path(td)

            # 1. Unique temp file per write (includes pid & thread id) + mode 0600 honored
            seen_tmps = []
            real_replace = os.replace

            def spy_replace(src, dst):
                seen_tmps.append(Path(src).name)
                return real_replace(src, dst)

            orig_replace = S.os.replace
            try:
                S.os.replace = spy_replace
                target = d / "drive_config.json"
                S.atomic_write_json(target, {"provider": "none"}, mode=0o600)
                S.atomic_write_json(target, {"provider": "osrm"}, mode=0o600)
            finally:
                S.os.replace = orig_replace

            self.assertEqual(len(seen_tmps), 2)
            self.assertNotEqual(seen_tmps[0], seen_tmps[1])
            self.assertIn(str(os.getpid()), seen_tmps[0])
            self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o600)
            self.assertEqual(json.loads(target.read_text("utf-8")), {"provider": "osrm"})
            self.assertEqual(list(d.glob("*.tmp")), [])

            # 2. Failed replace cleans up temp file instead of leaving orphan .tmp files
            def fail_replace(src, dst):
                raise OSError("simulated disk error")

            try:
                S.os.replace = fail_replace
                with self.assertRaises(OSError):
                    S.atomic_write_json(d / "settings.json", {"rot": 90})
            finally:
                S.os.replace = orig_replace
            self.assertEqual(list(d.glob("*.tmp")), [])

            # 3. Concurrent multi-thread writes never collide or leave .tmp files
            conc_target = d / "watched.json"
            with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
                futs = [ex.submit(S.atomic_write_json, conc_target, [{"n": i}]) for i in range(24)]
                for f in futs:
                    f.result()
            parsed = json.loads(conc_target.read_text("utf-8"))
            self.assertIsInstance(parsed, list)
            self.assertEqual(list(d.glob("*.tmp")), [])

            # 4. Route & owner cache saves re-read and merge disk entries instead of wiping another writer
            orig_rf, orig_of = S.ROUTE_FILE, S.OWNER_FILE
            with S.route_lock:
                orig_rm = dict(S.route_mem)
            with S.owner_lock:
                orig_om = dict(S.owner_mem)
            try:
                now = time.time()
                S.ROUTE_FILE = d / "routes.json"
                S.ROUTE_FILE.write_text(json.dumps({
                    "AAL100": {"t": now - 60, "data": {"short": "JFK→LAX"}},
                    "UAL300": {"t": now - 120, "data": {"short": "OLD→VAL"}},
                    "OLD999": {"t": now - 999999, "data": {"short": "EXP→IRD"}},
                }), "utf-8")
                with S.route_lock:
                    S.route_mem.clear()
                    S.route_mem["DAL200"] = {"t": now - 10, "data": {"short": "ATL→BOS"}}
                    S.route_mem["UAL300"] = {"t": now - 5, "data": {"short": "EWR→SFO"}}
                S.save_route_cache()
                r_disk = json.loads(S.ROUTE_FILE.read_text("utf-8"))
                self.assertIn("AAL100", r_disk)
                self.assertIn("DAL200", r_disk)
                self.assertEqual(r_disk["UAL300"]["data"]["short"], "EWR→SFO")
                self.assertNotIn("OLD999", r_disk)

                S.OWNER_FILE = d / "aircraft_owners.json"
                S.OWNER_FILE.write_text(json.dumps({
                    "A11111": {"t": now - 60, "data": {"name": "Writer A Corp"}},
                    "C33333": {"t": now - 120, "data": {"name": "Old Owner"}},
                    "D44444": {"t": now - 9999999, "data": {"name": "Expired Owner"}},
                }), "utf-8")
                with S.owner_lock:
                    S.owner_mem.clear()
                    S.owner_mem["B22222"] = {"t": now - 10, "data": {"name": "Writer B LLC"}}
                    S.owner_mem["C33333"] = {"t": now - 5, "data": {"name": "New Owner"}}
                S.save_owner_cache()
                o_disk = json.loads(S.OWNER_FILE.read_text("utf-8"))
                self.assertIn("A11111", o_disk)
                self.assertIn("B22222", o_disk)
                self.assertEqual(o_disk["C33333"]["data"]["name"], "New Owner")
                self.assertNotIn("D44444", o_disk)
            finally:
                S.ROUTE_FILE, S.OWNER_FILE = orig_rf, orig_of
                with S.route_lock:
                    S.route_mem.clear(); S.route_mem.update(orig_rm)
                with S.owner_lock:
                    S.owner_mem.clear(); S.owner_mem.update(orig_om)

    def test_docker_secret_file_env_vars_precedence_and_no_leak(self):
        with tempfile.TemporaryDirectory(prefix="omh-secrets-") as td:
            d = Path(td)
            secret_file = d / "adsb_lol_api_key"
            secret_file.write_text("file-secret-value-999\n", "utf-8")
            tt_file = d / "tomtom_key"
            tt_file.write_text("tomtom-from-file-123\r\n", "utf-8")
            ha_file = d / "ha_token"
            ha_file.write_text("ha-token-from-file-456\n", "utf-8")

            # 1. Plain env var works when _FILE is unset
            self.assertEqual(S.read_secret_env("ADSB_LOL_API_KEY", {"ADSB_LOL_API_KEY": "env-only"}), "env-only")

            # 2. _FILE works and strips whitespace/newlines
            self.assertEqual(
                S.read_secret_env("ADSB_LOL_API_KEY", {"ADSB_LOL_API_KEY_FILE": str(secret_file)}),
                "file-secret-value-999",
            )

            # 3. When both NAME and NAME_FILE are set, NAME_FILE wins
            self.assertEqual(
                S.read_secret_env("ADSB_LOL_API_KEY", {
                    "ADSB_LOL_API_KEY": "env-loser",
                    "ADSB_LOL_API_KEY_FILE": str(secret_file),
                }),
                "file-secret-value-999",
            )

            # 4. Unreadable _FILE falls back gracefully to NAME (when set) or "" without leaking any secret value
            logs = []
            orig_log = S.log
            try:
                S.log = logs.append
                val_fb = S.read_secret_env("ADSB_LOL_API_KEY", {
                    "ADSB_LOL_API_KEY": "super-secret-env-do-not-log",
                    "ADSB_LOL_API_KEY_FILE": str(d / "missing_secret"),
                })
                val_empty = S.read_secret_env("ADSB_LOL_API_KEY", {
                    "ADSB_LOL_API_KEY_FILE": str(d / "missing_secret"),
                })
            finally:
                S.log = orig_log
            self.assertEqual(val_fb, "super-secret-env-do-not-log")
            self.assertEqual(val_empty, "")
            self.assertEqual(len(logs), 2)
            self.assertIn("ADSB_LOL_API_KEY_FILE", logs[0])
            self.assertIn("falling back to ADSB_LOL_API_KEY", logs[0])
            self.assertNotIn("super-secret-env-do-not-log", logs[0])
            self.assertIn("secret unset", logs[1])

            # 5. Drive config env helper honors DRIVE_TOMTOM_KEY_FILE and DRIVE_HA_TOKEN_FILE over env vars
            env_keys = ("DRIVE_TOMTOM_KEY", "DRIVE_TOMTOM_KEY_FILE", "DRIVE_HA_TOKEN", "DRIVE_HA_TOKEN_FILE")
            saved = {k: os.environ.get(k) for k in env_keys}
            try:
                os.environ["DRIVE_TOMTOM_KEY"] = "env-tomtom"
                os.environ["DRIVE_TOMTOM_KEY_FILE"] = str(tt_file)
                os.environ["DRIVE_HA_TOKEN"] = "env-ha"
                os.environ["DRIVE_HA_TOKEN_FILE"] = str(ha_file)
                cfg = S._env_drive_config()
                self.assertEqual(cfg["tomtom"]["key"], "tomtom-from-file-123")
                self.assertEqual(cfg["ha"]["token"], "ha-token-from-file-456")
            finally:
                for k, v in saved.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v

    def test_tail_view_enabled_flag_demo_guard_csp_and_vendored_maplibre(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer

        orig_ce, orig_demo = S.TAIL_VIEW_ENABLED, S.DEMO_MODE
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        def get_csp(path):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            c.request("GET", path)
            r = c.getresponse(); r.read()
            hdr = r.getheader("Content-Security-Policy", "")
            c.close()
            return r.status, hdr

        try:
            # 1. Off by default: bare / keeps original strict CSP_BASE (no openfreemap/s3/blob workers)
            S.TAIL_VIEW_ENABLED = False
            S.DEMO_MODE = False
            self.assertFalse(S.tail_view_enabled())
            self.assertFalse(S.build_meta()["tail_view_enabled"])
            st, csp_bare = get_csp("/")
            self.assertEqual(st, 200)
            self.assertEqual(csp_bare, S.CSP_BASE)
            self.assertNotIn("tiles.openfreemap.org", csp_bare)
            self.assertNotIn("s3.amazonaws.com", csp_bare)
            self.assertNotIn("worker-src", csp_bare)

            # 1b. Non-demo ?tail=1 enables scoped tile CSP for that page load
            st, csp_qs = get_csp("/?tail=1")
            self.assertEqual(st, 200)
            self.assertIn("https://tiles.openfreemap.org", csp_qs)
            self.assertIn("https://s3.amazonaws.com/elevation-tiles-prod/", csp_qs)
            self.assertIn("worker-src 'self' blob:", csp_qs)

            # 2. Enabled via env TAIL_VIEW_ENABLED=1 (and DEMO_MODE off)
            S.TAIL_VIEW_ENABLED = True
            S.DEMO_MODE = False
            self.assertTrue(S.tail_view_enabled())
            self.assertTrue(S.build_meta()["tail_view_enabled"])
            st, csp_home = get_csp("/")
            self.assertEqual(st, 200)
            self.assertIn("https://tiles.openfreemap.org", csp_home)
            self.assertIn("https://s3.amazonaws.com/elevation-tiles-prod/", csp_home)
            self.assertIn("worker-src 'self' blob:", csp_home)
            for forbidden in ("mapbox", "cesium", "googleapis.com/v1/3dtiles", "tile.googleapis.com"):
                self.assertNotIn(forbidden, csp_home.lower())

            # 3. Graduated ON in DEMO_MODE=1 when TAIL_VIEW_ENABLED=True (scoped CSP); opt-out TAIL_VIEW_ENABLED=False keeps CSP_BASE
            S.TAIL_VIEW_ENABLED = True
            S.DEMO_MODE = True
            self.assertTrue(S.tail_view_enabled())
            self.assertTrue(S.build_meta()["tail_view_enabled"])
            for p in ("/", "/?tail=1"):
                st, csp_demo = get_csp(p)
                self.assertEqual(st, 200)
                self.assertEqual(csp_demo, S.CSP)
            S.TAIL_VIEW_ENABLED = False
            self.assertFalse(S.tail_view_enabled())
            for p in ("/", "/?tail=1"):
                st, csp_demo_off = get_csp(p)
                self.assertEqual(st, 200)
                self.assertEqual(csp_demo_off, S.CSP_BASE)
        finally:
            S.TAIL_VIEW_ENABLED, S.DEMO_MODE = orig_ce, orig_demo
            srv.shutdown(); srv.server_close()

        # 4. Lazy-loaded: index.html must not eagerly download MapLibre or cockpit.js
        root_dir = Path(__file__).resolve().parent.parent
        index_html = (root_dir / "static" / "index.html").read_text("utf-8")
        self.assertNotIn("maplibre", index_html.lower())
        self.assertNotIn("cockpit.js", index_html.lower())

        # 5. Vendored MapLibre GL JS v5 + BSD-3 license + cockpit.js exist and stay free-only
        vendor_dir = root_dir / "static" / "vendor"
        self.assertTrue((vendor_dir / "maplibre-gl.js").is_file())
        self.assertTrue((vendor_dir / "maplibre-gl.css").is_file())
        lic = (vendor_dir / "MAPLIBRE-LICENSE.txt").read_text("utf-8")
        self.assertIn("MapLibre", lic)
        cockpit_js = (root_dir / "static" / "cockpit.js").read_text("utf-8")
        self.assertIn("https://tiles.openfreemap.org/styles/liberty", cockpit_js)
        self.assertIn("https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", cockpit_js)
        self.assertIn("OpenFreeMap", cockpit_js)
        self.assertIn("OpenStreetMap", cockpit_js)


    def test_tail_query_opt_in_opt_out_and_demo_env_guard(self):
        """?tail=1 opts in to the tile CSP when TAIL_VIEW_ENABLED=0; in DEMO_MODE only the env flag decides."""
        import http.client, threading
        from http.server import ThreadingHTTPServer

        orig_ce, orig_demo = S.TAIL_VIEW_ENABLED, S.DEMO_MODE
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        def get_csp(path):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            c.request("GET", path)
            r = c.getresponse(); r.read()
            hdr = r.getheader("Content-Security-Policy", "")
            c.close()
            return r.status, hdr

        try:
            # 1. Non-demo, flag off: ?tail=1 widens CSP exactly like ?tail=1
            S.TAIL_VIEW_ENABLED = False
            S.DEMO_MODE = False
            st_c, csp_c = get_csp("/?tail=1")
            st_t, csp_t = get_csp("/?tail=1")
            self.assertEqual(st_t, 200)
            self.assertEqual(st_t, st_c)
            self.assertEqual(csp_t, csp_c)
            self.assertNotEqual(csp_t, S.CSP_BASE)
            self.assertIn("https://tiles.openfreemap.org", csp_t)
            self.assertIn("https://s3.amazonaws.com/elevation-tiles-prod/", csp_t)
            self.assertIn("worker-src 'self' blob:", csp_t)

            # 1b. Other values do not turn it on, and ?tail=1 alone does not change the server flag / meta
            for p in ("/?tail=0", "/?tail=", "/?tail=true"):
                st, csp = get_csp(p)
                self.assertEqual(st, 200)
                self.assertEqual(csp, S.CSP_BASE, p)
            self.assertFalse(S.build_meta()["tail_view_enabled"])

            # 2. Flag on via env: ?tail=1 gives the same CSP as the plain home page
            S.TAIL_VIEW_ENABLED = True
            S.DEMO_MODE = False
            self.assertEqual(get_csp("/?tail=1")[1], get_csp("/")[1])

            # 3. In DEMO_MODE, TAIL_VIEW_ENABLED controls availability; query ?tail=1 cannot bypass opt-out
            S.DEMO_MODE = True
            S.TAIL_VIEW_ENABLED = True
            self.assertTrue(S.tail_view_enabled())
            for p in ("/?tail=1", "/?tail=1", "/?tail=0"):
                st, csp_demo = get_csp(p)
                self.assertEqual(st, 200)
                self.assertEqual(csp_demo, S.CSP, p)
            S.TAIL_VIEW_ENABLED = False
            self.assertFalse(S.tail_view_enabled())
            for p in ("/?tail=1", "/?tail=1", "/?tail=0"):
                st, csp_demo = get_csp(p)
                self.assertEqual(st, 200)
                self.assertEqual(csp_demo, S.CSP_BASE, p)
        finally:
            S.TAIL_VIEW_ENABLED, S.DEMO_MODE = orig_ce, orig_demo
            srv.shutdown(); srv.server_close()

        # 4. Client accepts the same alias and keeps its demo-mode guard
        app_js = (Path(__file__).resolve().parent.parent / "static" / "app.js").read_text("utf-8")
        self.assertIn("qs.get('tail') === '1'", app_js)
        self.assertIn("qs.get('tail') === '0'", app_js)


    def test_combined_tail_and_airspace_flags_and_demo_guard(self):
        """Tail View (?tail=1/?tail=1) + Airspace (?airspace=1 / AIRSPACE_ENABLED) work together and stay off in DEMO_MODE."""
        import http.client, threading
        from http.server import ThreadingHTTPServer

        orig_ce, orig_ae, orig_demo = S.TAIL_VIEW_ENABLED, S.AIRSPACE_ENABLED, S.DEMO_MODE
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        def req(method, path):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            c.request(method, path)
            r = c.getresponse()
            body = r.read()
            csp = r.getheader("Content-Security-Policy", "")
            c.close()
            return r.status, body, csp

        try:
            # 1. Both enabled via env flags (non-demo): meta exposes both, CSP widened, /api/airspace active (non-US bbox -> no upstream fetch)
            S.TAIL_VIEW_ENABLED, S.AIRSPACE_ENABLED, S.DEMO_MODE = True, True, False
            st, body, _ = req("GET", "/api/meta")
            self.assertEqual(st, 200)
            meta = json.loads(body)
            self.assertTrue(meta["tail_view_enabled"])
            self.assertTrue(meta["airspace_enabled"])
            self.assertFalse(meta["demo_mode"])

            for path in ("/?tail=1&airspace=1", "/?tail=1&airspace=0"):
                st, _, csp = req("GET", path)
                self.assertEqual(st, 200)
                self.assertIn("https://tiles.openfreemap.org", csp)
                self.assertIn("worker-src 'self' blob:", csp)

            st, body, _ = req("GET", "/api/airspace?bbox=-0.5,51.3,0.3,51.7")
            self.assertEqual(st, 200)
            self.assertEqual(json.loads(body)["coverage"], "none")

            # 2. Query-only tail + env airspace (PR preview configuration)
            S.TAIL_VIEW_ENABLED, S.AIRSPACE_ENABLED, S.DEMO_MODE = False, True, False
            st, _, csp = req("GET", "/?tail=1&airspace=1")
            self.assertEqual(st, 200)
            self.assertIn("https://tiles.openfreemap.org", csp)
            meta = json.loads(req("GET", "/api/meta")[1])
            self.assertFalse(meta["tail_view_enabled"])
            self.assertTrue(meta["airspace_enabled"])

            # 3. In DEMO_MODE, both are graduated ON by default (and opt-out via env flags disables both cleanly)
            S.TAIL_VIEW_ENABLED, S.AIRSPACE_ENABLED, S.DEMO_MODE = True, True, True
            self.assertTrue(S.tail_view_enabled())
            self.assertTrue(S.airspace_enabled())
            meta = json.loads(req("GET", "/api/meta")[1])
            self.assertTrue(meta["tail_view_enabled"])
            self.assertTrue(meta["airspace_enabled"])
            self.assertTrue(meta["demo_mode"])
            for path in ("/?tail=1&airspace=1", "/?tail=1&airspace=0"):
                st, _, csp = req("GET", path)
                self.assertEqual(st, 200)
                self.assertEqual(csp, S.CSP)
            st, body, _ = req("GET", "/api/airspace?bbox=-0.5,51.3,0.3,51.7")
            self.assertEqual(st, 200)
            self.assertEqual(json.loads(body)["coverage"], "none")
            S.TAIL_VIEW_ENABLED, S.AIRSPACE_ENABLED = False, False
            st, _, csp = req("GET", "/?tail=1&airspace=1")
            self.assertEqual(st, 200)
            self.assertEqual(csp, S.CSP_BASE)
            st, _, _ = req("GET", "/api/airspace?bbox=-0.5,51.3,0.3,51.7")
            self.assertEqual(st, 404)
        finally:
            S.TAIL_VIEW_ENABLED, S.AIRSPACE_ENABLED, S.DEMO_MODE = orig_ce, orig_ae, orig_demo
            srv.shutdown(); srv.server_close()

    def test_tail_view_fast_poll_lease(self):
        """Tail View fast-poll lease: 2 s shared polling only while a Tail View session holds a lease."""
        import http.client, threading
        from http.server import ThreadingHTTPServer

        self.assertEqual(S.tail_poll_sec({}), 2.0)
        self.assertEqual(S.tail_poll_sec({"TAIL_POLL_SEC": "0.2"}), 1.0)
        self.assertEqual(S.tail_poll_sec({"TAIL_POLL_SEC": "3"}), 3.0)
        self.assertEqual(S.tail_poll_sec({"TAIL_POLL_SEC": "junk"}), 2.0)
        self.assertEqual(S.tail_poll_sec({"TAIL_POLL_SEC": "nan"}), 2.0)

        saved = (S.POLL_BASE_SEC, S.TAIL_POLL_SEC, S.poll_now, S.ok_streak, S.DEMO_MODE, dict(S.tail_leases),
                 S.fetch_area, S.load_watch, dict(S.cache))
        try:
            S.DEMO_MODE = False
            S.POLL_BASE_SEC = 10.0
            S.TAIL_POLL_SEC = 2.0
            S.poll_now = 10.0
            S.tail_leases.clear()

            # No lease: normal 10 s
            self.assertEqual(S.effective_poll_sec(), 10.0)

            # Acquire wakes the poller on 0 -> 1 only
            S.poll_event.clear()
            ok, n, woke = S.tail_lease_update("client-aaaa")
            self.assertTrue(ok); self.assertEqual(n, 1); self.assertTrue(woke)
            self.assertTrue(S.poll_event.is_set(), "first lease wakes the poller")
            self.assertEqual(S.effective_poll_sec(), 2.0)
            S.poll_event.clear()
            ok, n, woke = S.tail_lease_update("client-aaaa")   # heartbeat
            self.assertEqual(n, 1); self.assertFalse(woke)
            ok, n, woke = S.tail_lease_update("client-bbbb")   # second viewer
            self.assertEqual(n, 2); self.assertFalse(woke)
            self.assertFalse(S.poll_event.is_set(), "later leases do not re-wake")

            # Invalid ids are rejected and never stored
            for bad in (None, 5, "", "short", "bad id!!", "x" * 65, "../../etc/passwd"):
                ok, _, _ = S.tail_lease_update(bad)
                self.assertFalse(ok, repr(bad))
            self.assertEqual(S.tail_lease_count(), 2)

            # Bounded number of leases; existing lease can still refresh when full
            S.tail_leases.clear()
            now = time.time()
            for i in range(S.TAIL_LEASE_MAX):
                S.tail_leases[f"fill-{i:04d}"] = now + 20
            ok, _, _ = S.tail_lease_update("client-cccc")
            self.assertFalse(ok)
            self.assertTrue(S.tail_lease_update("fill-0000")[0])
            self.assertLessEqual(len(S.tail_leases), S.TAIL_LEASE_MAX)
            S.tail_leases.clear()
            S.tail_lease_update("client-aaaa")
            S.tail_lease_update("client-bbbb")

            # Explicit release: one of two keeps fast polling; last one drops back to 10 s
            ok, n, _ = S.tail_lease_update("client-aaaa", release=True)
            self.assertEqual(n, 1); self.assertEqual(S.effective_poll_sec(), 2.0)
            ok, n, _ = S.tail_lease_update("client-bbbb", release=True)
            self.assertEqual(n, 0); self.assertEqual(S.effective_poll_sec(), 10.0)

            # Expiry: a lease lapses TAIL_LEASE_TTL_SEC (20 s) after its last heartbeat
            self.assertEqual(S.TAIL_LEASE_TTL_SEC, 20.0)
            t0 = time.time()
            S.tail_lease_update("client-aaaa", now=t0)
            S.tail_lease_update("client-aaaa", now=t0 + 9)     # heartbeat extends it
            self.assertEqual(S.tail_lease_count(t0 + 28), 1)
            self.assertEqual(S.tail_lease_count(t0 + 29.5), 0, "expires within ~20 s of the last heartbeat")
            self.assertEqual(S.effective_poll_sec(), 10.0)
            # After expiry, the next acquire is a fresh 0 -> 1 transition and wakes the poller
            S.poll_event.clear()
            self.assertTrue(S.tail_lease_update("client-dddd")[2])
            self.assertTrue(S.poll_event.is_set())
            S.tail_leases.clear()

            # 429 / error backoff is never overridden by an active lease, and recovers once healthy
            S.tail_lease_update("client-aaaa")
            self.assertEqual(S.effective_poll_sec(), 2.0)
            S.load_watch = lambda: []
            S.cache["t"] = 0.0

            def boom():
                raise OSError("upstream down")
            S.fetch_area = boom
            S.refresh(force=True)
            self.assertGreater(S.poll_now, S.POLL_BASE_SEC, "errors back off")
            self.assertEqual(S.effective_poll_sec(), S.poll_now, "lease does not pull a backed-off poll down to 2 s")
            backed = S.poll_now
            S.poll_event.clear()
            ok, n, woke = S.tail_lease_update("client-eeee")
            self.assertFalse(woke, "no early wake while backing off")
            self.assertEqual(S.effective_poll_sec(), backed)

            def ok_feed():
                return "test", []
            S.fetch_area = ok_feed
            guard = 0
            while S.poll_now > S.POLL_BASE_SEC and guard < 100:
                S.refresh(force=True)
                self.assertEqual(S.effective_poll_sec(), S.poll_now if S.poll_now > S.POLL_BASE_SEC else 2.0)
                guard += 1
            self.assertEqual(S.poll_now, S.POLL_BASE_SEC)
            self.assertEqual(S.effective_poll_sec(), 2.0, "fast polling resumes once healthy again")

            # 429 path: every feed rate-limited -> the poll fails and backs off
            orig_fetch = S.fetch_area
            def limited():
                S.limited_flag = True
                raise OSError("HTTP Error 429: Too Many Requests")
            S.fetch_area = limited
            S.refresh(force=True)
            S.fetch_area = orig_fetch
            self.assertGreater(S.poll_now, S.POLL_BASE_SEC)
            self.assertEqual(S.effective_poll_sec(), S.poll_now)
            S.poll_now = S.POLL_BASE_SEC
            S.tail_leases.clear()

            # Local receiver already at 2 s: lease never slows or speeds beyond min()
            S.POLL_BASE_SEC = 2.0
            S.poll_now = 2.0
            S.tail_lease_update("client-aaaa")
            self.assertEqual(S.effective_poll_sec(), 2.0)
            S.tail_leases.clear()
            S.POLL_BASE_SEC = 10.0
            S.poll_now = 10.0

            # DEMO_MODE never activates fast polling
            S.DEMO_MODE = True
            ok, n, woke = S.tail_lease_update("client-aaaa")
            self.assertFalse(ok); self.assertFalse(woke)
            self.assertEqual(S.tail_lease_count(), 0)
            self.assertEqual(S.effective_poll_sec(), 10.0)
            S.DEMO_MODE = False

            # HTTP: lease endpoint + live poll_s in /api/state
            orig_ro = S.READ_ONLY
            S.READ_ONLY = False
            srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
            port = srv.server_address[1]
            threading.Thread(target=srv.serve_forever, daemon=True).start()

            def post(body, origin=True, hdr=True):
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                h = {"Content-Type": "application/json"}
                if hdr:
                    h["X-Requested-With"] = "overhead"
                if origin:
                    h["Origin"] = f"http://127.0.0.1:{port}"
                c.request("POST", "/api/tail-lease", body=json.dumps(body), headers=h)
                r = c.getresponse(); data = r.read(); c.close()
                return r.status, json.loads(data or b"{}")

            def state_poll():
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                c.request("GET", "/api/state?compact=1")
                r = c.getresponse(); data = json.loads(r.read()); c.close()
                return data["poll_s"]

            try:
                self.assertEqual(state_poll(), 10.0)
                self.assertEqual(post({"id": "client-http1"}, origin=False)[0], 403)
                self.assertEqual(post({"id": "client-http1"}, hdr=False)[0], 403)
                self.assertEqual(post({"id": "bad!"})[0], 400)
                self.assertEqual(state_poll(), 10.0)
                st, d = post({"id": "client-http1"})
                self.assertEqual(st, 200); self.assertTrue(d["active"])
                self.assertEqual(state_poll(), 2.0)
                st, d = post({"id": "client-http1", "release": True})
                self.assertEqual(st, 200)
                self.assertEqual(state_poll(), 10.0)
                S.DEMO_MODE = True
                st, d = post({"id": "client-http2"})
                self.assertEqual(st, 403); self.assertIn("error", d)
                self.assertEqual(S.tail_lease_count(), 0)
                self.assertEqual(state_poll(), 10.0)
                S.DEMO_MODE = False
            finally:
                srv.shutdown(); srv.server_close()
                S.READ_ONLY = orig_ro
        finally:
            (S.POLL_BASE_SEC, S.TAIL_POLL_SEC, S.poll_now, S.ok_streak, S.DEMO_MODE, leases,
             S.fetch_area, S.load_watch, cache) = saved
            S.tail_leases.clear(); S.tail_leases.update(leases)
            S.cache.clear(); S.cache.update(cache)

    def test_feed_health_flags_in_state(self):
        """/api/state exposes feed_backoff, feed_limited and poll_base_s for the feed health pills."""
        saved = (S.POLL_BASE_SEC, S.poll_now, S.ok_streak, S.feed_rate_limited, S.fetch_area, S.load_watch,
                 dict(S.cache), dict(S.tail_leases))
        try:
            S.POLL_BASE_SEC = 10.0
            S.poll_now = 10.0
            S.ok_streak = 0
            S.feed_rate_limited = False
            S.tail_leases.clear()
            S.load_watch = lambda: []

            def ok_feed():
                return "test", []

            def limited():
                # Successful poll, but pretend a feed flagged 429: must NOT back off any more.
                S.limited_flag = True
                return "test", []

            def limited_fail():
                S.limited_flag = True
                raise OSError("HTTP Error 429: Too Many Requests")

            def boom():
                raise OSError("upstream down")

            def flags():
                st = S.build_state(compact=True)
                return st["feed_backoff"], st["feed_limited"], st["poll_base_s"], st["poll_s"]

            # Normal
            S.fetch_area = ok_feed
            S.refresh(force=True)
            self.assertEqual(flags(), (False, False, 10.0, 10.0))
            full = S.build_state(compact=False)
            for k in ("feed_ok", "feed_error", "poll_s", "feed_backoff", "feed_limited", "poll_base_s"):
                self.assertIn(k, full)

            # A feed answered 429 but a fallback succeeded: no backoff, no rate-limit pill
            S.fetch_area = limited
            S.refresh(force=True)
            self.assertEqual(flags(), (False, False, 10.0, 10.0))

            # Every feed rate-limited: the poll fails -> backoff + rate-limit pill
            S.fetch_area = limited_fail
            S.refresh(force=True)
            b, lim, base, ps = flags()
            self.assertTrue(b); self.assertTrue(lim); self.assertEqual(base, 10.0); self.assertGreater(ps, 10.0)

            # Recovery is gradual: limited stays while still backed off, clears once back at POLL_BASE_SEC
            S.fetch_area = ok_feed
            guard = 0
            while S.poll_now > S.POLL_BASE_SEC and guard < 200:
                S.refresh(force=True)
                if S.poll_now > S.POLL_BASE_SEC:
                    self.assertTrue(flags()[0])
                guard += 1
            self.assertEqual(flags(), (False, False, 10.0, 10.0))

            # All feeds fail with a 429 -> limited + unavailable
            S.fetch_area = limited_fail
            S.refresh(force=True)
            st = S.build_state(compact=True)
            self.assertFalse(st["feed_ok"]); self.assertTrue(st["feed_backoff"]); self.assertTrue(st["feed_limited"])
            S.poll_now = 10.0; S.feed_rate_limited = False

            # Non-429 error backoff -> backoff but not limited
            S.fetch_area = boom
            S.refresh(force=True)
            b, lim, _, ps = flags()
            self.assertTrue(b); self.assertFalse(lim); self.assertGreater(ps, 10.0)

            # Recovery after errors
            S.fetch_area = ok_feed
            guard = 0
            while S.poll_now > S.POLL_BASE_SEC and guard < 200:
                S.refresh(force=True)
                guard += 1
            self.assertEqual(flags(), (False, False, 10.0, 10.0))
            self.assertTrue(S.build_state(compact=True)["feed_ok"])
        finally:
            (S.POLL_BASE_SEC, S.poll_now, S.ok_streak, S.feed_rate_limited, S.fetch_area, S.load_watch,
             cache, leases) = saved
            S.cache.clear(); S.cache.update(cache)
            S.tail_leases.clear(); S.tail_leases.update(leases)

    def test_tail_view_refresh_interval_picker(self):
        """Tail View refresh picker: per-client interval clamped to 2..10 s, fastest active lease wins,
        429/error backoff always wins, idle 2D map stays at 10 s, DEMO_MODE stays a no-op."""
        import http.client, threading
        from http.server import ThreadingHTTPServer

        saved = (S.POLL_BASE_SEC, S.TAIL_POLL_SEC, S.poll_now, S.ok_streak, S.DEMO_MODE, dict(S.tail_leases),
                 S.fetch_area, S.load_watch, dict(S.cache), S.READ_ONLY)
        try:
            S.DEMO_MODE = False
            S.POLL_BASE_SEC = 10.0
            S.TAIL_POLL_SEC = 2.0
            S.poll_now = 10.0
            S.tail_leases.clear()

            # Clamping
            for v, want in ((1, 2.0), (0, 2.0), (-5, 2.0), (1.9, 2.0), (2, 2.0), (4, 4.0), ("4", 4.0),
                            (10, 10.0), (11, 10.0), (60, 10.0), (None, 2.0), ("junk", 2.0), ("", 2.0),
                            (True, 2.0), (False, 2.0), ([4], 2.0), ({"a": 4}, 2.0),
                            (float("nan"), 2.0), (float("inf"), 2.0), ("nan", 2.0)):
                self.assertEqual(S.clamp_tail_interval(v), want, repr(v))

            # Idle 2D map: no lease -> 10 s
            self.assertIsNone(S.tail_active_interval())
            self.assertEqual(S.effective_poll_sec(), 10.0)

            # Single client picks
            S.tail_lease_update("client-aaaa", interval_s=4)
            self.assertEqual(S.effective_poll_sec(), 4.0)
            S.tail_lease_update("client-aaaa", interval_s=10)   # heartbeat with a new choice
            self.assertEqual(S.effective_poll_sec(), 10.0)
            S.tail_lease_update("client-aaaa", interval_s=1)    # too fast -> clamped to 2
            self.assertEqual(S.effective_poll_sec(), 2.0)
            S.tail_lease_update("client-aaaa", interval_s=99)   # too slow -> clamped to 10
            self.assertEqual(S.effective_poll_sec(), 10.0)
            S.tail_lease_update("client-aaaa")                  # missing -> default 2 (old callers)
            self.assertEqual(S.effective_poll_sec(), 2.0)
            S.tail_lease_update("client-aaaa", interval_s="bogus")
            self.assertEqual(S.effective_poll_sec(), 2.0)
            S.tail_leases.clear()

            # Multi-client: fastest wins
            S.tail_lease_update("client-aaaa", interval_s=10)
            S.tail_lease_update("client-bbbb", interval_s=4)
            self.assertEqual(S.effective_poll_sec(), 4.0)
            S.tail_lease_update("client-cccc", interval_s=2)
            self.assertEqual(S.effective_poll_sec(), 2.0)
            # Release of the fastest falls back to the next fastest
            S.tail_lease_update("client-cccc", release=True)
            self.assertEqual(S.effective_poll_sec(), 4.0)
            S.tail_lease_update("client-bbbb", release=True)
            self.assertEqual(S.effective_poll_sec(), 10.0)
            S.tail_lease_update("client-aaaa", release=True)
            self.assertEqual(S.tail_lease_count(), 0)
            self.assertEqual(S.effective_poll_sec(), 10.0, "idle 2D map returns to 10 s")

            # Expiry of the fastest falls back to the slower client, then idle
            t0 = time.time()
            S.tail_lease_update("client-slow", interval_s=10, now=t0)
            S.tail_lease_update("client-fast", interval_s=2, now=t0)
            S.tail_lease_update("client-slow", interval_s=10, now=t0 + 15)  # slow client keeps heartbeating
            self.assertEqual(S.tail_active_interval(t0 + 21), 10.0)
            self.assertEqual(S.tail_lease_count(t0 + 36), 0)
            self.assertIsNone(S.tail_active_interval())
            self.assertEqual(S.effective_poll_sec(), 10.0)

            # Changing to a faster rate wakes the poller; slower does not
            S.tail_lease_update("client-aaaa", interval_s=10)
            S.poll_event.clear()
            S.tail_lease_update("client-aaaa", interval_s=4)
            self.assertTrue(S.poll_event.is_set(), "faster choice wakes the poller")
            S.poll_event.clear()
            S.tail_lease_update("client-aaaa", interval_s=10)
            self.assertFalse(S.poll_event.is_set())
            S.tail_leases.clear()

            # Bounded stored clients
            now = time.time()
            for i in range(S.TAIL_LEASE_MAX):
                S.tail_leases[f"fill-{i:04d}"] = (now + 20, 4.0)
            self.assertFalse(S.tail_lease_update("client-new1", interval_s=2)[0])
            self.assertLessEqual(len(S.tail_leases), S.TAIL_LEASE_MAX)
            S.tail_leases.clear()

            # 429 backoff always wins over a 2 s lease
            S.load_watch = lambda: []
            S.cache["t"] = 0.0
            S.tail_lease_update("client-aaaa", interval_s=2)
            self.assertEqual(S.effective_poll_sec(), 2.0)

            def limited():
                S.limited_flag = True
                raise OSError("HTTP Error 429: Too Many Requests")
            S.fetch_area = limited
            S.refresh(force=True)
            self.assertGreater(S.poll_now, S.POLL_BASE_SEC)
            self.assertEqual(S.effective_poll_sec(), S.poll_now, "429 backoff beats 2 s lease")
            backed = S.poll_now
            S.poll_event.clear()
            ok, _, woke = S.tail_lease_update("client-bbbb", interval_s=2)
            self.assertFalse(woke, "no early wake while backing off")
            self.assertEqual(S.effective_poll_sec(), backed)
            S.tail_lease_update("client-bbbb", release=True)
            S.poll_now = S.POLL_BASE_SEC
            S.limited_flag = False
            S.tail_leases.clear()

            # Error backoff also wins over a 4 s lease
            S.tail_lease_update("client-aaaa", interval_s=4)

            def boom():
                raise OSError("upstream down")
            S.fetch_area = boom
            S.refresh(force=True)
            self.assertGreater(S.poll_now, S.POLL_BASE_SEC)
            self.assertEqual(S.effective_poll_sec(), S.poll_now)
            S.poll_now = S.POLL_BASE_SEC
            S.tail_leases.clear()

            # Local receiver already at 2 s: a 10 s lease never slows below the base
            S.POLL_BASE_SEC = 2.0
            S.poll_now = 2.0
            self.assertEqual(S.clamp_tail_interval(10), 2.0)
            S.tail_lease_update("client-aaaa", interval_s=10)
            self.assertEqual(S.effective_poll_sec(), 2.0)
            S.tail_leases.clear()
            S.POLL_BASE_SEC = 10.0
            S.poll_now = 10.0

            # DEMO_MODE no-op
            S.DEMO_MODE = True
            self.assertFalse(S.tail_lease_update("client-aaaa", interval_s=2)[0])
            self.assertEqual(len(S.tail_leases), 0)
            self.assertEqual(S.effective_poll_sec(), 10.0)
            S.DEMO_MODE = False

            # HTTP
            S.READ_ONLY = False
            srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
            port = srv.server_address[1]
            threading.Thread(target=srv.serve_forever, daemon=True).start()

            def post(body):
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                h = {"Content-Type": "application/json", "X-Requested-With": "overhead",
                     "Origin": f"http://127.0.0.1:{port}"}
                raw = body if isinstance(body, (bytes, type(None))) else json.dumps(body)
                c.request("POST", "/api/tail-lease", body=raw, headers=h)
                r = c.getresponse(); data = r.read(); c.close()
                return r.status, json.loads(data or b"{}")

            def state():
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                c.request("GET", "/api/state?compact=1")
                r = c.getresponse(); data = json.loads(r.read()); c.close()
                return data

            try:
                self.assertEqual(state()["poll_s"], 10.0)
                # Old caller: id only, no interval -> 2 s
                st, d = post({"id": "client-http1"})
                self.assertEqual(st, 200); self.assertEqual(d["interval_s"], 2.0); self.assertEqual(state()["poll_s"], 2.0)
                # client_id alias + interval
                st, d = post({"client_id": "client-http1", "interval_s": 4})
                self.assertEqual(st, 200); self.assertEqual(d["interval_s"], 4.0); self.assertEqual(d["active_interval_s"], 4.0)
                self.assertEqual(state()["poll_s"], 4.0)
                self.assertEqual(state()["poll_base_s"], 10.0)
                st, d = post({"id": "client-http2", "interval_s": 10})
                self.assertEqual(d["interval_s"], 10.0); self.assertEqual(state()["poll_s"], 4.0, "fastest active lease wins")
                st, d = post({"id": "client-http1", "interval_s": 0.5})
                self.assertEqual(d["interval_s"], 2.0); self.assertEqual(state()["poll_s"], 2.0)
                st, d = post({"id": "client-http1", "interval_s": 500})
                self.assertEqual(d["interval_s"], 10.0); self.assertEqual(state()["poll_s"], 10.0)
                st, d = post({"id": "client-http1", "interval_s": "nope"})
                self.assertEqual(d["interval_s"], 2.0)
                # Empty body: no id -> 400 (interval default only applies with a valid id)
                self.assertEqual(post(b"")[0], 400)
                st, d = post({"id": "client-http1", "release": True})
                self.assertEqual(state()["poll_s"], 10.0)
                self.assertEqual(d["active_interval_s"], 10.0)
                st, d = post({"client_id": "client-http2", "release": True})
                self.assertEqual(state()["poll_s"], 10.0, "idle 2D map back to 10 s")
                # 429 precedence over HTTP lease
                post({"id": "client-http3", "interval_s": 2})
                S.poll_now = 15.0
                self.assertEqual(state()["poll_s"], 15.0)
                st, d = post({"id": "client-http3", "interval_s": 2})
                self.assertEqual(d["poll_s"], 15.0)
                S.poll_now = 10.0
                post({"id": "client-http3", "release": True})
                self.assertEqual(state()["poll_s"], 10.0)
                S.DEMO_MODE = True
                st, d = post({"id": "client-http4", "interval_s": 2})
                self.assertEqual(st, 403); self.assertIn("error", d)
                self.assertEqual(len(S.tail_leases), 0)
                self.assertEqual(state()["poll_s"], 10.0)
                S.DEMO_MODE = False
            finally:
                srv.shutdown(); srv.server_close()
        finally:
            (S.POLL_BASE_SEC, S.TAIL_POLL_SEC, S.poll_now, S.ok_streak, S.DEMO_MODE, leases,
             S.fetch_area, S.load_watch, cache, S.READ_ONLY) = saved
            S.tail_leases.clear(); S.tail_leases.update(leases)
            S.cache.clear(); S.cache.update(cache)


class SecurityAndAdversarialTests(unittest.TestCase):
    """Adversarial & regression tests sealing DEMO_MODE, tail-lease, airspace DoS, body limits, and traversal."""

    def test_default_on_env_flag_parser(self):
        orig = os.environ.get("TAIL_VIEW_ENABLED")
        try:
            os.environ.pop("TAIL_VIEW_ENABLED", None)
            self.assertTrue(S._env_flag_default_on("TAIL_VIEW_ENABLED"))
            for v in ("", "1", "true", "yes", "on"):
                os.environ["TAIL_VIEW_ENABLED"] = v
                self.assertTrue(S._env_flag_default_on("TAIL_VIEW_ENABLED"), v)
            for v in ("0", "false", "no", "off", "FALSE", " 0 "):
                os.environ["TAIL_VIEW_ENABLED"] = v
                self.assertFalse(S._env_flag_default_on("TAIL_VIEW_ENABLED"), v)
        finally:
            if orig is None:
                os.environ.pop("TAIL_VIEW_ENABLED", None)
            else:
                os.environ["TAIL_VIEW_ENABLED"] = orig

    def test_demo_mode_blocks_every_tail_lease_bypass_and_mutation(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer

        saved = (S.DEMO_MODE, S.READ_ONLY, S.POLL_BASE_SEC, S.poll_now, dict(S.tail_leases))
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        def raw_req(method, path, body=b"", headers=None):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            hdrs = {"Origin": f"http://127.0.0.1:{port}", "X-Requested-With": "overhead",
                    "Content-Type": "application/json"}
            if headers:
                hdrs.update(headers)
            c.request(method, path, body=body, headers=hdrs)
            r = c.getresponse()
            data = r.read()
            c.close()
            return r.status, data

        try:
            S.POLL_BASE_SEC = 10.0
            S.poll_now = 10.0
            S.tail_leases.clear()

            # Test both READ_ONLY=True and READ_ONLY=False (DEMO_MODE must fail-closed on its own)
            for ro in (True, False):
                S.DEMO_MODE = True
                S.READ_ONLY = ro

                # Exhaustive /api/tail-lease bypass payloads (POST & DELETE)
                payloads = [
                    json.dumps({"id": "attacker01", "interval_s": 2}).encode(),
                    json.dumps({"id": "attacker02", "interval_s": 4}).encode(),
                    json.dumps({"id": "attacker03", "interval_s": 10}).encode(),
                    json.dumps({"id": "attacker04", "interval_s": 0}).encode(),
                    json.dumps({"id": "attacker05", "interval_s": -1}).encode(),
                    json.dumps({"id": "attacker06", "interval_s": "2"}).encode(),
                    json.dumps({"id": "attacker07", "interval_s": 99999}).encode(),
                    b"",
                    b"{malformed json",
                    b'{"id":"attacker08","pad":"' + (b"x" * 16384) + b'"}',
                ]
                for body in payloads:
                    st, _ = raw_req("POST", "/api/tail-lease", body)
                    self.assertEqual(st, 403, (ro, body[:40]))
                    st, _ = raw_req("DELETE", "/api/tail-lease", body)
                    self.assertEqual(st, 403, (ro, body[:40]))

                # Query-param attempt does not create a lease or shorten cadence
                st, _ = raw_req("GET", "/?tail=1&refresh=2")
                self.assertEqual(st, 200)
                self.assertEqual(S.tail_lease_count(), 0)
                self.assertEqual(S.effective_poll_sec(), 10.0)

                # Every other write/mutation endpoint is also hard-blocked (403)
                for method, path, body in (
                    ("POST", "/api/watch", b'{"query":"DAL402"}'),
                    ("DELETE", "/api/watch/12345678", b""),
                    ("POST", "/api/settings", b'{"rot":90}'),
                    ("POST", "/api/drive-config", b'{"source":"none"}'),
                ):
                    st, _ = raw_req(method, path, body)
                    self.assertEqual(st, 403, (ro, method, path))

                # Meta & state always advertise read_only=True in DEMO_MODE
                self.assertTrue(S.build_meta()["read_only"])
                self.assertTrue(S.build_state()["read_only"])
        finally:
            srv.shutdown(); srv.server_close()
            S.DEMO_MODE, S.READ_ONLY, S.POLL_BASE_SEC, S.poll_now, leases = saved
            S.tail_leases.clear(); S.tail_leases.update(leases)

    def test_airspace_demo_mode_prevents_cache_busting_and_non_us_and_faa_errors(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer
        import airspace as A

        saved = (S.DEMO_MODE, S.AIRSPACE_ENABLED, S.HOME_LAT, S.HOME_LON, A._default)
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        def get_json(path):
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            c.request("GET", path)
            r = c.getresponse()
            body = json.loads(r.read())
            c.close()
            return r.status, body

        try:
            S.HOME_LAT, S.HOME_LON = 40.7128, -74.0060  # NYC
            S.DEMO_MODE = True
            S.AIRSPACE_ENABLED = True

            with tempfile.TemporaryDirectory() as td:
                calls = []
                def stub_fetch(url):
                    calls.append(url)
                    return {"features": []}
                A._default = A.AirspaceCache(td, fetch=stub_fetch)

                # 1. Distant US bboxes in DEMO_MODE (SF, Chicago, Miami) MUST NOT hit upstream FAA
                for label, bbox in (
                    ("SF", "-122.6,37.6,-122.2,37.9"),
                    ("Chicago", "-87.9,41.7,-87.5,42.0"),
                    ("Miami", "-80.4,25.6,-80.0,25.9"),
                ):
                    st, d = get_json(f"/api/airspace?bbox={bbox}")
                    self.assertEqual(st, 200, label)
                    self.assertEqual(d["coverage"], "none", label)
                    self.assertEqual(d["features"], [], label)
                self.assertEqual(len(calls), 0, "Distant US bboxes in DEMO_MODE must trigger 0 FAA fetches")

                # 2. Non-US coords (London, Mumbai, Tokyo) degrade cleanly (0 FAA fetches, 0 500s)
                S.DEMO_MODE = False
                for label, bbox in (
                    ("London", "-0.4,51.3,0.1,51.7"),
                    ("Mumbai", "72.7,18.9,73.1,19.3"),
                    ("Tokyo", "139.5,35.5,139.9,35.8"),
                ):
                    st, d = get_json(f"/api/airspace?bbox={bbox}")
                    self.assertEqual(st, 200, label)
                    self.assertEqual(d["coverage"], "none", label)
                    self.assertIn("US", d.get("message", ""))
                self.assertEqual(len(calls), 0, "Non-US coords must trigger 0 FAA fetches")

                # 3. FAA 500 / timeout / malformed JSON returns 200 unavailable, never 500
                def failing_fetch(url):
                    raise RuntimeError("HTTP 500 upstream failure")
                A._default = A.AirspaceCache(td, fetch=failing_fetch)
                st, d = get_json("/api/airspace?bbox=-74.3,40.5,-73.7,40.9")
                self.assertEqual(st, 200)
                self.assertEqual(d["status"], "unavailable")
                self.assertEqual(d["features"], [])
        finally:
            srv.shutdown(); srv.server_close()
            S.DEMO_MODE, S.AIRSPACE_ENABLED, S.HOME_LAT, S.HOME_LON, A._default = saved

    def test_body_size_limit_and_path_traversal_blocked(self):
        import http.client, threading
        from http.server import ThreadingHTTPServer

        saved = (S.DEMO_MODE, S.READ_ONLY)
        srv = ThreadingHTTPServer(("127.0.0.1", 0), S.H)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            S.DEMO_MODE = False
            S.READ_ONLY = False

            # Oversized body (> 4096 bytes) rejected with 413
            c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            big = b'{"rot":' + (b"0" * 5000) + b"}"
            c.request("POST", "/api/settings", body=big, headers={
                "X-Requested-With": "overhead", "Content-Type": "application/json",
            })
            r = c.getresponse(); r.read(); c.close()
            self.assertEqual(r.status, 413)

            # Path traversal attempts return 404
            for bad in ("/../server.py", "/%2e%2e/server.py", "/static/../server.py", "/..\\server.py"):
                c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                c.request("GET", bad)
                r = c.getresponse(); r.read(); c.close()
                self.assertEqual(r.status, 404, bad)

            # Exact CSP policy verification: no wildcard, no unsafe-eval
            self.assertNotIn("*", S.CSP)
            self.assertNotIn("unsafe-eval", S.CSP)
            self.assertNotIn("*", S.CSP_BASE)
            self.assertNotIn("unsafe-eval", S.CSP_BASE)
        finally:
            srv.shutdown(); srv.server_close()
            S.DEMO_MODE, S.READ_ONLY = saved


class DestinationCoordsTests(unittest.TestCase):
    """Route payloads expose destination coordinates for the flight detail "To <DEST>" row."""

    def test_destination_coords_from_route_airports(self):
        rt = S._strip_route({"to": "LAX", "short": "ORD-LAX", "uncertain": False,
                             "airports": [{"code": "ORD", "lat": 41.98, "lon": -87.9},
                                          {"code": "LAX", "lat": 33.9425, "lon": -118.4081}]})
        self.assertEqual((rt["to_lat"], rt["to_lon"]), (33.9425, -118.4081))
        self.assertNotIn("airports", rt)

    def test_destination_coords_fall_back_to_bundled_catalog(self):
        for code in ("LHR", "EGLL"):
            rt = S._strip_route({"to": code, "airports": []})
            self.assertAlmostEqual(rt["to_lat"], 51.4707, places=3, msg=code)
            self.assertAlmostEqual(rt["to_lon"], -0.4599, places=3, msg=code)

    def test_unknown_or_invalid_destination_has_no_coords(self):
        rt = S._strip_route({"to": "ZZZZ", "airports": [{"code": "ZZZZ", "lat": float("nan"), "lon": 1}]})
        self.assertNotIn("to_lat", rt)
        rt = S._strip_route({"to": "ZZZZ", "airports": [{"code": "ZZZZ", "lat": 123.0, "lon": 1}]})
        self.assertNotIn("to_lat", rt)
        self.assertIsNone(S._strip_route(None))


    def test_off_corridor_uncertain_route_hides_city_pair(self):
        rt = S._strip_route({"from": "PHL", "to": "MCO", "short": "PHL-MCO", "long": "Philadelphia (PHL) to Orlando (MCO)",
                             "from_city": "Philadelphia", "to_city": "Orlando", "uncertain": True, "source": "adsbdb",
                             "airports": [{"code": "PHL", "lat": 39.87, "lon": -75.24},
                                          {"code": "MCO", "lat": 28.43, "lon": -81.31}]})
        self.assertEqual(rt, {"uncertain": True, "source": "adsbdb"})
        for k in ("from", "to", "short", "long", "from_city", "to_city", "to_lat", "to_lon"):
            self.assertNotIn(k, rt)

    def test_track_omits_route_points_for_uncertain_route(self):
        saved = S.resolve_route_full
        try:
            S.resolve_route_full = lambda *a, **k: {"from": "PHL", "to": "MCO", "uncertain": True, "source": "adsbdb",
                                                    "airports": [{"code": "PHL", "lat": 39.87, "lon": -75.24},
                                                                 {"code": "MCO", "lat": 28.43, "lon": -81.31}]}
            with S.lock:
                S.cache["aircraft"]["ABC123"] = {"hex": "ABC123", "lat": 33.15, "lon": -96.82, "alt": 5825,
                                                 "callsign": "AAL2295", "reg": ""}
            tr = S.build_track("ABC123")
            self.assertEqual(tr["route_pts"], [])
            self.assertEqual(tr["route"], {"uncertain": True, "source": "adsbdb"})
        finally:
            S.resolve_route_full = saved
            with S.lock:
                S.cache["aircraft"].pop("ABC123", None)



class MultiLegStopsTests(unittest.TestCase):
    """Route payloads expose ordered stops for multi-leg / round-trip routes only."""

    APTS = [
        {"code": "DFW", "lat": 32.8968, "lon": -97.038, "city": "Dallas-Fort Worth", "name": "DFW"},
        {"code": "BMI", "lat": 40.4771, "lon": -88.9159, "city": "Bloomington", "name": "Central Illinois"},
        {"code": "DFW", "lat": 32.8968, "lon": -97.038, "city": "Dallas-Fort Worth", "name": "DFW"},
    ]

    def test_round_trip_route_includes_stops(self):
        rt = S._strip_route({"from": "DFW", "to": "DFW", "short": "DFW→BMI→DFW", "uncertain": False, "airports": self.APTS})
        self.assertEqual([s["code"] for s in rt["stops"]], ["DFW", "BMI", "DFW"])
        self.assertAlmostEqual(rt["stops"][1]["lat"], 40.4771, places=3)

    def test_two_stop_route_has_no_stops(self):
        rt = S._strip_route({"from": "DFW", "to": "BMI", "airports": self.APTS[:2]})
        self.assertNotIn("stops", rt)

    def test_uncertain_multileg_route_exposes_nothing(self):
        rt = S._strip_route({"from": "DFW", "to": "DFW", "uncertain": True, "source": "vrs", "airports": self.APTS})
        self.assertEqual(rt, {"uncertain": True, "source": "vrs"})

    def test_missing_stop_coords_fall_back_or_omit_stops(self):
        apts = [dict(self.APTS[0]), {"code": "ZZZZ", "lat": None, "lon": None}, dict(self.APTS[2])]
        rt = S._strip_route({"from": "DFW", "to": "DFW", "airports": apts})
        self.assertNotIn("stops", rt, "a stop without usable coordinates disables stops")

class FeedFallbackBackoffTests(unittest.TestCase):
    """A 429 on one ADS-B feed that a fallback covers must not raise the rate-limit backoff pill;
    only a poll where no feed delivers data because of 429 backs off. Feed order depends on the key."""

    def setUp(self):
        import urllib.error
        self.urllib_error = urllib.error
        self.saved = (S.LOCAL_ADSB_URL, S.http_json, S.sticky, S.POLL_BASE_SEC, S.poll_now, S.ok_streak,
                      S.feed_rate_limited, S.limited_flag, S.load_watch, dict(S.cache),
                      dict(S.feed_cooldown_until), dict(S.tail_leases))
        S.LOCAL_ADSB_URL = ""
        S.sticky = 0
        S.POLL_BASE_SEC = 10.0
        S.poll_now = 10.0
        S.ok_streak = 0
        S.feed_rate_limited = False
        S.limited_flag = False
        S.load_watch = lambda: []
        S.feed_cooldown_until.clear()
        S.tail_leases.clear()
        S.cache.update(t=0.0, ok=False, source=None, aircraft={}, error=None)

    def tearDown(self):
        (S.LOCAL_ADSB_URL, S.http_json, S.sticky, S.POLL_BASE_SEC, S.poll_now, S.ok_streak,
         S.feed_rate_limited, S.limited_flag, S.load_watch, cache, cd, leases) = self.saved
        S.cache.clear(); S.cache.update(cache)
        S.feed_cooldown_until.clear(); S.feed_cooldown_until.update(cd)
        S.tail_leases.clear(); S.tail_leases.update(leases)

    def fake(self, limited=(), failing=(), calls=None):
        err = self.urllib_error

        def host_of(url):
            for name, base, *_ in S.SOURCES:
                if url.startswith(base):
                    return name
            return url

        def http(url, timeout=8):
            name = host_of(url)
            if calls is not None:
                calls.append(name)
            if name in limited:
                raise err.HTTPError(url, 429, "Too Many Requests", {}, None)
            if name in failing:
                raise OSError("upstream down")
            return {"ac": [], "aircraft": []}
        return http

    def flags(self):
        st = S.build_state(compact=True)
        return st["feed_backoff"], st["feed_limited"], st["poll_s"]

    def test_primary_429_fallback_200_keeps_normal_poll(self):
        first, second = S.SOURCES[0][0], S.SOURCES[1][0]
        calls = []
        S.http_json = self.fake(limited={first}, calls=calls)
        S.refresh(force=True)
        self.assertEqual(calls, [first, second])
        self.assertEqual(S.cache["source"], second)
        self.assertTrue(S.cache["ok"])
        self.assertFalse(S.feed_rate_limited)
        self.assertEqual(S.poll_now, 10.0)
        self.assertEqual(self.flags(), (False, False, 10.0))
        self.assertGreater(S.feed_cooldown_until.get(first, 0.0), time.time(), "429'd feed put on cooldown")

        # Next poll skips the cooling feed instead of hitting its 429 again
        calls.clear()
        S.refresh(force=True)
        self.assertNotIn(first, calls)
        self.assertEqual(S.cache["source"], second)
        self.assertEqual(self.flags(), (False, False, 10.0))

        # After the cooldown expires the feed is tried again (sticky keeps the healthy fallback first)
        S.feed_cooldown_until[first] = time.time() - 1
        S.http_json = self.fake(failing={s[0] for s in S.SOURCES} - {first}, calls=calls)
        calls.clear()
        S.refresh(force=True)
        self.assertIn(first, calls, "cooled feed retried once its cooldown expired")
        self.assertEqual(S.cache["source"], first)
        self.assertNotIn(first, S.feed_cooldown_until)
        self.assertEqual(self.flags(), (False, False, 10.0))

    def test_all_feeds_429_backs_off_and_flags_limited(self):
        names = {s[0] for s in S.SOURCES}
        S.http_json = self.fake(limited=names)
        S.refresh(force=True)
        self.assertFalse(S.cache["ok"])
        self.assertTrue(S.feed_rate_limited)
        self.assertGreater(S.poll_now, 10.0)
        b, lim, ps = self.flags()
        self.assertTrue(b); self.assertTrue(lim); self.assertGreater(ps, 10.0)
        for n in names:
            self.assertGreater(S.feed_cooldown_until.get(n, 0.0), time.time())

        # Still failing while every feed is on cooldown: stays rate-limited
        before = S.poll_now
        S.refresh(force=True)
        self.assertTrue(S.feed_rate_limited)
        self.assertGreaterEqual(S.poll_now, before)

    def test_all_feeds_down_without_429_is_not_limited(self):
        S.http_json = self.fake(failing={s[0] for s in S.SOURCES})
        S.refresh(force=True)
        b, lim, ps = self.flags()
        self.assertTrue(b); self.assertFalse(lim); self.assertGreater(ps, 10.0)

    def test_feed_order_depends_on_adsb_lol_api_key(self):
        base = [
            ("adsb.lol", "https://api.adsb.lol/v2", "ac", None, {}),
            ("adsb.fi", "https://opendata.adsb.fi/api/v2", "aircraft", None, {}),
            ("airplanes.live", "https://api.airplanes.live/v2", "ac", None, {}),
        ]
        self.assertEqual([s[0] for s in S.order_sources(base, "")], ["adsb.fi", "adsb.lol", "airplanes.live"])
        self.assertEqual([s[0] for s in S.order_sources(base, None)], ["adsb.fi", "adsb.lol", "airplanes.live"])
        self.assertEqual([s[0] for s in S.order_sources(base, "some-key")], ["adsb.lol", "adsb.fi", "airplanes.live"])
        live = [s[0] for s in S.SOURCES]
        if S.ADSB_LOL_API_KEY:
            self.assertEqual(live[0], "adsb.lol")
        else:
            self.assertEqual(live, ["adsb.fi", "adsb.lol", "airplanes.live"])

    def test_without_key_adsb_lol_still_fallback_when_adsb_fi_fails(self):
        if S.ADSB_LOL_API_KEY:
            self.skipTest("ordering with key keeps adsb.lol first")
        calls = []
        S.http_json = self.fake(failing={"adsb.fi"}, calls=calls)
        S.refresh(force=True)
        self.assertEqual(calls, ["adsb.fi", "adsb.lol"])
        self.assertEqual(S.cache["source"], "adsb.lol")
        self.assertEqual(self.flags(), (False, False, 10.0))


class FrameAncestorsCSPTests(unittest.TestCase):
    """FRAME_ANCESTORS env var: strict origin validation, DEMO_MODE lock, and CSP_BASE/CSP application."""

    def setUp(self):
        self._saved_demo = S.DEMO_MODE
        self._saved_tail = S.TAIL_VIEW_ENABLED
        self._saved_env = os.environ.get("FRAME_ANCESTORS")
        self._saved_cache = S._frame_ancestors_cache
        S.DEMO_MODE = False
        os.environ.pop("FRAME_ANCESTORS", None)
        S._frame_ancestors_cache = ("", "'self'")

    def tearDown(self):
        S.DEMO_MODE = self._saved_demo
        S.TAIL_VIEW_ENABLED = self._saved_tail
        if self._saved_env is None:
            os.environ.pop("FRAME_ANCESTORS", None)
        else:
            os.environ["FRAME_ANCESTORS"] = self._saved_env
        S._frame_ancestors_cache = self._saved_cache

    def test_default_unset_and_blank_keep_self_on_both_csps(self):
        for raw in ("", "   ", "\t, ,"):
            self.assertEqual(S.parse_frame_ancestors(raw), "'self'")
        S.TAIL_VIEW_ENABLED = False
        self.assertEqual(S.active_csp(), S.CSP_BASE)
        self.assertTrue(S.active_csp().endswith("frame-ancestors 'self'"))
        S.TAIL_VIEW_ENABLED = True
        self.assertEqual(S.active_csp(), S.CSP)
        self.assertTrue(S.active_csp().endswith("frame-ancestors 'self'"))

    def test_single_and_multiple_valid_origins_space_and_comma(self):
        self.assertEqual(
            S.parse_frame_ancestors("http://10.0.0.50:8123"),
            "'self' http://10.0.0.50:8123",
        )
        self.assertEqual(
            S.parse_frame_ancestors("http://10.0.0.50:8123, https://homeassistant.local:8123 https://DASHBOARD.example.com"),
            "'self' http://10.0.0.50:8123 https://homeassistant.local:8123 https://dashboard.example.com",
        )
        # Deduplication and explicit 'self'
        self.assertEqual(
            S.parse_frame_ancestors("'self' http://10.0.0.50:8123, http://10.0.0.50:8123"),
            "'self' http://10.0.0.50:8123",
        )
        # 'none' alone vs mixed
        self.assertEqual(S.parse_frame_ancestors("'none'"), "'none'")
        self.assertEqual(
            S.parse_frame_ancestors("'none' http://10.0.0.50:8123"),
            "'self' http://10.0.0.50:8123",
        )

    def test_active_csp_applies_frame_ancestors_to_both_csp_base_and_csp(self):
        os.environ["FRAME_ANCESTORS"] = "http://10.0.0.50:8123, https://homeassistant.local:8123"
        expected_tail = "frame-ancestors 'self' http://10.0.0.50:8123 https://homeassistant.local:8123"

        S.TAIL_VIEW_ENABLED = False
        csp_base = S.active_csp()
        self.assertTrue(csp_base.endswith(expected_tail), csp_base)
        self.assertNotIn("openfreemap", csp_base)

        S.TAIL_VIEW_ENABLED = True
        csp_full = S.active_csp()
        self.assertTrue(csp_full.endswith(expected_tail), csp_full)
        self.assertIn("openfreemap", csp_full)

    def test_malicious_and_invalid_tokens_rejected(self):
        bad_inputs = [
            "http://10.0.0.50:8123; script-src 'unsafe-inline'",
            "http://10.0.0.50:8123\r\nX-Injected: 1",
            "http://10.0.0.50:8123\nX-Injected: 1",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "http://example.com/path",
            "https://example.com/",
            "https://example.com?a=1",
            "https://example.com#frag",
            "https://user:pass@example.com",
            "*",
            "https://*",
            "https://*.example.com",
            "http://10.0.0.999:8123",
            "http://example.com:99999",
            "http://example.com:0",
            "http://example.com:",
            "http://h:²",
            "http://[fd00::1",
            "http://fd00::1]",
            "http://[::1]:8123",
            "ftp://example.com",
        ]
        for raw in bad_inputs:
            val = S.parse_frame_ancestors(raw)
            self.assertEqual(val, "'self'", f"should reject {raw!r}, got {val!r}")
            self.assertNotIn(";", val)
            self.assertNotIn("\r", val)
            self.assertNotIn("\n", val)
            self.assertNotIn("*", val)

        # Mixed valid + invalid keeps only the valid origin
        mixed = "http://10.0.0.50:8123 javascript:alert(1) https://*.evil.test http://evil.test;script-src"
        self.assertEqual(S.parse_frame_ancestors(mixed), "'self' http://10.0.0.50:8123")

    def test_demo_mode_ignores_frame_ancestors(self):
        os.environ["FRAME_ANCESTORS"] = "http://10.0.0.50:8123 https://homeassistant.local:8123"
        S.DEMO_MODE = True

        S.TAIL_VIEW_ENABLED = False
        self.assertEqual(S.active_csp(), S.CSP_BASE)
        self.assertTrue(S.active_csp().endswith("frame-ancestors 'self'"))

        S.TAIL_VIEW_ENABLED = True
        self.assertEqual(S.active_csp(), S.CSP)
        self.assertTrue(S.active_csp().endswith("frame-ancestors 'self'"))


class HomeTimezoneTests(unittest.TestCase):
    """Home IANA timezone resolution from HOME_TZ / non-UTC TZ (else None -> browser local time), exposed in /api/state and /api/meta."""

    def test_env_precedence_and_browser_fallback(self):
        # Unset or generic container TZ=UTC returns None so the browser uses its own local time
        self.assertIsNone(S.resolve_home_timezone({}))
        self.assertIsNone(S.resolve_home_timezone({"TZ": "UTC"}))
        self.assertIsNone(S.resolve_home_timezone({"TZ": "Etc/UTC"}))
        self.assertIsNone(S.resolve_home_timezone({"TZ": "GMT"}))
        # Explicit non-UTC TZ is used
        self.assertEqual(S.resolve_home_timezone({"TZ": "America/New_York"}), "America/New_York")
        self.assertEqual(S.resolve_home_timezone({"TZ": "America/Chicago"}), "America/Chicago")
        # Explicit HOME_TZ wins over TZ (including explicit UTC)
        self.assertEqual(
            S.resolve_home_timezone({"TZ": "America/Chicago", "HOME_TZ": "America/New_York"}),
            "America/New_York",
        )
        self.assertEqual(S.resolve_home_timezone({"HOME_TZ": "UTC"}), "UTC")
        # Invalid HOME_TZ falls back to valid TZ, and invalid both return None without crashing
        self.assertEqual(
            S.resolve_home_timezone({"HOME_TZ": "Not/A_Real_Zone;bad", "TZ": "America/New_York"}),
            "America/New_York",
        )
        self.assertIsNone(
            S.resolve_home_timezone({"HOME_TZ": "Not/A_Real_Zone;bad", "TZ": "Also/Invalid"})
        )

    def test_meta_and_state_expose_home_tz(self):
        meta = S.build_meta()
        self.assertEqual(meta["home_tz"], S.HOME_TZ)
        self.assertEqual(meta["home"]["tz"], S.HOME_TZ)
        st = S.build_state(compact=True)
        self.assertEqual(st["home_tz"], S.HOME_TZ)
        self.assertEqual(st["home"]["tz"], S.HOME_TZ)


if __name__ == "__main__":
    unittest.main()
