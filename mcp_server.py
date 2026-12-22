"""OverMyHouse built-in MCP server (stdlib-only, Streamable HTTP JSON-RPC 2.0).

Exposes read-only home flight, overhead pass, pickup watch-list, airport weather/flow,
FAA airspace, Sky Tonight observatory (planets/Moon/meteor showers/satellites), and
point-in-time radar PNG snapshot tools over POST /mcp without third-party dependencies.
"""
import base64
import hmac
import ipaddress
import json
import math
import re
import threading
import time
import urllib.parse
from collections import deque

import mcp_sky
import mcp_snapshot

SUPPORTED_PROTOCOL_VERSIONS = ("2025-03-26", "2024-11-05")
DEFAULT_PROTOCOL_VERSION = "2025-03-26"
SERVER_NAME = "overmyhouse"
SERVER_TITLE = "OverMyHouse Live Flight & Sky Radar"
SERVER_VERSION = "3.1.0-mcp"
MAX_BODY_BYTES = 16384
MAX_AIRSPACE_OFFSET_DEG = 3.0

SERVER_INSTRUCTIONS = (
    "OverMyHouse is a local home flight radar, weather/alert monitor, and sky observatory. "
    "Use these tools for: "
    "(1) live planes over or near home, recent 30-min overhead passes (get_recent_overhead), and aircraft details with airline/model names, registered owners, and routes (get_flight_details), "
    "(2) watched airport pickup flights, Leave-by times, and live airport drive times (get_watched_flights, get_drive_time; plus watch_flight/unwatch_flight when not read-only), "
    "(3) home airport METAR weather, active runway flow, FAA NAS delays/ground stops, and live TSA security checkpoint wait times (get_airport_status, get_airport_wait_times), "
    "(4) hyperlocal weather, 0-100 stargazing viewing rating with practical gear tips, and active NOAA/NWS weather & FAA operational alerts (get_weather_and_alerts), "
    "(5) night-sky astronomy via get_sky_tonight (visible planets, Moon phase, constellations, bright stars, meteor showers, ISS/Tiangong/Hubble passes, plus local sky viewing conditions — prefer this tool over web search for sky questions), and "
    "(6) point-in-time radar scope PNG images via get_radar_snapshot. "
    "Note: hub_approach.eta_touchdown_min (and eta_min) estimates runway touchdown time excluding taxi-in to the gate. "
    "All aviation, weather, wait-time, and airspace data is informational only and not for navigation."
)

VALID_CATEGORIES = ("all", "hub", "heavy", "private", "ga", "heli", "military", "emergency", "watched")

_CARDINALS = (
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
)

# Plain-English airline & aircraft model catalog (mirrors static/names.js)
_AIRLINES_ICAO = {
    "AAL": "American Airlines", "UAL": "United Airlines", "DAL": "Delta Air Lines", "SWA": "Southwest Airlines",
    "NKS": "Spirit Airlines", "FFT": "Frontier Airlines", "JBU": "JetBlue", "ASA": "Alaska Airlines",
    "HAL": "Hawaiian Airlines", "AAY": "Allegiant Air", "SCX": "Sun Country", "MXY": "Breeze Airways",
    "VXP": "Avelo Airlines", "ACA": "Air Canada", "ROU": "Air Canada Rouge", "WJA": "WestJet",
    "POE": "Porter Airlines", "TSC": "Air Transat", "AMX": "Aeromexico", "SLI": "Aeromexico Connect",
    "VOI": "Volaris", "VIV": "Viva Aerobus",
    "ENY": "Envoy Air", "SKW": "SkyWest", "RPA": "Republic Airways", "JIA": "PSA Airlines",
    "PDT": "Piedmont Airlines", "ASH": "Mesa Airlines", "EDV": "Endeavor Air", "QXE": "Horizon Air",
    "GJS": "GoJet Airlines", "AWI": "Air Wisconsin", "UCA": "CommuteAir", "ASQ": "ExpressJet",
    "LOF": "Trans States", "KAP": "Cape Air", "BTA": "ExpressJet", "CJT": "Cargojet",
    "FDX": "FedEx Express", "UPS": "UPS Airlines", "GTI": "Atlas Air", "ABX": "ABX Air",
    "ATN": "Air Transport Intl", "CKS": "Kalitta Air", "PAC": "Polar Air Cargo", "CLX": "Cargolux",
    "GEC": "Lufthansa Cargo", "NCA": "Nippon Cargo", "BOX": "AeroLogic",
    "UAE": "Emirates", "QTR": "Qatar Airways", "ETD": "Etihad Airways", "THY": "Turkish Airlines",
    "BAW": "British Airways", "VIR": "Virgin Atlantic", "DLH": "Lufthansa", "AFR": "Air France",
    "KLM": "KLM", "IBE": "Iberia", "EIN": "Aer Lingus", "SWR": "SWISS", "AUA": "Austrian Airlines",
    "SAS": "SAS", "FIN": "Finnair", "TAP": "TAP Air Portugal", "VLG": "Vueling", "RYR": "Ryanair",
    "EZY": "easyJet", "ITY": "ITA Airways", "LOT": "LOT Polish", "EWG": "Eurowings",
    "JAL": "Japan Airlines", "ANA": "All Nippon Airways", "KAL": "Korean Air", "AAR": "Asiana Airlines",
    "CPA": "Cathay Pacific", "SIA": "Singapore Airlines", "QFA": "Qantas", "ANZ": "Air New Zealand",
    "EVA": "EVA Air", "CAL": "China Airlines", "CCA": "Air China", "CES": "China Eastern",
    "CSN": "China Southern", "AIC": "Air India", "PAL": "Philippine Airlines", "THA": "Thai Airways",
    "AVA": "Avianca", "CMP": "Copa Airlines", "LAN": "LATAM", "TAM": "LATAM Brasil", "ARG": "Aerolineas Argentinas",
    "ETH": "Ethiopian Airlines", "SVA": "Saudia", "MSR": "EgyptAir", "RAM": "Royal Air Maroc",
    "FJI": "Fiji Airways", "ICE": "Icelandair",
    "EJA": "NetJets", "EJM": "Executive Jet Mgmt", "LXJ": "Flexjet", "XOJ": "VistaJet",
    "VJA": "VistaJet", "TWY": "Solairus Aviation", "JTL": "Jet Linx", "WUP": "Wheels Up",
    "DPJ": "Wheels Up", "FLX": "Flight Options", "NJE": "NetJets Europe", "PJI": "Private Jet",
    "KOW": "Baker Aviation", "VTE": "Contour Aviation", "JSX": "JSX",
    "MED": "Medevac", "RCH": "US Air Force (AMC)", "CNV": "US Navy",
    "PAT": "US Army", "SAM": "USAF Special Air Mission",
}

_AIRLINES_IATA = {
    "AA": "American Airlines", "UA": "United Airlines", "DL": "Delta Air Lines", "WN": "Southwest Airlines",
    "NK": "Spirit Airlines", "F9": "Frontier Airlines", "B6": "JetBlue", "AS": "Alaska Airlines",
    "HA": "Hawaiian Airlines", "G4": "Allegiant Air", "SY": "Sun Country", "MX": "Breeze Airways",
    "XP": "Avelo Airlines", "AC": "Air Canada", "WS": "WestJet", "AM": "Aeromexico", "Y4": "Volaris",
    "VB": "Viva Aerobus", "EK": "Emirates", "QR": "Qatar Airways", "EY": "Etihad Airways",
    "TK": "Turkish Airlines", "BA": "British Airways", "VS": "Virgin Atlantic", "LH": "Lufthansa",
    "AF": "Air France", "KL": "KLM", "IB": "Iberia", "EI": "Aer Lingus", "LX": "SWISS", "OS": "Austrian Airlines",
    "SK": "SAS", "AY": "Finnair", "TP": "TAP Air Portugal", "JL": "Japan Airlines", "NH": "All Nippon Airways",
    "KE": "Korean Air", "OZ": "Asiana Airlines", "CX": "Cathay Pacific", "SQ": "Singapore Airlines",
    "QF": "Qantas", "NZ": "Air New Zealand", "BR": "EVA Air", "CI": "China Airlines", "AI": "Air India",
    "AV": "Avianca", "CM": "Copa Airlines", "LA": "LATAM", "ET": "Ethiopian Airlines", "FJ": "Fiji Airways",
    "FI": "Icelandair", "FX": "FedEx Express", "5X": "UPS Airlines",
    "MQ": "Envoy Air", "OO": "SkyWest", "YX": "Republic Airways", "OH": "PSA Airlines",
    "PT": "Piedmont Airlines", "YV": "Mesa Airlines", "9E": "Endeavor Air", "QX": "Horizon Air",
}

_MODELS = {
    "B712": "Boeing 717-200", "B733": "Boeing 737-300", "B734": "Boeing 737-400", "B735": "Boeing 737-500",
    "B736": "Boeing 737-600", "B737": "Boeing 737-700", "B738": "Boeing 737-800", "B739": "Boeing 737-900",
    "B37M": "Boeing 737 MAX 7", "B38M": "Boeing 737 MAX 8", "B39M": "Boeing 737 MAX 9", "B3XM": "Boeing 737 MAX 10",
    "B744": "Boeing 747-400", "B748": "Boeing 747-8", "B752": "Boeing 757-200", "B753": "Boeing 757-300",
    "B762": "Boeing 767-200", "B763": "Boeing 767-300", "B764": "Boeing 767-400",
    "B772": "Boeing 777-200", "B77L": "Boeing 777-200LR / F", "B773": "Boeing 777-300", "B77W": "Boeing 777-300ER",
    "B788": "Boeing 787-8 Dreamliner", "B789": "Boeing 787-9 Dreamliner", "B78X": "Boeing 787-10 Dreamliner",
    "MD11": "McDonnell Douglas MD-11", "MD82": "MD-82", "MD83": "MD-83", "MD88": "MD-88", "DC10": "DC-10",
    "BCS1": "Airbus A220-100", "BCS3": "Airbus A220-300",
    "A318": "Airbus A318", "A319": "Airbus A319", "A19N": "Airbus A319neo",
    "A320": "Airbus A320", "A20N": "Airbus A320neo", "A321": "Airbus A321", "A21N": "Airbus A321neo",
    "A306": "Airbus A300-600", "A310": "Airbus A310",
    "A332": "Airbus A330-200", "A333": "Airbus A330-300", "A338": "Airbus A330-800neo", "A339": "Airbus A330-900neo",
    "A343": "Airbus A340-300", "A346": "Airbus A340-600",
    "A359": "Airbus A350-900", "A35K": "Airbus A350-1000", "A388": "Airbus A380-800",
    "E135": "Embraer ERJ-135", "E145": "Embraer ERJ-145", "E170": "Embraer E170",
    "E75S": "Embraer E175", "E75L": "Embraer E175", "E190": "Embraer E190", "E195": "Embraer E195",
    "E290": "Embraer E190-E2", "E295": "Embraer E195-E2",
    "CRJ2": "Bombardier CRJ-200", "CRJ7": "Bombardier CRJ-700", "CRJ9": "Bombardier CRJ-900", "CRJX": "Bombardier CRJ-1000",
    "DH8A": "Dash 8-100", "DH8B": "Dash 8-200", "DH8C": "Dash 8-300", "DH8D": "Dash 8 Q400",
    "AT45": "ATR 42", "AT72": "ATR 72", "AT76": "ATR 72-600",
    "C25A": "Cessna Citation CJ2", "C25B": "Cessna Citation CJ3", "C25C": "Cessna Citation CJ4", "C25M": "Cessna Citation M2",
    "C500": "Cessna Citation I", "C501": "Cessna Citation I/SP", "C510": "Cessna Citation Mustang",
    "C525": "Cessna CitationJet", "C550": "Cessna Citation II", "C560": "Cessna Citation V",
    "C56X": "Cessna Citation Excel", "C650": "Cessna Citation III/VII", "C680": "Cessna Citation Sovereign",
    "C68A": "Cessna Citation Latitude", "C700": "Cessna Citation Longitude", "C750": "Cessna Citation X",
    "CL30": "Bombardier Challenger 300", "CL35": "Bombardier Challenger 350", "CL60": "Bombardier Challenger 600",
    "GLEX": "Bombardier Global Express", "GL5T": "Bombardier Global 5000", "GL7T": "Bombardier Global 7500",
    "GLF2": "Gulfstream II", "GLF3": "Gulfstream III", "GLF4": "Gulfstream IV", "GLF5": "Gulfstream V",
    "GLF6": "Gulfstream G650", "G150": "Gulfstream G150", "G280": "Gulfstream G280", "GA5C": "Gulfstream G500", "GA6C": "Gulfstream G600",
    "E50P": "Embraer Phenom 100", "E55P": "Embraer Phenom 300", "E545": "Embraer Legacy 450", "E550": "Embraer Praetor 600",
    "LJ31": "Learjet 31", "LJ35": "Learjet 35", "LJ40": "Learjet 40", "LJ45": "Learjet 45", "LJ60": "Learjet 60", "LJ75": "Learjet 75",
    "H25B": "Hawker 800", "H25C": "Hawker 1000", "HA4T": "Hawker 4000", "BE40": "Beechjet 400", "PRM1": "Premier I",
    "FA10": "Dassault Falcon 10", "FA20": "Dassault Falcon 20", "FA50": "Dassault Falcon 50",
    "FA7X": "Dassault Falcon 7X", "FA8X": "Dassault Falcon 8X", "F900": "Dassault Falcon 900", "F2TH": "Dassault Falcon 2000",
    "HDJT": "HondaJet", "SF50": "Cirrus Vision Jet", "PC24": "Pilatus PC-24", "EA50": "Eclipse 500",
    "C150": "Cessna 150", "C152": "Cessna 152", "C162": "Cessna 162 Skycatcher",
    "C170": "Cessna 170", "C172": "Cessna 172 Skyhawk", "C177": "Cessna 177 Cardinal",
    "C180": "Cessna 180", "C182": "Cessna 182 Skylane", "C185": "Cessna 185 Skywagon",
    "C206": "Cessna 206 Stationair", "C208": "Cessna 208 Caravan", "C210": "Cessna 210 Centurion",
    "C310": "Cessna 310", "C340": "Cessna 340", "C402": "Cessna 402", "C414": "Cessna 414", "C421": "Cessna 421", "C441": "Cessna Conquest II",
    "SR20": "Cirrus SR20", "SR22": "Cirrus SR22", "S22T": "Cirrus SR22T",
    "P28A": "Piper Cherokee / Archer", "P28B": "Piper Dakota", "P28R": "Piper Arrow", "P28T": "Piper Turbo Arrow",
    "PA28": "Piper PA-28", "PA32": "Piper Saratoga", "P32R": "Piper Lance / Saratoga", "PA34": "Piper Seneca",
    "PA44": "Piper Seminole", "PA46": "Piper Malibu / M-Class", "P46T": "Piper Meridian / M500", "PA18": "Piper Super Cub",
    "BE23": "Beechcraft Musketeer", "BE33": "Beechcraft Debonair", "BE35": "Beechcraft Bonanza", "BE36": "Beechcraft Bonanza",
    "BE55": "Beechcraft Baron 55", "BE58": "Beechcraft Baron 58", "BE76": "Beechcraft Duchess",
    "BE9L": "King Air 90", "BE20": "King Air 200", "B350": "King Air 350",
    "PC12": "Pilatus PC-12", "TBM7": "Daher TBM 700", "TBM8": "Daher TBM 850", "TBM9": "Daher TBM 900",
    "DA20": "Diamond DA20", "DA40": "Diamond DA40", "DA42": "Diamond DA42", "DA62": "Diamond DA62",
    "M20P": "Mooney M20", "M20T": "Mooney M20 Turbo",
    "RV4": "Van's RV-4", "RV6": "Van's RV-6", "RV7": "Van's RV-7", "RV8": "Van's RV-8", "RV10": "Van's RV-10", "RV12": "Van's RV-12", "RV14": "Van's RV-14",
    "AA5": "Grumman Tiger / Cheetah", "LNC4": "Lancair IV", "COL3": "Cessna 350", "COL4": "Cessna 400",
    "P180": "Piaggio Avanti", "SW4": "Fairchild Metroliner", "DHC6": "Twin Otter",
    "R22": "Robinson R22", "R44": "Robinson R44", "R66": "Robinson R66",
    "B06": "Bell 206 JetRanger", "B206": "Bell 206", "B407": "Bell 407", "B412": "Bell 412", "B429": "Bell 429", "B505": "Bell 505",
    "B212": "Bell 212", "B222": "Bell 222", "B47G": "Bell 47",
    "AS50": "Airbus H125 / AS350", "AS55": "Airbus AS355", "EC30": "Airbus H130", "EC35": "Airbus H135",
    "EC45": "Airbus H145", "H125": "Airbus H125", "H130": "Airbus H130", "H135": "Airbus H135", "H145": "Airbus H145",
    "H160": "Airbus H160", "BK17": "MBB/Kawasaki BK117", "A109": "Leonardo AW109", "A119": "Leonardo AW119",
    "A139": "Leonardo AW139", "S76": "Sikorsky S-76", "S92": "Sikorsky S-92", "H60": "Sikorsky Black Hawk", "UH60": "Sikorsky UH-60 Black Hawk",
    "MD52": "MD 500", "MD60": "MD 600", "MD90": "MD 902 Explorer", "EXPL": "MD 902 Explorer", "CH47": "Boeing CH-47 Chinook", "V22": "Bell Boeing V-22 Osprey",
    "C130": "Lockheed C-130 Hercules", "C30J": "Lockheed C-130J Super Hercules", "C17": "Boeing C-17 Globemaster",
    "C5M": "Lockheed C-5M Super Galaxy", "K35R": "Boeing KC-135 Stratotanker", "KC46": "Boeing KC-46 Pegasus",
    "T38": "Northrop T-38 Talon", "T6": "Beechcraft T-6 Texan II", "T45": "Boeing T-45 Goshawk",
    "F16": "F-16 Fighting Falcon", "F18": "F/A-18 Hornet", "F18H": "F/A-18 Hornet", "F18S": "F/A-18 Super Hornet",
    "F35": "F-35 Lightning II", "P8": "Boeing P-8 Poseidon",
}

