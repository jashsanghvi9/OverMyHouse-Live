"""Home-airport runway geometry, flow inference, and downwind/base/final approach classification.

Includes detailed 5-runway parallel geometry for DFW out of the box, plus generic
wind/traffic approach classification for any user-configured home airport worldwide.
"""
import math

DFW_LAT, DFW_LON = 32.8998, -97.0403
DFW_HUB = {"code": "DFW", "lat": DFW_LAT, "lon": DFW_LON, "name": "Dallas/Fort Worth", "runway_hdg": 176.0}

# Primary DFW north-south parallel runways (FAA / OurAirports runway ends: north end [17/18], south end [35/36])
DFW_RUNWAYS = [
    {"id": "18R/36L", "n": [32.9178, -97.0642], "s": [32.8861, -97.0642]},
    {"id": "18L/36R", "n": [32.9178, -97.0602], "s": [32.8861, -97.0602]},
    {"id": "17R/35L", "n": [32.9154, -97.0268], "s": [32.8787, -97.0268]},
    {"id": "17C/35C", "n": [32.9154, -97.0228], "s": [32.8787, -97.0228]},
    {"id": "17L/35R", "n": [32.9125, -97.0114], "s": [32.8891, -97.0114]},
]

# Approach corridor centerlines extended 10 NM from the active landing threshold
APPROACH_EXT_NM = 10.0


def _angdiff(a, b):
    return abs((a - b + 180) % 360 - 180)


