"""Aircraft registered owner & operator lookup helpers (stdlib only).

Parses keyless public ADS-B aircraft registries (adsbdb.com primary, hexdb.io
fallback), formats ALL-CAPS FAA/ICAO registry names into clean display text,
and flags aircraft ownership trustees so the UI can show who owns private jets,
helicopters, GA, and military aircraft flying overhead.
"""

import re

TTL_HIT = 30 * 86400   # registrations rarely change; cache hits for 30 days
TTL_MISS = 24 * 3600   # retry unknown hexes once per day
MEM_MAX = 2000

HEX_RE = re.compile(r"^[0-9A-F]{6}$")

PLACEHOLDERS = {
    "", "UNKNOWN", "PRIVATE", "PRIVATE OWNER", "N/A", "NA", "NONE", "NULL",
    "UNREGISTERED", "RESERVED", "BLOCKED", "?", "-", "--", "OWNER", "PRIVATELY OWNED",
}

KEEP_UPPER = {
    "LLC", "LP", "LLP", "PLC", "SA", "AG", "NV", "BV", "PTY",
    "USA", "USAF", "USN", "USMC", "USCG", "ANG", "US", "UK", "EU", "UN",
    "FAA", "NASA", "NOAA", "FBI", "DEA", "DHS", "CBP", "ICE", "DOD", "RAF", "RCAF",
    "TVPX", "DFW", "DAL", "ADS", "TKI", "DTO", "TX", "CA", "NY", "FL", "DE", "UT",
    "NA", "FSB", "DBA", "FBO", "VIP", "II", "III", "IV", "VI", "VII", "VIII",
    "AT&T", "IBM", "UPS", "DHL", "GE", "HP", "BMW", "BP", "3M", "L3", "BAE", "KBR",
}

SMALL_WORDS = {"of", "the", "and", "for", "in", "at", "by", "to", "de", "la", "le", "du", "van", "von"}

TRUSTEE_MARKERS = (
    "TRUSTEE",
    "OWNER TRUST",
    "BANK OF UTAH",
    "TVPX",
    "WILMINGTON TRUST",
    "WELLS FARGO TRUST",
    "DELAWARE TRUST",
    "U.S. BANK",
    "US BANK",
    "TRUST COMPANY",
    "TRUST CO",
)

TRAILING_LEGAL_RE = re.compile(
    r"(?:[\s,]+(?:Owner\s+Trustee|Trustee|Inc\.?|LLC|L\.L\.C\.?|Corp\.?|Corporation|"
    r"Company|Co\.?|Ltd\.?|Limited|LP|L\.P\.?|LLP|NA|N\.A\.?|FSB|PLC|P\.C\.?))+$",
    re.IGNORECASE,
)


def valid_hex(hx):
    h = (hx or "").strip().upper()
    if h.startswith("~"):
        return ""
    return h if HEX_RE.fullmatch(h) else ""


def _title_token(tok, is_first):
    if not tok:
        return tok
    core = tok.strip(".,()/\"'")
    up = core.upper()
    if up in KEEP_UPPER:
        return tok.upper()
    # Keep short alphanumeric codes like "N650GA" or "737" or "G650" uppercase
    if any(ch.isdigit() for ch in core) and any(ch.isalpha() for ch in core) and len(core) <= 8:
        return tok.upper()
    # Keep dotted initials like "U.S." or "L.L.C." uppercase
    if re.fullmatch(r"(?:[A-Za-z]\.){2,}", core):
        return tok.upper()
    if not is_first and core.lower() in SMALL_WORDS:
        return tok.lower()
    if "-" in tok:
        parts = tok.split("-")
        return "-".join(_title_token(p, is_first and idx == 0) for idx, p in enumerate(parts))
    if "/" in tok:
        parts = tok.split("/")
        return "/".join(_title_token(p, is_first and idx == 0) for idx, p in enumerate(parts))
    low = tok.lower()
    if len(low) >= 4 and low.startswith("mc") and low[2].isalpha():
        return "Mc" + low[2].upper() + low[3:]
    if len(low) >= 3 and low[0].isalpha() and low[1] == "'" and low[2].isalpha():
        return low[0].upper() + "'" + low[2].upper() + low[3:]
    # Preserve leading punctuation when capitalizing first alpha char
    out = []
    done = False
    for ch in low:
        if not done and ch.isalpha():
            out.append(ch.upper())
            done = True
        else:
            out.append(ch)
    return "".join(out)


