#!/usr/bin/env python3
"""Unit and live HTTP integration tests for OverMyHouse built-in MCP server (mcp_server.py + POST /mcp)."""
import base64
import http.client
import importlib
import json
import os
import re
import struct
import sys
import tempfile
import threading
import time
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import mcp_server
import mcp_sky
import mcp_snapshot


def _sample_state():
    now = 1_760_000_000.0
    return {
        "home": {"lat": 40.7128, "lon": -74.0060, "elev_m": 15.0},
        "hub": {"code": "JFK", "name": "John F. Kennedy International", "lat": 40.6413, "lon": -73.7781},
        "read_only": False,
        "demo_mode": False,
        "units": "imperial",
        "dfw_flow": {
            "flow": "south",
            "label": "South Flow (RWY 22L/22R)",
            "runway_geom": [{"id": "22L/04R", "n": [40.66, -73.77], "s": [40.62, -73.79]}],
            "corridors": [{"rwy": "22L", "from": [40.76, -73.72], "to": [40.66, -73.77]}],
        },
        "drive": {"source": "osrm", "tolls_min": 32, "no_tolls_min": 41, "updated": now - 30},
        "overhead_radius_mi": 3.5,
        "source": "adsb.lol",
        "feed_ok": True,
        "feed_error": None,
        "age_s": 2.4,
        "poll_s": 10.0,
        "now": now,
        "sdr": None,
        "aircraft": [
            {
                "hex": "A12345",
                "callsign": "AAL1315",
                "reg": "N901NN",
                "type": "B738",
                "kind": "jet",
                "mil": False,
                "biz": False,
                "ga": False,
                "watched": True,
                "squawk": "1234",
                "emergency": "",
                "lat": 40.7200,
                "lon": -73.9950,
                "alt": 4200,
                "ground": False,
                "gs": 215,
                "track": 204,
                "vrate": -900,
                "d_home": 0.8,
                "toward_dfw": True,
                "landing_dfw": True,
                "dfw_phase": "final",
                "eta_min": 7,
                "route": {"from": "ORD", "to": "JFK"},
                "owner": None,
                "trail": [[40.74, -74.02, 5200], [40.73, -74.01, 4700], [40.72, -73.995, 4200]],
            },
            {
                "hex": "AE0001",
                "callsign": "RCH401",
                "reg": "08-8192",
                "type": "C17",
                "kind": "heavy",
                "mil": True,
                "biz": False,
                "ga": False,
                "watched": False,
                "squawk": "4400",
                "emergency": "",
                "lat": 40.8000,
                "lon": -73.8500,
                "alt": 18500,
                "ground": False,
                "gs": 420,
                "track": 65,
                "vrate": 0,
                "d_home": 10.2,
                "toward_dfw": False,
                "landing_dfw": False,
                "dfw_phase": "",
                "eta_min": None,
                "route": None,
                "owner": {"name": "US Air Force", "country": "US"},
            },
            {
                "hex": "A99999",
                "callsign": "N404TD",
                "reg": "N404TD",
                "type": "B407",
                "kind": "heli",
                "mil": False,
                "biz": False,
                "ga": True,
                "watched": False,
                "squawk": "1200",
                "emergency": "",
                "lat": 40.7150,
                "lon": -74.0120,
                "alt": 950,
                "ground": False,
                "gs": 105,
                "track": 180,
                "vrate": 0,
                "d_home": 0.4,
                "toward_dfw": False,
                "landing_dfw": False,
                "dfw_phase": "",
                "eta_min": None,
                "route": None,
                "owner": {"name": "Helicopter Flight Services", "trustee": False},
                "hint": "Low over Manhattan",
            },
            {
                "hex": "A77777",
                "callsign": "N550PJ",
                "reg": "N550PJ",
                "type": "GLF5",
                "kind": "jet",
                "mil": False,
                "biz": True,
                "ga": False,
                "watched": False,
                "squawk": "7700",
                "emergency": "emergency",
                "lat": 40.6500,
                "lon": -73.8000,
                "alt": 0,
                "ground": True,
                "gs": 12,
                "track": 130,
                "vrate": 0,
                "d_home": 11.5,
                "toward_dfw": False,
                "landing_dfw": False,
                "dfw_phase": "",
                "eta_min": None,
                "route": {"from": "TEB", "to": "JFK", "uncertain": True},
                "owner": {"name": "Bank of Utah Trustee", "trustee": True},
            },
        ],
        "overhead": [
            {
                "hex": "A99999",
                "callsign": "N404TD",
                "reg": "N404TD",
                "type": "B407",
                "kind": "heli",
                "mil": False,
                "biz": False,
                "ga": True,
                "lat": 40.7150,
                "lon": -74.0120,
                "alt": 950,
                "ground": False,
                "gs": 105,
                "track": 180,
                "vrate": 0,
                "d_home": 0.4,
                "min_d_mi": 0.3,
                "closest_at": now - 120,
                "last_at": now - 5,
                "active": True,
                "live": True,
                "owner": {"name": "Helicopter Flight Services"},
                "route": None,
            },
            {
                "hex": "B55555",
                "callsign": "DAL202",
                "reg": "N801DN",
                "type": "A359",
                "kind": "heavy",
                "mil": False,
                "biz": False,
                "ga": False,
                "lat": 40.7100,
                "lon": -74.0000,
                "alt": 6500,
                "ground": False,
                "gs": 260,
                "track": 90,
                "vrate": 1200,
                "d_home": 1.1,
                "min_d_mi": 1.1,
                "closest_at": now - 600,
                "last_at": now - 540,
                "active": False,
                "live": False,
                "owner": None,
                "route": {"from": "JFK", "to": "CDG"},
            },
        ],
        "watched": [
            {
                "id": "abcd1234",
                "query": "AA1315",
                "label": "Mom",
                "callsign": "AAL1315",
                "hex": "A12345",
                "status": "landing",
                "message": "On final for JFK",
                "eta_min": 7,
                "leave_by": "18:55",
                "leave_in_min": 0,
                "drive_min": 32,
                "baggage_min": 20,
                "alt": 4200,
                "gs": 215,
                "d_home": 0.8,
                "route": {"from": "ORD", "to": "JFK"},
                "owner": None,
                "stale": False,
            },
        ],
    }


def _sample_airspace_payload():
    # Outer square covers (-74.1, 40.6) .. (-73.9, 40.8); hole excludes (-74.05, 40.75) .. (-74.02, 40.78)
    outer = [[-74.1, 40.6], [-73.9, 40.6], [-73.9, 40.8], [-74.1, 40.8], [-74.1, 40.6]]
    hole = [[-74.05, 40.75], [-74.02, 40.75], [-74.02, 40.78], [-74.05, 40.78], [-74.05, 40.75]]
    other = [[-73.5, 40.6], [-73.4, 40.6], [-73.4, 40.7], [-73.5, 40.7], [-73.5, 40.6]]
    return {
        "type": "FeatureCollection",
        "coverage": "us",
        "status": "ok",
        "stale": False,
        "partial": False,
        "features": [
            {
                "type": "Feature",
                "id": "class:jfk-b",
                "geometry": {"type": "Polygon", "coordinates": [outer, hole]},
                "properties": {
                    "kind": "class_b",
                    "name": "NEW YORK CLASS B",
                    "floor": {"value": 0, "unit": "FT", "ref": "SFC", "text": "Surface"},
                    "ceiling": {"value": 7000, "unit": "FT", "ref": "MSL", "text": "7,000 ft MSL"},
                    "times": "Continuous",
                    "agency": "NEW YORK TRACON",
                    "rules": "Busiest airport airspace. ATC clearance required.",
                    "drone_note": "Drones need LAANC approval.",
                },
            },
            {
                "type": "Feature",
                "id": "class:far-d",
                "geometry": {"type": "Polygon", "coordinates": [other]},
                "properties": {
                    "kind": "class_d",
                    "name": "FAR AWAY CLASS D",
                    "floor": {"text": "Surface"},
                    "ceiling": {"text": "2,500 ft MSL"},
                    "times": "0700-2200 local",
                    "agency": "TOWER",
                    "rules": "Two-way radio required.",
                },
            },
        ],
    }


def _sample_satellites():
    # Offline ISS orbital elements (public NORAD 25544-like LEO orbit, epoch 2026-12-14T00:00:00Z)
    return {
        "ok": True,
        "source": "test",
        "fetched_at": 1_765_670_400.0,
        "stale": False,
        "satellites": [
            {
                "id": 25544,
                "name": "ISS",
                "full_name": "International Space Station",
                "kind": "station",
                "color": "#5ef2d6",
                "priority": 1,
                "epoch": "2026-12-14T00:00:00Z",
                "inclination": 51.64,
                "ra_of_asc_node": 120.0,
                "eccentricity": 0.0005,
                "arg_of_pericenter": 45.0,
                "mean_anomaly": 10.0,
                "mean_motion": 15.50,
                "mean_motion_dot": 0.0001,
            },
        ],
    }