def _haversine_mi(la1, lo1, la2, lo2):
    p1, p2 = math.radians(la1), math.radians(la2)
    dphi, dl = p2 - p1, math.radians(lo2 - lo1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 3958.8 * 2 * math.asin(min(1.0, math.sqrt(a)))


def _bearing(la1, lo1, la2, lo2):
    p1, p2, dl = math.radians(la1), math.radians(la2), math.radians(lo2 - lo1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def _offset_latlon(lat, lon, hdg_deg, dist_mi):
    rad = math.radians(hdg_deg)
    dlat = (dist_mi * math.cos(rad)) / 69.0
    dlon = (dist_mi * math.sin(rad)) / (69.0 * max(0.15, math.cos(math.radians(lat))))
    return [round(lat + dlat, 4), round(lon + dlon, 4)]


def _first_wind(wx_stations, preferred=()):
    stations = wx_stations or {}
    for code in preferred:
        w = stations.get(code)
        if w and isinstance(w.get("wdir"), (int, float)) and isinstance(w.get("wspd"), (int, float)):
            return int(w["wdir"]), int(w["wspd"])
    for w in stations.values():
        if w and isinstance(w.get("wdir"), (int, float)) and isinstance(w.get("wspd"), (int, float)):
            return int(w["wdir"]), int(w["wspd"])
    return None, None


def infer_dfw_flow(wx_stations=None, aircraft=None):
    """Infer DFW north vs. south flow from nearby METAR wind (KADS/KDTO/KTKI) and low DFW traffic."""
    south_votes, north_votes = 0, 0
    for a in (aircraft or ()):
        if a.get("ground") or a.get("alt") is None or a.get("track") is None:
            continue
        if (a.get("d_dfw") if a.get("d_dfw") is not None else 99) > 16 or a["alt"] > 6500:
            continue
        vr = a.get("vrate")
        if vr is not None and vr > 150:
            continue
        trk = a["track"]
        if _angdiff(trk, 176) <= 22 and a["lat"] >= DFW_LAT - 0.04:
            south_votes += 1
        elif _angdiff(trk, 356) <= 22 and a["lat"] <= DFW_LAT + 0.04:
            north_votes += 1

    wind_dir, wind_kt = _first_wind(wx_stations, ("KADS", "KDTO", "KTKI"))

    if south_votes >= 2 and south_votes > north_votes:
        flow, source = "south", "traffic"
    elif north_votes >= 2 and north_votes > south_votes:
        flow, source = "north", "traffic"
    elif wind_dir is not None and wind_kt is not None and wind_kt >= 4:
        if 95 <= wind_dir <= 265:
            flow = "south"
        elif wind_dir >= 275 or wind_dir <= 85:
            flow = "north"
        else:
            flow = "south"
        source = "wind"
    elif north_votes > south_votes:
        flow, source = "north", "traffic"
    else:
        flow, source = "south", "default"

    ext_deg_lat = (APPROACH_EXT_NM * 1.15078) / 69.0
    corridors = []
    for rw in DFW_RUNWAYS:
        if flow == "south":
            thr = rw["n"]
            far = [round(thr[0] + ext_deg_lat, 4), thr[1]]
            rwy_label = rw["id"].split("/")[0]
        else:
            thr = rw["s"]
            far = [round(thr[0] - ext_deg_lat, 4), thr[1]]
            rwy_label = rw["id"].split("/")[1]
        corridors.append({"rwy": rwy_label, "from": far, "to": thr})

    return {
        "code": "DFW",
        "flow": flow,
        "final_hdg": 176.0 if flow == "south" else 356.0,
        "runways": ["17L", "17C", "17R", "18L", "18R"] if flow == "south" else ["35L", "35C", "35R", "36L", "36R"],
        "label": "South flow (17/18)" if flow == "south" else "North flow (35/36)",
        "source": source,
        "wind_dir": wind_dir,
        "wind_kt": wind_kt,
        "runway_geom": DFW_RUNWAYS,
        "corridors": corridors,
    }


def infer_hub_flow(hub, wx_stations=None, aircraft=None):
    """Infer active runway flow for any configured home hub airport (or None when disabled)."""
    if not hub:
        return None
    code = (hub.get("code") or "").upper()
    if code == "DFW":
        return infer_dfw_flow(wx_stations, aircraft)
    lat, lon = float(hub["lat"]), float(hub["lon"])
    wind_dir, wind_kt = _first_wind(wx_stations)
    rwy_hdg = hub.get("runway_hdg")
    if rwy_hdg is None:
        return {
            "code": code,
            "flow": "direct",
            "final_hdg": None,
            "runways": [],
            "label": f"{wind_dir}° {wind_kt} kt" if wind_dir is not None else "",
            "source": "wind" if wind_dir is not None else "default",
            "wind_dir": wind_dir,
            "wind_kt": wind_kt,
            "runway_geom": [],
            "corridors": [],
        }

    hdg_a = float(rwy_hdg) % 360.0
    hdg_b = (hdg_a + 180.0) % 360.0
    # Aircraft land INTO the wind (heading closest to wind_dir)
    if wind_dir is not None and wind_kt is not None and wind_kt >= 4:
        final_hdg = hdg_a if _angdiff(hdg_a, wind_dir) <= _angdiff(hdg_b, wind_dir) else hdg_b
        source = "wind"
    else:
        final_hdg = hdg_a
        source = "default"
    rwy_num = max(1, round(final_hdg / 10.0) % 36 or 36)
    opp_num = max(1, round(((final_hdg + 180.0) % 360.0) / 10.0) % 36 or 36)
    ext_mi = APPROACH_EXT_NM * 1.15078
    thr = _offset_latlon(lat, lon, (final_hdg + 180.0) % 360.0, 0.9)
    far = _offset_latlon(lat, lon, (final_hdg + 180.0) % 360.0, ext_mi + 0.9)
    rw_end = _offset_latlon(lat, lon, final_hdg, 0.9)
    return {
        "code": code,
        "flow": f"rwy{rwy_num:02d}",
        "final_hdg": round(final_hdg, 1),
        "runways": [f"{rwy_num:02d}"],
        "label": f"Landing RWY {rwy_num:02d}",
        "source": source,
        "wind_dir": wind_dir,
        "wind_kt": wind_kt,
        "runway_geom": [{"id": f"{rwy_num:02d}/{opp_num:02d}", "n": thr, "s": rw_end}],
        "corridors": [{"rwy": f"{rwy_num:02d}", "from": far, "to": thr}],
    }


def classify_dfw_approach(lat, lon, alt, gs, track, vrate, flow="south", route_to=None, ground=False):
    """Classify an aircraft's DFW arrival phase, landing flag, and approach-adjusted ETA."""
    return classify_hub_approach(lat, lon, alt, gs, track, vrate, hub=DFW_HUB, flow=flow, route_to=route_to, ground=ground)


def classify_hub_approach(lat, lon, alt, gs, track, vrate, hub=None, flow=None, route_to=None, ground=False):
    """Classify arrival phase, landing flag, and ETA for any configured home hub airport.

    Rotates aircraft offset into the active runway frame so final, base, and downwind
    tracking work cleanly for runways at any compass heading (not just north-south).
    """
    if not hub:
        return {"d_dfw": None, "toward_dfw": False, "landing_dfw": False, "eta_min": None, "phase": ""}

    h_lat, h_lon = float(hub["lat"]), float(hub["lon"])
    h_code = (hub.get("code") or "").upper()
    d_hub = _haversine_mi(h_lat, h_lon, lat, lon)
    brg_hub = _bearing(lat, lon, h_lat, h_lon)
    direct_toward = track is not None and _angdiff(track, brg_hub) <= 45

    if ground or alt is None or track is None:
        return {"d_dfw": d_hub, "toward_dfw": direct_toward, "landing_dfw": False, "eta_min": None, "phase": ""}

    desc_or_level = vrate is None or vrate <= 150
    descending = vrate is None or vrate < -150
    known_hub = bool(h_code) and (route_to or "").upper() == h_code

    # Determine active landing heading (if runway flow is known)
    final_hdg = None
    if isinstance(flow, dict):
        final_hdg = flow.get("final_hdg")
    elif flow == "south":
        final_hdg = 176.0
    elif flow == "north":
        final_hdg = 356.0
    elif hub.get("runway_hdg") is not None:
        final_hdg = float(hub["runway_hdg"]) % 360.0

    phase = ""
    extra_mi = 0.0

    if final_hdg is not None:
        downwind_hdg = (final_hdg + 180.0) % 360.0
        # Aircraft offset from hub in local East/North miles, then rotated into runway frame:
        # along_mi > 0 means on the approach side (behind the landing threshold)
        # cross_mi > 0 means to the right of the approach course (facing landing direction)
        east_mi = (lon - h_lon) * 69.0 * max(0.15, math.cos(math.radians(h_lat)))
        north_mi = (lat - h_lat) * 69.0
        app_rad = math.radians(downwind_hdg)  # vector pointing FROM hub out along approach corridor
        along_mi = east_mi * math.sin(app_rad) + north_mi * math.cos(app_rad)
        cross_mi = east_mi * math.cos(app_rad) - north_mi * math.sin(app_rad)
        abs_cross = abs(cross_mi)
        on_approach_side = along_mi > -2.0
        # Heading turning perpendicular toward the extended centerline
        base_hdg = (final_hdg + 90.0) % 360.0 if cross_mi > 0 else (final_hdg - 90.0) % 360.0

        if d_hub <= 24 and alt < 10500 and abs_cross <= 5.5 and on_approach_side and _angdiff(track, final_hdg) <= 22 and desc_or_level:
            phase = "final"
        elif d_hub <= 28 and alt < 12000 and desc_or_level and on_approach_side and 3.0 <= abs_cross <= 20.0 and _angdiff(track, base_hdg) <= 50:
            phase = "base"
            extra_mi = 4.0
        elif (d_hub <= 26 and 2000 <= alt <= 13500 and (descending or (known_hub and desc_or_level))
              and 3.0 <= abs_cross <= 18.0 and _angdiff(track, downwind_hdg) <= 28 and along_mi <= 18.0):
            phase = "downwind"
            extra_mi = 11.0
        elif direct_toward:
            phase = "inbound"
    elif direct_toward:
        phase = "final" if (d_hub <= 12 and alt < 6500 and desc_or_level) else "inbound"

    toward = direct_toward or phase in ("final", "base", "downwind")
    landing = bool(
        (phase == "final")
        or (phase in ("base", "downwind") and alt < 12000 and (descending or known_hub))
        or (direct_toward and alt < 12000 and d_hub < 40 and (descending or known_hub))
    )

    eta = None
    if gs and gs > 60 and toward:
        eta = max(0, round((d_hub + extra_mi) / (gs * 1.15078) * 60))

    return {"d_dfw": d_hub, "toward_dfw": toward, "landing_dfw": landing, "eta_min": eta, "phase": phase}
