"""Offline unit & HTTP integration tests for weather_alerts.py and airport_wait.py."""
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import airport_wait  # noqa: E402
import weather_alerts  # noqa: E402


SAMPLE_OPEN_METEO = {
    "latitude": 40.64,
    "longitude": -73.78,
    "current_units": {"temperature_2m": "°F", "wind_speed_10m": "mp/h"},
    "current": {
        "time": "2026-12-20T03:00",
        "temperature_2m": 36.0,
        "apparent_temperature": 31.0,
        "relative_humidity_2m": 58,
        "dew_point_2m": 22.0,
        "cloud_cover": 8,
        "cloud_cover_low": 0,
        "cloud_cover_mid": 2,
        "cloud_cover_high": 8,
        "visibility": 16093.44,
        "wind_speed_10m": 7.0,
        "wind_gusts_10m": 11.0,
        "precipitation": 0.0,
        "weather_code": 1,
        "is_day": 0,
    },
    "hourly_units": {"temperature_2m": "°F"},
    "hourly": {
        "time": ["2026-12-20T03:00", "2026-12-20T04:00", "2026-12-20T05:00", "2026-12-20T06:00"],
        "temperature_2m": [36.0, 35.0, 34.0, 33.0],
        "cloud_cover": [8, 10, 12, 15],
        "visibility": [16093, 16093, 16093, 16093],
        "precipitation_probability": [0, 0, 5, 5],
        "wind_speed_10m": [7.0, 6.0, 6.0, 5.0],
    },
}

SAMPLE_NWS_GEOJSON = {
    "type": "FeatureCollection",
    "features": [
        {
            "id": "nws-test-ignore",
            "properties": {"status": "Test", "messageType": "Alert", "event": "Test Warning", "severity": "Extreme"},
        },
        {
            "id": "nws-cancel-ignore",
            "properties": {"status": "Actual", "messageType": "Cancel", "event": "Canceled", "severity": "Severe"},
        },
        {
            "id": "nws-1",
            "properties": {
                "id": "nws-1",
                "status": "Actual",
                "messageType": "Alert",
                "event": "Wind Advisory",
                "severity": "Moderate",
                "urgency": "Expected",
                "certainty": "Likely",
                "headline": "Wind Advisory until midnight",
                "areaDesc": "Queens; Kings",
                "expires": "2026-12-20T06:00:00Z",
                "description": "Gusts up to 45 mph expected.",
                "instruction": "Secure outdoor objects.",
            },
        },
        {
            "id": "nws-2",
            "properties": {
                "id": "nws-2",
                "status": "Actual",
                "messageType": "Alert",
                "event": "Severe Thunderstorm Warning",
                "severity": "Severe",
                "headline": "Severe Thunderstorm Warning in effect",
                "areaDesc": "Queens",
                "expires": "2026-12-20T04:30:00Z",
                "description": "60 mph gusts and quarter-size hail.",
                "instruction": "Move to an interior room.",
            },
        },
    ],
}

SAMPLE_FAA_XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<AIRPORT_STATUS_INFORMATION>
  <Update_Time>Sun Dec 20 04:00:00 2026 GMT</Update_Time>
  <Delay_type>
    <Name>Ground Stop Programs</Name>
    <Ground_Stop_List>
      <Program>
        <ARPT>JFK</ARPT>
        <Reason>thunderstorms</Reason>
        <End_Time>11:30 pm EST</End_Time>
      </Program>
    </Ground_Stop_List>
  </Delay_type>
  <Delay_type>
    <Name>Ground Delay Programs</Name>
    <Ground_Delay_List>
      <Ground_Delay>
        <ARPT>DFW</ARPT>
        <Reason>low ceilings</Reason>
        <Avg>42 minutes</Avg>
        <Max>1 hour and 15 minutes</Max>
      </Ground_Delay>
    </Ground_Delay_List>
  </Delay_type>
  <Delay_type>
    <Name>General Arrival/Departure Delay Info</Name>
    <Arrival_Departure_Delay_List>
      <Delay>
        <ARPT>EWR</ARPT>
        <Reason>wind</Reason>
        <Arrival_Departure Type="Arrival">
          <Min>16 minutes</Min>
          <Max>30 minutes</Max>
          <Trend>Increasing</Trend>
        </Arrival_Departure>
      </Delay>
    </Arrival_Departure_Delay_List>
  </Delay_type>
  <Delay_type>
    <Name>Airport Closures</Name>
    <Airport_Closure_List>
      <Airport>
        <ARPT>LAX</ARPT>
        <Reason>!LAX 05/277 LAX AD AP CLSD TO NON SKED TRANSIENT GA ACFT EXC 24HR PPR</Reason>
        <Start>May 27 at 18:26 UTC.</Start>
        <Reopen>May 28 at 16:00 UTC.</Reopen>
      </Airport>
    </Airport_Closure_List>
  </Delay_type>
