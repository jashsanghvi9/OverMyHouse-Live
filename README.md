<div align="center">

# 🌌 OverMyHouse

**Live Flight Radar, Weather & Sky Observatory — right over your house, with zero hardware required.**

[![License: MIT](https://img.shields.io/badge/License-MIT-5ec8ff.svg)](LICENSE)
[![Python](https://img.shields.io/badge/Backend-Python%20Stdlib%20Only-4dffb0.svg)](server.py)
[![Frontend](https://img.shields.io/badge/Frontend-Zero--Build%20HTML%2FCSS%2FJS-ffb347.svg)](static/)
[![Docker](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64%20%C2%B7%20%3C100MB%20RAM-c4a3ff.svg)](Dockerfile)

**Live demo:** [https://overmyhouse.jashsanghvi.com](https://overmyhouse.jashsanghvi.com) *(NYC / JFK · read-only)*

*A dark-console flight radar map, ceiling projector view, 3D backyard AR viewer, 3D Tail View chase camera, US FAA Airspace Zones overlay, hyperlocal weather & stargazing gear advisor, live NOAA/NWS & FAA operational alerts, airport TSA security wait times, global live storm radar, ISS/Tiangong/Hubble satellite pass tracker, private-jet owner lookup, airport pickup countdown, real-time sky observatory, and **built-in AI / MCP server** (16 tools, 8 resources, 6 prompts & interactive MCP Apps radar widget) — all inside one hardened ~50 MB read-only container, on desktop and mobile.*

</div>

---

## 📑 Table of Contents

- [🤖 Highlight: Built-in AI Assistant (MCP Server)](#-highlight-built-in-ai-assistant-mcp-server)
- [📸 Views at a Glance](#-views-at-a-glance)
- [💡 Why OverMyHouse? What Makes It Different?](#-why-overmyhouse-what-makes-it-different)
- [🚀 30-Second Quick Start](#-30-second-quick-start)
- [✨ Full Feature Breakdown](#-full-feature-breakdown)
- [⚙️ Configuration & Reference](#-configuration--reference)
- [🔒 Privacy, Security & Shared Responsibility](#-privacy-security--shared-responsibility)
- [🌍 Free Data Sources & Good-Citizen Etiquette](#-free-data-sources--good-citizen-etiquette)
- [⚠️ Disclaimer](#-disclaimer)
- [🧪 Running Tests Locally](#-running-tests-locally)
- [🙏 Credit & Attribution](#-credit--attribution)
- [📜 License & Credits](#-license--credits)

---

## 🤖 Highlight: Built-in AI Assistant (MCP Server)

OverMyHouse v3.0 includes a built-in, zero-dependency **Model Context Protocol (MCP) Streamable HTTP server** at `POST /mcp` — no sidecar container, no cloud broker, and no paid flight API keys. Turn it on with `MCP_ENABLED=1` (opt-in; always off in `DEMO_MODE=1`), then open **Controls → Connect AI (MCP)** in the web UI for your live endpoint URL, one-click client configs, and copy-paste prompts.

![OverMyHouse Connect AI (MCP) setup modal](docs/screenshots/mcp-connect.png)

> **Security note:** Unauthenticated `/mcp` is intended for **localhost, private LAN, or Tailscale** only. Always set `MCP_TOKEN` (or `MCP_TOKEN_FILE`) and `MCP_ALLOWED_HOSTS` for custom reverse-proxy domains, keep `TRUST_PROXY=0` unless behind a trusted proxy, and **never expose unauthenticated `/mcp` directly to the public internet**. Requests enforce `Host` allowlist validation (DNS rebinding protection), browser `Origin` same-origin checks, a 16 KB body limit, and per-IP rate limiting.

### Quick client setup

**Cursor / Claude Desktop (`mcp.json`):**
```json
{
  "mcpServers": {
    "overmyhouse": {
      "url": "http://localhost:8795/mcp",
      "headers": { "Authorization": "Bearer YOUR_MCP_TOKEN" }
    }
  }
}
```
*(Omit `headers` if `MCP_TOKEN` is unset on your private LAN/Tailscale.)*

**Claude Code CLI:**
```sh
claude mcp add --transport http overmyhouse http://localhost:8795/mcp \
  --header "Authorization: Bearer YOUR_MCP_TOKEN"
```

**Hermes / Generic Streamable HTTP:**
```json
{
  "name": "overmyhouse",
  "transport": "streamable_http",
  "url": "http://localhost:8795/mcp"
}
```

### What your AI agent gets
- **16 Tools** (all with `outputSchema`): `get_overhead_flights`, `search_aircraft` (plain-English airline & aircraft model search), `get_flight_details` (on-demand route & owner hydration + runway touchdown ETA), `get_watched_flights`, `get_airport_status`, `get_airspace_at_point`, `get_sky_tonight` (planets, Moon, constellations, meteor showers, ISS/Tiangong/Hubble passes + local viewing conditions), `get_radar_snapshot` (pure-stdlib Nocturne ATC PNG + live UI link + MCP Apps inline widget), `get_weather_and_alerts` (Open-Meteo + stargazing gear + NWS/FAA alerts), `get_airport_wait_times` (live TSA General & PreCheck lanes), `get_drive_time`, `get_recent_overhead`, `get_daily_stats` (24h overhead records & highlights), `get_aviation_weather` (TAF + PIREPs), plus optional `watch_flight` / `unwatch_flight` (automatically hidden & blocked when `READ_ONLY=1`).
- **8 Resources + 1 Template:** `overmyhouse://status/summary`, `flights/recent-overhead`, `flights/watched`, `sky/tonight`, `alerts/active`, `radar/latest.png`, `stats/daily`, `overmyhouse://flight/{identifier}`, and **`ui://overmyhouse/radar`** (interactive MCP Apps HTML5 Canvas radar widget rendered inline in Claude Desktop, Cursor, and VS Code Copilot).
- **6 Prompts & Autocomplete (`completion/complete`):** `pickup_check`, `dropoff_check`, `loud_plane_check`, `sky_briefing`, `rare_traffic_scan`, and `hub_traffic_report`, with live callsign and airport code autocomplete.

<details>
<summary><strong>Try asking — example prompts for your AI assistant</strong></summary>

**Overhead right now**

- `What is flying over my house right now?`
- `What was that loud plane a few minutes ago? Tell me the airline, aircraft type, altitude and route.`
- `Show me a radar snapshot of the aircraft within 10 miles.`
- `How many planes flew over in the last 24 hours, and what was the lowest one?`

**Rare & interesting traffic**

- `Are there any military aircraft, helicopters or private jets nearby right now?`
- `Show me the most interesting traffic around here with a radar snapshot, including each aircraft's type, altitude and route.`
- `Are any aircraft squawking an emergency code nearby?`

**Airport runs**

- `What is the current runway flow and weather at my home airport?`
- `I'm picking someone up at the airport. When should I leave, based on the touchdown ETA and drive time?`
- `I'm dropping someone off at JFK. What are the TSA and PreCheck wait times?`
- `Which flights are approaching my home airport right now?`

**Pilot weather & stargazing**

- `What is the TAF and what are the latest pilot reports (PIREPs) for LHR?`
- `Are there any turbulence or icing reports near JFK?`
- `Is tonight good for stargazing?`
- `When is the next visible ISS, Tiangong or Hubble pass tonight?`

The 24-hour sky stats (`get_daily_stats`) are saved to `DATA_DIR/daily_stats.json` about every 2 minutes and on clean shutdown, and reloaded on start, so they survive container restarts when `/data` is a writable volume. In `READ_ONLY` or `DEMO_MODE` they stay in memory only.

</details>

---

## 📸 Views at a Glance

### 1. Ceiling View & Live Sky Observatory (`1`)
*True WGS84 zenith projection (house = center, horizon = rim) combining live aircraft trails with real-time constellations, bright planets, Moon phase, active meteor shower radiants, **live ISS / Tiangong / Hubble orbital arcs**, and a clickable **Sky Tonight** briefing with live local weather, stargazing viewing rating (0–100), and practical gear tips.*

![OverMyHouse Sky Observatory View](docs/screenshots/sky-observatory.png)

### 2. Radar Map, Global Weather, Alerts & Airport Pickup/Drop-Off (`3`)
*Dark-tuned OpenStreetMap radar with live **Global RainViewer** & **US NWS NEXRAD** storm cells (`W`), clickable hyperlocal **weather & stargazing pill**, active **NOAA/NWS & FAA NAS alert badges** (only shown when alerts are active), live **TSA security wait times** for supported US airports, altitude-colored trails, traffic filter pills (`All`, `<HUB>`, `Heavy`, `Private`, `GA & Heli`, `Military`), Metric/Imperial unit toggle, private jet & military badges (`PVT` / `MIL`) with registered owners, and live "Leave by" pickup countdowns.*

![OverMyHouse Map and Weather Radar View](docs/screenshots/map.png)

### 3. 3D Backyard View & Phone Compass / AR (`2`)
*Stand in the yard and look around in true perspective — aviation HUD heading tape, elevation arcs, click-to-aim at any watched flight, planet, meteor shower radiant, or **ISS / Tiangong / Hubble** pass, plus mobile Compass / AR mode (`DeviceOrientationEvent`).*

![OverMyHouse 3D Backyard View](docs/screenshots/3d-yard.png)

### 4. Tail View — 3D Chase Camera
*Follow any selected aircraft from behind (flight details → **Tail View**). Original procedural 3D models for fixed-wing aircraft **and helicopters** (animated rotors), a green telemetry HUD, destination pointer and minimap, day/twilight/night sky, and free 3D buildings and terrain from **OpenFreeMap** and **AWS Terrarium** via **MapLibre GL JS**. Refresh picker **2s** / **4s** / **10s**, **10s** by default (locked to **10s** in the public demo). On by default (`TAIL_VIEW_ENABLED=1`); hide it with `TAIL_VIEW_ENABLED=0` or `?tail=0`.*

![OverMyHouse Tail View behind an aircraft over the New York City area](docs/screenshots/tail-view.png)

### 5. Airspace Zones on the Map
*Toggle **Airspace** on the Map to see US FAA **Class B/C/D** airspace, restricted / prohibited / warning / alert / MOA areas, and long-term national defense **TFR** areas, with a legend and plain-English details. Fetched and cached server-side from free FAA ArcGIS services (US coverage only). On by default (`AIRSPACE_ENABLED=1`); hide it with `AIRSPACE_ENABLED=0` or `?airspace=0`.*

![OverMyHouse Map with Airspace Zones over New York City](docs/screenshots/airspace.png)

### 6. Mobile Layout
*The same views on a phone: a responsive Map with touch-friendly controls, and Tail View with a compact HUD.*

<p align="center">
  <img src="docs/screenshots/mobile-map.png" alt="OverMyHouse Map on mobile over New York City" width="300">
  <img src="docs/screenshots/mobile-tail-view.png" alt="OverMyHouse Tail View on mobile" width="300">
</p>

---

## 💡 Why OverMyHouse? What Makes It Different?

Most flight trackers either require an RTL-SDR USB dongle and antenna just to start, lock features behind paid subscriptions, or focus strictly on 2D ATC tables. **OverMyHouse (`OverMyHouse-Live`)** is built as a **living-room sky observatory + AI-ready home airspace hub**:

- **Zero hardware & zero paid API keys** — drop in your `HOME_LAT` & `HOME_LON` (plus any 3-letter airport code like `JFK`, `LHR`, `HND`, `BOM`, or `SYD` from 1,150+ built-in world airports) and go. Uses free public ADS-B feeds out of the box, or points directly at your own home RTL-SDR receiver (`LOCAL_ADSB_URL`).
- **Built-in AI / MCP server — no sidecar, no cloud broker** — flip `MCP_ENABLED=1` and connect **Claude Desktop, Cursor, Claude Code, Hermes, or any Streamable HTTP MCP client** directly to your home sky (`16 tools`, `8 resources`, `6 prompts`, `completion/complete` autocomplete, point-in-time radar PNGs, and an **interactive MCP Apps inline radar widget**). Unlike generic flight-API MCP wrappers, OverMyHouse combines **live local radar, 24-hour overhead stats, on-demand route/owner hydration, realistic runway touchdown ETAs, TAF/PIREPs, TSA wait times, NWS/FAA alerts, and real-time astronomy** so AI agents answer directly from your home server instead of guessing or searching the web.
- **4 visual perspectives in one app** — dark radar **Map** (with **US FAA Airspace Zones** & storm radar), **Ceiling View** (projector-ready zenith dome), **3D Yard** (phone Compass/AR), and **3D Tail View** (chase camera with procedural fixed-wing & animated-rotor helicopter models over free 3D buildings and terrain).
- **Planes + Weather + Alerts + Satellites + Cosmos in one place** — track what just flew over your roof, check hyperlocal cloud cover, dew point & stargazing gear tips, see active **NOAA/NWS weather warnings** and **FAA airport ground stops/delays**, pull **TAF forecasts & pilot turbulence reports (PIREPs)**, catch incoming global rain cells, look up private jet owners, catch tonight's visible **ISS / Tiangong / Hubble** passes, and spot bright planets, constellations, and meteor showers.
- **Airport pickup & drop-off co-pilot** — watch a friend's flight (`EK201`, `AA1234`, tail number, or ICAO hex) for a live **"Leave by HH:MM"** countdown combining realistic touchdown ETA, real-time traffic drive time, and baggage buffer — plus live per-terminal **TSA security wait times** (General & PreCheck) for major US hubs (`DFW`, `JFK`, `LGA`, `EWR`, `DCA`, `DTW`, `PDX`, `SLC`) and official security page links for other airports.
- **Tiny, zero-dependency & security-hardened** — zero third-party Python packages, zero JS build step, self-hosted fonts, ~30–50 MB RAM, non-root `uid 1000`, `read_only: true`, `cap_drop: [ALL]`, strict CSP, Sigstore build provenance & SPDX SBOM attestations, and automatic idle pausing when no browser is open.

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
  ghcr.io/jashsanghvi9/overmyhouse-live:3.1.2
```
> **Note:** Pre-built GHCR images are published as pinned version tags (e.g. `:3.1.2`) rather than `:latest` so upgrades stay intentional.

### Option C: Unraid (Community Applications)
Install **OverMyHouse** directly from **Unraid Community Applications** (template at [`templates/overmyhouse-live.xml`](templates/overmyhouse-live.xml) and [`ca_profile.xml`](ca_profile.xml)). Set `HOME_LAT`, `HOME_LON`, and optional `HOME_AIRPORT_CODE` (e.g. `JFK`, `LHR`, `SYD`), map `/mnt/user/appdata/overmyhouse-live` → `/data` (the template runs as Unraid `nobody:users`, `99:100`, so a fresh appdata folder is writable), and start the container.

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
| **3 Live Views** | **Map** (dark OSM + range rings + full selected flight path + runway flow), **Ceiling View** (projector-ready zenith view with room rotation), **3D Yard** (true perspective HUD + phone Compass/AR), plus a responsive **mobile layout** |
| **Live Weather & Alerts** | Hyperlocal **Open-Meteo** current + 12h weather with 0–100 **stargazing viewing score**, clearest upcoming window & practical gear tips (dew shield, tripod stability, layers) + clickable HUD weather pill & **Sky Tonight** card + live **NOAA/NWS** weather alerts & **FAA NAS** Ground Stops/Delays strip + toggleable **Global RainViewer** & **US NWS NEXRAD** storm radar (`W`) + nearby **METAR** weather & runway flow |
| **Sky Observatory** | Pure-JS real-time **Sun**, **Moon** (+ phase illumination), **5 bright planets** (Mercury–Saturn), **10 constellations** & spectral stars, **10 annual meteor showers**, **live ISS / Tiangong / Hubble passes** with orbital sky arcs & Earth-shadow visibility, dynamic twilight tinting, and clickable **Sky Tonight** briefing (`S`) |
| **Global Setup & Units** | Built-in **1,150+ world airport catalog** (just set `HOME_AIRPORT_CODE=LHR` or leave blank for pure overhead sky mode) + live **Imperial / Metric** toggle (`ft/mi/kt/°F` ↔ `m/km/km/h/°C`) |
| **Traffic Filters** | Live filter chips (`All`, `<HUB>`, `Heavy`, `Private`, `GA & Heli`, `Military`) synced across all 3 views; watched, selected, and emergency (`7700`/`7600`/`7500`) aircraft always stay visible |
| **Owner & Route Intel** | Automatic background registered-owner lookup for private jets (`PVT`), helicopters, GA, military (`MIL`), and overhead passes (30-day cache + trustee detection), plus origin→destination routes & plain-English airline/aircraft names |
| **Pickup, Drop-Off & History** | Server-synced **Watched Flights** with live **"Leave by"** countdowns (TomTom, Home Assistant, or free OSRM drive times), live per-terminal **TSA security wait times** (`DFW`, `JFK`, `LGA`, `EWR`, `DCA`, `DTW`, `PDX`, `SLC` + official page fallback), and rolling 30-min **Recently Overhead (`O`)** pass log |
| **Tail View** | Chase-camera **Tail View** behind a selected aircraft (flight details → **Tail View**, or `?tail=1` (add `?tail=0` to hide it for one page load)): original procedural 3D models for fixed-wing aircraft **and helicopters** (animated main + tail rotors), green telemetry HUD (callsign, type, altitude, speed, heading, vertical speed, data age), destination pointer & minimap, day/twilight/night sky, 3D buildings and terrain. Refresh picker **2s** (Fast) / **4s** (Balanced) / **10s** (Gentle, default), remembered in browser `localStorage`. A saved choice is kept; browsers without one start at **10s**. Uses only free, keyless sources: **MapLibre GL JS** (vendored, BSD-3), **OpenFreeMap** vector tiles, and **AWS Open Data Terrarium** elevation tiles. On by default; opt out with `TAIL_VIEW_ENABLED=0`. |
| **Airspace Zones** | **Airspace** overlay on the Map: FAA **Class B/C/D**, restricted / prohibited / warning / alert / MOA areas, and long-term national defense **TFR** areas, with plain-English popups (altitude band, hours, agency, rules). Data comes from the free, keyless **FAA ArcGIS** services, fetched and cached **server-side only** (the browser only calls our own `/api/airspace`). US coverage only: outside the US the panel shows a clear "No airspace data for this area (FAA data covers the US only)" state. Informational only, not for navigation. On by default; opt out with `AIRSPACE_ENABLED=0`. |
| **Built-in AI / MCP** | Opt-in (`MCP_ENABLED=1`) stdlib-only **Streamable HTTP MCP server** at `POST /mcp` with **16 tools** (live flights, 24h sky stats, on-demand hydrated details, airport status, TAF/PIREPs, TSA wait times, weather & stargazing gear, NWS/FAA alerts, Sky Tonight, radar PNG snapshots, and gated `watch_flight`/`unwatch_flight`), **8 resources** (including `ui://overmyhouse/radar` interactive **MCP Apps** inline radar widget), **6 prompts**, `completion/complete` autocomplete, and an in-app **Connect AI (MCP)** copy-paste modal. Always off in `DEMO_MODE=1`. |
| **Kiosk & PWA** | Installable PWA, Screen Wake Lock, ±3 px OLED anti-burn-in shift, `?flip=x/y/xy` projector mirroring, and `READ_ONLY=1` lock mode |

---

## ⚙️ Configuration & Reference

<details>
<summary><strong>Environment Variables (<code>.env</code>)</strong></summary>

See [`.env.example`](.env.example) for a copy-paste template.

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOME_LAT`, `HOME_LON` | *(required)* | Your home latitude and longitude (decimal degrees). |
| `HOME_TZ` | *(browser)* | Optional IANA timezone for the HUD clock and pickup times (e.g. `America/New_York`, recommended on remote/public demo instances). Falls back to a non-UTC `TZ`, or the viewer's browser local time when unset. |
| `HOME_ELEV_M` | `200` | Home ground elevation in meters (improves Ceiling View & 3D Yard horizon angles). |
| `HOME_AIRPORT_CODE` | *(optional)* | IATA or ICAO code of your home airport — or a **comma-separated list of up to 5 local-metro airports within 60 miles of home** (e.g. `JFK,LGA,EWR`, `DFW,DAL`, `LHR,LGW`). Auto-fills coordinates, name, and runway heading for **1,150+ global airports**, or set `none` / leave blank for pure home mode. |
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
| `TAIL_VIEW_ENABLED` | on | **Tail View** is on by default (self-hosted and public demo). Set `TAIL_VIEW_ENABLED=0` to turn it off. In `DEMO_MODE=1`, Tail View stays on but is **locked to a 10 s refresh**: the 2s/4s choices are disabled with a "Demo locked to 10s" hint, stored 2s/4s choices are ignored, and the Tail View fast-poll lease endpoint (`/api/tail-lease`) always returns `403`. |
| `AIRSPACE_ENABLED` | on | **Airspace Zones** is on by default (self-hosted and public demo). Set `AIRSPACE_ENABLED=0` to turn it off (`/api/airspace` then returns `404` and the layer scripts are not downloaded). In `DEMO_MODE=1`, `/api/airspace` only serves a fixed window of about ±3° around the demo location, so visitors cannot make the server fetch FAA data for arbitrary areas. |
| `READ_ONLY` | `0` | Set to `1` to block all `POST`/`DELETE` mutations and hide edit controls (ideal for shared/public kiosks). |
| `DEMO_MODE` | `0` | Set to `1` (alongside `READ_ONLY=1`) on public demo instances to show the accessible welcome `<dialog>`, persistent `Demo · NYC · read-only` corner pill, and `"Disabled in demo"` hints. Off by default for self-hosters. |
| `PUBLIC_BASE_URL` | — | Optional public origin (e.g. `https://example.com`) used for `og:url`, `og:image`, and same-origin checks. **Behind an HTTPS proxy, set `PUBLIC_BASE_URL`, otherwise `og:url`/`og:image` use `http://`.** Ignores request headers when set. |
| `TRUST_PROXY` | `0` | Set to `1` only if you want `og:url` / `og:image` and the same-origin write check to accept `X-Forwarded-Host` and `X-Forwarded-Proto` from a trusted reverse proxy when `PUBLIC_BASE_URL` is unset. Off by default so forged forwarded headers are ignored. |
| `FRAME_ANCESTORS` | `'self'` | Optional space- or comma-separated `http://` / `https://` origins (hostname or IPv4 + optional `:port`; use a hostname rather than an IPv6 literal) allowed to embed OverMyHouse in an iframe (e.g. `http://homeassistant.local:8123` or `http://10.0.0.50:8123` for Home Assistant, MagicMirror, or smart TV dashboards). Defaults to `'self'` (blocks external iframes); ignored when `DEMO_MODE=1`. |
| `MCP_ENABLED` | `0` | Opt-in (`1`) to enable the built-in Streamable HTTP MCP server at `POST /mcp` (always off in `DEMO_MODE=1`). |
| `MCP_TOKEN` *(or `_FILE`)* | — | Optional Bearer token required on `POST /mcp` (`Authorization: Bearer <token>`). Always set when exposing `/mcp` behind a reverse proxy. Also accepts `MCP_TOKEN_FILE`. |
| `MCP_ALLOWED_HOSTS` | — | Optional comma-separated custom hostnames (e.g. `flights.example.com`) allowed in the `Host` header on `/mcp` in addition to `localhost`, loopback, RFC1918 LAN IPs, Tailscale CGNAT/MagicDNS, `*.local`, and `PUBLIC_BASE_URL`. |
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
| `H` | Collapse or expand **Controls** (or toggle the green telemetry HUD inside **Tail View**) |
| `O` | Toggle **Recently Overhead** pass log |
| `F` | Toggle **Full screen** (with Wake Lock) |
| `R` | Reset **3D Yard** camera / re-fit **Map** radius |
| `Esc` | Clear selected flight path or close modal / **Tail View** |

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
| `tail` | `?tail=0` / `?tail=1` | Hides Tail View for one page load (`0`), or enables it on a self-hosted instance where `TAIL_VIEW_ENABLED=0` (`1`; ignored in `DEMO_MODE=1`). |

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
- **TomTom** *(recommended)* — live traffic with & without tolls (free tier: 20,000 req/month; refreshes pause after 30 min idle; with multiple home airports, secondary hubs are fetched on demand only while an airborne watched flight targets them).
- **Home Assistant** — reads two existing sensor entity IDs (e.g. Waze Travel Time) for the primary home airport (secondary hubs show a note on pickup cards instead of borrowing the primary airport's drive time).
- **OSRM** — free keyless public routing estimate for all configured home airports (no live traffic).

</details>

---

## 🔒 Privacy, Security & Shared Responsibility

### What OverMyHouse takes care of
- **Zero-dependency hardened container:** Non-root `uid 1000`, `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, strict 100 MB memory budget, and verified Sigstore build provenance & SPDX SBOM attestations on every GHCR image (see [`SECURITY.md`](SECURITY.md)).
- **Privacy by default:** Your home coordinates stay on your server (except for map/radar tiles your browser loads and optional drive time). Zero telemetry, zero cookies, zero analytics; public ADS-B and weather lookups are rounded to ~10 km.
- **Browser & write safety:** Strict Content-Security-Policy (`default-src 'none'`), write-only `0600` credentials (never echoed back by any endpoint), `READ_ONLY=1` / `DEMO_MODE=1` write lockouts, and `TRUST_PROXY=0` strict default so forged forwarded headers are ignored.
- **MCP server defenses:** `Host` header allowlist (DNS rebinding protection), browser `Origin` same-origin validation, constant-time `MCP_TOKEN` Bearer auth (`hmac.compare_digest`), 16 KB body cap with clean `413` JSON, bounded per-IP rate limiting (`429` + `Retry-After`) with tighter caps on CPU/upstream-heavy tools, and a zero-network strict CSP on the inline MCP Apps radar iframe (`ui://overmyhouse/radar`).

### Shared responsibility (what self-hosters should do)
- **Keep it private:** OverMyHouse is designed for **localhost, private LAN, Tailscale/VPN, or behind an authenticated reverse proxy** (Authelia, Authentik, Cloudflare Access). All frontend URLs are relative so reverse-proxy sub-paths (e.g. `/flights/`) work out of the box (redirect bare `/flights` → `/flights/`).
- **Never expose unauthenticated `/mcp` to the public internet:** Unauthenticated `/mcp` is strictly for localhost, LAN, or Tailscale. Behind a reverse proxy, always set `MCP_TOKEN` (or `MCP_TOKEN_FILE`) and `MCP_ALLOWED_HOSTS` (or `PUBLIC_BASE_URL`), and enable `TRUST_PROXY=1` only when your proxy strips and overwrites forwarded headers.
- **Public demos:** Want to host a hardened, stateless public demo like [overmyhouse.jashsanghvi.com](https://overmyhouse.jashsanghvi.com)? Set `DEMO_MODE=1` and `READ_ONLY=1` (which automatically forces `/mcp` off, locks Tail View to 10s, and bounds airspace queries) — see **[Running a Public Demo (`docs/public-demo.md`)](docs/public-demo.md)**.
- **Release history & roadmap:** See [`CHANGELOG.md`](CHANGELOG.md) and [`ROADMAP.md`](ROADMAP.md).


## 🌍 Free Data Sources & Good-Citizen Etiquette

OverMyHouse runs entirely on **free, keyless** data and map sources. No paid API keys are required.

### Free sources, attribution & fair use

| Source | Used for | Attribution / license | Fair use |
| :--- | :--- | :--- | :--- |
| [adsb.lol](https://adsb.lol) | Live aircraft positions (primary community feed when `ADSB_LOL_API_KEY` is set; otherwise a fallback) | ODbL 1.0 | One shared server-side poll (default 10 s) for all open tabs; backs off on HTTP 429; pauses when idle. A free feeder/ad-hoc key can be set with `ADSB_LOL_API_KEY`. |
| [adsb.fi](https://adsb.fi) | Live aircraft positions (first feed when no `ADSB_LOL_API_KEY` is set; otherwise a fallback) | Per adsb.fi terms; personal / non-commercial use | Without an `adsb.lol` key, adsb.fi is tried first so fresh starts don't use up adsb.lol's free per-IP daily quota. A feed that answers HTTP 429 is skipped for 5 minutes while the others serve; the shared poll backs off only when no feed delivers data. |
| [adsbdb.com](https://www.adsbdb.com) | Routes and aircraft registry lookups | Free community API | Cached (routes 6 h, owners 30 days); 429 backs off 15 / 10 min. |
| [hexdb.io](https://hexdb.io) | Aircraft registry fallback lookups | Free community API | Cached (owners 30 days); 429 backs off 10 min. |
| [aviationweather.gov](https://aviationweather.gov) (NOAA/NWS) | Airport METARs, TAF forecasts & nearby pilot reports (PIREPs) | US Government public data | Cached ~10 min per station/region with stale fallback and backoff. |
| [Open-Meteo](https://open-meteo.com) | Hyperlocal weather, cloud layers, dew point & stargazing conditions | Free for non-commercial use (CC BY 4.0) | Cached 10 min per location with 60 min stale fallback. |
| [api.weather.gov](https://www.weather.gov/documentation/services-web-api) (NOAA/NWS) | Active US weather watches, warnings & advisories | US Government public data | Cached 3 min; automatically skipped outside US coverage. |
| [FAA NAS Status](https://nasstatus.faa.gov) | Live US airport Ground Stops, Ground Delays & closures | US Government public data | Cached 3 min; shared national XML snapshot. |
| Public US Airport TSA feeds | Live per-terminal security wait times (`DFW`, `JFK`, `LGA`, `EWR`, `DCA`, `DTW`, `PDX`, `SLC`) | Official public airport wait pages/feeds | Cached 3 min with 15 min stale fallback; other airports link to their official security page. |
| FAA ArcGIS services | Airspace Zones (Class B/C/D, special use, long-term national defense TFR areas) | US Government public data | Fetched server-side only, snapped to 1° tiles, each tile refreshed at most once per day; demo requests bounded to the demo area. |
| [OpenFreeMap](https://openfreemap.org) | Tail View vector map tiles | © OpenStreetMap contributors, OpenMapTiles | Loaded by the browser only while Tail View is open. |
| AWS Open Data [Terrain Tiles (Terrarium / Mapzen)](https://registry.opendata.aws/terrain-tiles/) | Tail View 3D terrain elevation | Per dataset attribution (Mapzen / sources listed by AWS) | Loaded by the browser only while Tail View is open. |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | Map tiles | © OpenStreetMap contributors, ODbL | Normal tile use with attribution shown on the map. |
| [RainViewer](https://www.rainviewer.com) | Global weather radar | Per RainViewer terms | Cached ~5 min; only when the radar layer is on. |
| Iowa Environmental Mesonet (IEM) NEXRAD | US weather radar | Free public data | Only when the radar layer is on, refreshed every 5 min. |
| [CelesTrak](https://celestrak.org) | Satellite orbital elements (ISS, Tiangong, Hubble) | Free, cite CelesTrak | Cached 12 h. |
| [OurAirports](https://ourairports.com) | World airport catalog (`world_airports.json`) | Public domain | Bundled; no live requests. |

### Good-citizen behavior

- **Idle pausing:** polling pauses when no browser is watching and when the tab is hidden, so an unattended display does not keep hitting community feeds.
- **Caching:** slow-changing data is cached from 12 h to 30 days (satellite elements 12 h, routes 6 h, airspace tiles 24 h, aircraft owners 30 days), and caches persist to disk across restarts.
- **429 backoff & MCP rate limiting:** HTTP 429 and feed errors slow the shared poll and pause route/owner lookups for 10–15 minutes instead of retrying in a loop, and per-IP rate limiting on `POST /mcp` (60/min general, 12/min heavy) prevents runaway AI agent loops from hammering upstream community feeds.
- **Demo lock:** in `DEMO_MODE=1`, Tail View is locked to a 10 s refresh, `/api/tail-lease` returns 403, and demo airspace requests are bounded to the demo area, so visitors cannot make the public demo poll faster.
- **Run your own receiver:** if you run OverMyHouse 24/7, point `LOCAL_ADSB_URL` at your own RTL-SDR receiver (readsb / tar1090 / ultrafeeder / piaware) and keep the default conservative poll interval rather than lowering it.

### Country & airspace coverage

| Region | Aircraft & weather | Airspace Zones |
| :--- | :--- | :--- |
| United States | ✅ Built in | ✅ Built in (FAA) |
| United Kingdom (NATS) | ✅ Built in | 🗓️ Planned via setup-only `COUNTRY_CODE` |
| Europe | ✅ Built in | 🗓️ Planned via setup-only `COUNTRY_CODE` |
| Canada | ✅ Built in | 🗓️ Planned via setup-only `COUNTRY_CODE` |
| Australia | ✅ Built in | 🗓️ Planned via setup-only `COUNTRY_CODE` |
| Worldwide | ✅ Built in | 🗓️ Planned: global OpenAIP data via setup-only `COUNTRY_CODE` |

Outside the US today, the Airspace panel shows a clear "No airspace data for this area (FAA data covers the US only)" message instead of an error.

---

## ⚠️ Disclaimer

- **Public demo:** [overmyhouse.jashsanghvi.com](https://overmyhouse.jashsanghvi.com) is a public demo of OverMyHouse, a self-hosted app that shows the planes above your home. It is fixed on New York (JFK) and read-only: settings, location, and anything you change are disabled or won't be saved.
- **Not for navigation or safety use:** Flight, weather, and radar data come from public community sources and can be delayed, incomplete, or wrong. **Do not use OverMyHouse for navigation, aviation, or safety-critical decisions.**
- **No affiliation:** OverMyHouse is an independent open-source hobby project and is **not affiliated with the FAA, any airline, or any airport**.
- **Privacy (demo & self-hosted):** The public demo does not use your location, sets no cookies, and has no analytics. Self-hosted instances keep your home coordinates on your own server — except for map and radar tiles your browser loads and the optional drive-time feature — with zero telemetry, querying public flight/weather feeds only around your general area (rounded to about 10 km).
- **Data source credits & licenses:**
  - Aircraft positions & routes: [adsb.lol](https://www.adsb.lol) ([ODbL 1.0](https://opendatacommons.org/licenses/odbl/)), [adsb.fi](https://adsb.fi) (ODbL), [airplanes.live](https://airplanes.live), [adsbdb.com](https://www.adsbdb.com), [hexdb.io](https://hexdb.io)
  - Weather, alerts & radar: [Open-Meteo](https://open-meteo.com), [api.weather.gov](https://www.weather.gov) & [aviationweather.gov](https://aviationweather.gov) (NOAA / NWS Public Domain), [FAA NAS Status](https://nasstatus.faa.gov), [RainViewer](https://www.rainviewer.com), [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu) (NWS NEXRAD)
  - Tail View 3D map & terrain: [MapLibre GL JS](https://maplibre.org) (BSD-3-Clause), [OpenFreeMap](https://openfreemap.org) / [OpenMapTiles](https://www.openmaptiles.org) (© OpenStreetMap contributors, ODbL), [AWS Open Data Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen / Tilezen)
  - Airspace zones: [FAA Aeronautical Information Services](https://www.faa.gov/air_traffic/flight_info/aeronav) ArcGIS services (US Government public data)
  - Airport & map data: [OurAirports](https://ourairports.com) (Public Domain), [OpenStreetMap](https://www.openstreetmap.org/copyright) (© contributors, ODbL), [CelesTrak](https://celestrak.org)

---

## 🧪 Running Tests Locally

```sh
for f in static/*.js; do node --check "$f"; done
for t in tests/*.test.js; do node "$t"; done
python3 tests/routes.test.py
python3 tests/server.test.py
python3 tests/airspace.test.py
python3 tests/weather_alerts.test.py
python3 tests/mcp.test.py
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

Released under the **MIT License** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE) for bundled library licenses (Leaflet, MapLibre GL JS, IBM Plex Mono, Big Shoulders Display) and live data attributions. Interested in contributing? See [`CONTRIBUTING.md`](CONTRIBUTING.md).
