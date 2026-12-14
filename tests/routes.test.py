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


if __name__ == "__main__":
    unittest.main()
