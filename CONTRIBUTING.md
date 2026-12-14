# Contributing to OverMyHouse

Thanks for your interest in contributing to **OverMyHouse (`OverMyHouse-Live`)**!

## License

OverMyHouse is released under the [MIT License](LICENSE). By submitting a pull request or patch, you agree that your contributions will be licensed under the same MIT License.

## Reporting Bugs & Requesting Features

- **Bugs:** Open a [Bug Report](https://github.com/jashsanghvi9/OverMyHouse-Live/issues/new?template=bug_report.yml) with your deployment method (Docker, Unraid, or local Python), image version, and reproduction steps.
- **Feature ideas:** Open a [Feature Request](https://github.com/jashsanghvi9/OverMyHouse-Live/issues/new?template=feature_request.yml) or check [`ROADMAP.md`](ROADMAP.md) to see what is already planned.
- **Security vulnerabilities:** Please do **not** open a public issue — follow [`SECURITY.md`](SECURITY.md) for private disclosure.

## Development Principles

Please keep these core design goals in mind when submitting changes:

- **Zero runtime dependencies:** The backend uses Python 3.10+ stdlib only (`server.py` and root modules) and the frontend is zero-build vanilla HTML/CSS/JS under `static/`.
- **Hardened & privacy-first:** Keep the container compatible with `read_only: true`, non-root `uid 1000`, `cap_drop: [ALL]`, strict CSP, zero telemetry, zero cookies, and ~10 km rounded coordinates for external ADS-B / METAR queries.
- **Global portability:** Never hardcode personal coordinates, private hostnames, or a single timezone.

## Running Tests Locally

Before opening a pull request, run the full syntax and unit test suite:

```sh
for f in static/*.js; do node --check "$f"; done
for t in tests/*.test.js; do node "$t"; done
python3 -m py_compile server.py routes.py http_pool.py dfw_flow.py owners.py satellites.py
python3 tests/routes.test.py
python3 tests/server.test.py
```
