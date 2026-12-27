# Changelog

All notable user-facing changes to **OverMyHouse (`OverMyHouse-Live`)** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.1.2] - 2026-12-27

### Added
- **Home timezone support (`HOME_TZ` / `TZ`):** Exposes the configured home IANA timezone (`home_tz` and `home.tz`) in `/api/state` and `/api/meta` (reading `HOME_TZ`, then non-UTC `TZ`, falling back cleanly to browser local time when unset) and renders the HUD clock (with a short zone suffix such as `EST` when it differs from the viewer's browser timezone) and pickup/drive timestamps in that timezone.

### Fixed
- **Unraid Community Apps permissions:** Runs the Unraid Community Apps template as `nobody:users` (`--user 99:100` in `<ExtraParams>`) so fresh Unraid appdata folders are immediately writable without manual `chown`, while keeping `uid 1000` in `Dockerfile` for standard Docker/Compose installs.
- **Pinned-tag publish safety:** Removed the `:latest` fallback when publishing without `--tag` and added a full-export fail-closed guard against `:latest` / `:X.Y.Z` image references.

## [3.1.1] - 2026-12-25

### Added
- **Configurable iframe embedding (`FRAME_ANCESTORS`):** Optional space- or comma-separated list of `http://` / `https://` origins (hostname or IPv4 + optional `:port`) allowed to embed OverMyHouse in an iframe (Home Assistant, MagicMirror, Unraid, or smart TV dashboards). Defaults to `'self'` (blocks external iframes), strictly validates every origin token to prevent CSP/header injection (dropping malformed tokens with a startup warning instead of crashing), supports `'none'` when set alone, and is always locked to `'self'` when `DEMO_MODE=1`. Added as an optional advanced setting in the Unraid Community Apps template.

### Changed
- **Pinned release image tags:** Documented in `README.md` that pre-built GHCR images are published as pinned version tags (e.g. `:3.1.1`) rather than `:latest` so self-hosted upgrades stay intentional, and updated the Unraid template and Docker one-liner to use pinned version tags.

## [3.1.0] - 2026-12-22

### Added
- **Multiple Home Airports (`HOME_AIRPORT_CODE=JFK,LGA,EWR` — GitHub Issue #11):**
  - Accepts up to **5** comma-separated IATA/ICAO airport codes within a **60-mile local-metro radius** of `HOME_LAT`/`HOME_LON` (skipping distant airports with a clear startup log warning).
  - **Per-airport runway flows & approach tagging:** Infers runway flow per hub (`hub_flows`, preferring each hub's own METAR station wind), renders amber airport markers & flow labels across Map, Ceiling View, and 3D Yard, tags approaching aircraft with `app_hub`, and adapts HUD filter chips (`2–3` hubs show individual clickable chips; `4–5` hubs collapse cleanly into `Hubs`).
  - **Multi-hub FAA NAS alerts & tabbed TSA security wait times:** Aggregates FAA Ground Stops/Delays across all configured hubs from one cached XML snapshot, shows per-airport HUD TSA chips, and adds a tabbed Security & Status modal with `⚠` alert badges.
  - **Destination-aware pickup countdowns & drive times:** Tracks per-hub drive times (`by_hub`) for OSRM and quota-gated TomTom (secondary hubs fetched only when an airborne watched flight targets them), uses each watched flight's destination hub in `leave_hint`, and shows a clear note on `home_assistant` / legacy-file providers rather than borrowing primary drive time.
  - **Multi-hub MCP server support:** `get_airport_status`, `get_airport_wait_times`, `get_weather_and_alerts`, `get_drive_time`, `overmyhouse://status/summary`, and `dropoff_check` autocomplete all cover every configured home airport.

### Fixed
- **Ground & high-altitude cruise false approach tagging:** Parked aircraft on the ground (`ground=True`, heading `0°`) and overflying FL180+ cruise jets are no longer falsely tagged as approaching a local hub.

## [3.0.0] - 2026-12-20

### Added
- **Built-in AI / MCP Server (`MCP_ENABLED=1`, `POST /mcp`):** Pure-stdlib Streamable HTTP JSON-RPC 2.0 MCP server (zero third-party deps; always off in `DEMO_MODE=1`) for Claude Desktop, Cursor, Claude Code, Hermes, and any MCP client:
  - **16 Tools (with `outputSchema`):** `get_overhead_flights`, `search_aircraft` (plain-English airline & model search), `get_flight_details` (on-demand route & owner hydration + runway touchdown ETA), `get_watched_flights`, `get_airport_status`, `get_airspace_at_point`, `get_sky_tonight`, `get_radar_snapshot` (pure-stdlib Nocturne ATC 640×640 PNG + `ui_url`), `get_weather_and_alerts`, `get_airport_wait_times`, `get_drive_time`, `get_recent_overhead`, `get_daily_stats`, `get_aviation_weather`, and gated `watch_flight` / `unwatch_flight` (disabled in `READ_ONLY=1`).
  - **8 Resources + 1 Template:** `overmyhouse://status/summary`, `flights/recent-overhead`, `flights/watched`, `sky/tonight`, `alerts/active`, `radar/latest.png`, `stats/daily`, `overmyhouse://flight/{identifier}`, and **`ui://overmyhouse/radar`** — an interactive **MCP Apps** HTML5 Canvas radar widget rendered inline in compatible chat clients.
  - **6 Prompts & Live Autocomplete (`completion/complete`):** `pickup_check`, `dropoff_check`, `loud_plane_check`, `sky_briefing`, `rare_traffic_scan`, and `hub_traffic_report`.
- **In-App "Connect AI (MCP)" Setup Modal:** Shown in **Controls** when `MCP_ENABLED=1`, with live status badges, copyable endpoint URL, one-click client config snippets (Cursor/Claude Desktop, Claude Code, Hermes), and copyable "Try asking" prompts.
- **24-Hour Overhead Sky Stats (`GET /api/daily-stats` & `get_daily_stats`):** Rolling 24-hour overhead pass records (lowest, fastest, closest, top airlines/models, rare military/heli/private highlights) persisted atomically to `DATA_DIR/daily_stats.json`.
- **Aviation Forecast & Turbulence Intel (`GET /api/aviation-wx` & `get_aviation_weather`):** Free, keyless `aviationweather.gov` TAF forecasts and nearby Pilot Reports (PIREPs for turbulence, icing, and urgent reports) centered on any world airport.

### Changed
- **Tail View refresh defaults to `10s` (Gentle)**: the refresh picker still offers `2s` (Fast), `4s` (Balanced) and `10s` (Gentle). Browsers without a saved choice start at `10s`; a saved `2s`/`4s` choice is kept. `DEMO_MODE=1` stays locked to `10s`.

### Fixed
- **False "Rate-limited · backing off" pill when a fallback ADS-B feed succeeded**: an HTTP 429 from one feed (for example `adsb.lol` reaching its free daily quota) no longer slows the shared poll or shows the rate-limit pill when another feed delivers fresh data on the same poll. The 429'd feed is skipped for 5 minutes and retried afterwards. The pill and backoff now appear only when no feed delivers data because of HTTP 429.
- **Feed order without an `adsb.lol` key**: when `ADSB_LOL_API_KEY` is not set, `adsb.fi` is tried first and `adsb.lol` stays available as a fallback. With a key, `adsb.lol` stays first.

### Security
- **MCP Streamable HTTP hardening:** `Host` header allowlist (`localhost`, loopback, RFC1918/private/link-local, Tailscale CGNAT/MagicDNS, `*.local`, `PUBLIC_BASE_URL`, and optional `MCP_ALLOWED_HOSTS`) blocking DNS rebinding (`403`), browser `Origin` same-origin enforcement, constant-time `MCP_TOKEN` / `MCP_TOKEN_FILE` Bearer auth (`hmac.compare_digest`), 16 KB body limit with clean `413` JSON, bounded per-IP rate limiting (`429` + `Retry-After`) with tighter caps on heavy tools, and a strict zero-network CSP on the `ui://overmyhouse/radar` widget iframe.

## [2.1.0] - 2026-12-20

### Added
- **Hyperlocal weather & stargazing advisor** (`GET /api/weather`, powered by free keyless Open-Meteo): clickable HUD weather pill, 0–100 stargazing viewing rating, clearest upcoming window, practical gear tips (dew shield, tripod stability, layered clothing), 6-hour mini-forecast, and a live weather card at the top of **Sky Tonight**.
- **Active NOAA/NWS & FAA NAS alerts strip** (`GET /api/weather`): appears cleanly in the HUD only when an active weather warning/watch/advisory or FAA Ground Stop / Ground Delay / closure is in effect (auto-skipped outside US coverage; zero clutter on calm days).
- **Airport TSA security wait times** (`GET /api/airport-wait`): live per-terminal General & PreCheck checkpoint wait times for `DFW`, `JFK`, `LGA`, `EWR`, `DCA`, `DTW`, `PDX`, and `SLC`, with graceful fallback links to official security pages for all other airports.

### Changed
- Updated `README.md`, refreshed public NYC/JFK screenshots, and updated the Unraid Community Apps template for `v2.1.0`.

## [2.0.1] - 2026-12-19

### Fixed
- **More realistic runway touchdown ETA physics**: accounts for remaining downwind, base, and final approach path distance and final-approach deceleration so landing countdowns no longer under-estimate aircraft flying downwind/base legs.

## [2.0.0] - 2026-12-19

### Added
- **Tail View — 3D Chase Camera**: follow any selected aircraft from behind with procedural 3D fixed-wing and animated-rotor helicopter models, a green telemetry HUD, destination pointer & minimap, day/twilight/night sky, free **OpenFreeMap** 3D buildings & **AWS Terrarium** terrain, and a `2s` / `4s` / `10s` refresh picker (on by default; opt out with `TAIL_VIEW_ENABLED=0` or `?tail=0`).
- **US FAA Airspace Zones overlay**: toggleable Map layer showing Class B/C/D airspace, special-use airspace (Restricted, Prohibited, Warning, Alert, MOA), and long-term national defense TFRs, fetched and cached server-side from keyless FAA ArcGIS services (on by default; opt out with `AIRSPACE_ENABLED=0` or `?airspace=0`).
- **Mobile layout polish** for phones and tablets across Map and Tail View.

### Fixed
- **Multi-leg & round-trip routes** (e.g. `DFW → BMI → DFW`) now display and plot the active leg the aircraft is currently flying.

### Security
- **Public demo hardening (`DEMO_MODE=1`)**: Tail View refresh locked to `10s`, `/api/tail-lease` returns `403`, and demo `/api/airspace` requests are bounded to the demo region.

## [1.5.0] - 2026-12-15

### Added
- **Local RTL-SDR receiver UI telemetry**: live `LOCAL SDR` HUD badge (`msg/s`, live & session-peak max reception range, avg RSSI) plus a color-coded 5-bar RSSI signal meter and decoded message count in Flight Details.
- **`docker-compose.sdr.yml`**: one-command Docker stack pairing `ultrafeeder` + OverMyHouse, plus `LOCAL_ADSB_ONLY=1` for 100% offline local ADS-B reception.
- **Docker secrets (`*_FILE`) support** for `ADSB_LOL_API_KEY_FILE`, `HA_TOKEN_FILE`, `DRIVE_TOMTOM_KEY_FILE`, and `DRIVE_HA_TOKEN_FILE`.

## [1.4.2] - 2026-12-14

### Fixed
- Hardened `PUBLIC_BASE_URL` and `TRUST_PROXY` origin handling for Open Graph link previews (`og:url`, `og:image`) and same-origin write checks.

## [1.4.0] - 2026-12-14

### Added
- **Public Demo Mode (`DEMO_MODE=1`)**: accessible welcome dialog, persistent corner badge, and disabled-in-demo control hints for stateless public demos.
- **Open Graph preview metadata & social preview image** (`og-preview.png`) and MIT attribution guidelines (`v1.4.1`).

## [1.3.0] - 2026-12-13

### Added
- **Live ISS, Tiangong & Hubble satellite pass tracker**: pure-JS Kepler + J2 propagator with CelesTrak GP caching (12 h), sky arcs, ground tracks, Earth-shadow visibility, and 24-hour pass predictions in **Sky Tonight**.
- **Global weather radar (`RainViewer`)** with automatic US NWS NEXRAD / Global RainViewer selection and live switcher in Controls.
- **1,150+ world airport catalog** (`HOME_AIRPORT_CODE`) and live **Imperial / Metric** unit toggle.

## [1.2.0] - 2026-12-12

### Added
- **Sky Observatory & Sky Tonight briefing**: real-time Sun, Moon + phase, 5 bright planets, 10 constellations, bright stars, and 10 annual meteor showers across Ceiling View and 3D Yard.
- **Registered aircraft owner lookup** (`adsbdb.com` + `hexdb.io` fallback, 30-day cache, trustee detection) and private jet (`PVT`) / military (`MIL`) badges.

## [1.1.0] - 2026-12-11

### Added
- **3D Backyard View** with aviation HUD heading tape, elevation arcs, click-to-aim, and mobile Compass / AR mode.
- **Recently Overhead (`O`)** rolling 30-minute pass log, traffic filter chips, and altitude-colored flight trails (`v1.1.1`).

## [1.0.2] - 2026-12-10

### Added
- Initial public MIT release of **OverMyHouse (`OverMyHouse-Live`)**: Nocturne ATC flight radar map, Ceiling View projector mode, NWS NEXRAD weather radar, watched-flight airport pickup countdowns, Unraid Community Apps template, and hardened multi-arch (`amd64` + `arm64`) GHCR container with Sigstore provenance & SPDX SBOM attestations.

[3.1.2]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v3.1.2
[3.1.1]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v3.1.1
[3.1.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v3.1.0
[3.0.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v3.0.0
[2.1.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v2.1.0
[2.0.1]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v2.0.1
[2.0.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v2.0.0
[1.5.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v1.5.0
[1.4.2]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v1.4.2
[1.4.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v1.4.0
[1.3.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v1.3.0
[1.2.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v1.2.0
[1.1.0]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v1.1.0
[1.0.2]: https://github.com/jashsanghvi9/OverMyHouse-Live/releases/tag/v1.0.2