def _verify_png_bytes(png_bytes, expected_w, expected_h):
    assert png_bytes[:8] == b"\x89PNG\r\n\x1a\n", "Bad PNG signature"
    pos = 8
    ihdr_seen = False
    iend_seen = False
    idat_parts = []
    while pos < len(png_bytes):
        length = struct.unpack(">I", png_bytes[pos:pos + 4])[0]
        tag = png_bytes[pos + 4:pos + 8]
        data = png_bytes[pos + 8:pos + 8 + length]
        crc = struct.unpack(">I", png_bytes[pos + 8 + length:pos + 12 + length])[0]
        assert (zlib.crc32(tag + data) & 0xFFFFFFFF) == crc, f"CRC mismatch on {tag}"
        if tag == b"IHDR":
            w, h, bit_depth, col_type = struct.unpack(">IIBB", data[:10])
            assert (w, h, bit_depth, col_type) == (expected_w, expected_h, 8, 2)
            ihdr_seen = True
        elif tag == b"IDAT":
            idat_parts.append(data)
        elif tag == b"IEND":
            iend_seen = True
        pos += 12 + length
    assert ihdr_seen and iend_seen and idat_parts
    raw = zlib.decompress(b"".join(idat_parts))
    assert len(raw) == (expected_w * 3 + 1) * expected_h


def _sample_weather_bundle(ap="JFK"):
    return {
        "ok": True,
        "weather_ok": True,
        "weather_stale": False,
        "weather": {
            "temp_f": 34.0, "temp_c": 1.1, "feels_like_f": 28.0, "feels_like_c": -2.2,
            "dew_point_f": 20.0, "dew_point_c": -6.7, "humidity_pct": 55,
            "cloud_cover_pct": 10, "cloud_low_pct": 0, "cloud_mid_pct": 4, "cloud_high_pct": 10,
            "visibility_mi": 10.0, "visibility_km": 16.1, "wind_mph": 8.0, "wind_kmh": 12.9,
            "gusts_mph": 12.0, "gusts_kmh": 19.3, "precip_mm": 0.0, "precip_in": 0.0,
            "weather_code": 1, "condition": "Mainly clear", "hourly": [],
        },
        "stargazing": {
            "rating": "excellent", "label": "Excellent viewing", "score": 92,
            "dew_risk": False, "breezy": False, "summary": "10% clouds, 10 mi vis",
            "best_window": None,
            "gear": ["Binoculars or telescope + red-light headlamp", "Heavy winter coat, beanie & gloves"],
        },
        "alerts": [
            {"id": "nws-1", "source": "nws", "severity": "Moderate", "event": "Wind Advisory", "headline": "Wind Advisory until midnight"},
            {"id": "faa-gdp-JFK", "source": "faa", "severity": "Moderate", "event": f"{ap} Ground Delay", "headline": f"{ap} Ground Delay: avg 30 min (wind)"},
        ],
        "nws_alerts": [{"id": "nws-1", "source": "nws", "severity": "Moderate", "event": "Wind Advisory", "headline": "Wind Advisory until midnight"}],
        "nws_supported": True,
        "faa_airport": ap,
        "faa_alerts": [{"id": "faa-gdp-JFK", "source": "faa", "severity": "Moderate", "event": f"{ap} Ground Delay", "headline": f"{ap} Ground Delay: avg 30 min (wind)"}],
        "updated_at": 1_765_670_400,
    }


def _sample_airport_wait(ap="JFK"):
    return {
        "ok": True,
        "supported": True,
        "airport": ap,
        "source": f"Port Authority ({ap}) live checkpoints",
        "official_url": "https://www.jfkairport.com/",
        "summary": {
            "general_min": 8, "general_max": 18, "precheck_min": 3, "precheck_max": 6,
            "open_checkpoints": 4, "total_checkpoints": 5, "level": "moderate",
            "display": "8–18 min general · 3–6 min PreCheck",
        },
        "terminals": [
            {"terminal": "Terminal 4", "general_min": 12, "general_max": 18, "precheck_min": 4, "precheck_max": 6, "open_count": 2, "total_count": 2, "checkpoints": []},
        ],
        "faa_alerts": [{"id": f"faa-gdp-{ap}", "source": "faa", "severity": "Moderate", "event": f"{ap} Ground Delay", "headline": f"{ap} Ground Delay: avg 30 min (wind)"}],
        "faa_ok": True,
        "updated_at": 1_765_670_400,
        "stale": False,
    }


def _make_provider(state=None, airspace_on=True, airspace_payload=None, wx_stations=None, satellites=None, hydrate_fn=None, now_s=None, base_url="https://radar.example", read_only=False):
    st = _sample_state() if state is None else state
    wx_map = (
        {"KJFK": {"station": "KJFK", "flt": "VFR", "temp_f": 64, "wind": "220° 11 kt", "vis": "10 SM", "clouds": "FEW 4,500 ft"}}
        if wx_stations is None
        else wx_stations
    )
    air = _sample_airspace_payload() if airspace_payload is None else airspace_payload
    sats = _sample_satellites() if satellites is None else satellites
    watch_store = [{"id": "w1", "query": "AAL1315", "label": "Mom", "added": 1700000000}]

    def _watch(ident, lbl=""):
        q = re.sub(r"[^A-Z0-9]", "", ident.upper())
        if not re.fullmatch(r"[A-Z0-9]{2,12}", q):
            raise ValueError("invalid flight identifier")
        nonlocal watch_store
        watch_store = [x for x in watch_store if x["query"] != q]
        item = {"id": f"id{len(watch_store)+1}", "query": q, "label": lbl[:40], "added": 1700000100}
        watch_store.append(item)
        return item, list(watch_store)

    def _unwatch(ident):
        nonlocal watch_store
        low = ident.strip().lower()
        q = re.sub(r"[^A-Z0-9]", "", ident.upper())
        kept, rem = [], []
        for x in watch_store:
            if x["id"].lower() == low or x["query"].upper() == q or (x.get("label") and x["label"].lower() == low):
                rem.append(x)
            else:
                kept.append(x)
        watch_store = kept
        return rem, list(watch_store)

    prov = {
        "get_state": lambda: st,
        "get_track": lambda hx: {
            "hex": hx,
            "trail": [[40.73, -74.02, 5100, 100.0], [40.72, -73.995, 4200, 160.0]],
            "route": {"from": "ORD", "to": "JFK"},
            "route_pts": [
                {"code": "ORD", "name": "Chicago O'Hare", "city": "Chicago", "lat": 41.97, "lon": -87.9},
                {"code": "JFK", "name": "JFK Intl", "city": "New York", "lat": 40.64, "lon": -73.78},
            ],
            "owner": {"name": "American Airlines"},
        } if hx == "A12345" else {"hex": hx, "trail": [], "route": None, "route_pts": [], "owner": None},
        "get_wx_stations": lambda: wx_map,
        "get_home": lambda: st["home"],
        "get_satellites": lambda: sats,
        "get_weather": lambda ap="": _sample_weather_bundle(ap or "JFK"),
        "get_airport_wait": lambda ap="": _sample_airport_wait(ap or "JFK"),
        "get_aviation_weather": lambda ap="", rad=75.0: {
            "ok": True,
            "icao": f"K{ap or 'JFK'}",
            "taf": {
                "icao": f"K{ap or 'JFK'}", "name": "JFK Intl",
                "valid_from_utc": "2026-12-20T18:00:00Z", "valid_to_utc": "2026-12-21T24:00:00Z",
                "raw": "TAF KJFK 201735Z 2018/2124 22012KT P6SM SCT040",
                "periods": [{"from_utc": "2026-12-20T18:00:00Z", "change": "BASE", "wind": "220° 12 kt", "visibility": "6+ SM", "clouds": "SCT 4,000 ft", "weather": ""}],
            },
            "taf_ok": True,
            "radius_mi": rad,
            "pirep_count": 1,
            "turbulence_reports": 1,
            "icing_reports": 0,
            "urgent_reports": 0,
            "pireps": [{"time_utc": "2026-12-20T17:45:00Z", "urgent": False, "aircraft_type": "B738", "altitude_ft": 12000, "turbulence": "MOD CHOP", "icing": None, "weather": None, "raw": "JFK UA /OV JFK/FL120/TP B738/TB MOD CHOP"}],
        },
        "get_daily_stats": lambda hrs=24: {
            "window_hours": hrs, "radius_mi": 3.5, "total_passes": 42, "unique_aircraft": 38,
            "by_category": {"commercial": 30, "private": 5, "military": 2, "helicopter": 3, "ga": 2},
            "lowest_pass": {"callsign": "N123HE", "model": "Bell 407", "alt_ft": 850, "gs_kt": 115, "min_distance_mi": 0.4},
            "fastest_pass": {"callsign": "AAL1315", "model": "Boeing 737-800", "alt_ft": 36000, "gs_kt": 540, "min_distance_mi": 1.8},
            "closest_pass": {"callsign": "N123HE", "model": "Bell 407", "alt_ft": 850, "gs_kt": 115, "min_distance_mi": 0.4},
            "top_airlines": [{"airline": "American Airlines", "passes": 14}],
            "top_models": [{"model": "Boeing 737-800", "passes": 10}],
            "notable_passes": [],
        },
        "is_read_only": lambda: read_only,
        "watch_flight": _watch,
        "unwatch_flight": _unwatch,
        "get_base_url": lambda: base_url,
        "airspace_enabled": lambda: airspace_on,
        "get_airspace": lambda bbox: air,
    }
    if hydrate_fn is not None:
        prov["hydrate_flight"] = hydrate_fn
    if now_s is not None:
        prov["get_now"] = lambda: now_s
    return prov


