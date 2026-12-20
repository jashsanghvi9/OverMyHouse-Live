"""Pure tests for route parsing, labels, plausibility, and GA field hints. Run: python3 tests/routes.test.py"""
import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import routes as R

ROUTESET_UAE = {
    "callsign": "UAE221",
    "airport_codes": "OMDB-KDFW",
    "_airport_codes_iata": "DXB-DFW",
    "_airports": [
        {"name": "Dubai International Airport", "icao": "OMDB", "iata": "DXB",
         "location": "Dubai", "lat": 25.2528, "lon": 55.3644},
        {"name": "Dallas Fort Worth International Airport", "icao": "KDFW", "iata": "DFW",
         "location": "Dallas-Fort Worth", "lat": 32.8968, "lon": -97.038},
    ],
    "plausible": True,
}
ADSBD_UAE = {"response": {"flightroute": {
    "callsign": "UAE221",
    "origin": {"iata_code": "DXB", "icao_code": "OMDB", "name": "Dubai International Airport",
               "municipality": "Dubai", "latitude": 25.2528, "longitude": 55.3644},
    "destination": {"iata_code": "DFW", "icao_code": "KDFW", "name": "Dallas Fort Worth International Airport",
                    "municipality": "Dallas-Fort Worth", "latitude": 32.8968, "longitude": -97.038},
}}}
# Near DFW
NEAR_DFW = (32.95, -97.05)
# Over New York, not on DXB-DFW or LAX-SFO
NYC = (40.64, -73.78)
LAX = {"name": "Los Angeles International Airport", "icao": "KLAX", "iata": "LAX", "location": "Los Angeles", "lat": 33.9425, "lon": -118.408}
SFO = {"name": "San Francisco International Airport", "icao": "KSFO", "iata": "SFO", "location": "San Francisco", "lat": 37.6213, "lon": -122.379}


class Routes(unittest.TestCase):
    def test_routeset_uae_labels(self):
        r = R.parse_routeset_item(ROUTESET_UAE, *NEAR_DFW)
        self.assertEqual(r["short"], "DXB→DFW")
        self.assertIn("Dubai", r["long"])
        self.assertIn("Dallas-Fort Worth", r["long"])
        self.assertFalse(r["uncertain"])
        self.assertEqual(r["source"], "adsb.lol")

    def test_adsbdb_uae(self):
        r = R.parse_adsbdb(ADSBD_UAE, *NEAR_DFW)
        self.assertEqual(r["short"], "DXB→DFW")
        self.assertFalse(r["uncertain"])
        self.assertEqual(r["source"], "adsbdb")

    def test_unknown_and_empty(self):
        self.assertIsNone(R.parse_routeset_item({"airport_codes": "unknown", "_airports": []}))
        self.assertIsNone(R.parse_routeset_item({}))
        self.assertIsNone(R.parse_adsbdb({"response": {}}))

    def test_implausible_marked(self):
        item = {**ROUTESET_UAE, "plausible": False}
        r = R.parse_routeset_item(item, *NYC)
        self.assertTrue(r["uncertain"])
        # computed, when the API omits the flag
        item = {k: v for k, v in ROUTESET_UAE.items() if k != "plausible"}
        item["_airports"] = [LAX, SFO]
        r = R.parse_routeset_item(item, *NYC)
        self.assertTrue(r["uncertain"])

    def test_plausible_near_destination(self):
        item = {k: v for k, v in ROUTESET_UAE.items() if k != "plausible"}
        r = R.parse_routeset_item(item, *NEAR_DFW)
        self.assertFalse(r["uncertain"])

    def test_lookup_keys(self):
        self.assertEqual(R.lookup_keys("UAE221  ", ""), ["UAE221"])
        self.assertEqual(R.lookup_keys("N703CX", "N703CX"), [])  # N-number, skip route APIs
        self.assertIn("AAL1261", R.lookup_keys("AAL1261", "N123AA"))

    def test_is_ga(self):
        self.assertFalse(R.is_ga("UAE221", "A6-EWH"))
        self.assertFalse(R.is_ga("AAL1261", ""))
        self.assertTrue(R.is_ga("N703CX", "N703CX"))
        self.assertTrue(R.is_ga("", "N123AB"))

    def test_ga_hint_landing_and_departing(self):
        frg = {"code": "FRG", "name": "Republic Airport", "lat": 40.7288, "lon": -73.4134, "elev_ft": 82}
        # 1 NM north of FRG, 1500 ft AGL, descending
        lat, lon = 40.745, -73.4134
        h = R.nearby_hint(lat, lon, 82 + 1500, -500, [frg])
        self.assertIsNotNone(h)
        self.assertEqual(h["hint"], "likely landing at FRG")
        self.assertIn("guess", h["note"])
        h = R.nearby_hint(lat, lon, 82 + 1500, 800, [frg])
        self.assertEqual(h["hint"], "likely departing FRG")
        # too high / too far: no hint
        self.assertIsNone(R.nearby_hint(lat, lon, 82 + 5000, -500, [frg]))
        self.assertIsNone(R.nearby_hint(40.2, -74.5, 1500, -500, [frg]))

    def test_vrs_style_same_parser(self):
        r = R.parse_routeset_item({**ROUTESET_UAE, "_source": "vrs"}, *NEAR_DFW)
        self.assertEqual(r["short"], "DXB→DFW")
        self.assertEqual(r["source"], "vrs")



