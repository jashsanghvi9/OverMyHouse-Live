# 🗺️ OverMyHouse (`OverMyHouse-Live`) Roadmap

This roadmap tracks upcoming security, usability, and observatory features for OverMyHouse. Ideas and contributions are welcome via [GitHub Issues](https://github.com/jashsanghvi9/OverMyHouse-Live/issues).

---

## ✅ Shipped (`v1.0.x`)
- **Three live perspectives:** Dark radar Map, Ceiling View (WGS84 zenith projection), and 3D Backyard perspective view with mobile Compass / AR mode.
- **Live weather & filters:** Toggleable NWS NEXRAD storm radar (`W`), automatic nearby METAR weather, wind-based runway flow, and synced traffic filter chips (`All`, `<HUB>`, `Heavy`, `Private`, `GA & Heli`, `Military`).
- **Sky Observatory:** Real-time Sun, Moon (+ phase), 5 naked-eye planets, 10 constellations, bright stars, 10 annual meteor shower radiants, dynamic twilight tinting, and clickable **Sky Tonight** briefing (`S`).
- **Owner & pickup intelligence:** Keyless registered-owner lookup (30-day cache + trustee detection), watched flight boarding-pass cards with live **"Leave by"** countdowns (TomTom, Home Assistant, OSRM), and rolling 30-min **Recently Overhead** pass log.
- **Zero-dependency hardened container:** Stdlib Python + zero-build frontend, non-root `uid 1000`, `read_only: true`, `cap_drop: [ALL]`, strict CSP, `READ_ONLY=1` mode, multi-arch GHCR images (`amd64` + `arm64`), and Unraid template.

---

## ✅ Phase 1 — Supply-Chain & Repo Hardening *(Shipped)*
- [x] `SECURITY.md` responsible disclosure & container threat model
- [x] Dependabot weekly updates (`Dockerfile` base image & GitHub Actions)
- [x] GitHub Issue Templates (Bug Report & Feature Request)
- [x] SHA-pinned GitHub Actions with **SPDX SBOM** (`actions/attest-sbom`) & **SLSA build provenance** (`actions/attest-build-provenance`) Sigstore attestations
- [x] Automated GitHub Releases on `v*` tags

---

## 🌍 Phase 2 — Global Usability & Ceiling Projector Polish *(Next)*
- [x] **One-var world airport setup:** Bundled 1,150+ global airports from OurAirports (`world_airports.json`) so users only set `HOME_AIRPORT_CODE=JFK` / `LHR` / `ORD` / `HND` / `BOM` / `SYD` (auto-filling lat/lon, friendly name, and primary runway heading while keeping `HOME_LAT`/`HOME_LON` as home center).
- [x] **Global rain radar (RainViewer):** Worldwide live precipitation overlay outside US NEXRAD coverage (`RADAR_PROVIDER=auto|rainviewer|nexrad` + live switcher in Controls).
- [x] **Severe weather & FAA alerts:** Active NOAA/NWS weather watch/warning/advisory badges and FAA NAS airport Ground Stop / Ground Delay alerts in the HUD (plus hyperlocal Open-Meteo weather & stargazing gear tips).
- [x] **Metric / Imperial units toggle (`UNITS=imperial|metric`):** `km`, `m`, `km/h`, and `°C` alongside `mi`, `ft`, `kt`, and `°F` (configurable via env, URL `?units=`, or live toggle in Controls).
- [ ] **Interactive Ceiling Projector Alignment Mode:** Guided room-calibration overlay on Ceiling View — drag-to-rotate room compass, flip X/Y toggles, wall-edge alignment guides, and one-click **"Copy Projector Kiosk URL"**.

---

## 📣 Phase 3 — Community & Distribution
- [x] Submit `templates/overmyhouse-live.xml` + `ca_profile.xml` to **Unraid Community Applications (CA)** via `ca.unraid.net`.
- [ ] Short animated demo GIF + launch showcase for `r/selfhosted`, `r/homelab`, and `r/unRAID`.

---

## 🚀 Phase 4 — Next Flagship Features *(Backlog)*
- [x] **🛰️ Live ISS & Bright Satellite Passes:** Fetch CelesTrak GP orbital elements twice daily (12 h disk cache), propagate ISS, Tiangong, and Hubble live across Ceiling View, 3D Yard & Map with orbital arcs, and announce sunlit visible flyovers in **Sky Tonight**.
- [ ] **🔔 Smart Notifications (ntfy / Discord / Webhook):** Optional alerts for pickup "Leave now" triggers, `7700` emergency squawks, or rare military/private jets passing directly overhead.
- [x] **📡 Local RTL-SDR Guide & Home-Receiver Mode:** `LOCAL_ADSB_URL`, `LOCAL_ADSB_ONLY=1`, automatic 2s local polling, and `ultrafeeder`/`readsb`/`tar1090`/`piaware` setup guide in `README.md`.
- [x] **🛩️ Tail View (3D Chase Camera):** Follow any selected aircraft behind the tail over live 3D OpenFreeMap buildings & AWS Terrarium terrain with original procedural fixed-wing and animated-rotor helicopter models, green telemetry HUD, destination pointer & minimap, and 2s/4s/10s refresh picker, 10s by default (locked to 10s in `DEMO_MODE`).
- [x] **🗺️ US Airspace Zones Overlay:** Optional FAA Class B/C/D, special-use airspace, and long-term national defense TFR map layer fetched and cached server-side (`/api/airspace`) with plain-English zone popups. *(Global airspace via OpenAIP / `COUNTRY_CODE` planned next.)*
- [x] **🤖 Built-in AI / MCP Server (`v3.0.0`):** Opt-in (`MCP_ENABLED=1`) stdlib-only Streamable HTTP MCP server at `POST /mcp` with 16 tools (flights, 24h sky stats, TAF/PIREPs, TSA wait times, weather & stargazing gear, Sky Tonight, radar PNG snapshots, gated watch/unwatch), 8 resources including an interactive **MCP Apps** inline radar widget (`ui://overmyhouse/radar`), 6 prompts, live autocomplete, and an in-app **Connect AI (MCP)** setup modal.