_ICAO_CS_RE = re.compile(r"^([A-Z]{3})\d{1,4}[A-Z]{0,2}$")
_IATA_CS_RE = re.compile(r"^([A-Z0-9]{2})\d{1,4}[A-Z]?$")


def airline_name(callsign_or_query):
    s = re.sub(r"[\s_-]+", "", str(callsign_or_query or "")).upper()
    if not s:
        return ""
    m = _ICAO_CS_RE.match(s)
    if m and m.group(1) in _AIRLINES_ICAO:
        return _AIRLINES_ICAO[m.group(1)]
    m = _IATA_CS_RE.match(s)
    if m and m.group(1) in _AIRLINES_IATA:
        return _AIRLINES_IATA[m.group(1)]
    return ""


def aircraft_model_name(icao_type):
    t = str(icao_type or "").strip().upper()
    return _MODELS.get(t, "") if t else ""


def _ro_annotations():
    return {
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False,
    }


def _rw_annotations(*, destructive=False):
    return {
        "readOnlyHint": False,
        "destructiveHint": bool(destructive),
        "idempotentHint": True,
        "openWorldHint": False,
    }


TOOL_DEFINITIONS = [
    {
        "name": "get_overhead_flights",
        "title": "Get Overhead Flights",
        "description": (
            "Return aircraft currently flying overhead (within the overhead radius of home) "
            "plus the rolling 30-minute Recently Overhead pass log, including callsign, airline, aircraft model, "
            "registered owner, route, altitude, speed, and closest approach distance."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {
                    "type": "integer",
                    "description": "Maximum number of current overhead aircraft and recent passes to return (1-50, default 10).",
                    "minimum": 1,
                    "maximum": 50,
                },
                "radius_mi": {
                    "type": "number",
                    "description": "Optional overhead radius in miles (0.5-70). Defaults to the server's configured overhead radius.",
                    "minimum": 0.5,
                    "maximum": 70,
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "search_aircraft",
        "title": "Search Nearby Aircraft",
        "description": (
            "Search and filter live aircraft around home by callsign, airline name (e.g. 'American Airlines'), "
            "aircraft model (e.g. 'Boeing 787' or 'B738'), registration, hex, owner, or airport code, "
            "plus traffic category (hub, heavy, private, ga, heli, military, emergency, watched), "
            "maximum distance in miles, and altitude band in feet."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Optional substring to match against callsign, airline name, aircraft model/type, registration, ICAO hex, owner name, or airport code.",
                },
                "category": {
                    "type": "string",
                    "enum": list(VALID_CATEGORIES),
                    "description": "Optional traffic category filter (default: all).",
                },
                "max_distance_mi": {
                    "type": "number",
                    "description": "Optional maximum distance from home in miles.",
                    "minimum": 0,
                    "maximum": 500,
                },
                "min_alt_ft": {
                    "type": "number",
                    "description": "Optional minimum altitude in feet.",
                },
                "max_alt_ft": {
                    "type": "number",
                    "description": "Optional maximum altitude in feet.",
                },
                "include_ground": {
                    "type": "boolean",
                    "description": "Include aircraft on the ground (default: false).",
                },
                "limit": {
                    "type": "integer",
                    "description": "Maximum aircraft to return (1-100, default 25).",
                    "minimum": 1,
                    "maximum": 100,
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_flight_details",
        "title": "Get Flight Details",
        "description": (
            "Look up detailed live or recent overhead information for one specific aircraft by "
            "ICAO hex, callsign/flight number, or tail registration. Hydrates route and registered owner "
            "on demand when not yet cached, and includes plain-English airline/model names, bearing and "
            "elevation angle from home, runway touchdown ETA (excluding taxi-in), and track summary."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "identifier": {
                    "type": "string",
                    "description": "Aircraft ICAO hex (e.g. A1B2C3), callsign/flight (e.g. AAL1234), or registration (e.g. N123AB).",
                },
            },
            "required": ["identifier"],
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_watched_flights",
        "title": "Get Watched Pickup Flights",
        "description": (
            "Return the watched flights list with live flight status, estimated runway touchdown time, "
            "airport drive time, baggage buffer, and 'Leave by' pickup countdown."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_airport_status",
        "title": "Get Home Airport & Feed Status",
        "description": (
            "Return home hub airport status: METAR weather, active runway landing flow, "
            "approaching aircraft count, current drive times to the airport, ADS-B feed health, "
            "and local RTL-SDR telemetry when connected."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_airspace_at_point",
        "title": "Get FAA Airspace Zones at Point",
        "description": (
            "Return US FAA airspace zones (Class B/C/D, restricted/prohibited/MOA, long-term defense TFRs) "
            "containing home (default) or a given latitude/longitude within 3 degrees of home. "
            "Informational only; US coverage only."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "lat": {
                    "type": "number",
                    "description": "Optional latitude in decimal degrees (defaults to home latitude; must be within 3 degrees of home).",
                },
                "lon": {
                    "type": "number",
                    "description": "Optional longitude in decimal degrees (defaults to home longitude; must be within 3 degrees of home).",
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_sky_tonight",
        "title": "Get Sky Tonight Observatory Report",
        "description": (
            "Return real-time astronomy and night-sky conditions from home: twilight/darkness phase, "
            "next sunset/sunrise, Moon phase and illumination, visible naked-eye planets (Mercury, Venus, "
            "Mars, Jupiter, Saturn) with direction and elevation, active and upcoming annual meteor showers "
            "(radiant direction, peak date, ZHR), prominent constellations and bright stars currently up, "
            "and live/upcoming ISS, Tiangong, and Hubble satellite passes."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "hours": {
                    "type": "integer",
                    "description": "Lookahead window in hours for upcoming satellite passes (1-48, default 24).",
                    "minimum": 1,
                    "maximum": 48,
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_radar_snapshot",
        "title": "Get Point-in-Time Radar Snapshot PNG",
        "description": (
            "Render and return a point-in-time Nocturne ATC radar scope PNG image centered on home "
            "(with range rings, hub runways and landing corridors, altitude-colored aircraft, recent trails, "
            "and callsign/altitude labels) plus a live UI deep-link URL."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "radius_mi": {
                    "type": "number",
                    "description": "Radar scope radius in miles (3-70, default 25).",
                    "minimum": 3,
                    "maximum": 70,
                },
                "category": {
                    "type": "string",
                    "enum": list(VALID_CATEGORIES),
                    "description": "Optional traffic category filter to plot (default: all).",
                },
                "focus": {
                    "type": "string",
                    "description": "Optional aircraft ICAO hex, callsign, or tail registration to highlight with a gold reticle.",
                },
                "include_ground": {
                    "type": "boolean",
                    "description": "Include aircraft on the ground (default: false).",
                },
                "size_px": {
                    "type": "integer",
                    "description": "Square image width/height in pixels (480-800, default 640).",
                    "minimum": 480,
                    "maximum": 800,
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
        "_meta": {"ui": {"resourceUri": "ui://overmyhouse/radar"}},
    },
    {
        "name": "get_weather_and_alerts",
        "title": "Get Local Weather, Stargazing Gear & Active Alerts",
        "description": (
            "Return hyperlocal Open-Meteo weather (temperature, feels-like, dew point, humidity, low/mid/high cloud cover, "
            "visibility, wind/gusts, 12h hourly forecast), a 0-100 stargazing viewing rating with practical gear tips "
            "(dew shield, tripod stability, layered clothing) and clearest upcoming window, plus active NOAA/NWS weather "
            "alerts and FAA NAS airport operational alerts (Ground Stops, Ground Delays, closures)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "airport": {
                    "type": "string",
                    "description": "Optional 3-letter US airport IATA code (e.g. DFW, JFK) for FAA operational alerts. Defaults to the configured home hub airport.",
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_airport_wait_times",
        "title": "Get Airport TSA Security Wait Times",
        "description": (
            "Return live per-terminal airport TSA security checkpoint wait times (General & TSA PreCheck lanes) "
            "for supported US airports (DFW, JFK, LGA, EWR, DCA, DTW, PDX, SLC), plus active FAA NAS operational "
            "alerts and official airport security page links for all airports."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "airport": {
                    "type": "string",
                    "description": "Optional 3-letter airport IATA code (e.g. DFW, JFK). Defaults to the configured home hub airport.",
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_drive_time",
        "title": "Get Live Airport Drive Time",
        "description": (
            "Return the current drive time from home to the configured airport (with tolls, without tolls, "
            "user preference, live traffic status, and data source)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_recent_overhead",
        "title": "Get Recent Overhead Passes",
        "description": (
            "Return the rolling 30-minute log of aircraft that flew directly over home, sorted most recent first, "
            "including closest approach distance, peak elevation angle, airline, model, owner, route, and age."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {
                    "type": "integer",
                    "description": "Maximum number of recent overhead passes to return (1-40, default 15).",
                    "minimum": 1,
                    "maximum": 40,
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_daily_stats",
        "title": "Get 24-Hour Overhead Sky Stats & Highlights",
        "description": (
            "Return rolling 24-hour overhead flight statistics around home: total passes, unique aircraft, "
            "category breakdown (commercial, private, military, helicopter, GA), lowest/highest/fastest/closest "
            "passes, top airlines & aircraft models, and notable rare passes."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "hours": {
                    "type": "integer",
                    "description": "Lookback window in hours (1-24, default 24).",
                    "minimum": 1,
                    "maximum": 24,
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
    {
        "name": "get_aviation_weather",
        "title": "Get Airport TAF Forecast & Nearby PIREPs",
        "description": (
            "Return official aviationweather.gov Terminal Aerodrome Forecast (TAF) for the home hub "
            "(or requested airport) plus recent Pilot Reports (PIREPs) within 75 miles for turbulence, "
            "icing, and sky conditions."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "airport": {
                    "type": "string",
                    "description": "Optional 3-letter IATA or 4-letter ICAO airport code (defaults to home hub).",
                },
                "radius_mi": {
                    "type": "number",
                    "description": "Optional search radius in miles for nearby PIREPs (20-150, default 75).",
                    "minimum": 20,
                    "maximum": 150,
                },
            },
            "additionalProperties": False,
        },
        "annotations": _ro_annotations(),
    },
]

WRITE_TOOL_DEFINITIONS = [
    {
        "name": "watch_flight",
        "title": "Watch a Flight for Pickup",
        "description": (
            "Add or update a flight on the OverMyHouse pickup watchlist so it is highlighted on the live dashboard "
            "with a 'Leave by' countdown. Disabled in READ_ONLY or DEMO_MODE."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "identifier": {
                    "type": "string",
                    "description": "Flight number / callsign (e.g. AA1234 or AAL1234), tail number (e.g. N123AB), or 6-character ICAO hex.",
                },
                "label": {
                    "type": "string",
                    "description": "Optional short label shown on the pickup card (e.g. 'Mom' or 'Guest', max 40 chars).",
                },
            },
            "required": ["identifier"],
            "additionalProperties": False,
        },
        "annotations": _rw_annotations(destructive=False),
    },
    {
        "name": "unwatch_flight",
        "title": "Remove a Watched Flight",
        "description": (
            "Remove a flight from the OverMyHouse pickup watchlist by flight number/callsign, label, or watch ID. "
            "Disabled in READ_ONLY or DEMO_MODE."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "identifier": {
                    "type": "string",
                    "description": "Watch ID, flight number/callsign (e.g. AA1234), or label to remove.",
                },
            },
            "required": ["identifier"],
            "additionalProperties": False,
        },
        "annotations": _rw_annotations(destructive=True),
    },
]

RESOURCE_DEFINITIONS = [
    {
        "uri": "overmyhouse://status/summary",
        "name": "Home Airspace & Weather Summary",
        "description": "Situational awareness briefing: hub runway flow, local weather & stargazing score, active alerts, airborne count, watched flights, drive time, and TSA wait times.",
        "mimeType": "text/markdown",
    },
    {
        "uri": "overmyhouse://flights/recent-overhead",
        "name": "Recent Overhead Passes (30 min)",
        "description": "Rolling 30-minute log of aircraft that flew directly over home.",
        "mimeType": "application/json",
    },
    {
        "uri": "overmyhouse://flights/watched",
        "name": "Watched Pickup Flights",
        "description": "Active watched flights list with live touchdown ETAs and Leave-by pickup margins.",
        "mimeType": "application/json",
    },
    {
        "uri": "overmyhouse://sky/tonight",
        "name": "Sky Tonight Observatory & Weather Briefing",
        "description": "Tonight's visible planets, Moon phase, meteor showers, ISS/Tiangong/Hubble passes, cloud cover, and stargazing gear tips.",
        "mimeType": "text/markdown",
    },
    {
        "uri": "overmyhouse://alerts/active",
        "name": "Active Weather & FAA Alerts",
        "description": "Live NOAA/NWS weather watches/warnings/advisories and FAA NAS airport operational alerts.",
        "mimeType": "application/json",
    },
    {
        "uri": "overmyhouse://radar/latest.png",
        "name": "Latest Radar Scope Snapshot (PNG)",
        "description": "Fresh point-in-time 640x640 Nocturne ATC radar scope PNG centered on home.",
        "mimeType": "image/png",
    },
    {
        "uri": "overmyhouse://stats/daily",
        "name": "24-Hour Overhead Sky Stats",
        "description": "Rolling 24-hour overhead pass counts, lowest/fastest/closest records, top airlines, and rare traffic highlights.",
        "mimeType": "application/json",
    },
    {
        "uri": "ui://overmyhouse/radar",
        "name": "Interactive Radar Widget (MCP App)",
        "description": "Interactive Nocturne ATC HTML5 Canvas radar widget for MCP Apps-compatible clients (Claude Desktop, Cursor, VS Code).",
        "mimeType": "text/html;profile=mcp-app",
    },
]

RESOURCE_TEMPLATE_DEFINITIONS = [
    {
        "uriTemplate": "overmyhouse://flight/{identifier}",
        "name": "Flight Details by Identifier",
        "description": "Live or recent hydrated flight details for a callsign, tail registration, or ICAO hex.",
        "mimeType": "application/json",
    },
]

PROMPT_DEFINITIONS = [
    {
        "name": "pickup_check",
        "title": "Airport Pickup Leave-By Check",
        "description": "Check a specific arriving flight, runway touchdown ETA, drive time, and baggage buffer to recommend when to leave for pickup.",
        "arguments": [
            {"name": "flight", "description": "Flight number, callsign, or tail number (e.g. AA1234).", "required": True},
        ],
    },
    {
        "name": "dropoff_check",
        "title": "Airport Drop-Off Timing Check",
        "description": "Combine live airport drive time, TSA security checkpoint wait times, and FAA/weather alerts to recommend when to leave for drop-off.",
        "arguments": [
            {"name": "airport", "description": "Optional 3-letter airport code (defaults to home hub).", "required": False},
            {"name": "terminal", "description": "Optional terminal or airline (e.g. Terminal D).", "required": False},
            {"name": "flight_time", "description": "Optional departure time (e.g. 6:30 PM).", "required": False},
        ],
    },
    {
        "name": "loud_plane_check",
        "title": "What Was That Loud Plane?",
        "description": "Identify the lowest/closest aircraft or helicopter overhead right now or in the last few minutes, with a radar snapshot.",
        "arguments": [],
    },
    {
        "name": "sky_briefing",
        "title": "Stargazing & Sky Tonight Briefing",
        "description": "Combine tonight's planets, Moon, meteor showers, and ISS/Tiangong/Hubble passes with local cloud cover, dew risk, and gear tips.",
        "arguments": [],
    },
    {
        "name": "rare_traffic_scan",
        "title": "Rare & Interesting Traffic Scan",
        "description": "Scan nearby military, helicopter, and private jet traffic, look up registered owners, and attach a radar snapshot.",
        "arguments": [],
    },
    {
        "name": "hub_traffic_report",
        "title": "Home Hub Airport Status Report",
        "description": "Summarize home airport runway flow, METAR weather, FAA alerts, TSA security wait times, approaching traffic, and a 30 mi radar snapshot.",
        "arguments": [],
    },
]


def check_bearer_token(auth_header, expected_token):
    """Constant-time Bearer token check. Returns True when expected_token is empty."""
    expected = (expected_token or "").strip()
    if not expected:
        return True
    raw = (auth_header or "").strip()
    if len(raw) < 7 or raw[:7].lower() != "bearer ":
        return False
    provided = raw[7:].strip()
    if not provided:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


_CGNAT_NET = ipaddress.ip_network("100.64.0.0/10")
_MAX_RATE_IPS = 256
DEFAULT_RATE_LIMIT_PER_MIN = 60
DEFAULT_HEAVY_RATE_LIMIT_PER_MIN = 12
EXPENSIVE_TOOLS = frozenset({
    "get_radar_snapshot",
    "get_aviation_weather",
    "get_weather_and_alerts",
    "get_airport_wait_times",
    "get_airspace_at_point",
    "get_flight_details",
})
EXPENSIVE_RESOURCES = frozenset({
    "overmyhouse://radar/latest.png",
    "overmyhouse://status/summary",
    "overmyhouse://alerts/active",
})


def _extract_hostname(host_header):
    """Extract lowercase hostname without port or IPv6 brackets from a Host header."""
    s = (host_header or "").strip()
    if not s or any(c.isspace() or c in "\"'<>/\\@" for c in s):
        return ""
    if s.startswith("["):
        end = s.find("]")
        if end <= 1:
            return ""
        rest = s[end + 1:]
        if rest and (not rest.startswith(":") or not rest[1:].isdigit()):
            return ""
        return s[1:end].lower()
    if ":" in s:
        host, port = s.rsplit(":", 1)
        if not port.isdigit():
            return ""
        s = host
    return s.rstrip(".").lower()


def parse_allowed_hosts(raw):
    """Parse comma-separated MCP_ALLOWED_HOSTS into a tuple of normalized lowercase hostnames/patterns."""
    if not raw:
        return ()
    out = []
    for part in str(raw).split(","):
        item = part.strip().lower()
        if not item:
            continue
        if item.startswith("*."):
            base = _extract_hostname(item[2:])
            if base:
                out.append(f"*.{base}")
        else:
            h = _extract_hostname(item)
            if h:
                out.append(h)
    return tuple(dict.fromkeys(out))


def is_allowed_mcp_host(host_header, *, allowed_hosts=(), public_base_url=""):
    """Validate Host header on /mcp to prevent DNS rebinding (MCP Streamable HTTP spec).

    Allows localhost, loopback, RFC1918/private/link-local IPs, Tailscale CGNAT (100.64.0.0/10),
    mDNS (*.local), Tailscale MagicDNS, PUBLIC_BASE_URL host, and MCP_ALLOWED_HOSTS entries.
    """
    host = _extract_hostname(host_header)
    if not host:
        return False

    if host == "localhost" or host.endswith(".localhost"):
        return True

    # IP literals: loopback, RFC1918/private, link-local, or Tailscale CGNAT (100.64.0.0/10)
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_loopback or ip.is_private or ip.is_link_local:
            return True
        if isinstance(ip, ipaddress.IPv4Address) and ip in _CGNAT_NET:
            return True
        return False
    except ValueError:
        pass

    labels = [lbl for lbl in host.split(".") if lbl]
    # mDNS *.local
    if len(labels) >= 2 and labels[-1] == "local":
        return True
    # Tailscale MagicDNS suffix
    if len(labels) >= 3 and labels[-2:] == ["ts", "net"]:
        return True

    # PUBLIC_BASE_URL host (if configured)
    if public_base_url:
        try:
            pub_host = _extract_hostname(urllib.parse.urlsplit(public_base_url).netloc)
            if pub_host and host == pub_host:
                return True
        except Exception:
            pass

    # Explicit MCP_ALLOWED_HOSTS entries (exact or *.domain)
    for pat in allowed_hosts or ():
        p = str(pat or "").strip().lower()
        if not p:
            continue
        if p.startswith("*."):
            suffix = p[1:]  # ".example.com"
            if host.endswith(suffix) and len(host) > len(suffix):
                return True
        elif host == p:
            return True

    return False


def is_expensive_mcp_request(msg):
    """Return True if a parsed JSON-RPC message invokes a CPU- or upstream-heavy MCP operation."""
    if not isinstance(msg, dict):
        return False
    method = msg.get("method")
    params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
    if method == "tools/call":
        return params.get("name") in EXPENSIVE_TOOLS
    if method == "resources/read":
        uri = str(params.get("uri") or "")
        return uri in EXPENSIVE_RESOURCES or uri.startswith("overmyhouse://flight/")
    return False


class McpRateLimiter:
    """Thread-safe, bounded per-IP sliding-window rate limiter for POST /mcp."""

    def __init__(self, max_per_min=DEFAULT_RATE_LIMIT_PER_MIN, heavy_max_per_min=DEFAULT_HEAVY_RATE_LIMIT_PER_MIN, window_s=60.0):
        self._lock = threading.Lock()
        self.max_per_min = max(1, int(max_per_min))
        self.heavy_max_per_min = max(1, int(heavy_max_per_min))
        self.window_s = float(window_s)
        self._general = {}  # ip -> deque[float]
        self._heavy = {}    # ip -> deque[float]

    def reset(self):
        with self._lock:
            self._general.clear()
            self._heavy.clear()

    def _prune_bucket(self, table, ip, now):
        dq = table.get(ip)
        if dq is None:
            if len(table) >= _MAX_RATE_IPS:
                # Evict least-recently-active IP to keep memory strictly bounded
                oldest_ip = min(table, key=lambda k: table[k][-1] if table[k] else 0.0)
                table.pop(oldest_ip, None)
            dq = deque()
            table[ip] = dq
        cutoff = now - self.window_s
        while dq and dq[0] <= cutoff:
            dq.popleft()
        return dq

    def check(self, ip, *, heavy=False, now=None):
        """Record a request if under limit. Returns (allowed: bool, retry_after_s: int)."""
        now = time.monotonic() if now is None else float(now)
        key = str(ip or "unknown")[:64]
        with self._lock:
            gen_dq = self._prune_bucket(self._general, key, now)
            if len(gen_dq) >= self.max_per_min:
                retry = max(1, int(math.ceil(self.window_s - (now - gen_dq[0]))))
                return False, retry
            heavy_dq = None
            if heavy:
                heavy_dq = self._prune_bucket(self._heavy, key, now)
                if len(heavy_dq) >= self.heavy_max_per_min:
                    retry = max(1, int(math.ceil(self.window_s - (now - heavy_dq[0]))))
                    return False, retry
            gen_dq.append(now)
            if heavy_dq is not None:
                heavy_dq.append(now)
            return True, 0


def _finite_number(val, name):
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{name} must be a number")
    f = float(val)
    if not math.isfinite(f):
        raise ValueError(f"{name} must be finite")
    return f


def _parse_int(val, name, default, lo, hi):
    """Validate an integer argument. Out-of-range values are rejected (not silently clamped)."""
    if val is None:
        return default
    if isinstance(val, float) and math.isfinite(val) and val.is_integer():
        val = int(val)  # JSON clients may send 5.0
    if isinstance(val, bool) or not isinstance(val, int):
        raise ValueError(f"{name} must be an integer")
    if val < lo or val > hi:
        raise ValueError(f"{name} must be between {lo} and {hi}")
    return val


ECHO_MAX_CHARS = 48


def _echo(val, max_len=ECHO_MAX_CHARS):
    """Shorten user-supplied text before echoing it back in messages (never echo unbounded input)."""
    s = str(val if val is not None else "")
    s = "".join(ch if ch.isprintable() else " " for ch in s)
    if len(s) <= max_len:
        return s
    return s[:max_len] + "…"


def _bearing_deg(lat1, lon1, lat2, lon2):
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return round((math.degrees(math.atan2(y, x)) + 360.0) % 360.0, 1)


def _cardinal(deg):
    if deg is None:
        return ""
    idx = int((float(deg) + 11.25) // 22.5) % 16
    return _CARDINALS[idx]


def _elevation_deg(d_home_mi, alt_ft, home_elev_m):
    if d_home_mi is None or alt_ft is None:
        return None
    horiz_m = max(1.0, float(d_home_mi) * 1609.344)
    alt_m = float(alt_ft) * 0.3048 - float(home_elev_m or 0.0)
    return round(math.degrees(math.atan2(alt_m, horiz_m)), 1)


def _route_label(rt):
    if not isinstance(rt, dict):
        return None
    frm = (rt.get("from") or "").strip()
    to = (rt.get("to") or "").strip()
    if not frm and not to:
        return None
    s = f"{frm or '?'} -> {to or '?'}"
    if rt.get("uncertain"):
        s += " (uncertain)"
    return s


def _owner_summary(own):
    if not isinstance(own, dict):
        return None
    name = (own.get("name") or "").strip()
    if not name:
        return None
    out = {"name": name}
    if own.get("trustee"):
        out["trustee"] = True
    if own.get("country"):
        out["country"] = own["country"]
    return out


def _ui_url(provider, query=""):
    base = ""
    if provider.get("get_base_url"):
        try:
            base = str(provider["get_base_url"]() or "").strip().rstrip("/")
        except Exception:
            base = ""
    if not base:
        return f"/?{query}" if query else "/"
    return f"{base}/?{query}" if query else f"{base}/"


def _summarize_aircraft(a, home):
    home_lat = home.get("lat")
    home_lon = home.get("lon")
    home_elev_m = home.get("elev_m", 0)
    brg = None
    el = None
    if home_lat is not None and home_lon is not None and a.get("lat") is not None and a.get("lon") is not None:
        brg = _bearing_deg(home_lat, home_lon, a["lat"], a["lon"])
        el = _elevation_deg(a.get("d_home"), a.get("alt"), home_elev_m)
    cs = a.get("callsign") or ""
    ac_type = a.get("type") or a.get("ac_type") or ""
    air = airline_name(cs) or airline_name(a.get("query") or "")
    mod = aircraft_model_name(ac_type)
    out = {
        "hex": a.get("hex") or "",
        "callsign": cs,
        "airline": air or None,
        "reg": a.get("reg") or "",
        "type": ac_type,
        "model": mod or None,
        "kind": a.get("kind") or "",
        "military": bool(a.get("mil")),
        "private_jet": bool(a.get("biz")),
        "ga": bool(a.get("ga")),
        "watched": bool(a.get("watched")),
        "emergency": a.get("emergency") or "",
        "squawk": a.get("squawk") or "",
        "alt_ft": a.get("alt"),
        "ground": bool(a.get("ground")),
        "gs_kt": a.get("gs"),
        "track_deg": a.get("track"),
        "vrate_fpm": a.get("vrate"),
        "lat": a.get("lat"),
        "lon": a.get("lon"),
        "distance_mi": a.get("d_home"),
        "bearing_deg": brg,
        "cardinal": _cardinal(brg),
        "elevation_deg": el,
        "route": _route_label(a.get("route")),
        "owner": _owner_summary(a.get("owner")),
    }
    if a.get("landing_dfw") or a.get("toward_dfw"):
        out["hub_approach"] = {
            "landing": bool(a.get("landing_dfw")),
            "toward": bool(a.get("toward_dfw")),
            "phase": a.get("dfw_phase") or "",
            "eta_min": a.get("eta_min"),
            "eta_touchdown_min": a.get("eta_min"),
            "eta_basis": "runway_touchdown_excluding_taxi",
        }
    if a.get("hint"):
        out["ga_hint"] = a["hint"]
    return out


def _matches_category(a, category):
    if category == "all":
        return True
    if category == "hub":
        return bool(a.get("landing_dfw") or a.get("toward_dfw"))
    if category == "heavy":
        return a.get("kind") == "heavy"
    if category == "private":
        return bool(a.get("biz"))
    if category == "ga":
        return bool(a.get("ga") or a.get("kind") in ("ga", "heli"))
    if category == "heli":
        return a.get("kind") == "heli"
    if category == "military":
        return bool(a.get("mil"))
    if category == "emergency":
        return bool(a.get("emergency"))
    if category == "watched":
        return bool(a.get("watched"))
    return False


def _matches_query(a, q):
    if not q:
        return True
    ql = q.lower()
    cs = a.get("callsign") or ""
    ac_type = a.get("type") or a.get("ac_type") or ""
    fields = [
        cs,
        airline_name(cs),
        a.get("reg") or "",
        a.get("hex") or "",
        ac_type,
        aircraft_model_name(ac_type),
    ]
    own = a.get("owner")
    if isinstance(own, dict) and own.get("name"):
        fields.append(own["name"])
    rt = a.get("route")
    if isinstance(rt, dict):
        fields.append(rt.get("from") or "")
        fields.append(rt.get("to") or "")
    return any(ql in str(f).lower() for f in fields if f)


def _format_plane_line(p):
    ident = p["callsign"] or p["reg"] or p["hex"] or "Unknown"
    bits = []
    if p.get("airline"):
        bits.append(p["airline"])
    if p.get("model"):
        bits.append(p["model"])
    elif p.get("type"):
        bits.append(p["type"])
    if p.get("military"):
        bits.append("MIL")
    elif p.get("private_jet"):
        bits.append("PVT")
    elif p.get("kind") == "heli":
        bits.append("HELI")
    if p.get("route"):
        bits.append(p["route"])
    if p.get("owner") and p["owner"].get("name"):
        bits.append(f"owner: {p['owner']['name']}")
    if p.get("ground"):
        bits.append("on ground")
    elif p.get("alt_ft") is not None:
        bits.append(f"{p['alt_ft']:,} ft")
    if p.get("gs_kt") is not None:
        bits.append(f"{p['gs_kt']} kt")
    if p.get("distance_mi") is not None:
        loc = f"{p['distance_mi']} mi"
        if p.get("cardinal"):
            loc += f" {p['cardinal']}"
        bits.append(loc)
    app = p.get("hub_approach")
    if isinstance(app, dict) and app.get("landing") and app.get("eta_touchdown_min") is not None:
        ph = app.get("phase") or "inbound"
        bits.append(f"{ph}, touchdown ~{app['eta_touchdown_min']}m")
    return f"- {ident}: " + " | ".join(bits) if bits else f"- {ident}"


def _point_in_ring(lon, lat, ring):
    """Ray-casting point-in-ring test for a GeoJSON linear ring [[lon, lat], ...]."""
    if not isinstance(ring, (list, tuple)) or len(ring) < 3:
        return False
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        pi = ring[i]
        pj = ring[j]
        if not (isinstance(pi, (list, tuple)) and isinstance(pj, (list, tuple)) and len(pi) >= 2 and len(pj) >= 2):
            j = i
            continue
        xi, yi = float(pi[0]), float(pi[1])
        xj, yj = float(pj[0]), float(pj[1])
        if (yi > lat) != (yj > lat):
            denom = yj - yi
            if denom != 0.0:
                x_intersect = (xj - xi) * (lat - yi) / denom + xi
                if lon < x_intersect:
                    inside = not inside
        j = i
    return inside


def _point_in_polygon(lon, lat, rings):
    if not isinstance(rings, (list, tuple)) or not rings:
        return False
    if not _point_in_ring(lon, lat, rings[0]):
        return False
    for hole in rings[1:]:
        if _point_in_ring(lon, lat, hole):
            return False
    return True


def point_in_geometry(lon, lat, geometry):
    """Return True if (lon, lat) lies inside a GeoJSON Polygon or MultiPolygon."""
    if not isinstance(geometry, dict):
        return False
    gtype = geometry.get("type")
    coords = geometry.get("coordinates")
    if gtype == "Polygon":
        return _point_in_polygon(lon, lat, coords)
    if gtype == "MultiPolygon" and isinstance(coords, (list, tuple)):
        return any(_point_in_polygon(lon, lat, poly) for poly in coords)
    return False


def _alt_band_text(props):
    floor = props.get("floor")
    ceiling = props.get("ceiling")
    low = floor.get("text") if isinstance(floor, dict) else (props.get("lower_text") or props.get("lower"))
    high = ceiling.get("text") if isinstance(ceiling, dict) else (props.get("upper_text") or props.get("upper"))
    if not low and not high:
        return None
    if not low:
        return f"up to {high}"
    if not high:
        return f"{low} and above"
    return f"{low} to {high}"


def _match_identifier(item, needle):
    for k in ("hex", "callsign", "reg", "query"):
        v = (item.get(k) or "").strip().upper().lstrip("~")
        if v and v == needle:
            return True
    return False


def _tool_get_overhead_flights(args, provider):
    limit = _parse_int(args.get("limit"), "limit", 10, 1, 50)
    state = provider["get_state"]()
    home = state.get("home") or {}
    default_r = float(state.get("overhead_radius_mi") or 3.5)
    if args.get("radius_mi") is not None:
        radius_mi = _finite_number(args.get("radius_mi"), "radius_mi")
        if radius_mi < 0.5 or radius_mi > 70.0:
            raise ValueError("radius_mi must be between 0.5 and 70")
    else:
        radius_mi = default_r

    ac_list = state.get("aircraft") or []
    current = [
        a for a in ac_list
        if not a.get("ground") and a.get("d_home") is not None and float(a["d_home"]) <= radius_mi
    ]
    current.sort(key=lambda a: float(a["d_home"]))
    current_out = [_summarize_aircraft(a, home) for a in current[:limit]]

    now = float(state.get("now") or time.time())
    recent_raw = state.get("overhead") or []
    recent_out = []
    for p in recent_raw[:limit]:
        row = _summarize_aircraft(p, home)
        closest_at = p.get("closest_at")
        row["min_distance_mi"] = p.get("min_d_mi", p.get("d_home"))
        row["age_min"] = max(0, round((now - float(closest_at)) / 60)) if closest_at else None
        row["currently_overhead"] = bool(p.get("active"))
        recent_out.append(row)

    lines = [f"Overhead flights within {radius_mi:g} mi of home:"]
    if current_out:
        lines.append(f"Currently overhead ({len(current)} total, showing {len(current_out)}):")
        lines.extend(_format_plane_line(p) for p in current_out)
    else:
        lines.append("Currently overhead: none.")
    if recent_out:
        lines.append(f"Recent overhead passes (last 30 min, showing {len(recent_out)} of {len(recent_raw)}):")
        for p in recent_out:
            age = f" ({p['age_min']}m ago)" if p["age_min"] is not None else ""
            lines.append(_format_plane_line(p) + age)
    else:
        lines.append("Recent overhead passes: none recorded in the last 30 minutes.")

    return "\n".join(lines), {
        "radius_mi": radius_mi,
        "home": {"lat": home.get("lat"), "lon": home.get("lon")},
        "feed_ok": bool(state.get("feed_ok")),
        "data_age_s": state.get("age_s"),
        "current_count": len(current),
        "current_overhead": current_out,
        "recent_count": len(recent_raw),
        "recent_overhead": recent_out,
    }


def _tool_search_aircraft(args, provider):
    query = args.get("query")
    if query is not None and not isinstance(query, str):
        raise ValueError("query must be a string")
    query = (query or "").strip()

    category = args.get("category")
    if category is None:
        category = "all"
    elif not isinstance(category, str):
        raise ValueError("category must be a string")
    else:
        category = category.strip().lower() or "all"
    if category not in VALID_CATEGORIES:
        raise ValueError(f"category must be one of: {', '.join(VALID_CATEGORIES)}")

    max_dist = None
    if args.get("max_distance_mi") is not None:
        max_dist = _finite_number(args.get("max_distance_mi"), "max_distance_mi")
        if max_dist < 0 or max_dist > 500:
            raise ValueError("max_distance_mi must be between 0 and 500")
    min_alt = _finite_number(args["min_alt_ft"], "min_alt_ft") if args.get("min_alt_ft") is not None else None
    max_alt = _finite_number(args["max_alt_ft"], "max_alt_ft") if args.get("max_alt_ft") is not None else None
    include_ground = args.get("include_ground", False)
    if not isinstance(include_ground, bool):
        raise ValueError("include_ground must be a boolean")
    limit = _parse_int(args.get("limit"), "limit", 25, 1, 100)

    state = provider["get_state"]()
    home = state.get("home") or {}
    matches = []
    for a in state.get("aircraft") or []:
        if not include_ground and a.get("ground"):
            continue
        if not _matches_category(a, category):
            continue
        if not _matches_query(a, query):
            continue
        if max_dist is not None and (a.get("d_home") is None or float(a["d_home"]) > max_dist):
            continue
        if min_alt is not None and (a.get("alt") is None or float(a["alt"]) < min_alt):
            continue
        if max_alt is not None and (a.get("alt") is None or float(a["alt"]) > max_alt):
            continue
        matches.append(a)

    matches.sort(key=lambda a: (float(a["d_home"]) if a.get("d_home") is not None else 9999.0))
    shown = [_summarize_aircraft(a, home) for a in matches[:limit]]

    header = f"Found {len(matches)} matching aircraft (showing {len(shown)}, category={category}"
    if query:
        header += f", query={_echo(query)!r}"
    header += "):"
    lines = [header]
    if shown:
        lines.extend(_format_plane_line(p) for p in shown)
    else:
        lines.append("No matching aircraft right now.")

    return "\n".join(lines), {
        "total_matches": len(matches),
        "shown": len(shown),
        "category": category,
        "query": _echo(query) or None,
        "feed_ok": bool(state.get("feed_ok")),
        "data_age_s": state.get("age_s"),
        "aircraft": shown,
    }


def _tool_get_flight_details(args, provider):
    raw_id = args.get("identifier")
    if not isinstance(raw_id, str) or not raw_id.strip():
        raise ValueError("identifier must be a non-empty string (hex, callsign, or registration)")
    needle = raw_id.strip().upper().lstrip("~")
    if len(needle) > 24:
        raise ValueError("identifier is too long")

    state = provider["get_state"]()
    home = state.get("home") or {}

    source = None
    found = None
    for a in state.get("aircraft") or []:
        if _match_identifier(a, needle):
            found = a
            source = "live"
            break
    if found is None:
        for p in state.get("overhead") or []:
            if _match_identifier(p, needle):
                found = p
                source = "recent_overhead"
                break
    if found is None:
        for w in state.get("watched") or []:
            if _match_identifier(w, needle):
                found = w
                source = "watched"
                break

    if found is None:
        return f"No live, recent overhead, or watched aircraft matched '{_echo(needle)}'.", {
            "found": False,
            "identifier": _echo(needle),
        }

    hx = (found.get("hex") or "").strip().upper()
    hydrated = False
    if provider.get("hydrate_flight") and (not found.get("route") or not found.get("owner")):
        try:
            res = provider["hydrate_flight"](
                hx,
                found.get("callsign") or found.get("query") or "",
                found.get("reg") or "",
                found.get("lat") if found.get("lat") is not None else home.get("lat"),
                found.get("lon") if found.get("lon") is not None else home.get("lon"),
            )
            hydrated = bool(res)
        except Exception:
            hydrated = False

    track_info = provider["get_track"](hx) if hx and provider.get("get_track") else None
    summary = _summarize_aircraft(found, home)
    summary["source"] = source
    summary["hydrated_on_demand"] = hydrated
    summary["ui_url"] = _ui_url(provider, f"view=map&r={int(round(float(state.get('default_radius_mi') or 25)))}")
    if source == "watched":
        summary["watch_status"] = found.get("status")
        summary["watch_message"] = found.get("message")
        summary["leave_by"] = found.get("leave_by")
        summary["leave_in_min"] = found.get("leave_in_min")

    if isinstance(track_info, dict):
        if track_info.get("owner"):
            summary["owner"] = _owner_summary(track_info["owner"])
        if track_info.get("route"):
            summary["route"] = _route_label(track_info["route"])
            summary["route_details"] = track_info["route"]
        trail = track_info.get("trail") or []
        summary["track_points"] = len(trail)
        if len(trail) >= 2:
            summary["track_alt_start_ft"] = trail[0][2]
            summary["track_alt_latest_ft"] = trail[-1][2]
        if track_info.get("route_pts"):
            summary["route_airports"] = [
                {"code": pt.get("code"), "name": pt.get("name"), "city": pt.get("city")}
                for pt in track_info["route_pts"]
            ]

    text = f"Flight details ({source}):\n{_format_plane_line(summary)}"
    if summary.get("elevation_deg") is not None:
        text += f"\nSky elevation from home: {summary['elevation_deg']} deg (bearing {summary['bearing_deg']} deg {summary['cardinal']})"
    if summary.get("hub_approach"):
        app = summary["hub_approach"]
        eta_s = f", runway touchdown ETA ~{app['eta_touchdown_min']} min (excludes taxi-in)" if app.get("eta_touchdown_min") is not None else ""
        text += f"\nHub approach: {app.get('phase') or 'inbound'}{eta_s}"
    return text, {"found": True, "aircraft": summary}


def _tool_get_watched_flights(args, provider):
    state = provider["get_state"]()
    watched = state.get("watched") or []
    out = []
    lines = []
    for w in watched:
        cs = w.get("callsign") or ""
        ac_type = w.get("ac_type") or ""
        item = {
            "id": w.get("id"),
            "query": w.get("query"),
            "label": w.get("label") or "",
            "callsign": cs,
            "airline": airline_name(cs) or airline_name(w.get("query") or "") or None,
            "type": ac_type,
            "model": aircraft_model_name(ac_type) or None,
            "hex": w.get("hex"),
            "status": w.get("status"),
            "message": w.get("message"),
            "eta_min": w.get("eta_min"),
            "eta_touchdown_min": w.get("eta_min"),
            "eta_basis": "runway_touchdown_excluding_taxi" if w.get("eta_min") is not None else None,
            "leave_by": w.get("leave_by"),
            "leave_in_min": w.get("leave_in_min"),
            "drive_min": w.get("drive_min"),
            "baggage_min": w.get("baggage_min"),
            "alt_ft": w.get("alt"),
            "gs_kt": w.get("gs"),
            "distance_mi": w.get("d_home"),
            "route": _route_label(w.get("route")),
            "owner": _owner_summary(w.get("owner")),
            "stale": bool(w.get("stale")),
        }
        out.append(item)
        lbl = f" ({item['label']})" if item["label"] else ""
        leave = f" | leave by {item['leave_by']}" if item.get("leave_by") else ""
        eta = f" | touchdown ETA ~{item['eta_touchdown_min']} min" if item.get("eta_touchdown_min") is not None else ""
        lines.append(f"- {item['query']}{lbl}: {item['status']} — {item['message']}{eta}{leave}")

    if not out:
        text = "No watched flights configured."
    else:
        text = f"Watched flights ({len(out)}):\n" + "\n".join(lines)
    return text, {"count": len(out), "watched": out, "drive": state.get("drive")}


def _tool_get_airport_status(args, provider):
    state = provider["get_state"]()
    wx_stations = provider["get_wx_stations"]() if provider.get("get_wx_stations") else {}
    hub = state.get("hub")
    hubs = state.get("hubs") or ([hub] if hub else [])
    flow = state.get("dfw_flow")
    hub_flows = state.get("hub_flows") or ({hub["code"]: flow} if hub and hub.get("code") and flow else {})
    ac_list = state.get("aircraft") or []
    airborne_n = sum(1 for a in ac_list if not a.get("ground"))
    approaching_n = sum(1 for a in ac_list if not a.get("ground") and a.get("landing_dfw"))
    drive = state.get("drive")
    sdr = state.get("sdr")

    lines = []
    if len(hubs) > 1:
        names = ", ".join(f"{h.get('code')} ({h.get('name') or ''})" for h in hubs)
        lines.append(f"Home hub airports ({len(hubs)}): {names}")
        for h in hubs:
            hc = h.get("code") or ""
            hf = hub_flows.get(hc)
            n_h = sum(1 for a in ac_list if not a.get("ground") and a.get("landing_dfw") and (a.get("app_hub") or (hub or {}).get("code")) == hc)
            if hf:
                lines.append(f"- {hc}: flow={hf.get('flow')} ({hf.get('label') or ''}), {n_h} approaching/landing")
            else:
                lines.append(f"- {hc}: {n_h} approaching/landing")
    elif hub:
        lines.append(f"Home hub airport: {hub.get('code')} ({hub.get('name') or ''})")
        if flow:
            lines.append(f"Runway flow: {flow.get('flow')} ({flow.get('label') or ''}) — {approaching_n} aircraft approaching/landing")
        else:
            lines.append(f"Approaching/landing aircraft: {approaching_n}")
    else:
        lines.append("Home hub airport: not configured (pure overhead home mode).")

    if wx_stations:
        lines.append("METAR weather:")
        for sta, w in sorted(wx_stations.items()):
            bits = []
            flt = w.get("flt") or w.get("fltcat")
            if flt:
                bits.append(str(flt))
            if w.get("temp_f") is not None:
                bits.append(f"{w['temp_f']}F")
            if w.get("wind"):
                bits.append(f"wind {w['wind']}")
            vis = w.get("vis") or (f"{w['visib']} SM" if w.get("visib") is not None else None)
            if vis:
                bits.append(f"vis {vis}")
            if w.get("clouds"):
                bits.append(str(w["clouds"]))
            lines.append(f"- {sta}: " + ", ".join(bits) if bits else f"- {sta}: available")

    if isinstance(drive, dict) and (drive.get("tolls_min") is not None or drive.get("no_tolls_min") is not None or drive.get("plain_min") is not None):
        if drive.get("tolls_min") is not None or drive.get("no_tolls_min") is not None:
            lines.append(
                f"Airport drive time ({drive.get('source') or 'configured'}): "
                f"tolls={drive.get('tolls_min')} min, no_tolls={drive.get('no_tolls_min')} min"
            )
        elif drive.get("plain_min") is not None:
            lines.append(f"Airport drive time ({drive.get('source') or 'configured'}): ~{drive.get('plain_min')} min")
        by_hub = drive.get("by_hub")
        if isinstance(by_hub, dict) and len(by_hub) > 1:
            hub_dr_bits = [f"{c}: {v.get('use_min')}m" for c, v in by_hub.items() if isinstance(v, dict) and v.get("use_min") is not None]
            if hub_dr_bits:
                lines.append("Per-hub drive times: " + ", ".join(hub_dr_bits))
    hub_code = (hub or {}).get("code") or ""
    faa_alerts = []
    sec_wait = None
    sec_waits_by_hub = {}
    if hub_code and provider.get("get_airport_wait"):
        try:
            aw = provider["get_airport_wait"]("") or {}
            entries = aw.get("airports") if isinstance(aw.get("airports"), list) and aw["airports"] else [aw]
            for idx, entry in enumerate(entries):
                ec = entry.get("airport") or (hub_code if idx == 0 else "")
                for al in (entry.get("faa_alerts") or []):
                    faa_alerts.append(al)
                if entry.get("supported") and entry.get("ok") and entry.get("summary"):
                    sw = {
                        "display": entry["summary"].get("display"),
                        "level": entry["summary"].get("level"),
                        "general_min": entry["summary"].get("general_min"),
                        "general_max": entry["summary"].get("general_max"),
                        "precheck_min": entry["summary"].get("precheck_min"),
                        "precheck_max": entry["summary"].get("precheck_max"),
                        "open_checkpoints": entry["summary"].get("open_checkpoints"),
                        "total_checkpoints": entry["summary"].get("total_checkpoints"),
                        "official_url": entry.get("official_url"),
                    }
                    if idx == 0:
                        sec_wait = sw
                    if ec:
                        sec_waits_by_hub[ec] = sw
                        lines.append(f"TSA security wait ({ec}): {sw['display']} ({sw['open_checkpoints']}/{sw['total_checkpoints']} checkpoints open)")
        except Exception:
            pass
    if faa_alerts:
        lines.append("FAA operational alerts:")
        for al in faa_alerts:
            lines.append(f"- [{al.get('severity', 'Moderate')}] {al.get('headline') or al.get('event')}")
    lines.append(
        f"ADS-B feed: {state.get('source') or 'unknown'} (ok={bool(state.get('feed_ok'))}, "
        f"{airborne_n} airborne / {len(ac_list)} total, age {state.get('age_s')}s)"
    )

    out_payload = {
        "hub": hub,
        "hubs": hubs,
        "runway_flow": flow,
        "hub_flows": hub_flows,
        "approaching_count": approaching_n,
        "airborne_count": airborne_n,
        "total_aircraft": len(ac_list),
        "metar": wx_stations,
        "drive": drive,
        "security_wait": sec_wait,
        "faa_alerts": faa_alerts,
        "feed": {
            "source": state.get("source"),
            "ok": bool(state.get("feed_ok")),
            "error": state.get("feed_error"),
            "age_s": state.get("age_s"),
            "poll_s": state.get("poll_s"),
        },
        "sdr": sdr,
    }
    if sec_waits_by_hub:
        out_payload["security_waits"] = sec_waits_by_hub
    return "\n".join(lines), out_payload


def _tool_get_airspace_at_point(args, provider):
    if not provider.get("airspace_enabled", lambda: False)():
        return "Airspace Zones are disabled on this server (AIRSPACE_ENABLED=0).", {
            "enabled": False,
            "zones": [],
        }

    home = provider["get_home"]()
    home_lat = float(home["lat"])
    home_lon = float(home["lon"])
    lat = _finite_number(args["lat"], "lat") if args.get("lat") is not None else home_lat
    lon = _finite_number(args["lon"], "lon") if args.get("lon") is not None else home_lon
    if lat < -90.0 or lat > 90.0 or lon < -180.0 or lon > 180.0:
        raise ValueError("lat must be in [-90, 90] and lon must be in [-180, 180]")
    if abs(lat - home_lat) > MAX_AIRSPACE_OFFSET_DEG or abs(lon - home_lon) > MAX_AIRSPACE_OFFSET_DEG:
        raise ValueError(
            f"Requested point must be within {MAX_AIRSPACE_OFFSET_DEG:g} degrees of home"
        )

    pad = 0.05
    bbox = (max(-180.0, lon - pad), max(-90.0, lat - pad), min(180.0, lon + pad), min(90.0, lat + pad))
    payload = provider["get_airspace"](bbox)
    features = payload.get("features") or []

    zones = []
    for feat in features:
        if not point_in_geometry(lon, lat, feat.get("geometry")):
            continue
        p = feat.get("properties") or {}
        zone = {
            "name": p.get("name") or "Unnamed airspace",
            "kind": p.get("kind") or "",
            "altitude": _alt_band_text(p),
            "times": p.get("times") or "",
            "agency": p.get("agency") or "",
            "rules": p.get("rules") or "",
        }
        if p.get("remarks"):
            zone["remarks"] = p["remarks"]
        if p.get("drone_note"):
            zone["drone_note"] = p["drone_note"]
        zones.append(zone)

    coverage = payload.get("coverage")
    status = payload.get("status")
    stale = bool(payload.get("stale"))
    partial = bool(payload.get("partial"))

    if coverage == "none":
        text = "No airspace data for this area (FAA data covers the US only)."
    elif status == "unavailable":
        text = "FAA airspace data is currently unavailable."
    elif not zones:
        text = f"No controlled or special-use FAA airspace zones found at ({lat:.4f}, {lon:.4f})."
    else:
        lines = [f"FAA airspace zones at ({lat:.4f}, {lon:.4f}) ({len(zones)} found, informational only — not for navigation):"]
        for z in zones:
            bits = [b for b in (z["kind"], z["altitude"], z["times"]) if b]
            lines.append(f"- {z['name']}" + (f" ({' · '.join(bits)})" if bits else ""))
        if stale:
            lines.append("Note: serving cached stale FAA data.")
        if partial:
            lines.append("Note: airspace tiles are still loading; retry shortly for complete results.")
        text = "\n".join(lines)

    return text, {
        "enabled": True,
        "point": {"lat": round(lat, 5), "lon": round(lon, 5)},
        "coverage": coverage,
        "status": status,
        "stale": stale,
        "partial": partial,
        "count": len(zones),
        "zones": zones,
        "disclaimer": "Informational only, not for navigation.",
    }


def _tool_get_sky_tonight(args, provider):
    hours = _parse_int(args.get("hours"), "hours", 24, 1, 48)
    home = provider["get_home"]()
    lat = float(home["lat"])
    lon = float(home["lon"])
    elev_m = float(home.get("elev_m") or 200.0)
    now_s = float(provider["get_now"]()) if provider.get("get_now") else time.time()

    sats = []
    sat_source_ok = False
    if provider.get("get_satellites"):
        try:
            sat_payload = provider["get_satellites"]() or {}
            sats = sat_payload.get("satellites") or []
            sat_source_ok = bool(sat_payload.get("ok") and sats)
        except Exception:
            sats = []

    text, structured = mcp_sky.build_sky_report(lat, lon, elev_m=elev_m, unix_s=now_s, sats=sats, sat_hours=hours)
    structured["satellite_catalog_ok"] = sat_source_ok
    structured["ui_url"] = _ui_url(provider, "view=sky")

    if provider.get("get_weather"):
        try:
            wx_bundle = provider["get_weather"]("") or {}
            wx = wx_bundle.get("weather")
            sg = wx_bundle.get("stargazing")
            wx_alerts = wx_bundle.get("nws_alerts") or []
            if wx and sg:
                structured["weather"] = wx
                structured["stargazing"] = sg
                structured["weather_alerts"] = wx_alerts
                gear_s = "; ".join(sg.get("gear") or [])
                extra = [
                    "",
                    f"Local viewing conditions: {sg.get('label')} ({sg.get('score')}/100) — "
                    f"{wx.get('temp_f')}F ({wx.get('condition')}), {sg.get('summary')}",
                ]
                if gear_s:
                    extra.append(f"Recommended gear: {gear_s}")
                if wx_alerts:
                    extra.append("Active weather alerts: " + "; ".join(a.get("event") or a.get("headline") or "" for a in wx_alerts[:3]))
                text = text + "\n" + "\n".join(extra)
        except Exception:
            pass

    return text, structured


def _tool_get_radar_snapshot(args, provider):
    radius_mi = 25.0
    if args.get("radius_mi") is not None:
        radius_mi = _finite_number(args.get("radius_mi"), "radius_mi")
        if radius_mi < 3.0 or radius_mi > 70.0:
            raise ValueError("radius_mi must be between 3 and 70")

    category = args.get("category")
    if category is None:
        category = "all"
    elif not isinstance(category, str):
        raise ValueError("category must be a string")
    else:
        category = category.strip().lower() or "all"
    if category not in VALID_CATEGORIES:
        raise ValueError(f"category must be one of: {', '.join(VALID_CATEGORIES)}")

    focus = args.get("focus")
    if focus is not None and not isinstance(focus, str):
        raise ValueError("focus must be a string")
    focus_needle = (focus or "").strip().upper().lstrip("~")
    if len(focus_needle) > 24:
        raise ValueError("focus is too long")

    include_ground = args.get("include_ground", False)
    if not isinstance(include_ground, bool):
        raise ValueError("include_ground must be a boolean")

    size_px = _parse_int(args.get("size_px"), "size_px", 640, 480, 800)

    state = provider["get_state"]()
    home = state.get("home") or {}
    all_ac = state.get("aircraft") or []

    focus_ac = None
    if focus_needle:
        for a in all_ac:
            if _match_identifier(a, focus_needle):
                focus_ac = a
                break
        if focus_ac is not None and args.get("radius_mi") is None and focus_ac.get("d_home") is not None:
            d_f = float(focus_ac["d_home"])
            if d_f > radius_mi * 0.9:
                radius_mi = min(70.0, max(radius_mi, math.ceil(d_f * 1.2 / 5.0) * 5.0))

    filtered = []
    for a in all_ac:
        is_focus = focus_ac is not None and a is focus_ac
        if not is_focus:
            if not include_ground and a.get("ground"):
                continue
            if not _matches_category(a, category):
                continue
        filtered.append(a)

    focus_hex = (focus_ac.get("hex") or "") if focus_ac else None
    png_bytes, meta = mcp_snapshot.render_radar_png(
        state,
        radius_mi=radius_mi,
        aircraft=filtered,
        focus_hex=focus_hex,
        size_px=size_px,
    )
    b64_png = base64.b64encode(png_bytes).decode("ascii")
    ui_link = _ui_url(provider, f"view=map&r={int(round(radius_mi))}")

    summary_lines = [
        f"Point-in-time radar snapshot ({meta['timestamp_utc']}, radius {radius_mi:g} mi, category={category}): "
        f"{meta['plotted_aircraft']} aircraft plotted ({meta['labeled_aircraft']} labeled), {meta['width_px']}x{meta['height_px']} PNG ({meta['bytes']:,} bytes).",
    ]
    focus_summary = None
    if focus_needle:
        if focus_ac is not None:
            focus_summary = _summarize_aircraft(focus_ac, home)
            summary_lines.append("Highlighted flight: " + _format_plane_line(focus_summary).lstrip("- "))
        else:
            summary_lines.append(f"Note: focus aircraft '{_echo(focus_needle)}' was not found in the live feed.")
    summary_lines.append(f"Live interactive UI: {ui_link}")

    content_blocks = [
        {"type": "image", "data": b64_png, "mimeType": "image/png"},
        {"type": "text", "text": "\n".join(summary_lines)},
    ]
    structured = {
        **meta,
        "category": category,
        "focus_requested": _echo(focus_needle) or None,
        "focus_found": focus_ac is not None if focus_needle else None,
        "focus_aircraft": focus_summary,
        "home": {"lat": home.get("lat"), "lon": home.get("lon")},
        "hub": state.get("hub"),
        "aircraft": [
            {
                "hex": a.get("hex"),
                "callsign": a.get("callsign") or "",
                "reg": a.get("reg") or "",
                "type": a.get("type") or "",
                "airline": airline_name(a.get("callsign") or "") or None,
                "model": aircraft_model_name(a.get("type") or "") or None,
                "lat": a.get("lat"),
                "lon": a.get("lon"),
                "alt_ft": a.get("alt"),
                "gs_kt": a.get("gs"),
                "track_deg": a.get("track"),
                "distance_mi": a.get("d_home"),
                "kind": a.get("kind") or "jet",
                "mil": bool(a.get("mil")),
                "biz": bool(a.get("biz")),
                "watched": bool(a.get("watched")),
                "landing_dfw": bool(a.get("landing_dfw")),
                "route": _route_label(a.get("route")),
                "owner": _owner_summary(a.get("owner")),
            }
            for a in filtered[:80]
            if a.get("lat") is not None and a.get("lon") is not None
        ],
        "feed_ok": bool(state.get("feed_ok")),
        "data_age_s": state.get("age_s"),
        "ui_url": ui_link,
    }
    return content_blocks, structured


def _tool_get_weather_and_alerts(args, provider):
    raw_ap = args.get("airport")
    if raw_ap is not None and not isinstance(raw_ap, str):
        raise ValueError("airport must be a string")
    ap = re.sub(r"[^A-Za-z]", "", (raw_ap or "")).upper()
    if len(ap) == 4 and ap.startswith("K"):
        ap = ap[1:]
    if raw_ap and len(ap) != 3:
        raise ValueError("airport must be a 3-letter IATA code (e.g. DFW, JFK)")

    if not provider.get("get_weather"):
        return "Local weather and alerts are not available on this server.", {"ok": False, "alerts": []}

    bundle = provider["get_weather"](ap) or {}
    wx = bundle.get("weather")
    sg = bundle.get("stargazing")
    alerts = bundle.get("alerts") or []
    lines = []
    if wx:
        lines.append(
            f"Local weather ({bundle.get('weather_ok') and 'live' or 'cached'}): "
            f"{wx.get('temp_f')}F ({wx.get('temp_c')}C), feels like {wx.get('feels_like_f')}F, "
            f"{wx.get('condition')}, clouds {wx.get('cloud_cover_pct')}% "
            f"(low {wx.get('cloud_low_pct')}% / mid {wx.get('cloud_mid_pct')}% / high {wx.get('cloud_high_pct')}%), "
            f"humidity {wx.get('humidity_pct')}%, dew point {wx.get('dew_point_f')}F, "
            f"visibility {wx.get('visibility_mi')} mi, wind {wx.get('wind_mph')} mph (gusts {wx.get('gusts_mph')} mph)."
        )
    else:
        lines.append("Local weather is temporarily unavailable.")
    if sg:
        lines.append(f"Stargazing: {sg.get('label')} ({sg.get('score')}/100) — {sg.get('summary')}")
        if sg.get("gear"):
            lines.append("Gear checklist: " + "; ".join(sg["gear"]))
    if alerts:
        lines.append(f"Active alerts ({len(alerts)}):")
        for a in alerts:
            src = "FAA" if a.get("source") == "faa" else "NWS"
            lines.append(f"- [{src} {a.get('severity', 'Moderate')}] {a.get('headline') or a.get('event')}")
    else:
        lines.append("Active NWS/FAA alerts: none.")
    return "\n".join(lines), bundle


def _format_wait_lines(data, fallback_code="unknown"):
    code = data.get("airport") or fallback_code
    lines = [f"Airport security & status for {code}:"]
    if not data.get("supported"):
        lines.append(f"No live open checkpoint feed wired for {code}.")
        if data.get("official_url"):
            lines.append(f"Official security page: {data['official_url']}")
    elif not data.get("ok") or not data.get("summary"):
        lines.append(f"Live security wait times for {code} are temporarily unavailable.")
        if data.get("official_url"):
            lines.append(f"Official security page: {data['official_url']}")
    else:
        sm = data["summary"]
        lines.append(
            f"Summary: {sm.get('display')} ({sm.get('open_checkpoints')}/{sm.get('total_checkpoints')} checkpoints open, level={sm.get('level')})"
        )
        for t in data.get("terminals") or []:
            bits = []
            if t.get("general_min") is not None:
                bits.append(
                    f"General {t['general_min']}m" if t["general_min"] == t["general_max"]
                    else f"General {t['general_min']}-{t['general_max']}m"
                )
            if t.get("precheck_min") is not None:
                bits.append(
                    f"PreCheck {t['precheck_min']}m" if t["precheck_min"] == t["precheck_max"]
                    else f"PreCheck {t['precheck_min']}-{t['precheck_max']}m"
                )
            lines.append(f"- {t.get('terminal')}: " + (", ".join(bits) if bits else f"{t.get('open_count')} open"))
        if data.get("official_url"):
            lines.append(f"Official page: {data['official_url']}")

    faa = data.get("faa_alerts") or []
    if faa:
        lines.append(f"FAA operational alerts for {code} ({len(faa)}):")
        for a in faa:
            lines.append(f"- [{a.get('severity', 'Moderate')}] {a.get('headline') or a.get('event')}")
    else:
        lines.append(f"FAA operational alerts for {code}: none.")
    return lines


def _tool_get_airport_wait_times(args, provider):
    raw_ap = args.get("airport")
    if raw_ap is not None and not isinstance(raw_ap, str):
        raise ValueError("airport must be a string")
    ap = re.sub(r"[^A-Za-z]", "", (raw_ap or "")).upper()
    if len(ap) == 4 and ap.startswith("K"):
        ap = ap[1:]
    if raw_ap and len(ap) != 3:
        raise ValueError("airport must be a 3-letter IATA code (e.g. DFW, JFK)")

    if not provider.get("get_airport_wait"):
        return "Airport security wait times are not available on this server.", {"ok": False, "supported": False}

    data = provider["get_airport_wait"](ap) or {}
    entries = data.get("airports") if (not ap and isinstance(data.get("airports"), list) and len(data["airports"]) > 1) else None
    if entries:
        blocks = ["\n".join(_format_wait_lines(entry)) for entry in entries]
        return "\n\n".join(blocks), data
    return "\n".join(_format_wait_lines(data, fallback_code=ap or "unknown")), data


def _tool_get_drive_time(args, provider):
    state = provider["get_state"]()
    drive = state.get("drive")
    hub = state.get("hub") or {}
    hub_code = hub.get("code") or "airport"
    use_min = None
    if isinstance(drive, dict):
        use_min = drive.get("use_min")
        if use_min is None:
            pref = drive.get("pref") or "tolls"
            use_min = drive.get("no_tolls_min" if pref == "no_tolls" else "tolls_min")
        if use_min is None:
            use_min = drive.get("tolls_min") if drive.get("tolls_min") is not None else drive.get("no_tolls_min")
        if use_min is None:
            use_min = drive.get("plain_min")
    if not isinstance(drive, dict) or use_min is None:
        return f"Drive time to {hub_code} is not configured or unavailable.", {
            "configured": False,
            "hub_code": hub.get("code"),
            "drive": drive,
        }
    traffic_s = "live traffic" if drive.get("traffic") else "no live traffic"
    bits = []
    if drive.get("tolls_min") is not None:
        bits.append(f"with tolls: {drive['tolls_min']} min")
    if drive.get("no_tolls_min") is not None:
        bits.append(f"no tolls: {drive['no_tolls_min']} min")
    if not bits and drive.get("plain_min") is not None:
        bits.append(f"~{drive['plain_min']} min")
    text = (
        f"Drive time to {hub_code} ({drive.get('source') or 'configured'}, {traffic_s}): "
        + ", ".join(bits)
        + f" (preferred route: {drive.get('pref') or 'tolls'} -> {use_min} min)."
    )
    by_hub = drive.get("by_hub")
    if isinstance(by_hub, dict) and len(by_hub) > 1:
        others = [f"{c}: {v.get('use_min')} min" for c, v in by_hub.items() if c != hub_code and isinstance(v, dict) and v.get("use_min") is not None]
        if others:
            text += " Other home airports: " + ", ".join(others) + "."
    return text, {
        "configured": True,
        "hub_code": hub.get("code"),
        "drive": drive,
    }


def _tool_get_recent_overhead(args, provider):
    limit = _parse_int(args.get("limit"), "limit", 15, 1, 40)
    state = provider["get_state"]()
    home = state.get("home") or {}
    now = float(state.get("now") or time.time())
    rad = float(state.get("overhead_radius_mi") or 3.5)
    raw = state.get("overhead") or []
    out = []
    lines = [f"Recent overhead passes within {rad:g} mi (last 30 min, showing {min(limit, len(raw))} of {len(raw)}):"]
    for p in raw[:limit]:
        row = _summarize_aircraft(p, home)
        closest_at = p.get("closest_at")
        row["min_distance_mi"] = p.get("min_d_mi", p.get("d_home"))
        row["max_elevation_deg"] = p.get("max_el_deg")
        row["age_min"] = max(0, round((now - float(closest_at)) / 60)) if closest_at else None
        row["currently_overhead"] = bool(p.get("active"))
        out.append(row)
        age = f" ({row['age_min']}m ago)" if row["age_min"] is not None else ""
        lines.append(_format_plane_line(row) + age)
    if not out:
        lines.append("No overhead passes recorded in the last 30 minutes.")
    return "\n".join(lines), {
        "radius_mi": rad,
        "total_count": len(raw),
        "shown": len(out),
        "recent_overhead": out,
    }


def _writes_allowed(provider):
    is_ro = provider.get("is_read_only")
    if callable(is_ro) and is_ro():
        return False
    return callable(provider.get("watch_flight")) and callable(provider.get("unwatch_flight"))


def _tool_watch_flight(args, provider):
    if not _writes_allowed(provider):
        raise PermissionError("Write tools are disabled (READ_ONLY or DEMO_MODE is active).")
    raw_id = args.get("identifier")
    if not isinstance(raw_id, str) or not raw_id.strip():
        raise ValueError("identifier must be a non-empty string (flight number, tail number, or 6-char ICAO hex)")
    label = args.get("label")
    if label is not None and not isinstance(label, str):
        raise ValueError("label must be a string")
    item, items = provider["watch_flight"](raw_id.strip(), (label or "").strip())
    lbl = f" ({item['label']})" if item.get("label") else ""
    text = f"Now watching {item['query']}{lbl} (id={item['id']}). Total watched flights: {len(items)}."
    return text, {"ok": True, "added": item, "watched_count": len(items), "watched": items}


def _tool_unwatch_flight(args, provider):
    if not _writes_allowed(provider):
        raise PermissionError("Write tools are disabled (READ_ONLY or DEMO_MODE is active).")
    raw_id = args.get("identifier")
    if not isinstance(raw_id, str) or not raw_id.strip():
        raise ValueError("identifier must be a non-empty string (watch ID, flight number, or label)")
    removed, items = provider["unwatch_flight"](raw_id.strip())
    if not removed:
        return f"No watched flight matched '{raw_id.strip()}'.", {
            "ok": False, "removed": [], "watched_count": len(items),
        }
    names = ", ".join(f"{r['query']}" + (f" ({r['label']})" if r.get("label") else "") for r in removed)
    return f"Removed from watchlist: {names}. Remaining watched flights: {len(items)}.", {
        "ok": True, "removed": removed, "watched_count": len(items), "watched": items,
    }


def _tool_get_daily_stats(args, provider):
    hours = _parse_int(args.get("hours"), "hours", 24, 1, 24)
    if not provider.get("get_daily_stats"):
        return "Daily overhead statistics are not available on this server.", {"window_hours": hours, "total_passes": 0}
    stats = provider["get_daily_stats"](hours) or {}
    tot = stats.get("total_passes", 0)
    uniq = stats.get("unique_aircraft", 0)
    rad = stats.get("radius_mi", 3.5)
    by_c = stats.get("by_category") or {}
    lines = [
        f"Overhead sky stats (last {hours}h within {rad:g} mi): {tot} passes ({uniq} unique aircraft).",
        f"Breakdown: commercial={by_c.get('commercial', 0)}, private={by_c.get('private', 0)}, "
        f"GA={by_c.get('ga', 0)}, helicopter={by_c.get('helicopter', 0)}, military={by_c.get('military', 0)}.",
    ]
    for lbl, key in (("Lowest", "lowest_pass"), ("Fastest", "fastest_pass"), ("Closest", "closest_pass")):
        rec = stats.get(key)
        if rec:
            bits = [rec.get("callsign") or rec.get("hex")]
            if rec.get("model"):
                bits.append(rec["model"])
            if rec.get("alt_ft") is not None:
                bits.append(f"{rec['alt_ft']:,} ft")
            if rec.get("gs_kt") is not None:
                bits.append(f"{rec['gs_kt']} kt")
            if rec.get("min_distance_mi") is not None:
                bits.append(f"{rec['min_distance_mi']} mi")
            lines.append(f"- {lbl}: " + " · ".join(bits))
    if stats.get("top_airlines"):
        top_a = ", ".join(f"{x['airline']} ({x['passes']})" for x in stats["top_airlines"][:4])
        lines.append(f"Top airlines: {top_a}")
    return "\n".join(lines), stats


def _tool_get_aviation_weather(args, provider):
    raw_ap = args.get("airport")
    if raw_ap is not None and not isinstance(raw_ap, str):
        raise ValueError("airport must be a string")
    ap = re.sub(r"[^A-Za-z0-9]", "", (raw_ap or "")).upper()
    if raw_ap and len(ap) not in (3, 4):
        raise ValueError("airport must be a 3-letter IATA or 4-letter ICAO code")
    radius_mi = 75.0
    if args.get("radius_mi") is not None:
        radius_mi = _finite_number(args.get("radius_mi"), "radius_mi")
        if radius_mi < 20.0 or radius_mi > 150.0:
            raise ValueError("radius_mi must be between 20 and 150")
    if not provider.get("get_aviation_weather"):
        return "Aviation forecast (TAF) and PIREPs are not available on this server.", {"ok": False, "pireps": []}

    data = provider["get_aviation_weather"](ap, radius_mi) or {}
    if data.get("unknown_airport"):
        raise ValueError(str(data.get("error") or f"unknown airport code '{_echo(ap)}'"))
    lines = []
    taf = data.get("taf")
    if taf and taf.get("raw"):
        lines.append(f"TAF {taf.get('icao') or data.get('icao')} ({taf.get('valid_from_utc')} -> {taf.get('valid_to_utc')}):")
        lines.append(f"  {taf['raw']}")
        for p in (taf.get("periods") or [])[:4]:
            bits = [b for b in (p.get("change"), p.get("wind"), p.get("visibility"), p.get("weather"), p.get("clouds")) if b]
            lines.append(f"  - {p.get('from_utc', '')[11:16]}Z: " + " · ".join(bits))
    else:
        lines.append(f"TAF ({data.get('icao') or ap or 'hub'}): none available.")

    pireps = data.get("pireps") or []
    lines.append(
        f"Pilot reports (PIREPs within {data.get('radius_mi', radius_mi):g} mi, last 3h): "
        f"{len(pireps)} total ({data.get('turbulence_reports', 0)} turbulence, "
        f"{data.get('icing_reports', 0)} icing, {data.get('urgent_reports', 0)} urgent)."
    )
    for pr in pireps[:6]:
        tag = "[URGENT] " if pr.get("urgent") else ""
        bits = [b for b in (
            pr.get("aircraft_type"),
            f"{pr['altitude_ft']:,} ft" if pr.get("altitude_ft") else "",
            f"TB: {pr['turbulence']}" if pr.get("turbulence") else "",
            f"ICG: {pr['icing']}" if pr.get("icing") else "",
            pr.get("weather"),
        ) if b]
        lines.append(f"- {tag}" + (" · ".join(bits) if bits else pr.get("raw", "")))
    return "\n".join(lines), data


_TOOL_HANDLERS = {
    "get_overhead_flights": _tool_get_overhead_flights,
    "search_aircraft": _tool_search_aircraft,
    "get_flight_details": _tool_get_flight_details,
    "get_watched_flights": _tool_get_watched_flights,
    "get_airport_status": _tool_get_airport_status,
    "get_airspace_at_point": _tool_get_airspace_at_point,
    "get_sky_tonight": _tool_get_sky_tonight,
    "get_radar_snapshot": _tool_get_radar_snapshot,
    "get_weather_and_alerts": _tool_get_weather_and_alerts,
    "get_airport_wait_times": _tool_get_airport_wait_times,
    "get_drive_time": _tool_get_drive_time,
    "get_recent_overhead": _tool_get_recent_overhead,
    "get_daily_stats": _tool_get_daily_stats,
    "get_aviation_weather": _tool_get_aviation_weather,
    "watch_flight": _tool_watch_flight,
    "unwatch_flight": _tool_unwatch_flight,
}

# Concise JSON outputSchema per tool (MCP 2025-03-26 structuredContent schema hints)
_TOOL_OUTPUT_SCHEMAS = {
    "get_overhead_flights": {"type": "object", "properties": {"radius_mi": {"type": "number"}, "home": {"type": "object", "properties": {"lat": {"type": ["number", "null"]}, "lon": {"type": ["number", "null"]}}}, "current_count": {"type": "integer"}, "current_overhead": {"type": "array", "items": {"type": "object", "properties": {"lat": {"type": ["number", "null"]}, "lon": {"type": ["number", "null"]}}}}, "recent_overhead": {"type": "array", "items": {"type": "object", "properties": {"lat": {"type": ["number", "null"]}, "lon": {"type": ["number", "null"]}}}}}},
    "search_aircraft": {"type": "object", "properties": {"total_matches": {"type": "integer"}, "shown": {"type": "integer"}, "aircraft": {"type": "array"}}},
    "get_flight_details": {"type": "object", "properties": {"found": {"type": "boolean"}, "aircraft": {"type": "object"}}},
    "get_watched_flights": {"type": "object", "properties": {"count": {"type": "integer"}, "watched": {"type": "array"}, "drive": {"type": ["object", "null"]}}},
    "get_airport_status": {"type": "object", "properties": {"hub": {"type": ["object", "null"]}, "runway_flow": {"type": ["object", "null"]}, "approaching_count": {"type": "integer"}, "metar": {"type": "object"}, "security_wait": {"type": ["object", "null"]}, "faa_alerts": {"type": "array"}}},
    "get_airspace_at_point": {"type": "object", "properties": {"enabled": {"type": "boolean"}, "count": {"type": "integer"}, "zones": {"type": "array"}}},
    "get_sky_tonight": {"type": "object", "properties": {"sun": {"type": "object"}, "moon": {"type": "object"}, "planets": {"type": "array"}, "meteor_showers": {"type": "array"}, "satellite_passes": {"type": "array"}, "stargazing": {"type": ["object", "null"]}}},
    "get_radar_snapshot": {"type": "object", "properties": {"width_px": {"type": "integer"}, "height_px": {"type": "integer"}, "radius_mi": {"type": "number"}, "plotted_aircraft": {"type": "integer"}, "ui_url": {"type": "string"}}},
    "get_weather_and_alerts": {"type": "object", "properties": {"ok": {"type": "boolean"}, "weather": {"type": ["object", "null"]}, "stargazing": {"type": ["object", "null"]}, "alerts": {"type": "array"}}},
    "get_airport_wait_times": {"type": "object", "properties": {"ok": {"type": "boolean"}, "supported": {"type": "boolean"}, "airport": {"type": "string"}, "summary": {"type": ["object", "null"]}, "terminals": {"type": "array"}, "faa_alerts": {"type": "array"}}},
    "get_drive_time": {"type": "object", "properties": {"configured": {"type": "boolean"}, "hub_code": {"type": ["string", "null"]}, "drive": {"type": ["object", "null"]}}},
    "get_recent_overhead": {"type": "object", "properties": {"radius_mi": {"type": "number"}, "total_count": {"type": "integer"}, "recent_overhead": {"type": "array"}}},
    "get_daily_stats": {"type": "object", "properties": {"window_hours": {"type": "integer"}, "total_passes": {"type": "integer"}, "unique_aircraft": {"type": "integer"}, "by_category": {"type": "object"}, "lowest_pass": {"type": ["object", "null"]}, "fastest_pass": {"type": ["object", "null"]}}},
    "get_aviation_weather": {"type": "object", "properties": {"ok": {"type": "boolean"}, "icao": {"type": "string"}, "taf": {"type": ["object", "null"]}, "pirep_count": {"type": "integer"}, "pireps": {"type": "array"}}},
    "watch_flight": {"type": "object", "properties": {"ok": {"type": "boolean"}, "added": {"type": "object"}, "watched_count": {"type": "integer"}}},
    "unwatch_flight": {"type": "object", "properties": {"ok": {"type": "boolean"}, "removed": {"type": "array"}, "watched_count": {"type": "integer"}}},
}


def _with_output_schema(tool_def):
    out = dict(tool_def)
    sch = _TOOL_OUTPUT_SCHEMAS.get(tool_def["name"])
    if sch:
        out["outputSchema"] = sch
    return out


# ---- MCP Resources & Prompts ------------------------------------------------

def _read_resource(uri, provider):
    if not isinstance(uri, str) or not (uri.startswith("overmyhouse://") or uri.startswith("ui://")):
        raise LookupError(f"Unknown resource URI: {_echo(uri)!r}")

    if uri == "ui://overmyhouse/radar":
        state = provider["get_state"]()
        home = state.get("home") or {}
        radius_mi = float(state.get("default_radius_mi") or 25.0)
        init = {
            "radius_mi": radius_mi,
            "home": {"lat": home.get("lat"), "lon": home.get("lon")},
            "hub": state.get("hub"),
            "ui_url": _ui_url(provider, f"view=map&r={int(round(radius_mi))}"),
            "aircraft": [
                {
                    "hex": a.get("hex"),
                    "callsign": a.get("callsign") or "",
                    "reg": a.get("reg") or "",
                    "type": a.get("type") or "",
                    "airline": airline_name(a.get("callsign") or "") or None,
                    "model": aircraft_model_name(a.get("type") or "") or None,
                    "lat": a.get("lat"),
                    "lon": a.get("lon"),
                    "alt_ft": a.get("alt"),
                    "gs_kt": a.get("gs"),
                    "track_deg": a.get("track"),
                    "distance_mi": a.get("d_home"),
                    "kind": a.get("kind") or "jet",
                    "mil": bool(a.get("mil")),
                    "biz": bool(a.get("biz")),
                    "watched": bool(a.get("watched")),
                    "landing_dfw": bool(a.get("landing_dfw")),
                    "route": _route_label(a.get("route")),
                }
                for a in (state.get("aircraft") or [])[:80]
                if not a.get("ground") and a.get("lat") is not None and a.get("lon") is not None
            ],
        }
        return [{"uri": uri, "mimeType": "text/html;profile=mcp-app", "text": mcp_snapshot.build_mcp_app_html(init)}]

    if uri == "overmyhouse://stats/daily":
        _, data = _tool_get_daily_stats({"hours": 24}, provider)
        return [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, indent=2)}]

    if uri == "overmyhouse://status/summary":
        ap_txt, _ = _tool_get_airport_status({}, provider)
        wx_txt, _ = _tool_get_weather_and_alerts({}, provider)
        w_txt, _ = _tool_get_watched_flights({}, provider)
        md = f"# OverMyHouse Live Summary\n\n## Airport & Feed\n{ap_txt}\n\n## Weather & Alerts\n{wx_txt}\n\n## Watched Flights\n{w_txt}\n"
        return [{"uri": uri, "mimeType": "text/markdown", "text": md}]

    if uri == "overmyhouse://flights/recent-overhead":
        _, data = _tool_get_recent_overhead({"limit": 20}, provider)
        return [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, indent=2)}]

    if uri == "overmyhouse://flights/watched":
        _, data = _tool_get_watched_flights({}, provider)
        return [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, indent=2)}]

    if uri == "overmyhouse://sky/tonight":
        sky_txt, _ = _tool_get_sky_tonight({"hours": 24}, provider)
        return [{"uri": uri, "mimeType": "text/markdown", "text": f"# Sky Tonight\n\n{sky_txt}\n"}]

    if uri == "overmyhouse://alerts/active":
        _, data = _tool_get_weather_and_alerts({}, provider)
        payload = {
            "alerts": data.get("alerts") or [],
            "nws_alerts": data.get("nws_alerts") or [],
            "faa_airport": data.get("faa_airport") or "",
            "faa_alerts": data.get("faa_alerts") or [],
            "updated_at": data.get("updated_at"),
        }
        return [{"uri": uri, "mimeType": "application/json", "text": json.dumps(payload, indent=2)}]

    if uri == "overmyhouse://radar/latest.png":
        blocks, _ = _tool_get_radar_snapshot({"radius_mi": 25}, provider)
        img = next(b for b in blocks if b.get("type") == "image")
        return [{"uri": uri, "mimeType": "image/png", "blob": img["data"]}]

    if uri.startswith("overmyhouse://flight/"):
        ident = urllib.parse.unquote(uri[len("overmyhouse://flight/"):]).strip()
        if not ident:
            raise ValueError("Missing flight identifier in resource URI")
        _, data = _tool_get_flight_details({"identifier": ident}, provider)
        return [{"uri": uri, "mimeType": "application/json", "text": json.dumps(data, indent=2)}]

    raise LookupError(f"Unknown resource URI: {_echo(uri)!r}")


def _get_prompt(name, arguments):
    args = arguments or {}
    if not isinstance(args, dict):
        raise ValueError("arguments must be an object")

    if name == "pickup_check":
        flight = str(args.get("flight") or "").strip()
        if not flight:
            raise ValueError("flight argument is required for pickup_check")
        msg = (
            f"Check pickup timing for flight {flight}. "
            f"Call get_flight_details(identifier='{flight}'), get_drive_time(), and get_airport_status(). "
            "Remember that eta_touchdown_min estimates runway touchdown (excluding ~10-15 min taxi & deplaning, or ~30-40 min for international customs). "
            "Compare touchdown + buffer against live drive time (both tolls and no-tolls) and give a clear 'Leave by HH:MM' recommendation, "
            "noting any active FAA delays or weather alerts."
        )
        return {"description": f"Airport pickup leave-by check for {flight}", "messages": [{"role": "user", "content": {"type": "text", "text": msg}}]}

    if name == "dropoff_check":
        ap = str(args.get("airport") or "").strip().upper()
        term = str(args.get("terminal") or "").strip()
        ftime = str(args.get("flight_time") or "").strip()
        ap_call = f"get_airport_wait_times(airport='{ap}')" if ap else "get_airport_wait_times()"
        extra = []
        if term:
            extra.append(f"Focus on {term}.")
        if ftime:
            extra.append(f"Departure time is {ftime}.")
        msg = (
            f"Plan an airport drop-off{(' at ' + ap) if ap else ''}. {' '.join(extra)} "
            f"Call get_drive_time(), {ap_call}, and get_weather_and_alerts({('airport=' + repr(ap)) if ap else ''}). "
            "Summarize live drive time (tolls vs free), current General and TSA PreCheck wait times by terminal, "
            "and any active weather or FAA alerts, then recommend when to leave."
        )
        return {"description": "Airport drop-off timing & TSA wait check", "messages": [{"role": "user", "content": {"type": "text", "text": msg}}]}

    if name == "loud_plane_check":
        msg = (
            "Identify what loud aircraft or helicopter just flew over my house. "
            "Call get_overhead_flights(radius_mi=5) and get_recent_overhead(limit=10), then call get_flight_details "
            "on the closest/lowest aircraft (especially helicopters, military, or heavy jets) and get_radar_snapshot(radius_mi=10) "
            "focused on it. Give a concise answer with airline/owner, aircraft model, altitude, speed, route, and distance."
        )
        return {"description": "Identify the closest/lowest overhead aircraft", "messages": [{"role": "user", "content": {"type": "text", "text": msg}}]}

    if name == "sky_briefing":
        msg = (
            "Give me tonight's stargazing and sky observatory briefing. "
            "Call get_sky_tonight(hours=24) and get_weather_and_alerts(). "
            "Lead with a go/no-go verdict based on cloud cover, visibility, dew risk, and any weather alerts, "
            "list the practical gear to bring, and highlight the best visible planets, Moon phase, active meteor showers, "
            "and tonight's brightest ISS/Tiangong/Hubble passes."
        )
        return {"description": "Tonight's stargazing, weather & gear briefing", "messages": [{"role": "user", "content": {"type": "text", "text": msg}}]}

    if name == "rare_traffic_scan":
        msg = (
            "Scan the sky around my house for interesting or unusual traffic right now. "
            "Call search_aircraft for category='military', category='heli', and category='private'. "
            "Call get_flight_details on the most interesting 2-3 matches to hydrate their registered owners and routes, "
            "and attach a get_radar_snapshot(radius_mi=30)."
        )
        return {"description": "Scan for military, helicopter, and private jet traffic", "messages": [{"role": "user", "content": {"type": "text", "text": msg}}]}

    if name == "hub_traffic_report":
        msg = (
            "Give me a complete status report for my home hub airport. "
            "Call get_airport_status(), get_airport_wait_times(), search_aircraft(category='hub', limit=20), "
            "and get_radar_snapshot(radius_mi=30). Summarize active runway flow, METAR weather, FAA alerts, "
            "TSA security wait times, and how busy arrivals/departures are."
        )
        return {"description": "Home hub airport traffic, weather & TSA report", "messages": [{"role": "user", "content": {"type": "text", "text": msg}}]}

    raise LookupError(f"Unknown prompt: {_echo(name)!r}")


def _complete_argument(params, provider):
    """MCP completion/complete: live autocomplete for flight identifiers and supported airport codes."""
    ref = params.get("ref")
    arg = params.get("argument")
    if not isinstance(ref, dict) or not isinstance(arg, dict):
        raise ValueError("ref and argument must be objects")
    ref_type = str(ref.get("type") or "")
    arg_name = str(arg.get("name") or "")
    prefix = str(arg.get("value") or "").strip().upper()

    candidates = []
    if (ref_type == "ref/resource" and ref.get("uri") == "overmyhouse://flight/{identifier}" and arg_name == "identifier") or (
        ref_type == "ref/prompt" and ref.get("name") == "pickup_check" and arg_name == "flight"
    ):
        state = provider["get_state"]()
        seen = set()
        for w in state.get("watched") or []:
            for v in (w.get("query"), w.get("callsign")):
                s = str(v or "").strip().upper()
                if s and s not in seen:
                    seen.add(s)
                    candidates.append(s)
        for a in sorted(state.get("aircraft") or [], key=lambda x: float(x.get("d_home") if x.get("d_home") is not None else 9999.0)):
            for v in (a.get("callsign"), a.get("reg"), a.get("hex")):
                s = str(v or "").strip().upper()
                if s and s not in seen:
                    seen.add(s)
                    candidates.append(s)
    elif ref_type == "ref/prompt" and ref.get("name") == "dropoff_check" and arg_name == "airport":
        state = provider["get_state"]()
        hubs = state.get("hubs") or ([state["hub"]] if state.get("hub") else [])
        base = []
        for h in hubs:
            hc = (h or {}).get("code") or ""
            if hc and hc not in base:
                base.append(hc)
        for c in ("DFW", "JFK", "LGA", "EWR", "DCA", "DTW", "PDX", "SLC"):
            if c not in base:
                base.append(c)
        candidates = base

    matched = [c for c in candidates if not prefix or c.startswith(prefix)]
    limited = matched[:20]
    return {
        "completion": {
            "values": limited,
            "total": len(matched),
            "hasMore": len(matched) > len(limited),
        }
    }


def _rpc_error(req_id, code, message, data=None):
    err = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": err}


def _rpc_result(req_id, result):
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def handle_jsonrpc(msg, provider):
    """Process one parsed JSON-RPC 2.0 message for MCP Streamable HTTP.

    Returns (http_status, response_dict_or_None).
    """
    if not isinstance(msg, dict):
        return 400, _rpc_error(None, -32600, "Invalid Request: expected JSON object")

    has_id = "id" in msg
    req_id = msg.get("id")
    if has_id and req_id is not None and (isinstance(req_id, bool) or not isinstance(req_id, (str, int))):
        return 400, _rpc_error(None, -32600, "Invalid Request: id must be string, integer, or null")

    if msg.get("jsonrpc") != "2.0":
        return 400, _rpc_error(req_id if has_id else None, -32600, "Invalid Request: jsonrpc must be '2.0'")

    method = msg.get("method")
    if not isinstance(method, str) or not method:
        return 400, _rpc_error(req_id if has_id else None, -32600, "Invalid Request: missing method")

    params = msg.get("params")
    if params is not None and not isinstance(params, dict):
        if not has_id:
            return 202, None
        return 200, _rpc_error(req_id, -32602, "Invalid params: expected object")
    params = params or {}

    # JSON-RPC notification (no id): acknowledge with HTTP 202 and no body.
    if not has_id:
        return 202, None

    if method == "initialize":
        requested = params.get("protocolVersion")
        negotiated = requested if requested in SUPPORTED_PROTOCOL_VERSIONS else DEFAULT_PROTOCOL_VERSION
        return 200, _rpc_result(req_id, {
            "protocolVersion": negotiated,
            "capabilities": {
                "tools": {"listChanged": False},
                "resources": {"subscribe": False, "listChanged": False},
                "prompts": {"listChanged": False},
                "completions": {},
            },
            "serverInfo": {
                "name": SERVER_NAME,
                "title": SERVER_TITLE,
                "version": SERVER_VERSION,
            },
            "instructions": SERVER_INSTRUCTIONS,
        })

    if method == "ping":
        return 200, _rpc_result(req_id, {})

    if method == "tools/list":
        tools = [_with_output_schema(t) for t in TOOL_DEFINITIONS]
        if _writes_allowed(provider):
            tools.extend(_with_output_schema(t) for t in WRITE_TOOL_DEFINITIONS)
        return 200, _rpc_result(req_id, {"tools": tools})

    if method == "tools/call":
        name = params.get("name")
        if not isinstance(name, str) or name not in _TOOL_HANDLERS:
            return 200, _rpc_error(req_id, -32602, f"Unknown tool: {_echo(name)!r}")
        arguments = params.get("arguments")
        if arguments is None:
            arguments = {}
        elif not isinstance(arguments, dict):
            return 200, _rpc_error(req_id, -32602, "Invalid params: arguments must be an object")
        try:
            content_or_text, structured = _TOOL_HANDLERS[name](arguments, provider)
            if isinstance(content_or_text, list):
                content = content_or_text
            else:
                content = [{"type": "text", "text": str(content_or_text)}]
            return 200, _rpc_result(req_id, {
                "content": content,
                "structuredContent": structured,
                "isError": False,
            })
        except PermissionError as e:
            return 200, _rpc_result(req_id, {
                "content": [{"type": "text", "text": str(e)}],
                "isError": True,
            })
        except ValueError as e:
            return 200, _rpc_result(req_id, {
                "content": [{"type": "text", "text": f"Invalid arguments: {e}"}],
                "isError": True,
            })
        except Exception as e:
            return 200, _rpc_result(req_id, {
                "content": [{"type": "text", "text": f"Tool execution failed ({type(e).__name__})."}],
                "isError": True,
            })

    if method == "resources/list":
        return 200, _rpc_result(req_id, {"resources": RESOURCE_DEFINITIONS})

    if method == "resources/templates/list":
        return 200, _rpc_result(req_id, {"resourceTemplates": RESOURCE_TEMPLATE_DEFINITIONS})

    if method == "resources/read":
        uri = params.get("uri")
        if not isinstance(uri, str) or not uri.strip():
            return 200, _rpc_error(req_id, -32602, "Invalid params: uri must be a non-empty string")
        try:
            contents = _read_resource(uri.strip(), provider)
            return 200, _rpc_result(req_id, {"contents": contents})
        except LookupError as e:
            return 200, _rpc_error(req_id, -32002, str(e))
        except ValueError as e:
            return 200, _rpc_error(req_id, -32602, str(e))
        except Exception as e:
            return 200, _rpc_error(req_id, -32603, f"Resource read failed ({type(e).__name__}).")

    if method == "prompts/list":
        return 200, _rpc_result(req_id, {"prompts": PROMPT_DEFINITIONS})

    if method == "prompts/get":
        name = params.get("name")
        if not isinstance(name, str) or not name.strip():
            return 200, _rpc_error(req_id, -32602, "Invalid params: name must be a non-empty string")
        try:
            res = _get_prompt(name.strip(), params.get("arguments"))
            return 200, _rpc_result(req_id, res)
        except LookupError as e:
            return 200, _rpc_error(req_id, -32602, str(e))
        except ValueError as e:
            return 200, _rpc_error(req_id, -32602, str(e))

    # MCP spec method is "completion/complete"; "completions/complete" kept as a compatibility alias.
    if method in ("completion/complete", "completions/complete"):
        try:
            return 200, _rpc_result(req_id, _complete_argument(params, provider))
        except ValueError as e:
            return 200, _rpc_error(req_id, -32602, str(e))

    return 200, _rpc_error(req_id, -32601, f"Method not found: {_echo(method)}")