</AIRPORT_STATUS_INFORMATION>
"""

SAMPLE_DFW_WAIT = {
    "status": {"code": 200},
    "data": {
        "wait_times": [
            {"id": "A21_General", "lane": "General", "name": "A21", "openTime": "03:00", "closeTime": "22:30", "isOpen": True, "isDisplayable": True, "waitSeconds": 251},
            {"id": "A21_Pre", "lane": "TSA Pre", "name": "A21", "openTime": "03:00", "closeTime": "22:30", "isOpen": True, "isDisplayable": True, "waitSeconds": 110},
            {"id": "D18_General", "lane": "General", "name": "D18", "openTime": "04:00", "closeTime": "23:00", "isOpen": True, "isDisplayable": True, "waitSeconds": 980},
            {"id": "C20_General", "lane": "General", "name": "C20", "openTime": "04:00", "closeTime": "20:00", "isOpen": False, "isDisplayable": True, "waitSeconds": 0},
            {"id": "Hidden", "lane": "General", "name": "E99", "isOpen": True, "isDisplayable": False, "waitSeconds": 9999},
        ]
    },
}

SAMPLE_JFK_WAIT = [
    {"area": "TSA", "terminal": "1", "checkPoint": "Main ChekPoint", "queueType": "Reg", "queueOpen": True, "isWaitTimeAvailable": True, "timeInMinutes": 20, "status": "Open"},
    {"area": "TSA", "terminal": "4", "checkPoint": "Main Checkpoint", "queueType": "TSAPre", "queueOpen": True, "isWaitTimeAvailable": True, "timeInMinutes": 6, "status": "Open"},
    {"area": "Customs", "terminal": "4", "checkPoint": "CBP", "queueType": "Reg", "queueOpen": True, "isWaitTimeAvailable": True, "timeInMinutes": 45, "status": "Open"},
]


class WeatherAlertsTests(unittest.TestCase):
    def setUp(self):
        weather_alerts.reset_caches()
        airport_wait.reset_cache()

    def test_parse_open_meteo_and_excellent_stargazing(self):
        wx = weather_alerts.parse_open_meteo(SAMPLE_OPEN_METEO)
        self.assertIsNotNone(wx)
        self.assertEqual(wx["temp_f"], 36.0)
        self.assertAlmostEqual(wx["temp_c"], 2.2, places=1)
        self.assertEqual(wx["cloud_cover_pct"], 8)
        self.assertEqual(wx["visibility_mi"], 10.0)
        self.assertEqual(wx["condition"], "Mainly clear")
        self.assertEqual(len(wx["hourly"]), 4)

        sg = weather_alerts.assess_stargazing(wx)
        self.assertEqual(sg["rating"], "excellent")
        self.assertGreaterEqual(sg["score"], 80)
        self.assertFalse(sg["dew_risk"])
        self.assertTrue(any("Binoculars or telescope" in g for g in sg["gear"]))
        self.assertTrue(any("coat" in g.lower() for g in sg["gear"]))

    def test_stargazing_dew_wind_rain_and_clearing_window(self):
        cloudy_dew = {
            "temp_f": 55.0, "feels_like_f": 50.0, "dew_point_f": 53.0, "humidity_pct": 92,
            "cloud_cover_pct": 80, "cloud_low_pct": 70, "cloud_mid_pct": 20, "cloud_high_pct": 10,
            "visibility_mi": 5.0, "wind_mph": 16.0, "gusts_mph": 22.0, "precip_mm": 0.0,
            "weather_code": 3, "condition": "Overcast",
            "hourly": [
                {"time": "2026-12-20T03:00", "hours_ahead": 0, "cloud_cover_pct": 80, "precip_prob_pct": 10},
                {"time": "2026-12-20T05:00", "hours_ahead": 2, "cloud_cover_pct": 15, "precip_prob_pct": 5},
            ],
        }
        sg = weather_alerts.assess_stargazing(cloudy_dew)
        self.assertIn(sg["rating"], ("fair", "poor"))
        self.assertTrue(sg["dew_risk"])
        self.assertTrue(sg["breezy"])
        self.assertIsNotNone(sg["best_window"])
        self.assertEqual(sg["best_window"]["hours_ahead"], 2)
        self.assertTrue(any("Dew shield" in g for g in sg["gear"]))
        self.assertTrue(any("tripod" in g.lower() for g in sg["gear"]))

        rainy = dict(cloudy_dew, precip_mm=2.5, weather_code=63, condition="Rain", hourly=[])
        sg_rain = weather_alerts.assess_stargazing(rainy)
        self.assertEqual(sg_rain["rating"], "poor")
        self.assertTrue(any("indoors" in g.lower() for g in sg_rain["gear"]))

    def test_nws_alerts_filter_sort_and_us_coverage(self):
        self.assertTrue(weather_alerts.in_us_coverage(40.6413, -73.7781))
        self.assertTrue(weather_alerts.in_us_coverage(61.2181, -149.9003))  # Anchorage
        self.assertFalse(weather_alerts.in_us_coverage(51.4700, -0.4543))   # London Heathrow

        alerts = weather_alerts.parse_nws_alerts(SAMPLE_NWS_GEOJSON)
        self.assertEqual(len(alerts), 2)
        self.assertEqual(alerts[0]["severity"], "Severe")
        self.assertEqual(alerts[0]["event"], "Severe Thunderstorm Warning")
        self.assertEqual(alerts[1]["severity"], "Moderate")

        # Outside US makes zero HTTP calls
        calls = []
        res = weather_alerts.get_nws_alerts(51.47, -0.45, get=lambda u: calls.append(u))
        self.assertEqual(calls, [])
        self.assertFalse(res["supported"])
        self.assertEqual(res["alerts"], [])

    def test_faa_nas_xml_parsing_and_ga_ppr_downgrade(self):
        parsed = weather_alerts.parse_faa_nas_xml(SAMPLE_FAA_XML)
        self.assertIsNotNone(parsed)
        by_ap = parsed["by_airport"]
        self.assertEqual(by_ap["JFK"][0]["type"], "ground_stop")
        self.assertEqual(by_ap["JFK"][0]["severity"], "Severe")
        self.assertEqual(by_ap["DFW"][0]["type"], "ground_delay")
        self.assertIn("42 minutes", by_ap["DFW"][0]["headline"])
        self.assertEqual(by_ap["EWR"][0]["type"], "delay")
        self.assertEqual(by_ap["EWR"][0]["direction"], "Arrival")
        self.assertTrue(by_ap["LAX"][0]["ga_ppr_only"])
        self.assertEqual(by_ap["LAX"][0]["severity"], "Minor")

    def test_weather_cache_ttl_and_stale_fallback(self):
        calls = [0]

        def fake_get(_url):
            calls[0] += 1
            if calls[0] == 1:
                return SAMPLE_OPEN_METEO
            raise OSError("upstream down")

        r1 = weather_alerts.get_local_weather(40.64, -73.78, now=1000.0, get=fake_get)
        self.assertTrue(r1["ok"])
        self.assertFalse(r1["stale"])
        # Within TTL: no second fetch
        r2 = weather_alerts.get_local_weather(40.64, -73.78, now=1200.0, get=fake_get)
        self.assertEqual(calls[0], 1)
        self.assertFalse(r2["stale"])
        # Past TTL + upstream fails: serves stale
        r3 = weather_alerts.get_local_weather(40.64, -73.78, now=1700.0, get=fake_get)
        self.assertEqual(calls[0], 2)
        self.assertTrue(r3["ok"])
        self.assertTrue(r3["stale"])
        # Within backoff window: doesn't hammer upstream
        r4 = weather_alerts.get_local_weather(40.64, -73.78, now=1720.0, get=fake_get)
        self.assertEqual(calls[0], 2)
        self.assertTrue(r4["stale"])

    def test_airport_wait_dfw_jfk_and_other_parsers(self):
        dfw = airport_wait.get_airport_wait("KDFW", now=1000.0, get=lambda _u, _h: SAMPLE_DFW_WAIT)
        self.assertTrue(dfw["ok"])
        self.assertTrue(dfw["supported"])
        self.assertEqual(dfw["airport"], "DFW")
        self.assertEqual(dfw["summary"]["general_min"], 5)
        self.assertEqual(dfw["summary"]["general_max"], 17)
        self.assertEqual(dfw["summary"]["precheck_min"], 2)
        self.assertEqual(dfw["summary"]["level"], "moderate")
        self.assertEqual(dfw["summary"]["open_checkpoints"], 3)
        self.assertEqual(dfw["summary"]["total_checkpoints"], 4)  # hidden checkpoint omitted

        jfk = airport_wait.get_airport_wait("JFK", now=1000.0, get=lambda _u, _h: SAMPLE_JFK_WAIT)
        self.assertTrue(jfk["ok"])
        self.assertEqual(jfk["summary"]["general_min"], 20)
        self.assertEqual(jfk["summary"]["precheck_min"], 6)
        self.assertEqual(jfk["summary"]["total_checkpoints"], 2)  # Customs ignored
        self.assertEqual(jfk["terminals"][0]["checkpoints"][0]["name"], "Main Checkpoint")

        # Additional open adapters
        dca = airport_wait.parse_dca({"response": {"res": {"A": {"location": "Terminal 1", "gates": "(A)", "waittime": "8 min", "isDisabled": 0}}}})
        self.assertEqual(dca[0]["wait_min"], 8)
        dtw = airport_wait.parse_dtw([{"Name": "McNamara", "WaitTime": 12}])
        self.assertEqual(dtw[0]["wait_min"], 12)
        pdx = airport_wait.parse_pdx({"WaitTimes": [{"CounterName": "NorthPrecheck", "DisplayText": "4"}]})
        self.assertEqual(pdx[0]["lane_kind"], "precheck")
        self.assertEqual(pdx[0]["wait_min"], 4)
        slc = airport_wait.parse_slc({"rightnow": 6, "rightnow_description": "6 minutes"})
        self.assertEqual(slc[0]["wait_min"], 6)

        # Unsupported airport returns clean fallback + official URL
        aus = airport_wait.get_airport_wait("AUS", now=1000.0)
        self.assertTrue(aus["ok"])
        self.assertFalse(aus["supported"])
        self.assertIn("austintexas.gov", aus["official_url"])

    def test_taf_and_pirep_parsing(self):
        sample_taf = [{
            "icaoId": "KJFK",
            "name": "JFK Intl",
            "issueTime": "2026-12-20T17:35:00Z",
            "validTimeFrom": 1797789600,
            "validTimeTo": 1797897600,
            "rawTAF": "TAF KJFK 201735Z 2018/2124 22012G20KT P6SM SCT040",
            "fcsts": [{"timeFrom": 1797789600, "timeTo": 1797825600, "wdir": 220, "wspd": 12, "wgst": 20, "visib": "6+", "clouds": [{"cover": "SCT", "base": 4000}]}],
        }]
        sample_pireps = [
            {"obsTime": 1797788460, "acType": "B738", "fltLvl": 120, "lat": 40.6, "lon": -73.8, "tbInt1": "MOD", "tbType1": "CHOP", "pirepType": "URGENT", "rawOb": "JFK UUA /OV JFK/FL120/TP B738/TB MOD CHOP"},
            {"obsTime": 1797788400, "acType": "C172", "fltLvl": 40, "lat": 40.7, "lon": -74.0, "icgInt1": "LGT", "icgType1": "RIME", "pirepType": "PIREP", "rawOb": "TEB UA /OV TEB/FL040/TP C172/IC LGT RIME"},
        ]
        res = weather_alerts.get_aviation_weather(
            40.64, -73.78, airport_code="JFK", now=1000.0,
            get=lambda u: sample_taf if "/taf?" in u else sample_pireps,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["icao"], "KJFK")
        self.assertEqual(res["taf"]["periods"][0]["wind"], "220° 12 kt G20")
        self.assertEqual(res["pirep_count"], 2)
        self.assertEqual(res["turbulence_reports"], 1)
        self.assertEqual(res["icing_reports"], 1)
        self.assertEqual(res["urgent_reports"], 1)
        self.assertTrue(res["pireps"][0]["urgent"])

        # Newest PIREPs are kept when truncated by limit
        newest_first = weather_alerts.parse_pireps([
            {"obsTime": 1700000100, "acType": "OLD", "rawOb": "OLD"},
            {"obsTime": 1700000900, "acType": "NEW", "rawOb": "NEW"},
            {"obsTime": 1700000500, "acType": "MID", "rawOb": "MID"},
        ], limit=2)
        self.assertEqual([p["aircraft_type"] for p in newest_first], ["NEW", "MID"])

    def test_http_endpoints_and_demo_mode_locking(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        os.environ["HOME_LAT"] = "40.6413"
        os.environ["HOME_LON"] = "-73.7781"
        os.environ["HOME_AIRPORT_CODE"] = "JFK"
        os.environ["HOME_AIRPORT_LAT"] = "40.6413"
        os.environ["HOME_AIRPORT_LON"] = "-73.7781"
        os.environ["DATA_DIR"] = td.name
        import server  # noqa: E402

        orig_wx = weather_alerts.get_weather_bundle
        orig_wait = airport_wait.get_airport_wait
        orig_faa = weather_alerts.get_faa_status
        orig_demo = server.DEMO_MODE
        seen_ap = []

        def stub_bundle(lat, lon, airport_code="", **kw):
            seen_ap.append(("wx", airport_code))
            return orig_wx(
                lat, lon, airport_code=airport_code,
                get_json=lambda u: SAMPLE_OPEN_METEO if "open-meteo" in u else SAMPLE_NWS_GEOJSON,
                get_bytes=lambda _u: SAMPLE_FAA_XML,
            )

        def stub_wait(code, **kw):
            seen_ap.append(("wait", code))
            return orig_wait(code, get=lambda _u, _h: SAMPLE_JFK_WAIT)

        def stub_faa(code, **kw):
            return orig_faa(code, get_bytes=lambda _u: SAMPLE_FAA_XML)

        weather_alerts.get_weather_bundle = stub_bundle
        airport_wait.get_airport_wait = stub_wait
        weather_alerts.get_faa_status = stub_faa
        httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.H)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/weather", timeout=5) as r:
                w = json.loads(r.read().decode())
            self.assertTrue(w["ok"])
            self.assertEqual(w["stargazing"]["rating"], "excellent")
            # Combined alerts include NWS Severe + NWS Moderate + FAA JFK Ground Stop
            self.assertEqual(len(w["alerts"]), 3)

            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/airport-wait", timeout=5) as r:
                aw = json.loads(r.read().decode())
            self.assertTrue(aw["ok"])
            self.assertEqual(aw["airport"], "JFK")
            self.assertEqual(aw["summary"]["general_min"], 20)
            self.assertEqual(len(aw["faa_alerts"]), 1)

            # In DEMO_MODE=1, ?airport=DFW / ?code=DFW must be ignored and locked to HUB (JFK)
            server.DEMO_MODE = True
            seen_ap.clear()
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/weather?airport=DFW", timeout=5) as r:
                w2 = json.loads(r.read().decode())
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/airport-wait?code=DFW", timeout=5) as r:
                aw2 = json.loads(r.read().decode())
            self.assertEqual(w2["faa_airport"], "JFK")
            self.assertEqual(aw2["airport"], "JFK")
            self.assertEqual(seen_ap, [("wx", "JFK"), ("wait", "JFK")])
        finally:
            httpd.shutdown()
            httpd.server_close()
            weather_alerts.get_weather_bundle = orig_wx
            airport_wait.get_airport_wait = orig_wait
            weather_alerts.get_faa_status = orig_faa
            server.DEMO_MODE = orig_demo

    def test_multi_hub_faa_alerts_and_airport_wait(self):
        # 1. get_faa_status aggregates alerts across multiple home airports in one cached XML fetch
        calls = {"n": 0}
        def fake_faa(_u):
            calls["n"] += 1
            return SAMPLE_FAA_XML

        res = weather_alerts.get_faa_status(
            airport_codes=["KJFK", "DFW", "JFK", "LGA"],
            now=2000.0,
            get_bytes=fake_faa,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(calls["n"], 1)
        self.assertEqual(res["airport"], "JFK")
        self.assertEqual(res["airports"], ["JFK", "DFW", "LGA"])
        # JFK has Ground Stop; DFW has GA PPR; LGA has none
        self.assertEqual(len(res["by_airport"]["JFK"]), 1)
        self.assertEqual(len(res["by_airport"]["DFW"]), 1)
        self.assertEqual(len(res["by_airport"]["LGA"]), 0)
        self.assertEqual(len(res["alerts"]), 2)

        # 2. get_weather_bundle surfaces FAA alerts from secondary hubs (e.g. LGA primary, JFK secondary)
        bundle = weather_alerts.get_weather_bundle(
            40.7128, -74.0060,
            airport_code="LGA",
            airport_codes=["LGA", "JFK"],
            now=2000.0,
            get_json=lambda u: SAMPLE_OPEN_METEO if "open-meteo" in u else SAMPLE_NWS_GEOJSON,
            get_bytes=fake_faa,
        )
        self.assertEqual(bundle["faa_airport"], "LGA")
        self.assertEqual(bundle["faa_airports"], ["LGA", "JFK"])
        self.assertEqual(len(bundle["faa_alerts"]), 1)
        self.assertEqual(bundle["faa_alerts"][0]["airport"], "JFK")
        self.assertTrue(any(a.get("source") == "faa" and a.get("airport") == "JFK" for a in bundle["alerts"]))

        # 3. HTTP /api/airport-wait with multiple HUBS returns primary + airports[] list
        import server
        orig_hubs, orig_hub = server.HUBS, server.HUB
        orig_wait = airport_wait.get_airport_wait
        orig_faa = weather_alerts.get_faa_status
        orig_demo = server.DEMO_MODE
        hubs_nyc, _ = server.build_hubs_config({"HOME_AIRPORT_CODE": "JFK,LGA"}, 40.7128, -74.0060)
        server.HUBS = hubs_nyc
        server.HUB = hubs_nyc[0]
        server.DEMO_MODE = False

        airport_wait.get_airport_wait = lambda code, **kw: orig_wait(code, get=lambda _u, _h: SAMPLE_JFK_WAIT)
        weather_alerts.get_faa_status = lambda airport_code="", **kw: orig_faa(
            airport_code,
            airport_codes=kw.get("airport_codes"),
            get_bytes=lambda _u: SAMPLE_FAA_XML,
        )
        httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.H)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/airport-wait", timeout=5) as r:
                aw = json.loads(r.read().decode())
            self.assertEqual(aw["airport"], "JFK")
            self.assertEqual([e["airport"] for e in aw["airports"]], ["JFK", "LGA"])
            self.assertEqual(len(aw["airports"][0]["faa_alerts"]), 1)
            self.assertEqual(len(aw["airports"][1]["faa_alerts"]), 0)

            # Explicit ?airport=LGA queries single airport
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/airport-wait?airport=LGA", timeout=5) as r:
                aw_lga = json.loads(r.read().decode())
            self.assertEqual(aw_lga["airport"], "LGA")
            self.assertEqual([e["airport"] for e in aw_lga["airports"]], ["LGA"])
        finally:
            httpd.shutdown()
            httpd.server_close()
            server.HUBS, server.HUB = orig_hubs, orig_hub
            airport_wait.get_airport_wait = orig_wait
            weather_alerts.get_faa_status = orig_faa
            server.DEMO_MODE = orig_demo


    def test_pireps_sorted_strictly_newest_first_before_limit(self):
        # Mixed report kinds (urgent, turbulence, plain) arriving out of order, as from combined sources.
        raw = [
            {"obsTime": 1700000100, "acType": "OLD_URGENT", "pirepType": "URGENT", "rawOb": "AAA UUA /TB SEV"},
            {"obsTime": 1700000900, "acType": "NEWEST_PLAIN", "pirepType": "PIREP", "rawOb": "BBB UA /SK SKC"},
            {"obsTime": 1700000500, "acType": "MID_TURB", "pirepType": "PIREP", "tbInt1": "MOD", "rawOb": "CCC UA /TB MOD"},
            {"obsTime": 1700000700, "acType": "SECOND_ICING", "pirepType": "PIREP", "icgInt1": "LGT", "rawOb": "DDD UA /IC LGT"},
            {"obsTime": 1700000300, "acType": "OLDER_PLAIN", "pirepType": "PIREP", "rawOb": "EEE UA /SK OVC"},
        ]
        got = weather_alerts.parse_pireps(list(reversed(raw)), limit=3)
        self.assertEqual([p["aircraft_type"] for p in got], ["NEWEST_PLAIN", "SECOND_ICING", "MID_TURB"])
        times = [p["time_utc"] for p in got]
        self.assertEqual(times, sorted(times, reverse=True))
        allev = weather_alerts.parse_pireps(raw, limit=15)
        self.assertEqual(
            [p["aircraft_type"] for p in allev],
            ["NEWEST_PLAIN", "SECOND_ICING", "MID_TURB", "OLDER_PLAIN", "OLD_URGENT"],
        )
        # An older urgent report must not jump ahead of newer reports, and is still counted.
        res = weather_alerts.get_aviation_weather(
            40.64, -73.78, airport_code="KJFK", now=1000.0,
            get=lambda u: [] if "/taf?" in u else raw,
        )
        self.assertEqual(res["pireps"][0]["aircraft_type"], "NEWEST_PLAIN")
        self.assertEqual(res["urgent_reports"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
