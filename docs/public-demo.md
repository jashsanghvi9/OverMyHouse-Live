# Running a Public Demo

OverMyHouse is designed primarily for private self-hosting (LAN, VPN/Tailscale, or behind an authenticated reverse proxy). If you also want to host a **public, read-only demo instance** — like [https://overmyhouse.jashsanghvi.com](https://overmyhouse.jashsanghvi.com) — harden the container so visitors have zero write access, zero persistent state, and zero network path to any private service.

> **Personal installs vs. public demos:** For your own home instance, keep the default disk volume (`./data:/data` in [`docker-compose.yml`](../docker-compose.yml)) so your watched flights, room rotation, and caches persist across restarts. Use in-memory `tmpfs` for `/data` **only** on stateless public demos.

---

## Hardening Checklist

1. **Disable all writes (`READ_ONLY=1`) and enable the demo welcome screen (`DEMO_MODE=1`)** — blocks `POST`/`DELETE` endpoints (`/api/watch`, `/api/settings`, `/api/drive-config`), marks disabled controls clearly as `"Disabled in demo"`, shows the accessible one-click welcome `<dialog>` (stored only in browser `localStorage`, zero cookies), and displays the persistent `Demo · NYC · read-only` badge (auto-hides in Ceiling View).
2. **Read-only root filesystem (`read_only: true`)** — prevents any writes inside the container layer.
3. **Drop all Linux capabilities (`cap_drop: [ALL]`) & block privilege escalation (`no-new-privileges:true`)**.
4. **Run as non-root (`user: "1000:1000"`)** — matches the container's built-in unprivileged user.
5. **Resource limits (`mem_limit`, `cpus`, `pids_limit`)** — caps RAM, CPU, and process/thread count under traffic spikes.
6. **In-memory `tmpfs` for `/tmp` and `/data`** — `/data` starts empty and is wiped clean on every restart. OverMyHouse creates its route, owner, and satellite caches on first use and fails softly if a cache cannot be written.
7. **No published host ports (`ports:` omitted) & explicit `PUBLIC_BASE_URL`** — expose the container exclusively through your reverse proxy or Cloudflare Tunnel over a dedicated Docker network, and set `PUBLIC_BASE_URL` (e.g. `https://overmyhouse.example.com`) so `og:url` / `og:image` never trust spoofable forwarded headers (`TRUST_PROXY` stays `0`).
8. **Dedicated isolated Docker network** — do **not** attach the demo container to networks shared with Home Assistant, Authentik, databases, or private apps.
9. **Cap concurrent streams (`SSE_MAX_CLIENTS`)** — limits open `/api/events` connections per container (OverMyHouse already shares one background ADS-B poller across all viewers, so traffic spikes do not multiply upstream API calls).
10. **Tail View and Airspace Zones in the demo** — both are on by default in `DEMO_MODE=1`. Tail View is **locked to a 10 s refresh** (2s/4s disabled, "Demo locked to 10s" hint; stored choices are ignored) and `POST`/`DELETE /api/tail-lease` always return `403`, so visitors cannot speed up upstream ADS-B polling. Airspace Zones uses server-cached FAA data, and `/api/airspace` only serves a fixed window of about ±3° around `HOME_LAT`/`HOME_LON` in demo mode. Set `TAIL_VIEW_ENABLED=0` or `AIRSPACE_ENABLED=0` to hide either feature. `DEMO_MODE=1` blocks every write endpoint even if `READ_ONLY` is left unset.
11. **Neutral fixed coordinates** — always use a public landmark/city (e.g., NYC / JFK), **never** your home address. Never mount API keys, drive-time configs, or visitor geolocation.

---

## Example Public Demo Compose File

Save as `docker-compose.demo.yml` (contains no secrets — attach only your reverse proxy or tunnel ingress to `overmyhouse_demo_net`):

```yaml
services:
  overmyhouse-demo:
    image: ghcr.io/jashsanghvi9/overmyhouse-live:3.1.2
    container_name: overmyhouse-demo
    restart: unless-stopped
    user: "1000:1000"
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    mem_limit: 100m
    cpus: 0.5
    pids_limit: 64
    tmpfs:
      - /tmp:size=8m,mode=1777,noexec,nosuid,nodev
      - /data:size=32m,uid=1000,gid=1000,mode=0700,noexec,nosuid,nodev
    environment:
      # Neutral public demo location (NYC / JFK) — never use your home coordinates
      HOME_LAT: "40.7128"
      HOME_LON: "-74.0060"
      HOME_ELEV_M: "10"
      HOME_AIRPORT_CODE: "JFK"
      HOME_TZ: "America/New_York"
      READ_ONLY: "1"
      DEMO_MODE: "1"
      PUBLIC_BASE_URL: "https://overmyhouse.example.com"
      SSE_MAX_CLIENTS: "32"
      POLL_SEC: "10"
      POLL_MAX_SEC: "30"
      UNITS: "imperial"
      RADAR_PROVIDER: "auto"
      DATA_DIR: "/data"
    # No published ports — route traffic in through your reverse proxy or Cloudflare Tunnel
    networks:
      - overmyhouse_demo_net
    healthcheck:
      test: ["CMD", "python3", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health', timeout=3)"]
      interval: 30s
      timeout: 5s
      retries: 3

networks:
  overmyhouse_demo_net:
    driver: bridge
```

> **Tip:** Put basic per-IP rate limiting in front of `/api/events` and `/api/state` at your reverse proxy or Cloudflare WAF, and always pin `image:` to a specific release version (or `@sha256:` digest) rather than `:latest`.
