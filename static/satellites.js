// Pure-JS LEO satellite propagator (Kepler + secular J2) & visible pass predictor.
// Zero dependencies; works in both browser (window.SkySats) and Node (module.exports).
(function (root) {
  'use strict';

  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;
  const TWO_PI = 2 * Math.PI;
  const MU = 398600.4418;          // Earth GM (km^3 / s^2)
  const RE = 6378.137;             // WGS84 equatorial radius (km)
  const F = 1 / 298.257223563;     // WGS84 flattening
  const E2 = F * (2 - F);          // WGS84 first eccentricity squared
  const J2 = 1.08262668e-3;        // Earth oblateness J2
  const SHADOW_RE = 6371.0;        // Effective cylindrical shadow radius (km)

  const mod360 = (a) => ((a % 360) + 360) % 360;
  const mod2Pi = (a) => ((a % TWO_PI) + TWO_PI) % TWO_PI;

  function julianDate(ms) {
    return ms / 86400000 + 2440587.5;
  }

  function gmstRad(jd) {
    const t = (jd - 2451545.0) / 36525.0;
    const deg = 280.46061837
      + 360.98564736629 * (jd - 2451545.0)
      + 0.000387933 * t * t
      - (t * t * t) / 38710000.0;
    return mod360(deg) * D2R;
  }

  /** Sun ECI unit vector (equatorial J2000/of-date, sufficient for Earth shadow & twilight). */
  function sunUnitECI(jd) {
    const d = jd - 2451545.0;
    const L = mod360(280.460 + 0.9856474 * d) * D2R;
    const g = mod360(357.528 + 0.9856003 * d) * D2R;
    const lam = L + (1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * D2R;
    const eps = (23.439 - 0.0000004 * d) * D2R;
    const sinL = Math.sin(lam);
    return [Math.cos(lam), Math.cos(eps) * sinL, Math.sin(eps) * sinL];
  }

  function observerECEF(latDeg, lonDeg, elevM) {
    const phi = latDeg * D2R;
    const lam = lonDeg * D2R;
    const sPhi = Math.sin(phi), cPhi = Math.cos(phi);
    const sLam = Math.sin(lam), cLam = Math.cos(lam);
    const N = RE / Math.sqrt(1 - E2 * sPhi * sPhi);
    const h = (elevM || 0) / 1000;
    return {
      x: (N + h) * cPhi * cLam,
      y: (N + h) * cPhi * sLam,
      z: (N * (1 - E2) + h) * sPhi,
      sPhi, cPhi, sLam, cLam,
    };
  }

  function sunElevation(jd, obs) {
    const s = sunUnitECI(jd);
    const th = gmstRad(jd);
    const cT = Math.cos(th), sT = Math.sin(th);
    // Rotate Sun ECI unit vector into ECEF
    const sx = cT * s[0] + sT * s[1];
    const sy = -sT * s[0] + cT * s[1];
    const sz = s[2];
    const up = obs.cPhi * obs.cLam * sx + obs.cPhi * obs.sLam * sy + obs.sPhi * sz;
    return Math.asin(Math.max(-1, Math.min(1, up))) * R2D;
  }

  function prepareSat(sat) {
    if (sat._prep) return sat._prep;
    const epochMs = Date.parse(sat.epoch);
    const n0 = (Number(sat.mean_motion) * TWO_PI) / 86400.0; // rad/s
    const nDot = (Number(sat.mean_motion_dot || 0) * TWO_PI) / (86400.0 * 86400.0); // rad/s^2
    const e = Number(sat.eccentricity) || 0;
    const inc = Number(sat.inclination) * D2R;
    const raan0 = Number(sat.ra_of_asc_node) * D2R;
    const argp0 = Number(sat.arg_of_pericenter) * D2R;
    const ma0 = Number(sat.mean_anomaly) * D2R;
    const a = Math.cbrt(MU / (n0 * n0));
    const p = a * (1 - e * e);
    const cosI = Math.cos(inc), sinI = Math.sin(inc);
    const factor = 1.5 * J2 * n0 * Math.pow(RE / p, 2);
    const raanDot = -factor * cosI;
    const argpDot = 0.5 * factor * (5 * cosI * cosI - 1);
    const maDot = n0 + 0.5 * factor * Math.sqrt(Math.max(0, 1 - e * e)) * (3 * cosI * cosI - 1);
    const prep = { epochMs, n0, nDot, e, inc, cosI, sinI, raan0, argp0, ma0, a, raanDot, argpDot, maDot };
    sat._prep = prep;
    return prep;
  }

  function ecefToGeodetic(x, y, z) {
    const lon = Math.atan2(y, x) * R2D;
    const rho = Math.hypot(x, y);
    let phi = Math.atan2(z, rho * (1 - E2));
    for (let k = 0; k < 4; k++) {
      const s = Math.sin(phi);
      const N = RE / Math.sqrt(1 - E2 * s * s);
      phi = Math.atan2(z + E2 * N * s, rho);
    }
    const s = Math.sin(phi), c = Math.cos(phi);
    const N = RE / Math.sqrt(1 - E2 * s * s);
    const altKm = Math.abs(c) > 1e-6 ? (rho / c - N) : (Math.abs(z) / Math.abs(s) - N * (1 - E2));
    return { lat: phi * R2D, lon, altKm };
  }

  /** Propagate satellite at timestamp (ms) relative to observer ECEF. */
  function propagateAt(sat, ms, obs) {
    const pr = prepareSat(sat);
    if (!Number.isFinite(pr.epochMs) || !Number.isFinite(pr.a)) return null;
    const dt = (ms - pr.epochMs) / 1000.0;
    const M = mod2Pi(pr.ma0 + pr.maDot * dt + 0.5 * pr.nDot * dt * dt);
    // Newton-Raphson Kepler equation E - e*sin(E) = M
    let E = M + pr.e * Math.sin(M);
    for (let k = 0; k < 5; k++) {
      const dE = (E - pr.e * Math.sin(E) - M) / (1 - pr.e * Math.cos(E));
      E -= dE;
      if (Math.abs(dE) < 1e-11) break;
    }
    const sinE = Math.sin(E), cosE = Math.cos(E);
    const sq = Math.sqrt(Math.max(0, 1 - pr.e * pr.e));
    const r = pr.a * (1 - pr.e * cosE);
    const xo = pr.a * (cosE - pr.e);
    const yo = pr.a * sq * sinE;

    const raan = pr.raan0 + pr.raanDot * dt;
    const argp = pr.argp0 + pr.argpDot * dt;
    const cO = Math.cos(raan), sO = Math.sin(raan);
    const cW = Math.cos(argp), sW = Math.sin(argp);

    const px = cO * cW - sO * sW * pr.cosI;
    const py = sO * cW + cO * sW * pr.cosI;
    const pz = sW * pr.sinI;
    const qx = -cO * sW - sO * cW * pr.cosI;
    const qy = -sO * sW + cO * cW * pr.cosI;
    const qz = cW * pr.sinI;

    const xEci = px * xo + qx * yo;
    const yEci = py * xo + qy * yo;
    const zEci = pz * xo + qz * yo;

    const jd = julianDate(ms);
    const th = gmstRad(jd);
    const cT = Math.cos(th), sT = Math.sin(th);
    const xEcef = cT * xEci + sT * yEci;
    const yEcef = -sT * xEci + cT * yEci;
    const zEcef = zEci;

    const dx = xEcef - obs.x, dy = yEcef - obs.y, dz = zEcef - obs.z;
    const east = -obs.sLam * dx + obs.cLam * dy;
    const north = -obs.sPhi * obs.cLam * dx - obs.sPhi * obs.sLam * dy + obs.cPhi * dz;
    const up = obs.cPhi * obs.cLam * dx + obs.cPhi * obs.sLam * dy + obs.sPhi * dz;
    const rangeKm = Math.hypot(east, north, up);
    const el = Math.asin(Math.max(-1, Math.min(1, up / rangeKm))) * R2D;
    const az = mod360(Math.atan2(east, north) * R2D);

    // Cylindrical Earth-shadow check
    const sun = sunUnitECI(jd);
    const dot = xEci * sun[0] + yEci * sun[1] + zEci * sun[2];
    let sunlit = true;
    if (dot < 0) {
      const perpSq = Math.max(0, (xEci * xEci + yEci * yEci + zEci * zEci) - dot * dot);
      sunlit = perpSq > SHADOW_RE * SHADOW_RE;
    }
    const sunEl = sunElevation(jd, obs);
    const darkSky = sunEl < -4.0;
    const geo = ecefToGeodetic(xEcef, yEcef, zEcef);
    const speedKms = Math.sqrt(Math.max(0, MU * (2 / r - 1 / pr.a)));

    return {
      id: sat.id,
      name: sat.name,
      full_name: sat.full_name || sat.name,
      kind: sat.kind || 'station',
      color: sat.color || '#5ef2d6',
      lat: geo.lat,
      lon: geo.lon,
      altKm: geo.altKm,
      speedKms,
      az,
      el,
      rangeKm,
      sunlit,
      darkSky,
      visible: sunlit && darkSky && el >= 0,
      aboveHorizon: el >= 0,
      sunEl,
    };
  }

  function propagate(sat, date, obsLat, obsLon, obsElevM) {
    const ms = date instanceof Date ? date.getTime() : Number(date);
    return propagateAt(sat, ms, observerECEF(obsLat, obsLon, obsElevM));
  }

  /** Compute orbital sky arc (el >= 0) around a pass timestamp, or ground track +/- mins. */
  function skyArc(sat, centerMs, obsLat, obsLon, obsElevM, spanMin) {
    const obs = observerECEF(obsLat, obsLon, obsElevM);
    const span = (spanMin || 12) * 60000;
    const step = 15000;
    const pts = [];
    for (let t = centerMs - span; t <= centerMs + span; t += step) {
      const p = propagateAt(sat, t, obs);
      if (p && p.el >= -0.5) pts.push({ t, az: p.az, el: Math.max(0, p.el), lat: p.lat, lon: p.lon, sunlit: p.sunlit });
    }
    return pts;
  }

  /** Ground track for Map view (+/- 8 minutes around current time, unwrapped across dateline). */
  function groundTrack(sat, nowMs, obsLat, obsLon, obsElevM) {
    const obs = observerECEF(obsLat, obsLon, obsElevM);
    const pts = [];
    for (let dt = -420000; dt <= 480000; dt += 30000) {
      const p = propagateAt(sat, nowMs + dt, obs);
      if (!p) continue;
      let lon = p.lon;
      if (pts.length) {
        const prevLon = pts[pts.length - 1][1];
        while (lon - prevLon > 180) lon -= 360;
        while (lon - prevLon < -180) lon += 360;
      }
      pts.push([p.lat, lon]);
    }
    return pts;
  }

  /** Predict upcoming passes (peaking >= minEl deg) over the next `hours` hours. */
  function predictPasses(sats, obsLat, obsLon, obsElevM, startDate, hours, minEl) {
    if (!Array.isArray(sats) || !sats.length) return [];
    const startMs = startDate instanceof Date ? startDate.getTime() : Number(startDate);
    const endMs = startMs + (hours || 24) * 3600000;
    const minPeak = minEl != null ? minEl : 12;
    const obs = observerECEF(obsLat, obsLon, obsElevM);
    const step = 45000; // 45s coarse scan (~1920 pts per sat for 24h)
    const passes = [];

    for (const sat of sats) {
      let inPass = false;
      let passStart = startMs;
      let maxEl = -90;
      let peakMs = startMs;

      for (let t = startMs - 600000; t <= endMs; t += step) {
        const p = propagateAt(sat, t, obs);
        if (!p) break;
        if (p.el >= 0) {
          if (!inPass) { inPass = true; passStart = t; maxEl = p.el; peakMs = t; }
          else if (p.el > maxEl) { maxEl = p.el; peakMs = t; }
        } else if (inPass) {
          const passEnd = t;
          inPass = false;
          if (passEnd > startMs && maxEl >= minPeak) {
            const refined = refinePass(sat, passStart, peakMs, passEnd, startMs, obs);
            if (refined) passes.push(refined);
          }
        }
      }
    }

    passes.sort((a, b) => (b.inProgress ? 1 : 0) - (a.inProgress ? 1 : 0)
      || (b.visible ? 1 : 0) - (a.visible ? 1 : 0)
      || a.riseMs - b.riseMs);
    return passes;
  }

  function refinePass(sat, roughStart, roughPeak, roughEnd, nowMs, obs) {
    let riseMs = roughStart, setMs = roughEnd, peakMs = roughPeak;
    let maxEl = -90, peakP = null, riseAz = 0, setAz = 0;
    for (let t = roughStart - 45000; t <= roughStart + 45000; t += 10000) {
      const p = propagateAt(sat, t, obs);
      if (p && p.el >= 0) { riseMs = t; riseAz = p.az; break; }
    }
    for (let t = roughPeak - 45000; t <= roughPeak + 45000; t += 10000) {
      const p = propagateAt(sat, t, obs);
      if (p && p.el > maxEl) { maxEl = p.el; peakMs = t; peakP = p; }
    }
    for (let t = roughEnd + 45000; t >= roughEnd - 45000; t -= 10000) {
      const p = propagateAt(sat, t, obs);
      if (p && p.el >= 0) { setMs = t; setAz = p.az; break; }
    }
    if (!peakP) return null;
    return {
      id: sat.id,
      name: sat.name,
      full_name: sat.full_name || sat.name,
      kind: sat.kind || 'station',
      color: sat.color || '#5ef2d6',
      riseMs,
      peakMs,
      setMs,
      durationMin: Math.max(1, Math.round((setMs - riseMs) / 60000)),
      riseAz,
      peakAz: peakP.az,
      setAz,
      maxEl: Math.round(maxEl),
      altKm: Math.round(peakP.altKm),
      sunlit: peakP.sunlit,
      darkSky: peakP.darkSky,
      visible: peakP.sunlit && peakP.darkSky,
      inProgress: riseMs <= nowMs && setMs >= nowMs,
    };
  }

  function compassDir(az) {
    const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return dirs[Math.round(mod360(az) / 22.5) % 16];
  }

  function fmtCountdown(deltaMs) {
    const mins = Math.max(1, Math.round(deltaMs / 60000));
    if (mins < 60) return `IN ${mins}M`;
    const h = Math.floor(mins / 60), m = mins % 60;
    return m ? `IN ${h}H ${m}M` : `IN ${h}H`;
  }

  function fmtLocalClock(ms) {
    try {
      return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  /** Build Sky Tonight bulletin cards for live overhead + next upcoming satellite passes. */
  function buildPassItems(sats, obsLat, obsLon, obsElevM, date, units) {
    if (!Array.isArray(sats) || !sats.length) return [];
    const nowMs = date instanceof Date ? date.getTime() : Number(date);
    const obs = observerECEF(obsLat, obsLon, obsElevM);
    const metric = String(units || '').toLowerCase() === 'metric';
    const items = [];

    // 1. Currently above horizon
    const liveIds = new Set();
    for (const sat of sats) {
      const p = propagateAt(sat, nowMs, obs);
      if (!p || !p.aboveHorizon) continue;
      liveIds.add(sat.id);
      const altStr = metric ? `${Math.round(p.altKm)} km` : `${Math.round(p.altKm / 1.609344)} mi`;
      const spdStr = metric ? `${Math.round(p.speedKms * 3600).toLocaleString('en-US')} km/h` : `${Math.round(p.speedKms * 2236.936).toLocaleString('en-US')} mph`;
      items.push({
        badge: p.visible ? 'VISIBLE NOW' : 'OVERHEAD NOW',
        tone: 'sat',
        title: `${p.name} · ${compassDir(p.az)} (${Math.round(p.el)}° up)`,
        body: `${p.full_name} at ${altStr} (${spdStr})${p.visible ? ' — sunlit against dark sky, step outside!' : p.sunlit ? ' — daytime overhead pass.' : ' — passing in Earth shadow.'}`,
        az: p.az,
        el: Math.max(4, p.el),
        aimable: true,
        satId: p.id,
      });
    }

    // 2. Upcoming passes (next 24h; up to 2 cards so Sky Tonight stays concise)
    const passes = predictPasses(sats, obsLat, obsLon, obsElevM, nowMs, 24, 15)
      .filter((ps) => !ps.inProgress && !liveIds.has(ps.id));
    for (const ps of passes.slice(0, 2)) {
      const badge = ps.visible
        ? `${ps.name} VISIBLE · ${fmtCountdown(ps.riseMs - nowMs)}`
        : `${ps.name} PASS · ${fmtCountdown(ps.riseMs - nowMs)}`;
      const visNote = ps.visible
        ? 'Sunlit against dark sky — naked-eye bright!'
        : (ps.darkSky ? 'Passes in Earth shadow (eclipsed).' : 'Daytime pass (tracked live on radar).');
      items.push({
        badge,
        tone: ps.visible ? 'sat' : 'info',
        title: `${ps.full_name} · ${fmtLocalClock(ps.riseMs)}`,
        body: `Peak ${ps.maxEl}° ${compassDir(ps.peakAz)} (${compassDir(ps.riseAz)} → ${compassDir(ps.setAz)}, ~${ps.durationMin}m). ${visNote}`,
        az: ps.peakAz,
        el: ps.maxEl,
        aimable: true,
        satId: ps.id,
      });
    }
    return items;
  }

  const api = {
    propagate, propagateAt, observerECEF, skyArc, groundTrack, predictPasses, buildPassItems,
    compassDir, julianDate, gmstRad,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SkySats = api;
})(typeof self !== 'undefined' ? self : this);