def format_owner_name(raw):
    """Normalize a raw aircraft registry owner string into clean display text (or None if useless)."""
    s = re.sub(r"\s+", " ", str(raw or "")).strip(" \t\r\n,;-")
    if not s or s.upper() in PLACEHOLDERS:
        return None
    letters = [c for c in s if c.isalpha()]
    if not letters:
        return None
    # Only re-case strings that are all-uppercase or all-lowercase; preserve curated mixed-case names
    all_upper = all(c.isupper() for c in letters)
    all_lower = all(c.islower() for c in letters)
    if all_upper or all_lower:
        tokens = s.split(" ")
        s = " ".join(_title_token(tok, i == 0) for i, tok in enumerate(tokens))
    return s


def is_trustee(name):
    up = (name or "").upper()
    return any(m in up for m in TRUSTEE_MARKERS)


def short_owner_name(name, max_len=28):
    if not name:
        return ""
    trimmed = TRAILING_LEGAL_RE.sub("", name).strip(" ,;-")
    if len(trimmed) < 3:
        trimmed = name
    if len(trimmed) <= max_len:
        return trimmed
    cut = trimmed[:max_len - 1].rsplit(" ", 1)[0].rstrip(" ,;-&")
    if len(cut) < 8:
        cut = trimmed[:max_len - 1].rstrip(" ,;-&")
    return cut + "…"


def _clean_text(v):
    s = re.sub(r"\s+", " ", str(v or "")).strip()
    if not s or s.upper() in ("UNKNOWN", "N/A", "NONE", "NULL"):
        return ""
    return s


def build_owner_record(raw_owner, *, country="", country_iso="", manufacturer="", model="", source=""):
    name = format_owner_name(raw_owner)
    if not name:
        return None
    rec = {
        "name": name,
        "short": short_owner_name(name),
        "trustee": is_trustee(name),
    }
    c = _clean_text(country)
    ci = _clean_text(country_iso).upper()
    mfr = _clean_text(manufacturer)
    mdl = _clean_text(model)
    if c:
        rec["country"] = c
    if ci and len(ci) <= 3:
        rec["country_iso"] = ci
    if mfr:
        rec["manufacturer"] = mfr
    if mdl:
        rec["model"] = mdl
    if source:
        rec["source"] = source
    return rec


def parse_adsbdb_aircraft(data):
    """Parse https://api.adsbdb.com/v0/aircraft/<hex> JSON."""
    if not isinstance(data, dict):
        return None
    resp = data.get("response")
    if not isinstance(resp, dict):
        return None
    ac = resp.get("aircraft")
    if not isinstance(ac, dict):
        return None
    return build_owner_record(
        ac.get("registered_owner"),
        country=ac.get("registered_owner_country_name"),
        country_iso=ac.get("registered_owner_country_iso_name"),
        manufacturer=ac.get("manufacturer"),
        model=ac.get("type"),
        source="adsbdb",
    )


def parse_hexdb_aircraft(data):
    """Parse https://hexdb.io/api/v1/aircraft/<hex> JSON."""
    if not isinstance(data, dict):
        return None
    return build_owner_record(
        data.get("RegisteredOwners"),
        manufacturer=data.get("Manufacturer"),
        model=data.get("Type"),
        source="hexdb",
    )


def should_auto_lookup(ac, overhead_radius_mi=3.5):
    """Decide whether an aircraft should be automatically looked up in the background.

    Prioritizes private/business jets, GA, helicopters, military/government,
    watched flights, and any plane passing directly overhead. Routine distant
    commercial airliners are skipped unless clicked on-demand.
    """
    if not isinstance(ac, dict) or not valid_hex(ac.get("hex")):
        return False
    if ac.get("biz") or ac.get("mil") or ac.get("watched") or ac.get("ga"):
        return True
    if ac.get("kind") in ("ga", "heli"):
        return True
    d_home = ac.get("d_home")
    if isinstance(d_home, (int, float)) and d_home <= overhead_radius_mi:
        return True
    return False
