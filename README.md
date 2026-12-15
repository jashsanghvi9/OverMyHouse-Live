<div align="center">

# 🌌 OverMyHouse

**Live Flight Radar, Weather & Sky Observatory — right over your house, with zero hardware required.**

[![License: MIT](https://img.shields.io/badge/License-MIT-5ec8ff.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Backend-Python%20Stdlib%20Only-4dffb0.svg)](server.py)
[![Frontend](https://img.shields.io/badge/Frontend-Zero--Build%20HTML%2FCSS%2FJS-ffb347.svg)](static/)
[![Docker](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64%20%C2%B7%20%3C100MB%20RAM-c4a3ff.svg)](Dockerfile)

**Live demo:** [https://overmyhouse.jashsanghvi.com](https://overmyhouse.jashsanghvi.com) *(NYC / JFK · read-only)*

*A dark-console flight radar map, ceiling projector view, 3D backyard AR viewer, global live storm radar, ISS/Tiangong/Hubble satellite pass tracker, private-jet owner lookup, airport pickup countdown, and real-time sky observatory — all inside one hardened read-only container.*

</div>

---

## 📸 Views at a Glance

### 1. Ceiling View & Live Sky Observatory (`1`)
*True WGS84 zenith projection (house = center, horizon = rim) combining live aircraft trails with real-time constellations, bright planets, Moon phase, active meteor shower radiants, **live ISS / Tiangong / Hubble orbital arcs**, and a clickable **Sky Tonight** briefing.*

![OverMyHouse Sky Observatory View](docs/screenshots/sky-observatory.png)

### 2. Radar Map, Global Weather & Airport Pickup Cards (`3`)
*Dark-tuned OpenStreetMap radar with live **Global RainViewer** & **US NWS NEXRAD** storm cells (`W`), altitude-colored trails, traffic filter pills (`All`, `<HUB>`, `Heavy`, `Private`, `GA & Heli`, `Military`), Metric/Imperial unit toggle, private jet & military badges (`PVT` / `MIL`) with registered owners, and live "Leave by" pickup countdowns.*

![OverMyHouse Map and Weather Radar View](docs/screenshots/map.png)

### 3. 3D Backyard View & Phone Compass / AR (`2`)
*Stand in the yard and look around in true perspective — aviation HUD heading tape, elevation arcs, click-to-aim at any watched flight, planet, meteor shower radiant, or **ISS / Tiangong / Hubble** pass, plus mobile Compass / AR mode (`DeviceOrientationEvent`).*

![OverMyHouse 3D Backyard View](docs/screenshots/3d-yard.png)

---

## 💡 Why OverMyHouse?

Most self-hosted flight trackers require an RTL-SDR USB dongle and antenna just to start, and focus strictly on 2D ATC tables. **OverMyHouse (`OverMyHouse-Live`)** is built for your living room, wall/ceiling projector, or backyard phone:

- **Zero hardware needed** — drop in your `HOME_LAT` & `HOME_LON` (plus any 3-letter airport code like `JFK`, `LHR`, `HND`, `BOM`, or `SYD` from 1,150+ built-in world airports) and go. Uses free public ADS-B feeds, or points directly at your own home RTL-SDR receiver (`LOCAL_ADSB_URL`).
- **Planes + Storms + Satellites + Cosmos in one place** — track what just flew over your roof, see incoming global rain cells, look up who owns that private jet, catch tonight's visible **ISS / Tiangong / Hubble** passes, and spot bright planets, constellations, and meteor showers.
- **Airport pickup co-pilot** — watch a friend's flight (`EK201`, `AA1234`, tail number, or ICAO hex) and get a live **"Leave by HH:MM"** countdown combining flight ETA, real-time traffic drive time, and domestic/international baggage buffer.
- **Global & metric-friendly** — works anywhere on Earth with one-setting airport lookup, auto-switching Global RainViewer / US NEXRAD weather radar, live **Imperial / Metric** unit switching, and automatic local timezone formatting.
- **Tiny & hardened** — zero third-party Python dependencies, zero JS build step, self-hosted fonts, ~30 MB RAM, non-root `uid 1000`, `read_only: true`, `cap_drop: [ALL]`, strict CSP, Sigstore build provenance & SBOM attestations, and automatic idle pausing when no browser is open.

---

## 🚀 30-Second Quick Start

### Option A: Docker Compose (Recommended)
```sh
git clone https://github.com/jashsanghvi9/OverMyHouse-Live.git
cd OverMyHouse-Live
cp .env.example .env
# Edit .env and set HOME_LAT, HOME_LON (and optional HOME_AIRPORT_*)
docker compose up -d
```
Open **`http://localhost:8795`**.

### Option B: Docker One-Liner (Pre-built GHCR Image)
```sh
docker run -d --name overmyhouse --restart unless-stopped \
  -p 8795:8080 \
  -e HOME_LAT=40.7128 -e HOME_LON=-74.0060 \
  -e HOME_AIRPORT_CODE=JFK \
  -v ./data:/data \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true --memory 100m \
  ghcr.io/jashsanghvi9/overmyhouse-live:1.5.0
```

### Option C: Unraid (Community Applications)
Install **OverMyHouse** directly from **Unraid Community Applications** (template at [`templates/overmyhouse-live.xml`](templates/overmyhouse-live.xml) and [`ca_profile.xml`](ca_profile.xml)). Set `HOME_LAT`, `HOME_LON`, and optional `HOME_AIRPORT_CODE` (e.g. `JFK`, `LHR`, `SYD`), map `/mnt/user/appdata/overmyhouse-live` → `/data` (owned by `1000:1000`), and start the container.

### Option D: Local Python (No Docker Needed)
Requires Python 3.10+ (stdlib only — zero `pip install`):
```sh
HOME_LAT=40.7128 HOME_LON=-74.0060 HOME_AIRPORT_CODE=JFK \
  DATA_DIR=./data PORT=8080 python3 server.py
```

---

## ✨ Full Feature Breakdown

| Category | What's Built In |
| :--- | :--- |
| **3 Live Views** | **Map** (dark OSM + range rings + full selected flight path + runway flow), **Ceiling View** (projector-ready zenith view with room rotation), **3D Yard** (true perspective HUD + phone Compass/AR) |
| **Live Weather** | Toggleable **Global RainViewer** & **US NWS NEXRAD** storm/rain radar overlay (`W`, 5-min auto-refresh, live provider switch) + automatic nearby **METAR** weather badges & wind-based runway flow |
| **Sky Observatory** | Pure-JS real-time **Sun**, **Moon** (+ phase illumination), **5 bright planets** (Mercury–Saturn), **10 constellations** & spectral stars, **10 annual meteor showers**, **live ISS / Tiangong / Hubble passes** with orbital sky arcs & Earth-shadow visibility, dynamic twilight tinting, and clickable **Sky Tonight** briefing (`S`) |
| **Global Setup & Units** | Built-in **1,150+ world airport catalog** (just set `HOME_AIRPORT_CODE=LHR` or leave blank for pure overhead sky mode) + live **Imperial / Metric** toggle (`ft/mi/kt/°F` ↔ `m/km/km/h/°C`) |
| **Traffic Filters** | Live filter chips (`All`, `<HUB>`, `Heavy`, `Private`, `GA & Heli`, `Military`) synced across all 3 views; watched, selected, and emergency (`7700`/`7600`/`7500`) aircraft always stay visible |
| **Owner & Route Intel** | Automatic background registered-owner lookup for private jets (`PVT`), helicopters, GA, military (`MIL`), and overhead passes (30-day cache + trustee detection), plus origin→destination routes & plain-English airline/aircraft names |
| **Pickup & History** | Server-synced **Watched Flights** with live **"Leave by"** countdowns (TomTom, Home Assistant, or free OSRM drive times) + rolling 30-min **Recently Overhead (`O`)** pass log |
| **Kiosk & PWA** | Installable PWA, Screen Wake Lock, ±3 px OLED anti-burn-in shift, `?flip=x/y/xy` projector mirroring, and `READ_ONLY=1` lock mode |

---

## ⚙️ Configuration & Reference

<details>
<summary><strong>Environment Variables (<code>.env</code>)</strong></summary>

See [`.env.example`](.env.example) for a copy-paste template.

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOME_LAT`, `HOME_LON` | *(required)* | Your home latitude and longitude (decimal degrees). |
| `HOME_ELEV_M` | `200` | Home ground elevation in meters (improves Ceiling View & 3D Yard horizon angles). |
| `HOME_AIRPORT_CODE` | *(optional)* | IATA or ICAO code of your city's main airport (e.g. `JFK`, `LHR`, `ORD`, `HND`, `BOM`, `SYD`). Auto-fills coordinates, name, and runway heading for **1,150+ global airports**, or set `none` / leave blank for pure home mode. |
| `HOME_AIRPORT_LAT`, `HOME_AIRPORT_LON` | *(auto)* | Optional coordinate overrides (only needed for small unlisted regional fields). |
| `HOME_AIRPORT_NAME` | *(auto)* | Optional display name override for your home airport. |
| `HOME_AIRPORT_RUNWAY_HDG` | *(auto)* | Optional primary runway heading override (`0`–`359`) for wind-based flow & extended approach corridors. |
| `METAR_STATIONS` | *(auto)* | Comma-separated ICAO weather station IDs (e.g. `KJFK,KLGA`). Auto-discovers nearby stations around `HOME_LAT`/`HOME_LON` when unset. |
| `DEFAULT_RADIUS_MI` / `FETCH_RADIUS_MI` | `25` / `70` | Default display radius and upstream ADS-B fetch radius (miles). |
| `OVERHEAD_RADIUS_MI` / `OVERHEAD_TTL_SEC` | `3.5` / `1800` | Radius (miles) and retention window (seconds) for the Recently Overhead log. |
| `POLL_SEC` / `POLL_MAX_SEC` | `10` (`2` local) / `30` | Shared ADS-B poll interval (gentle 10s default on public feeds, 2s with `LOCAL_ADSB_URL`; backs off on HTTP 429 and pauses automatically when idle). |
| `ADSB_LOL_API_KEY` *(or `_FILE`)* | — | Optional `adsb.lol` feeder or ad-hoc API key (sent as `x-api-key` only to `api.adsb.lol` for higher daily quotas). Also accepts `ADSB_LOL_API_KEY_FILE` (e.g. `/run/secrets/adsb_lol_api_key`). |
| `LOCAL_ADSB_URL` | — | Optional home RTL-SDR receiver URL (`readsb` / `tar1090` / `ultrafeeder` / `piaware` `aircraft.json`). Automatically enables fast 2s local polling. |
| `LOCAL_ADSB_ONLY` | `0` | Set to `1` with `LOCAL_ADSB_URL` to disable fallback to public feeds (100% local ADS-B reception). |
| `UNITS` | `imperial` | Default display units: `imperial` (`ft`, `mi`, `kt`, `°F`) or `metric` (`m`, `km`, `km/h`, `°C`). Also toggleable live in **Controls**. |
| `RADAR_PROVIDER` | `auto` | Weather radar tiles: `auto` (US NWS NEXRAD inside US coverage, Global **RainViewer** worldwide), `rainviewer`, or `nexrad`. Also switchable live in **Controls**. |
| `READ_ONLY` | `0` | Set to `1` to block all `POST`/`DELETE` mutations and hide edit controls (ideal for shared/public kiosks). |
| `DEMO_MODE` | `0` | Set to `1` (alongside `READ_ONLY=1`) on public demo instances to show the accessible welcome `<dialog>`, persistent `Demo · NYC · read-only` corner pill, and `"Disabled in demo"` hints. Off by default for self-hosters. |
| `PUBLIC_BASE_URL` | — | Optional public origin (e.g. `https://example.com`) used for `og:url`, `og:image`, and same-origin checks. **Behind an HTTPS proxy, set `PUBLIC_BASE_URL`, otherwise `og:url`/`og:image` use `http://`.** Ignores request headers when set. |
| `TRUST_PROXY` | `0` | Set to `1` only if you want `og:url` / `og:image` and the same-origin write check to accept `X-Forwarded-Host` and `X-Forwarded-Proto` from a trusted reverse proxy when `PUBLIC_BASE_URL` is unset. Off by default so forged forwarded headers are ignored. |
| `SSE_MAX_CLIENTS` | `16` | Maximum simultaneous `/api/events` SSE browser streams accepted by the server. |
| `HA_PUSH`, `HA_URL`, `HA_TOKEN` *(or `_FILE`)* | off (`0`) | Optional: push watched flight state to Home Assistant `sensor.watched_flight_status`. `HA_TOKEN_FILE` also accepted. |
| `*_FILE` (Docker secrets) | — | Optional file path (e.g. `/run/secrets/<name>`) for any secret env var (`ADSB_LOL_API_KEY_FILE`, `HA_TOKEN_FILE`, `DRIVE_TOMTOM_KEY_FILE`, `DRIVE_HA_TOKEN_FILE`). If both `NAME` and `NAME_FILE` are set, `NAME_FILE` wins and values are never logged. |

</details>

<details>
<summary><strong>Keyboard Shortcuts</strong></summary>

| Key | Action |
| :--- | :--- |
| `1` / `2` / `3` | Switch view: **Ceiling View** / **3D Yard** / **Map** |
| `W` | Toggle live **weather radar** (RainViewer / NWS NEXRAD, Map view) |
| `S` | Toggle **Sky Tonight** observatory briefing (Ceiling View / 3D Yard) |
| `H` | Collapse or expand **Controls** |
| `O` | Toggle **Recently Overhead** pass log |
| `F` | Toggle **Full screen** (with Wake Lock) |
| `R` | Reset **3D Yard** camera / re-fit **Map** radius |
| `Esc` | Clear selected flight path or close modal |

</details>

<details>
<summary><strong>Kiosk, Projector & Preview URL Parameters</strong></summary>

| Parameter | Example | Purpose |
| :--- | :--- | :--- |
| `view` | `?view=sky` | Start in `map`, `sky`, or `fpv` (3D Yard). Defaults to `sky` in kiosk mode. |
| `kiosk` | `?kiosk=1` | Hides controls & cursor, enlarges labels, enables Wake Lock & ±3 px anti-burn-in shift. |
| `flip` | `?flip=x` / `y` / `xy` | Mirrors display for ceiling or rear projection. |
| `r` | `?r=25` | Initial map radius in miles (`10`–`70`). |
| `units` | `?units=metric` | Overrides display units (`imperial` or `metric`) for kiosk/bookmarks. |
| `rot` | `?rot=90` | Overrides room rotation (degrees clockwise) for Ceiling View. |
| `stars` | `?stars=0` | Disables celestial overlay (stars, planets, constellations, meteor radiants). |
| `skytime` | `?skytime=2026-12-14T03:00:00Z` | Preview the Sky Observatory at any UTC timestamp. |
| `follow` | `?follow=0` | Disables automatic map zoom-out for distant watched flights. |
| `compass` | `?compass=1` | Forces the 3D Yard Compass chip to show on desktop browsers for testing. |

</details>

<details>
<summary><strong>Using Your Own Home RTL-SDR Receiver (Offline Local ADS-B)</strong></summary>

Already running `ultrafeeder`, `readsb`, `tar1090`, or `piaware` / `dump1090-fa` on a Raspberry Pi or Unraid? Point OverMyHouse straight at your receiver's `aircraft.json` endpoint:

- **ultrafeeder / readsb (Docker):** `LOCAL_ADSB_URL=http://ultrafeeder:80/data/aircraft.json`
- **tar1090:** `LOCAL_ADSB_URL=http://<receiver-ip>/tar1090/data/aircraft.json`
- **PiAware / dump1090-fa:** `LOCAL_ADSB_URL=http://<receiver-ip>:8080/data/aircraft.json`

Want a one-command Docker stack that spins up **both** `ultrafeeder` and OverMyHouse pre-wired together (keeping OverMyHouse ~50 MB and read-only)? Use [`docker-compose.sdr.yml`](docker-compose.sdr.yml):

```sh
docker compose -f docker-compose.sdr.yml up -d
```

When `LOCAL_ADSB_URL` is active, OverMyHouse automatically switches to a snappy **2 s** local poll interval and unlocks **Local SDR UI telemetry**: a live **`LOCAL SDR`** HUD badge (`msg/s`, live & session-peak max reception range, avg RSSI) plus a color-coded **5-bar RSSI signal meter** and decoded message count in Flight Details. Add `LOCAL_ADSB_ONLY=1` if you never want it to fall back to public feeds.

</details>

<details>
<summary><strong>Drive Time Source (Airport Pickup "Leave By" Countdown)</strong></summary>

Open **Controls → Drive time source** in the UI to pick a source once (saved in `data/drive_config.json` with mode `0600`; tokens/keys are write-only and never returned by any endpoint):
- **TomTom** *(recommended)* — live traffic with & without tolls (free tier: 20,000 req/month; refreshes pause after 30 min idle).
- **Home Assistant** — reads two existing sensor entity IDs (e.g. Waze Travel Time).
- **OSRM** — free keyless public routing estimate (no live traffic).

</details>

---

## 🔒 Privacy, Security & Good-Citizen Etiquette

- **Privacy:** Your home coordinates stay on your server, except for map and radar tiles your browser loads and the optional drive-time feature. OverMyHouse has no telemetry or analytics and never sends anything to its creator. To show nearby flights and weather, it asks public data providers (such as adsb.lol and aviationweather.gov) for data around your general area (rounded to about 10 km). Distance, bearing, and overhead calculations always use your exact local coordinates.
- **Designed for private self-hosting** (LAN, Tailscale/VPN, or behind an authenticated reverse proxy such as Authelia, Authentik, or Cloudflare Access). All frontend asset and API URLs are relative, so hosting under a reverse-proxy sub-path (e.g. `https://host/flights/` with Traefik `StripPrefix` or Nginx `location /flights/`) works out of the box — redirect the bare path without a trailing slash (`/flights` → `/flights/`, e.g. Nginx `location = /flights { return 301 /flights/; }` or Traefik `RedirectRegex`) so relative URLs resolve cleanly. Note that `og:url`/`og:image` link previews still use the origin root (`PUBLIC_BASE_URL` accepts `scheme://host[:port]`). Want to host a hardened, stateless public demo like [overmyhouse.jashsanghvi.com](https://overmyhouse.jashsanghvi.com)? See **[Running a Public Demo (`docs/public-demo.md`)](docs/public-demo.md)**.
- **Verified supply chain & disclosure:** Published GHCR images include Sigstore build provenance and SPDX SBOM attestations — see [`SECURITY.md`](SECURITY.md) for `gh attestation verify` commands and vulnerability reporting, and [`ROADMAP.md`](ROADMAP.md) for upcoming features.
- **Respect community aviation feeds & ODbL attribution:** OverMyHouse queries free community-run services (`adsb.lol` under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/), `adsb.fi`, `airplanes.live`, `adsbdb.com`, `hexdb.io`, `aviationweather.gov`, `celestrak.org`, OpenStreetMap, RainViewer, Iowa Environmental Mesonet). It uses a gentle 10 s shared poll across all open tabs (with 30 fps client dead-reckoning), backs off on HTTP 429, pauses automatically when idle, and caches routes (6 h), satellite orbital elements (12 h), and aircraft owners (30 d). If you run 24/7, set `ADSB_LOL_API_KEY` (free feeder/ad-hoc key) or point `LOCAL_ADSB_URL` at your own RTL-SDR receiver.

---

## ⚠️ Disclaimer

- **Public demo:** [overmyhouse.jashsanghvi.com](https://overmyhouse.jashsanghvi.com) is a public demo of OverMyHouse, a self-hosted app that shows the planes above your home. It is fixed on New York (JFK) and read-only: settings, location, and anything you change are disabled or won't be saved.
- **Not for navigation or safety use:** Flight, weather, and radar data come from public community sources and can be delayed, incomplete, or wrong. **Do not use OverMyHouse for navigation, aviation, or safety-critical decisions.**
- **No affiliation:** OverMyHouse is an independent open-source hobby project and is **not affiliated with the FAA, any airline, or any airport**.
- **Privacy (demo & self-hosted):** The public demo does not use your location, sets no cookies, and has no analytics. Self-hosted instances keep your home coordinates on your own server — except for map and radar tiles your browser loads and the optional drive-time feature — with zero telemetry, querying public flight/weather feeds only around your general area (rounded to about 10 km).
- **Data source credits & licenses:**
  - Aircraft positions & routes: [adsb.lol](https://www.adsb.lol) ([ODbL 1.0](https://opendatacommons.org/licenses/odbl/)), [adsb.fi](https://adsb.fi) (ODbL), [airplanes.live](https://airplanes.live), [adsbdb.com](https://www.adsbdb.com), [hexdb.io](https://hexdb.io)
  - Weather & radar: [aviationweather.gov](https://aviationweather.gov) (NOAA / NWS Public Domain), [RainViewer](https://www.rainviewer.com), [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu) (NWS NEXRAD)
  - Airport & map data: [OurAirports](https://ourairports.com) (Public Domain), [OpenStreetMap](https://www.openstreetmap.org/copyright) (© contributors, ODbL), [CelesTrak](https://celestrak.org)

---

## 🧪 Running Tests Locally

```sh
for f in static/*.js; do node --check "$f"; done
for t in tests/*.test.js; do node "$t"; done
python3 tests/routes.test.py
python3 tests/server.test.py
```

---

## 🙏 Credit & Attribution

OverMyHouse is MIT-licensed, so you're free to use, fork, and build on it. If you do, please:

- Keep the [`LICENSE`](LICENSE) file and copyright notice *(required by MIT)*.
- Credit the original with a line like:
  `Based on OverMyHouse by Jash Sanghvi — https://github.com/jashsanghvi9/OverMyHouse-Live`
- Use a different name and logo for your fork so people don't confuse it with the original.

*(Only keeping the `LICENSE` file and copyright notice is legally required by MIT; the attribution line and separate fork name/logo are friendly requests.)*

---

## 📜 License & Credits

Released under the **MIT License** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) for bundled library licenses (Leaflet, IBM Plex Mono, Big Shoulders Display) and live data attributions. Interested in contributing? See [`CONTRIBUTING.md`](CONTRIBUTING.md).