class McpProtocolAndToolsTests(unittest.TestCase):
    def test_bearer_token_validation(self):
        self.assertTrue(mcp_server.check_bearer_token(None, ""))
        self.assertTrue(mcp_server.check_bearer_token("Bearer secret-123", "secret-123"))
        self.assertTrue(mcp_server.check_bearer_token("bearer secret-123", "secret-123"))
        self.assertFalse(mcp_server.check_bearer_token("", "secret-123"))
        self.assertFalse(mcp_server.check_bearer_token("Basic secret-123", "secret-123"))
        self.assertFalse(mcp_server.check_bearer_token("Bearer wrong", "secret-123"))
        self.assertFalse(mcp_server.check_bearer_token("Bearer ", "secret-123"))

    def test_initialize_ping_notifications_and_errors(self):
        prov = _make_provider()
        st, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}},
            prov,
        )
        self.assertEqual(st, 200)
        self.assertEqual(resp["result"]["protocolVersion"], "2025-03-26")
        self.assertEqual(resp["result"]["serverInfo"]["name"], "overmyhouse")
        self.assertIn("tools", resp["result"]["capabilities"])

        # Fallback for unknown future/past version
        st, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": "init-2", "method": "initialize", "params": {"protocolVersion": "2099-01-01"}},
            prov,
        )
        self.assertEqual(st, 200)
        self.assertEqual(resp["result"]["protocolVersion"], mcp_server.DEFAULT_PROTOCOL_VERSION)

        # Notification -> 202, no body
        st, resp = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "method": "notifications/initialized"}, prov)
        self.assertEqual(st, 202)
        self.assertIsNone(resp)

        # Ping
        st, resp = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 2, "method": "ping"}, prov)
        self.assertEqual(st, 200)
        self.assertEqual(resp["result"], {})

        # Unknown method
        st, resp = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 3, "method": "nope/foo"}, prov)
        self.assertEqual(st, 200)
        self.assertEqual(resp["error"]["code"], -32601)

        # Invalid request shapes
        for bad in ([1, 2], {"jsonrpc": "1.0", "id": 1, "method": "ping"}, {"jsonrpc": "2.0", "id": True, "method": "ping"}):
            st, resp = mcp_server.handle_jsonrpc(bad, prov)
            self.assertEqual(st, 400)
            self.assertEqual(resp["error"]["code"], -32600)

    def test_tools_list_schemas(self):
        # Full read+write mode lists all 14 tools
        st, resp = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, _make_provider(read_only=False))
        self.assertEqual(st, 200)
        tools = resp["result"]["tools"]
        names = [t["name"] for t in tools]
        self.assertEqual(names, [
            "get_overhead_flights",
            "search_aircraft",
            "get_flight_details",
            "get_watched_flights",
            "get_airport_status",
            "get_airspace_at_point",
            "get_sky_tonight",
            "get_radar_snapshot",
            "get_weather_and_alerts",
            "get_airport_wait_times",
            "get_drive_time",
            "get_recent_overhead",
            "get_daily_stats",
            "get_aviation_weather",
            "watch_flight",
            "unwatch_flight",
        ])
        for t in tools:
            self.assertEqual(t["inputSchema"]["type"], "object")
            self.assertEqual(t["outputSchema"]["type"], "object")
            if t["name"] == "get_radar_snapshot":
                self.assertEqual(t["_meta"]["ui"]["resourceUri"], "ui://overmyhouse/radar")
            elif t["name"] == "get_overhead_flights":
                self.assertNotIn("_meta", t)
            if t["name"] in ("watch_flight", "unwatch_flight"):
                self.assertFalse(t["annotations"]["readOnlyHint"])
            else:
                self.assertTrue(t["annotations"]["readOnlyHint"])

        # Read-only mode omits write tools from tools/list
        st2, resp2 = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, _make_provider(read_only=True))
        self.assertEqual(st2, 200)
        ro_names = [t["name"] for t in resp2["result"]["tools"]]
        self.assertNotIn("watch_flight", ro_names)
        self.assertNotIn("unwatch_flight", ro_names)
        self.assertEqual(len(ro_names), 14)

    def test_get_overhead_flights(self):
        st, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": {"name": "get_overhead_flights", "arguments": {"limit": 5}}},
            _make_provider(),
        )
        self.assertEqual(st, 200)
        res = resp["result"]
        self.assertFalse(res["isError"])
        sc = res["structuredContent"]
        self.assertEqual(sc["current_count"], 2)
        self.assertEqual([a["callsign"] for a in sc["current_overhead"]], ["N404TD", "AAL1315"])
        self.assertEqual(sc["recent_count"], 2)
        self.assertIn("Helicopter Flight Services", res["content"][0]["text"])

        # Bad radius_mi returns isError=True (not crash)
        st, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": {"name": "get_overhead_flights", "arguments": {"radius_mi": True}}},
            _make_provider(),
        )
        self.assertEqual(st, 200)
        self.assertTrue(resp["result"]["isError"])

    def test_search_aircraft_filters(self):
        prov = _make_provider()

        def call(args):
            _, r = mcp_server.handle_jsonrpc(
                {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "search_aircraft", "arguments": args}},
                prov,
            )
            return r["result"]

        # Military filter
        r = call({"category": "military"})
        self.assertFalse(r["isError"])
        self.assertEqual([a["callsign"] for a in r["structuredContent"]["aircraft"]], ["RCH401"])

        # Helicopter filter
        r = call({"category": "heli"})
        self.assertEqual([a["callsign"] for a in r["structuredContent"]["aircraft"]], ["N404TD"])

        # Ground private/emergency aircraft excluded unless include_ground=True
        r = call({"category": "emergency"})
        self.assertEqual(r["structuredContent"]["total_matches"], 0)
        r = call({"category": "emergency", "include_ground": True})
        self.assertEqual([a["callsign"] for a in r["structuredContent"]["aircraft"]], ["N550PJ"])

        # Query matches owner name
        r = call({"query": "air force"})
        self.assertEqual([a["hex"] for a in r["structuredContent"]["aircraft"]], ["AE0001"])

        # Altitude band
        r = call({"min_alt_ft": 3000, "max_alt_ft": 10000})
        self.assertEqual([a["callsign"] for a in r["structuredContent"]["aircraft"]], ["AAL1315"])

        # Plain-English airline and aircraft model search + enrichment
        r = call({"query": "American Airlines"})
        self.assertEqual([a["callsign"] for a in r["structuredContent"]["aircraft"]], ["AAL1315"])
        ac = r["structuredContent"]["aircraft"][0]
        self.assertEqual(ac["airline"], "American Airlines")
        self.assertEqual(ac["model"], "Boeing 737-800")
        self.assertEqual(ac["hub_approach"]["eta_touchdown_min"], 7)
        self.assertEqual(ac["hub_approach"]["eta_basis"], "runway_touchdown_excluding_taxi")

        r = call({"query": "Globemaster"})
        self.assertEqual([a["callsign"] for a in r["structuredContent"]["aircraft"]], ["RCH401"])

        # Invalid category
        r = call({"category": "submarines"})
        self.assertTrue(r["isError"])

    def test_get_flight_details_on_demand_hydration(self):
        calls = []

        def fake_hydrate(hx, cs, reg, lat, lon):
            calls.append((hx, cs, reg))
            return True

        prov = _make_provider(hydrate_fn=fake_hydrate)
        # A12345 has owner=None in state -> triggers hydration once
        _, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_flight_details", "arguments": {"identifier": "AAL1315"}}},
            prov,
        )
        res = resp["result"]
        self.assertFalse(res["isError"])
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][:2], ("A12345", "AAL1315"))
        self.assertTrue(res["structuredContent"]["aircraft"]["hydrated_on_demand"])
        self.assertEqual(res["structuredContent"]["aircraft"]["ui_url"], "https://radar.example/?view=map&r=25")
        self.assertIn("runway touchdown ETA ~7 min (excludes taxi-in)", res["content"][0]["text"])

        # A77777 already has both route and owner populated -> skips hydration
        calls.clear()
        _, resp2 = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_flight_details", "arguments": {"identifier": "N550PJ"}}},
            prov,
        )
        self.assertFalse(resp2["result"]["isError"])
        self.assertEqual(len(calls), 0)

    def test_get_sky_tonight_astronomy_and_satellites(self):
        # Dec 14, 2026 03:00 UTC (~10:00 PM EST in NYC): Geminids peak night, dark sky!
        dec14_utc = 1_797_217_200.0
        prov = _make_provider(now_s=dec14_utc)
        st, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_sky_tonight", "arguments": {"hours": 24}}},
            prov,
        )
        self.assertEqual(st, 200)
        res = resp["result"]
        self.assertFalse(res["isError"])
        sc = res["structuredContent"]
        self.assertTrue(sc["sun"]["phase"]["dark"])
        self.assertIn("phase_name", sc["moon"])
        self.assertEqual(len(sc["planets"]), 5)
        self.assertTrue(sc["satellite_catalog_ok"])
        self.assertGreaterEqual(len(sc["satellite_passes"]), 1)
        self.assertEqual(sc["ui_url"], "https://radar.example/?view=sky")
        self.assertEqual(sc["stargazing"]["rating"], "excellent")
        self.assertIn("Recommended gear:", res["content"][0]["text"])

        # Geminids should be peak on Dec 14
        gem = [sh for sh in sc["meteor_showers"] if sh["id"] == "geminids"]
        self.assertEqual(len(gem), 1)
        self.assertEqual(gem[0]["status"], "peak")
        self.assertIn("Geminids", res["content"][0]["text"])

        # Polaris sanity check from NYC (~40.7N -> el ~40-42 deg, az ~358-2 deg)
        pol_az, pol_el = mcp_sky.ra_dec_to_az_el(2.530 * 15.0, 89.264, 40.7128, -74.0060, mcp_sky._to_days(dec14_utc))
        self.assertTrue(pol_az < 3.0 or pol_az > 357.0)
        self.assertTrue(39.0 < pol_el < 43.0)

        # Invalid hours returns isError=True
        _, bad = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_sky_tonight", "arguments": {"hours": "abc"}}},
            prov,
        )
        self.assertTrue(bad["result"]["isError"])

    def test_step3_weather_wait_drive_recent_and_watch_tools(self):
        prov = _make_provider(read_only=False)

        # get_weather_and_alerts
        _, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_weather_and_alerts", "arguments": {"airport": "DFW"}}},
            prov,
        )
        res = resp["result"]
        self.assertFalse(res["isError"])
        self.assertEqual(res["structuredContent"]["faa_airport"], "DFW")
        self.assertIn("Gear checklist:", res["content"][0]["text"])

        # get_airport_wait_times
        _, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_airport_wait_times", "arguments": {"airport": "JFK"}}},
            prov,
        )
        res = resp["result"]
        self.assertFalse(res["isError"])
        self.assertEqual(res["structuredContent"]["summary"]["general_min"], 8)
        self.assertIn("Terminal 4", res["content"][0]["text"])

        # get_drive_time & get_recent_overhead
        _, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "get_drive_time", "arguments": {}}},
            prov,
        )
        self.assertFalse(resp["result"]["isError"])
        self.assertTrue(resp["result"]["structuredContent"]["configured"])

        _, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "get_recent_overhead", "arguments": {"limit": 5}}},
            prov,
        )
        self.assertFalse(resp["result"]["isError"])
        self.assertEqual(resp["result"]["structuredContent"]["shown"], 2)

        # watch_flight + unwatch_flight
        _, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "watch_flight", "arguments": {"identifier": "DAL200", "label": "Dad"}}},
            prov,
        )
        self.assertFalse(resp["result"]["isError"])
        self.assertEqual(resp["result"]["structuredContent"]["added"]["query"], "DAL200")
        self.assertEqual(resp["result"]["structuredContent"]["watched_count"], 2)

        _, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "unwatch_flight", "arguments": {"identifier": "Dad"}}},
            prov,
        )
        self.assertFalse(resp["result"]["isError"])
        self.assertEqual(resp["result"]["structuredContent"]["watched_count"], 1)

        # Read-only mode blocks watch_flight & unwatch_flight
        ro_prov = _make_provider(read_only=True)
        for tool_name in ("watch_flight", "unwatch_flight"):
            _, r = mcp_server.handle_jsonrpc(
                {"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": tool_name, "arguments": {"identifier": "DAL200"}}},
                ro_prov,
            )
            self.assertTrue(r["result"]["isError"])
            self.assertIn("Read-only", r["result"]["content"][0]["text"].replace("READ_ONLY", "Read-only"))

    def test_mcp_resources_and_prompts(self):
        prov = _make_provider()

        # initialize advertises tools, resources, prompts
        _, init_r = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}, prov)
        caps = init_r["result"]["capabilities"]
        self.assertIn("resources", caps)
        self.assertIn("prompts", caps)

        # resources/list & resources/templates/list
        _, rlist = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 2, "method": "resources/list"}, prov)
        uris = [r["uri"] for r in rlist["result"]["resources"]]
        self.assertIn("overmyhouse://status/summary", uris)
        self.assertIn("overmyhouse://radar/latest.png", uris)
        self.assertIn("overmyhouse://alerts/active", uris)

        _, tlist = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 3, "method": "resources/templates/list"}, prov)
        self.assertEqual(tlist["result"]["resourceTemplates"][0]["uriTemplate"], "overmyhouse://flight/{identifier}")

        # resources/read for markdown, json, png blob, and template URI
        _, s_read = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 4, "method": "resources/read", "params": {"uri": "overmyhouse://status/summary"}},
            prov,
        )
        self.assertEqual(s_read["result"]["contents"][0]["mimeType"], "text/markdown")
        self.assertIn("# OverMyHouse Live Summary", s_read["result"]["contents"][0]["text"])

        _, png_read = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 5, "method": "resources/read", "params": {"uri": "overmyhouse://radar/latest.png"}},
            prov,
        )
        self.assertEqual(png_read["result"]["contents"][0]["mimeType"], "image/png")
        _verify_png_bytes(base64.b64decode(png_read["result"]["contents"][0]["blob"]), 640, 640)

        _, flt_read = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 6, "method": "resources/read", "params": {"uri": "overmyhouse://flight/AAL1315"}},
            prov,
        )
        flt_json = json.loads(flt_read["result"]["contents"][0]["text"])
        self.assertTrue(flt_json["found"])
        self.assertEqual(flt_json["aircraft"]["callsign"], "AAL1315")

        # Unknown resource -> -32002
        _, bad_r = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 7, "method": "resources/read", "params": {"uri": "overmyhouse://nope"}},
            prov,
        )
        self.assertEqual(bad_r["error"]["code"], -32002)

        # prompts/list & prompts/get
        _, plist = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 8, "method": "prompts/list"}, prov)
        pnames = [p["name"] for p in plist["result"]["prompts"]]
        self.assertEqual(pnames, ["pickup_check", "dropoff_check", "loud_plane_check", "sky_briefing", "rare_traffic_scan", "hub_traffic_report"])

        _, pget = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 9, "method": "prompts/get", "params": {"name": "dropoff_check", "arguments": {"airport": "DFW", "terminal": "Terminal D"}}},
            prov,
        )
        self.assertIn("get_airport_wait_times", pget["result"]["messages"][0]["content"]["text"])
        self.assertIn("Terminal D", pget["result"]["messages"][0]["content"]["text"])

        # pickup_check missing required flight -> -32602
        _, bad_p = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 10, "method": "prompts/get", "params": {"name": "pickup_check", "arguments": {}}},
            prov,
        )
        self.assertEqual(bad_p["error"]["code"], -32602)

    def test_step4_mcp_app_widget_daily_stats_avwx_and_completions(self):
        prov = _make_provider()

        # initialize advertises completions capability
        _, init_r = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}, prov)
        self.assertIn("completions", init_r["result"]["capabilities"])

        # ui://overmyhouse/radar MCP App widget resource (safe DOM rendering + source/URL validation)
        _, ui_r = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 2, "method": "resources/read", "params": {"uri": "ui://overmyhouse/radar"}},
            prov,
        )
        c0 = ui_r["result"]["contents"][0]
        self.assertEqual(c0["mimeType"], "text/html;profile=mcp-app")
        self.assertIn("ui/notifications/tool-result", c0["text"])
        self.assertIn("ev.source !== window.parent", c0["text"])
        self.assertIn("/^https?:\\/\\//i", c0["text"])
        self.assertIn(
            '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; form-action \'none\'; base-uri \'none\'">',
            c0["text"],
        )
        self.assertNotIn("innerHTML", c0["text"])
        self.assertIn("AAL1315", c0["text"])

        # get_daily_stats tool & overmyhouse://stats/daily resource
        _, ds_r = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "get_daily_stats", "arguments": {"hours": 12}}},
            prov,
        )
        self.assertFalse(ds_r["result"]["isError"])
        self.assertEqual(ds_r["result"]["structuredContent"]["total_passes"], 42)
        self.assertIn("American Airlines (14)", ds_r["result"]["content"][0]["text"])

        _, ds_res = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 4, "method": "resources/read", "params": {"uri": "overmyhouse://stats/daily"}},
            prov,
        )
        self.assertEqual(json.loads(ds_res["result"]["contents"][0]["text"])["unique_aircraft"], 38)

        # get_aviation_weather (TAF + PIREPs)
        _, av_r = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "get_aviation_weather", "arguments": {"airport": "DFW", "radius_mi": 60}}},
            prov,
        )
        self.assertFalse(av_r["result"]["isError"])
        self.assertEqual(av_r["result"]["structuredContent"]["turbulence_reports"], 1)
        self.assertIn("MOD CHOP", av_r["result"]["content"][0]["text"])

        # completions/complete for flight identifier & airport code
        _, cmp1 = mcp_server.handle_jsonrpc(
            {
                "jsonrpc": "2.0", "id": 6, "method": "completions/complete",
                "params": {
                    "ref": {"type": "ref/resource", "uri": "overmyhouse://flight/{identifier}"},
                    "argument": {"name": "identifier", "value": "AAL"},
                },
            },
            prov,
        )
        self.assertIn("AAL1315", cmp1["result"]["completion"]["values"])

        _, cmp2 = mcp_server.handle_jsonrpc(
            {
                "jsonrpc": "2.0", "id": 7, "method": "completions/complete",
                "params": {
                    "ref": {"type": "ref/prompt", "name": "dropoff_check"},
                    "argument": {"name": "airport", "value": "D"},
                },
            },
            prov,
        )
        vals2 = cmp2["result"]["completion"]["values"]
        self.assertIn("DFW", vals2)
        self.assertIn("DCA", vals2)

    def test_get_radar_snapshot_png_focus_and_empty_scope(self):
        prov = _make_provider()
        st, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
             "params": {"name": "get_radar_snapshot", "arguments": {"radius_mi": 20, "focus": "AAL1315", "size_px": 512}}},
            prov,
        )
        self.assertEqual(st, 200)
        res = resp["result"]
        self.assertFalse(res["isError"])
        # Content has image block followed by text block
        self.assertEqual(len(res["content"]), 2)
        img_block, txt_block = res["content"][0], res["content"][1]
        self.assertEqual(img_block["type"], "image")
        self.assertEqual(img_block["mimeType"], "image/png")
        png_bytes = base64.b64decode(img_block["data"])
        _verify_png_bytes(png_bytes, 512, 512)
        self.assertEqual(txt_block["type"], "text")
        self.assertIn("AAL1315", txt_block["text"])
        self.assertIn("https://radar.example/?view=map&r=20", txt_block["text"])

        sc = res["structuredContent"]
        self.assertEqual(sc["width_px"], 512)
        self.assertEqual(sc["plotted_aircraft"], 3)  # 3 airborne (N550PJ on ground excluded)
        self.assertTrue(sc["focus_found"])
        self.assertEqual(sc["focus_aircraft"]["callsign"], "AAL1315")

        # Empty scope still renders a valid PNG cleanly
        empty_state = {**_sample_state(), "aircraft": [], "hub": None, "dfw_flow": None}
        empty_png, meta = mcp_snapshot.render_radar_png(empty_state, radius_mi=15, size_px=480)
        _verify_png_bytes(empty_png, 480, 480)
        self.assertEqual(meta["plotted_aircraft"], 0)

        # Invalid radius_mi returns isError=True
        _, bad = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
             "params": {"name": "get_radar_snapshot", "arguments": {"radius_mi": 999}}},
            prov,
        )
        self.assertTrue(bad["result"]["isError"])

    def test_get_flight_details_live_recent_and_missing(self):
        prov = _make_provider()

        def call(ident):
            _, r = mcp_server.handle_jsonrpc(
                {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_flight_details", "arguments": {"identifier": ident}}},
                prov,
            )
            return r["result"]

        # Live lookup by callsign with track enrichment
        r = call("aal1315")
        self.assertFalse(r["isError"])
        ac = r["structuredContent"]["aircraft"]
        self.assertEqual(ac["source"], "live")
        self.assertEqual(ac["owner"]["name"], "American Airlines")
        self.assertEqual(ac["track_points"], 2)
        self.assertEqual(ac["track_alt_start_ft"], 5100)
        self.assertIsNotNone(ac["bearing_deg"])
        self.assertIsNotNone(ac["elevation_deg"])

        # Fallback to recent overhead pass (no longer live)
        r = call("DAL202")
        self.assertTrue(r["structuredContent"]["found"])
        self.assertEqual(r["structuredContent"]["aircraft"]["source"], "recent_overhead")

        # Missing aircraft
        r = call("ZZZZZZ")
        self.assertFalse(r["isError"])
        self.assertFalse(r["structuredContent"]["found"])

        # Empty identifier
        r = call("   ")
        self.assertTrue(r["isError"])

    def test_get_watched_and_airport_status(self):
        prov = _make_provider()
        _, rw = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_watched_flights", "arguments": {}}},
            prov,
        )
        sc = rw["result"]["structuredContent"]
        self.assertEqual(sc["count"], 1)
        self.assertEqual(sc["watched"][0]["leave_by"], "18:55")
        self.assertIn("Mom", rw["result"]["content"][0]["text"])

        _, ra = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_airport_status", "arguments": {}}},
            prov,
        )
        asc = ra["result"]["structuredContent"]
        self.assertEqual(asc["hub"]["code"], "JFK")
        self.assertEqual(asc["approaching_count"], 1)
        self.assertEqual(asc["airborne_count"], 3)
        self.assertIn("VFR, 64F, wind 220° 11 kt, vis 10 SM", ra["result"]["content"][0]["text"])

    def test_get_airspace_at_point_polygon_hole_and_bounds(self):
        prov = _make_provider()

        def call(args, p=prov):
            _, r = mcp_server.handle_jsonrpc(
                {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_airspace_at_point", "arguments": args}},
                p,
            )
            return r["result"]

        # Default home point (40.7128, -74.0060) is inside NEW YORK CLASS B, outside FAR AWAY CLASS D
        r = call({})
        self.assertFalse(r["isError"])
        sc = r["structuredContent"]
        self.assertEqual(sc["count"], 1)
        self.assertEqual(sc["zones"][0]["name"], "NEW YORK CLASS B")
        self.assertEqual(sc["zones"][0]["altitude"], "Surface to 7,000 ft MSL")
        self.assertIn("Informational only", sc["disclaimer"])

        # Point inside the interior hole of the polygon must NOT match
        r = call({"lat": 40.765, "lon": -74.035})
        self.assertEqual(r["structuredContent"]["count"], 0)

        # Reject point > 3 degrees from home (anti-scraper bound)
        r = call({"lat": 34.0, "lon": -118.0})
        self.assertTrue(r["isError"])
        self.assertIn("within 3 degrees", r["content"][0]["text"])

        # Disabled airspace
        r = call({}, p=_make_provider(airspace_on=False))
        self.assertFalse(r["isError"])
        self.assertFalse(r["structuredContent"]["enabled"])

        # Non-US coverage
        r = call({}, p=_make_provider(airspace_payload={"coverage": "none", "status": "ok", "features": []}))
        self.assertIn("US only", r["content"][0]["text"])


class McpHttpIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._td = tempfile.TemporaryDirectory(prefix="omh-mcp-http-")
        cls._saved_env = {k: os.environ.get(k) for k in ("HOME_LAT", "HOME_LON", "DATA_DIR", "HOME_AIRPORT_CODE", "MCP_ENABLED", "MCP_TOKEN", "READ_ONLY", "DEMO_MODE")}
        os.environ["HOME_LAT"] = "40.7128"
        os.environ["HOME_LON"] = "-74.0060"
        os.environ["HOME_AIRPORT_CODE"] = "JFK"
        os.environ["DATA_DIR"] = cls._td.name
        os.environ["MCP_ENABLED"] = "0"
        os.environ["MCP_TOKEN"] = ""
        os.environ["READ_ONLY"] = "0"
        os.environ["DEMO_MODE"] = "0"
        import server as srv
        cls.srv = importlib.reload(srv)
        # Seed in-memory cache so build_state does not hit network
        st = _sample_state()
        with cls.srv.lock:
            cls.srv.cache["t"] = time.time()
            cls.srv.cache["ok"] = True
            cls.srv.cache["source"] = "test-feed"
            cls.srv.cache["aircraft"] = {a["hex"]: a for a in st["aircraft"]}
        cls.srv.wx["t"] = time.time()
        cls.srv.wx["stations"] = {
            "KJFK": {"station": "KJFK", "flt": "VFR", "temp_f": 64, "wind": "220° 11 kt", "vis": "10 SM", "clouds": "CLR"}
        }
        cls.httpd = cls.srv.ThreadingHTTPServer(("127.0.0.1", 0), cls.srv.H)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        for k, v in cls._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        cls._td.cleanup()

    def setUp(self):
        self.srv.MCP_ENABLED = False
        self.srv.MCP_TOKEN = ""
        self.srv.MCP_ALLOWED_HOSTS = ()
        self.srv.MCP_RATE_LIMITER.reset()
        self.srv.READ_ONLY = False
        self.srv.DEMO_MODE = False
        with self.srv.lock:
            self.srv.cache["t"] = time.time()

    def _req(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            hdrs = dict(headers or {})
            if body is not None and not isinstance(body, (bytes, bytearray)):
                body = json.dumps(body).encode("utf-8")
                hdrs.setdefault("Content-Type", "application/json")
            conn.request(method, path, body=body, headers=hdrs)
            resp = conn.getresponse()
            raw = resp.read()
            return resp.status, dict(resp.getheaders()), raw
        finally:
            conn.close()

    def test_disabled_by_default_and_forced_off_in_demo(self):
        st, _, _ = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"})
        self.assertEqual(st, 404)
        st, _, _ = self._req("GET", "/mcp")
        self.assertEqual(st, 404)

        self.srv.MCP_ENABLED = True
        self.srv.DEMO_MODE = True
        st, _, _ = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"})
        self.assertEqual(st, 404)

    def test_enabled_full_lifecycle_and_read_only_allowed(self):
        self.srv.MCP_ENABLED = True
        self.srv.READ_ONLY = True  # Read-only LAN kiosk should still allow read-only MCP

        # GET and DELETE -> 405 with Allow: POST
        st, hdrs, _ = self._req("GET", "/mcp")
        self.assertEqual(st, 405)
        self.assertEqual(hdrs.get("Allow"), "POST")
        st, _, _ = self._req("DELETE", "/mcp")
        self.assertEqual(st, 405)

        # Initialize
        st, hdrs, raw = self._req("POST", "/mcp", {
            "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}
        })
        self.assertEqual(st, 200)
        self.assertEqual(hdrs.get("MCP-Protocol-Version"), "2025-03-26")
        self.assertEqual(json.loads(raw)["result"]["serverInfo"]["name"], "overmyhouse")

        # Notification -> 202 empty body
        st, _, raw = self._req("POST", "/mcp", {"jsonrpc": "2.0", "method": "notifications/initialized"})
        self.assertEqual(st, 202)
        self.assertEqual(raw, b"")

        # Call get_overhead_flights live over HTTP
        st, _, raw = self._req("POST", "/mcp", {
            "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": {"name": "get_overhead_flights", "arguments": {}},
        })
        self.assertEqual(st, 200)
        data = json.loads(raw)["result"]
        self.assertFalse(data["isError"])
        self.assertGreaterEqual(data["structuredContent"]["current_count"], 2)

        # Call get_airport_status live over HTTP
        st, _, raw = self._req("POST", "/mcp", {
            "jsonrpc": "2.0", "id": 3, "method": "tools/call",
            "params": {"name": "get_airport_status", "arguments": {}},
        })
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(raw)["result"]["structuredContent"]["hub"]["code"], "JFK")

        # Call get_sky_tonight live over HTTP (seed satellite cache to stay offline)
        with self.srv.satellites_lib._lock:
            self.srv.satellites_lib._mem["loaded_disk"] = True
            self.srv.satellites_lib._mem["fetched_at"] = time.time()
            self.srv.satellites_lib._mem["satellites"] = _sample_satellites()["satellites"]
        st, _, raw = self._req("POST", "/mcp", {
            "jsonrpc": "2.0", "id": 4, "method": "tools/call",
            "params": {"name": "get_sky_tonight", "arguments": {"hours": 12}},
        })
        self.assertEqual(st, 200)
        sky_res = json.loads(raw)["result"]
        self.assertFalse(sky_res["isError"])
        self.assertEqual(len(sky_res["structuredContent"]["planets"]), 5)
        self.assertTrue(sky_res["structuredContent"]["ui_url"].endswith("/?view=sky"))

        # Call get_radar_snapshot live over HTTP -> valid PNG returned in MCP image block
        st, _, raw = self._req("POST", "/mcp", {
            "jsonrpc": "2.0", "id": 5, "method": "tools/call",
            "params": {"name": "get_radar_snapshot", "arguments": {"size_px": 480}},
        })
        self.assertEqual(st, 200)
        snap_res = json.loads(raw)["result"]
        self.assertFalse(snap_res["isError"])
        self.assertEqual(snap_res["content"][0]["type"], "image")
        self.assertEqual(snap_res["content"][0]["mimeType"], "image/png")
        _verify_png_bytes(base64.b64decode(snap_res["content"][0]["data"]), 480, 480)

    def test_bearer_token_origin_check_parse_error_and_size_cap(self):
        self.srv.MCP_ENABLED = True
        self.srv.MCP_TOKEN = "super-secret-mcp-token"

        # /healthz reports mcp_token_set=True without leaking token
        st, _, raw = self._req("GET", "/healthz")
        self.assertEqual(st, 200)
        self.assertNotIn(b"super-secret-mcp-token", raw)
        hz = json.loads(raw)
        self.assertTrue(hz["mcp_enabled"])
        self.assertTrue(hz["mcp_token_set"])

        # Missing / wrong token -> 401
        st, hdrs, _ = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"})
        self.assertEqual(st, 401)
        self.assertEqual(hdrs.get("WWW-Authenticate"), "Bearer")
        st, _, _ = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"}, {"Authorization": "Bearer wrong"})
        self.assertEqual(st, 401)

        # Cross-site browser Origin -> 403 (DNS rebinding protection)
        st, _, _ = self._req(
            "POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"},
            {"Authorization": "Bearer super-secret-mcp-token", "Origin": "https://evil.example"},
        )
        self.assertEqual(st, 403)

        # Matching Origin + valid token -> 200
        st, _, _ = self._req(
            "POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"},
            {"Authorization": "Bearer super-secret-mcp-token", "Origin": f"http://127.0.0.1:{self.port}"},
        )
        self.assertEqual(st, 200)

        # Invalid JSON -> 400 -32700
        st, _, raw = self._req(
            "POST", "/mcp", b"{not json",
            {"Authorization": "Bearer super-secret-mcp-token", "Content-Type": "application/json"},
        )
        self.assertEqual(st, 400)
        self.assertEqual(json.loads(raw)["error"]["code"], -32700)

        # Oversized payload -> clean 413 JSON response (no TCP reset)
        st, hdrs, raw = self._req(
            "POST", "/mcp", b"x" * (mcp_server.MAX_BODY_BYTES + 2048),
            {"Authorization": "Bearer super-secret-mcp-token", "Content-Type": "application/json"},
        )
        self.assertEqual(st, 413)
        self.assertIn("application/json", hdrs.get("Content-Type", ""))
        body_413 = json.loads(raw)
        self.assertEqual(body_413.get("error"), "payload too large")
        self.assertEqual(body_413.get("max_bytes"), mcp_server.MAX_BODY_BYTES)

    def test_host_header_validation_and_dns_rebinding_protection(self):
        # Unit checks on is_allowed_mcp_host
        ts_host = "radar.example." + "ts" + ".net"
        for ok_host in (
            "localhost", "localhost:8080", "app.localhost:8080",
            "127.0.0.1", "127.0.0.1:8795", "[::1]", "[::1]:8080",
            "10.0.0.5:8080", "172.16.1.2:8080",
            "100.64.0.1:8800", "100.100.100.100",
            "homebox.local:8080", f"{ts_host}:8800",
        ):
            self.assertTrue(mcp_server.is_allowed_mcp_host(ok_host), ok_host)

        for bad_host in ("", "evil.example", "evil.example:8080", "8.8.8.8", "100.128.0.1", "attacker.com"):
            self.assertFalse(mcp_server.is_allowed_mcp_host(bad_host), bad_host)

        allowed = mcp_server.parse_allowed_hosts("flights.example.org:443, *.trusted.example")
        self.assertTrue(mcp_server.is_allowed_mcp_host("flights.example.org", allowed_hosts=allowed))
        self.assertTrue(mcp_server.is_allowed_mcp_host("sub.trusted.example:8443", allowed_hosts=allowed))
        self.assertFalse(mcp_server.is_allowed_mcp_host("trusted.example", allowed_hosts=allowed))
        self.assertTrue(mcp_server.is_allowed_mcp_host("pub.example.net", public_base_url="https://pub.example.net"))

        # Live HTTP checks on POST /mcp
        self.srv.MCP_ENABLED = True
        self.srv.TRUST_PROXY = False

        # Spoofed Host -> 403 JSON (even if X-Forwarded-Host claims localhost while TRUST_PROXY=0)
        st, hdrs, raw = self._req(
            "POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            {"Host": "evil.example", "X-Forwarded-Host": "localhost:8080"},
        )
        self.assertEqual(st, 403)
        self.assertEqual(json.loads(raw).get("error"), "forbidden host")

        # Valid localhost / LAN / Tailscale CGNAT / mDNS / MagicDNS Hosts -> 200
        for ok_host in ("localhost:8080", "10.0.0.5:8080", "100.64.1.2:8800", "homebox.local:8080", f"{ts_host}:8800"):
            st, _, _ = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"}, {"Host": ok_host})
            self.assertEqual(st, 200, ok_host)

        # Custom domain allowed only when in MCP_ALLOWED_HOSTS
        st, _, _ = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"}, {"Host": "radar.custom.example"})
        self.assertEqual(st, 403)
        self.srv.MCP_ALLOWED_HOSTS = mcp_server.parse_allowed_hosts("radar.custom.example")
        st, _, _ = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"}, {"Host": "radar.custom.example"})
        self.assertEqual(st, 200)

    def test_per_ip_rate_limiting_general_and_heavy(self):
        # Unit check on McpRateLimiter
        rl = mcp_server.McpRateLimiter(max_per_min=3, heavy_max_per_min=1, window_s=60.0)
        self.assertEqual(rl.check("10.0.0.1", heavy=True, now=100.0), (True, 0))
        ok, retry = rl.check("10.0.0.1", heavy=True, now=101.0)
        self.assertFalse(ok)
        self.assertGreaterEqual(retry, 1)
        # Non-heavy still allowed under general limit
        self.assertEqual(rl.check("10.0.0.1", heavy=False, now=102.0), (True, 0))
        self.assertEqual(rl.check("10.0.0.1", heavy=False, now=103.0), (True, 0))
        ok2, _ = rl.check("10.0.0.1", heavy=False, now=104.0)
        self.assertFalse(ok2)
        # Different IP unaffected; original IP recovers after window
        self.assertEqual(rl.check("10.0.0.2", heavy=True, now=104.0), (True, 0))
        self.assertEqual(rl.check("10.0.0.1", heavy=True, now=161.0), (True, 0))

        # Live HTTP 429 + Retry-After check on POST /mcp
        self.srv.MCP_ENABLED = True
        orig_rl = self.srv.MCP_RATE_LIMITER
        self.srv.MCP_RATE_LIMITER = mcp_server.McpRateLimiter(max_per_min=4, heavy_max_per_min=1, window_s=60.0)
        try:
            st1, _, _ = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_radar_snapshot", "arguments": {"size_px": 480}}})
            self.assertEqual(st1, 200)
            st2, hdrs2, raw2 = self._req("POST", "/mcp", {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_radar_snapshot", "arguments": {"size_px": 480}}})
            self.assertEqual(st2, 429)
            self.assertTrue(int(hdrs2.get("Retry-After", "0")) >= 1)
            self.assertEqual(json.loads(raw2).get("error"), "rate limit exceeded")
        finally:
            self.srv.MCP_RATE_LIMITER = orig_rl

        # request_origin ignores X-Forwarded-Proto when TRUST_PROXY=0 and honors it when TRUST_PROXY=1
        orig_tp = self.srv.TRUST_PROXY
        orig_pub = self.srv.PUBLIC_BASE_URL
        try:
            self.srv.PUBLIC_BASE_URL = ""
            self.srv.TRUST_PROXY = False
            self.assertEqual(self.srv.request_origin({"Host": "radar.local:8080", "X-Forwarded-Proto": "https"}), "http://radar.local:8080")
            self.srv.TRUST_PROXY = True
            self.assertEqual(self.srv.request_origin({"Host": "radar.local:8080", "X-Forwarded-Proto": "https"}), "https://radar.local:8080")
            self.srv.PUBLIC_BASE_URL = "https://public.example"
            self.assertEqual(self.srv.request_origin({"Host": "radar.local:8080"}), "https://public.example")
        finally:
            self.srv.TRUST_PROXY = orig_tp
            self.srv.PUBLIC_BASE_URL = orig_pub


    def test_unsupported_methods_return_json_405(self):
        self.srv.MCP_ENABLED = True
        for method in ("PUT", "PATCH", "OPTIONS", "GET", "DELETE"):
            st, hdrs, raw = self._req(method, "/mcp", b"{}" if method in ("PUT", "PATCH") else None)
            self.assertEqual(st, 405, method)
            self.assertEqual(hdrs.get("Allow"), "POST", method)
            self.assertIn("application/json", hdrs.get("Content-Type", ""), method)
            self.assertIn("error", json.loads(raw), method)
        st, hdrs, _ = self._req("PUT", "/mcp?x=1", b"{}")
        self.assertEqual(st, 405)

        self.srv.MCP_ENABLED = False
        for method in ("PUT", "PATCH", "OPTIONS"):
            st, _, _ = self._req(method, "/mcp")
            self.assertEqual(st, 404, method)
        self.srv.MCP_ENABLED = True
        self.srv.DEMO_MODE = True
        for method in ("PUT", "OPTIONS", "POST"):
            st, _, _ = self._req(method, "/mcp", {"jsonrpc": "2.0", "id": 1, "method": "ping"} if method == "POST" else None)
            self.assertEqual(st, 404, method)

    def test_aviation_weather_airport_resolution(self):
        self.srv.MCP_ENABLED = True
        calls = []
        orig = self.srv.weather_alerts_lib.get_aviation_weather

        def stub(lat, lon, airport_code="", radius_mi=75.0, **kw):
            calls.append({"lat": lat, "lon": lon, "airport_code": airport_code})
            return {"ok": True, "icao": airport_code, "taf": None, "pireps": [], "pirep_count": 0,
                    "turbulence_reports": 0, "icing_reports": 0, "urgent_reports": 0, "radius_mi": radius_mi}

        def call(args):
            st, _, raw = self._req("POST", "/mcp", {
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "get_aviation_weather", "arguments": args},
            })
            self.assertEqual(st, 200)
            return json.loads(raw)["result"]

        self.srv.weather_alerts_lib.get_aviation_weather = stub
        try:
            for code in ("LHR", "lhr", "EGLL"):
                calls.clear()
                res = call({"airport": code})
                self.assertFalse(res["isError"], code)
                self.assertEqual(len(calls), 1, code)
                self.assertEqual(calls[0]["airport_code"], "EGLL", code)
                self.assertAlmostEqual(calls[0]["lat"], 51.4707, places=3)
                self.assertAlmostEqual(calls[0]["lon"], -0.4599, places=3)
                self.assertEqual(res["structuredContent"]["airport"]["icao"], "EGLL")

            # Omitted airport -> home airport (JFK in this test env), centred on home
            calls.clear()
            res = call({})
            self.assertFalse(res["isError"])
            self.assertEqual(calls[0]["airport_code"], "JFK")
            self.assertAlmostEqual(calls[0]["lat"], self.srv.HOME_LAT)
            self.assertAlmostEqual(calls[0]["lon"], self.srv.HOME_LON)

            # Unknown code -> clear error, no fetch, no silent home/hub fallback
            for code in ("ZZZZ", "ZZZ"):
                calls.clear()
                res = call({"airport": code})
                self.assertTrue(res["isError"], code)
                self.assertIn("Unknown airport code", res["content"][0]["text"])
                self.assertIn(code, res["content"][0]["text"])
                self.assertEqual(calls, [], code)
        finally:
            self.srv.weather_alerts_lib.get_aviation_weather = orig

    def test_demo_mode_mcp_is_unavailable_and_writes_blocked(self):
        self.srv.MCP_ENABLED = True
        self.srv.DEMO_MODE = True
        for tool in ("watch_flight", "unwatch_flight"):
            st, _, _ = self._req("POST", "/mcp", {
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": tool, "arguments": {"identifier": "AAL1315"}},
            })
            self.assertEqual(st, 404, tool)
        self.assertFalse(self.srv.mcp_enabled())
        # Even if a provider were reachable, DEMO_MODE marks writes disallowed.
        self.assertTrue(self.srv.DEMO_MODE)


class McpV3PolishTests(unittest.TestCase):
    """Pre-v3.0.0 polish: completion/complete, limit validation, echoed input caps, overhead home/lat/lon."""

    def _call(self, name, args, prov=None):
        _, resp = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}},
            prov or _make_provider(),
        )
        return resp["result"]

    def _complete(self, method, ref, argument):
        return mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 9, "method": method, "params": {"ref": ref, "argument": argument}},
            _make_provider(),
        )

    def test_completion_complete_spec_method_and_alias(self):
        prompt_ref = {"type": "ref/prompt", "name": "dropoff_check"}
        resource_ref = {"type": "ref/resource", "uri": "overmyhouse://flight/{identifier}"}
        pickup_ref = {"type": "ref/prompt", "name": "pickup_check"}
        for method in ("completion/complete", "completions/complete"):
            st, r = self._complete(method, prompt_ref, {"name": "airport", "value": "D"})
            self.assertEqual(st, 200, method)
            self.assertNotIn("error", r, method)
            vals = r["result"]["completion"]["values"]
            self.assertIn("DFW", vals, method)
            self.assertIn("DCA", vals, method)

            st, r = self._complete(method, resource_ref, {"name": "identifier", "value": "AAL"})
            self.assertEqual(st, 200, method)
            self.assertNotIn("error", r, method)
            self.assertIn("AAL1315", r["result"]["completion"]["values"], method)

            st, r = self._complete(method, pickup_ref, {"name": "flight", "value": "AAL"})
            self.assertNotIn("error", r, method)
            self.assertIn("AAL1315", r["result"]["completion"]["values"], method)

            # Invalid params still reported as -32602 on both spellings
            st, r = self._complete(method, "bad", {"name": "airport"})
            self.assertEqual(r["error"]["code"], -32602, method)

        _, r = self._complete("completion/completes", prompt_ref, {"name": "airport", "value": ""})
        self.assertEqual(r["error"]["code"], -32601)

    def test_overhead_structured_content_has_home_and_lat_lon(self):
        res = self._call("get_overhead_flights", {})
        sc = res["structuredContent"]
        self.assertEqual(sc["home"], {"lat": 40.7128, "lon": -74.0060})
        self.assertTrue(sc["current_overhead"])
        for a in sc["current_overhead"] + sc["recent_overhead"]:
            self.assertIn("lat", a)
            self.assertIn("lon", a)
        first = sc["current_overhead"][0]
        self.assertIsInstance(first["lat"], float)
        self.assertIsInstance(first["lon"], float)

        _, tl = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, _make_provider())
        tool = next(t for t in tl["result"]["tools"] if t["name"] == "get_overhead_flights")
        props = tool["outputSchema"]["properties"]
        self.assertIn("home", props)
        self.assertIn("lat", props["current_overhead"]["items"]["properties"])
        self.assertIn("lon", props["current_overhead"]["items"]["properties"])
        self.assertIn("lat", props["recent_overhead"]["items"]["properties"])

    def test_limit_hours_size_rejected_out_of_range(self):
        cases = [
            ("get_overhead_flights", "limit", [0, 51, 999, -1, "5", True, 2.5]),
            ("search_aircraft", "limit", [0, 101, 999, -3]),
            ("get_recent_overhead", "limit", [0, 41, 999, -1]),
            ("get_sky_tonight", "hours", [0, 49, -1]),
            ("get_daily_stats", "hours", [0, 25, -1]),
            ("get_radar_snapshot", "size_px", [100, 479, 801, 5000]),
        ]
        for tool, arg, bad_values in cases:
            for bad in bad_values:
                res = self._call(tool, {arg: bad})
                self.assertTrue(res.get("isError"), f"{tool} {arg}={bad!r} should be rejected")
                self.assertIn(arg, res["content"][0]["text"])
        # In-range values (including whole-number floats) still work
        for tool, args in [
            ("get_overhead_flights", {"limit": 1}),
            ("get_overhead_flights", {"limit": 50}),
            ("get_overhead_flights", {"limit": 5.0}),
            ("search_aircraft", {"limit": 100}),
            ("get_recent_overhead", {"limit": 40}),
            ("get_sky_tonight", {"hours": 48}),
            ("get_daily_stats", {"hours": 24}),
        ]:
            self.assertFalse(self._call(tool, args).get("isError"), f"{tool} {args}")

    def test_echoed_user_input_is_capped(self):
        long_q = "Z" * 500
        res = self._call("search_aircraft", {"query": long_q})
        text = res["content"][0]["text"]
        self.assertNotIn("Z" * 49, text)
        self.assertLessEqual(len(res["structuredContent"]["query"]), mcp_server.ECHO_MAX_CHARS + 1)

        res = self._call("get_flight_details", {"identifier": "Q" * 24})
        self.assertNotIn("Q" * 25, res["content"][0]["text"])

        res = self._call("get_radar_snapshot", {"focus": "W" * 24})
        snap_text = " ".join(c.get("text", "") for c in res["content"])
        self.assertIn("was not found", snap_text)
        self.assertNotIn("W" * 25, snap_text)
        self.assertLessEqual(len(res["structuredContent"]["focus_requested"] or ""), mcp_server.ECHO_MAX_CHARS + 1)

        _, r = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "X" * 400, "arguments": {}}},
            _make_provider(),
        )
        self.assertNotIn("X" * 49, r["error"]["message"])

        _, r = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 4, "method": "resources/read", "params": {"uri": "overmyhouse://" + "Y" * 400}},
            _make_provider(),
        )
        self.assertNotIn("Y" * 49, r["error"]["message"])

        _, r = mcp_server.handle_jsonrpc(
            {"jsonrpc": "2.0", "id": 5, "method": "prompts/get", "params": {"name": "P" * 400}},
            _make_provider(),
        )
        self.assertNotIn("P" * 49, r["error"]["message"])

        _, r = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 6, "method": "M" * 400}, _make_provider())
        self.assertNotIn("M" * 49, r["error"]["message"])

        self.assertEqual(mcp_server._echo("short"), "short")
        self.assertEqual(len(mcp_server._echo("a" * 100)), mcp_server.ECHO_MAX_CHARS + 1)

    def test_unknown_airport_surfaces_as_tool_error(self):
        prov = _make_provider()
        prov["get_aviation_weather"] = lambda ap="", rad=75.0: {
            "ok": False, "unknown_airport": True, "error": f"Unknown airport code '{ap}'.", "pireps": [],
        }
        res = self._call("get_aviation_weather", {"airport": "ZZZZ"}, prov)
        self.assertTrue(res["isError"])
        self.assertIn("Unknown airport code", res["content"][0]["text"])

    def test_write_tools_blocked_when_read_only_or_demo(self):
        prov = _make_provider(read_only=True)
        for tool in ("watch_flight", "unwatch_flight"):
            res = self._call(tool, {"identifier": "AAL1315"}, prov)
            self.assertTrue(res["isError"], tool)
            self.assertIn("disabled", res["content"][0]["text"])
        _, tl = mcp_server.handle_jsonrpc({"jsonrpc": "2.0", "id": 7, "method": "tools/list"}, prov)
        names = [t["name"] for t in tl["result"]["tools"]]
        self.assertNotIn("watch_flight", names)
        self.assertNotIn("unwatch_flight", names)

    def test_multi_hub_airport_status_wait_and_drive(self):
        base_prov = _make_provider()
        base_state = base_prov["get_state"]()
        hubs = [
            {"code": "JFK", "name": "John F. Kennedy Intl", "lat": 40.6413, "lon": -73.7781},
            {"code": "LGA", "name": "LaGuardia", "lat": 40.7769, "lon": -73.8740},
        ]
        state = {
            **base_state,
            "hub": hubs[0],
            "hubs": hubs,
            "hub_flows": {
                "JFK": {"flow": "south", "label": "RWY 22"},
                "LGA": {"flow": "north", "label": "RWY 04"},
            },
            "drive": {
                "source": "osrm", "traffic": False, "plain_min": 28, "use_min": 28, "pref": "tolls",
                "by_hub": {
                    "JFK": {"source": "osrm", "traffic": False, "plain_min": 28, "use_min": 28, "pref": "tolls"},
                    "LGA": {"source": "osrm", "traffic": False, "plain_min": 19, "use_min": 19, "pref": "tolls"},
                },
            },
        }
        prov = {
            **base_prov,
            "get_state": lambda: state,
            "get_airport_wait": lambda ap="": {
                "ok": True, "supported": True, "airport": "JFK",
                "summary": {"display": "10-20m", "level": "low", "open_checkpoints": 4, "total_checkpoints": 5},
                "faa_alerts": [{"severity": "Severe", "headline": "JFK Ground Stop"}],
                "airports": [
                    {
                        "ok": True, "supported": True, "airport": "JFK",
                        "summary": {"display": "10-20m", "level": "low", "open_checkpoints": 4, "total_checkpoints": 5},
                        "faa_alerts": [{"severity": "Severe", "headline": "JFK Ground Stop"}],
                    },
                    {
                        "ok": True, "supported": True, "airport": "LGA",
                        "summary": {"display": "5-10m", "level": "low", "open_checkpoints": 3, "total_checkpoints": 3},
                        "faa_alerts": [],
                    },
                ],
            },
        }
        res_st = self._call("get_airport_status", {}, prov)
        txt_st = res_st["content"][0]["text"]
        self.assertIn("Home hub airports (2)", txt_st)
        self.assertIn("JFK", txt_st)
        self.assertIn("LGA", txt_st)
        self.assertIn("TSA security wait (LGA): 5-10m", txt_st)
        sc = res_st["structuredContent"]
        self.assertEqual([h["code"] for h in sc["hubs"]], ["JFK", "LGA"])
        self.assertIn("LGA", sc["hub_flows"])
        self.assertIn("LGA", sc["security_waits"])

        res_wt = self._call("get_airport_wait_times", {}, prov)
        txt_wt = res_wt["content"][0]["text"]
        self.assertIn("Airport security & status for JFK:", txt_wt)
        self.assertIn("Airport security & status for LGA:", txt_wt)

        res_dr = self._call("get_drive_time", {}, prov)
        self.assertIn("Other home airports: LGA: 19 min", res_dr["content"][0]["text"])

        # Prompt autocomplete includes all configured home hubs first
        _, comp = mcp_server.handle_jsonrpc(
            {
                "jsonrpc": "2.0", "id": 9, "method": "completion/complete",
                "params": {"ref": {"type": "ref/prompt", "name": "dropoff_check"}, "argument": {"name": "airport", "value": ""}},
            },
            prov,
        )
        self.assertEqual(comp["result"]["completion"]["values"][:2], ["JFK", "LGA"])


if __name__ == "__main__":
    unittest.main()
