# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :---: |
| `1.x` (latest release) | ✅ |
| `< 1.0` | ❌ |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Report suspected vulnerabilities privately using [GitHub Security Advisories](https://github.com/jashsanghvi9/OverMyHouse-Live/security/advisories/new). Include:

- A description of the vulnerability and its potential impact.
- Steps to reproduce or a minimal proof of concept.
- The OverMyHouse version or image digest affected.

You can expect an initial acknowledgement within **72 hours** and a coordinated fix/disclosure plan once confirmed.

---

## Verifying Container Images (Provenance & SBOM)

Every published multi-arch container image (`ghcr.io/jashsanghvi9/overmyhouse-live`) is built in GitHub Actions and attested with Sigstore via GitHub Artifact Attestations (both SLSA build provenance and an SPDX SBOM).

Verify both attestations with the [GitHub CLI (`gh`)](https://cli.github.com/):

```sh
# 1. Verify SLSA build provenance (confirms the image was built from this repository)
gh attestation verify oci://ghcr.io/jashsanghvi9/overmyhouse-live:latest \
  --owner jashsanghvi9

# 2. Verify the attached SPDX SBOM attestation
gh attestation verify oci://ghcr.io/jashsanghvi9/overmyhouse-live:latest \
  --owner jashsanghvi9 \
  --predicate-type https://spdx.dev/Document
```

You can also inspect a specific release tag (for example `:1.0.0`) or digest (`@sha256:...`) in place of `:latest`.

---

## Security Architecture & Deployment Guidance

- **Minimal runtime footprint:** Backend uses Python's standard library only (zero third-party `pip` dependencies); frontend is static HTML/CSS/JS with self-hosted fonts and vendored Leaflet & MapLibre GL JS (zero Node/npm build pipeline).
- **Hardened container defaults:** Non-root user (`uid 1000`), read-only root filesystem (`read_only: true`), all Linux capabilities dropped (`cap_drop: [ALL]`), `no-new-privileges:true`, and a `100m` memory limit.
- **Browser & API hardening:** Strict `Content-Security-Policy` (`default-src 'none'` with explicit allowlists), same-origin CSRF checks on `POST`/`DELETE` routes, and write-only credential storage (`data/drive_config.json`, mode `0600`) that never echoes stored API keys or tokens back to clients or logs.
- **Deployment boundary:** OverMyHouse is designed for private self-hosting (LAN, Tailscale/VPN, or behind an authenticating reverse proxy such as Authelia, Authentik, or Cloudflare Access). For shared or unauthenticated wall/kiosk displays, set `READ_ONLY=1` to disable all mutating endpoints.