class ActiveLegTests(unittest.TestCase):
    """Multi-leg (A->B->C) and round-trip (A->B->A) active-leg resolution (mirrors SkyMath.activeLeg)."""

    DFW = {"code": "DFW", "lat": 32.8968, "lon": -97.0380}
    BMI = {"code": "BMI", "lat": 40.4771, "lon": -88.9159}
    RT = [DFW, BMI, DFW]
    A = {"code": "AAA", "lat": 33.0, "lon": -97.0}
    B = {"code": "BBB", "lat": 36.0, "lon": -90.0}
    C = {"code": "CCC", "lat": 40.0, "lon": -80.0}

    def test_round_trip_outbound_climbing_north_from_dfw(self):
        self.assertEqual(R.active_leg(self.RT, 33.45, -96.75, 20, 1800), 0)
        self.assertTrue(R.is_round_trip(self.RT))

    def test_round_trip_inbound_heading_south_toward_dfw(self):
        self.assertEqual(R.active_leg(self.RT, 38.0, -92.0, 215, -300), 1)

    def test_round_trip_missing_track_fallback(self):
        self.assertEqual(R.active_leg(self.RT, 33.0, -97.0, None, 1500), 0, "near A climbing -> outbound")
        self.assertEqual(R.active_leg(self.RT, 33.0, -97.0, None, -900), 1, "near A descending -> return")
        self.assertEqual(R.active_leg(self.RT, 36.5, -91.0, None, -800), 1)
        self.assertEqual(R.active_leg(self.RT, 36.5, -91.0, None, 800), 0)


    def test_round_trip_near_turnaround_b_fallback_is_inverted(self):
        near_b = (40.50, -88.92)  # ~1.6 mi from BMI
        self.assertEqual(R.active_leg(self.RT, *near_b, None, 1500), 1, "near B, climbing out -> return B->A")
        self.assertEqual(R.active_leg(self.RT, *near_b, None, -900), 0, "near B, descending in -> outbound A->B")
        self.assertEqual(R.active_leg(self.RT, *near_b, 30, 1500), 1)
        self.assertEqual(R.active_leg(self.RT, *near_b, 210, -900), 0)
        self.assertEqual(R.active_leg(self.RT, 32.90, -97.04, None, 1500), 0, "near A climbing -> outbound")
        self.assertEqual(R.active_leg(self.RT, 32.90, -97.04, None, -900), 1, "near A descending -> return")

    def test_linear_multileg(self):
        L = [self.A, self.B, self.C]
        self.assertFalse(R.is_round_trip(L))
        self.assertEqual(R.active_leg(L, 34.5, -93.5, 60, 0), 0)
        self.assertEqual(R.active_leg(L, 38.0, -85.0, 65, 0), 1)

    def test_two_stop_regression_and_bad_inputs(self):
        self.assertEqual(R.active_leg([self.DFW, self.BMI], 36.0, -93.0, 200, 0), 0)
        self.assertIsNone(R.active_leg(self.RT, None, None))
        self.assertIsNone(R.active_leg([], 33.0, -97.0))
        self.assertIsNone(R.active_leg(None, 33.0, -97.0))
        self.assertIn(R.active_leg(self.RT, 35.0, -93.0, "bad", "bad"), (0, 1))
        self.assertIsNone(R.active_leg(self.RT, float("nan"), -97.0))

    def test_matches_javascript_implementation(self):
        import json, shutil, subprocess
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed")
        cases = [
            (self.RT, 33.45, -96.75, 20, 1800), (self.RT, 38.0, -92.0, 215, -300),
            (self.RT, 33.0, -97.0, None, 1500), (self.RT, 33.0, -97.0, None, -900),
            ([self.A, self.B, self.C], 34.5, -93.5, 60, 0), ([self.A, self.B, self.C], 38.0, -85.0, 65, 0),
            ([self.A, self.B, self.C], 41.0, -78.0, 60, 0), ([self.DFW, self.BMI], 36.0, -93.0, 30, 0),
        ]
        js_path = os.path.join(os.path.dirname(__file__), "..", "static", "skymath.js")
        script = ("const S=require(process.argv[1]);const cs=JSON.parse(process.argv[2]);"
                  "console.log(JSON.stringify(cs.map(c=>{const l=S.activeLeg(c[0],{lat:c[1],lon:c[2],track:c[3],vrate:c[4]});return l?l.index:null;})));")
        out = subprocess.run([node, "-e", script, os.path.abspath(js_path), json.dumps(cases)],
                             capture_output=True, text=True, check=True).stdout
        js = json.loads(out)
        py = [R.active_leg(c[0], c[1], c[2], c[3], c[4]) for c in cases]
        self.assertEqual(py, js)

if __name__ == "__main__":
    unittest.main()
