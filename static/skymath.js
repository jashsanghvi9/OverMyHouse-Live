'use strict';
/* Sky geometry: where is a plane in the sky above the house?
   Uses true WGS84 earth-centred coordinates, so earth curvature is handled exactly. */
(function (root) {
  const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F), D2R = Math.PI / 180;
  const FT = 0.3048;

  function ecef(latDeg, lonDeg, h) {
    const la = latDeg * D2R, lo = lonDeg * D2R, s = Math.sin(la), c = Math.cos(la);
    const n = A / Math.sqrt(1 - E2 * s * s);
    return [(n + h) * c * Math.cos(lo), (n + h) * c * Math.sin(lo), (n * (1 - E2) + h) * s];
  }

  /** obs = {lat, lon, h (m)}, p = {lat, lon, h (m)} -> {az (deg, 0 = north, 90 = east), el (deg), range (m)} */
  function azel(obs, p) {
    const o = ecef(obs.lat, obs.lon, obs.h), q = ecef(p.lat, p.lon, p.h);
    const dx = q[0] - o[0], dy = q[1] - o[1], dz = q[2] - o[2];
    const la = obs.lat * D2R, lo = obs.lon * D2R;
    const sl = Math.sin(la), cl = Math.cos(la), so = Math.sin(lo), co = Math.cos(lo);
    const e = -so * dx + co * dy;
    const n = -sl * co * dx - sl * so * dy + cl * dz;
    const u = cl * co * dx + cl * so * dy + sl * dz;
    const hz = Math.hypot(e, n);
    return { az: (Math.atan2(e, n) / D2R + 360) % 360, el: Math.atan2(u, hz) / D2R, range: Math.hypot(dx, dy, dz) };
  }

  /** Looking UP at the sky: north at the top, EAST on the LEFT, west on the right.
      Zenith = centre, horizon = radius R (equidistant azimuthal). rot = clockwise degrees to turn the whole dome.
      Returns offsets from the centre in screen pixels (y grows downward). */
  function project(az, el, R, rot) {
    const r = ((90 - el) / 90) * R, a = az * D2R;
    const x = -r * Math.sin(a), y = -r * Math.cos(a);
    const t = (rot || 0) * D2R, c = Math.cos(t), s = Math.sin(t);
    return { x: x * c - y * s, y: x * s + y * c };
  }

  /** Move a lat/lon forward along a compass track (flat-earth is fine for a few km). */
  function advance(lat, lon, trackDeg, meters) {
    const t = trackDeg * D2R;
    return { lat: lat + (Math.cos(t) * meters) / 111320, lon: lon + (Math.sin(t) * meters) / (111320 * Math.cos(lat * D2R)) };
  }

  /** Dead-reckon a plane forward `sec` seconds along its track at its ground speed (and climb/descent rate). */
  function extrapolate(a, sec) {
    const alt = a.alt == null ? null : a.alt + ((a.vrate || 0) * sec) / 60;
    if (!a.gs || a.track == null || !(sec > 0)) return { lat: a.lat, lon: a.lon, alt: a.alt };
    const q = advance(a.lat, a.lon, a.track, a.gs * 0.514444 * sec);
    return { lat: q.lat, lon: q.lon, alt };
  }

  /** Convert W3C DeviceOrientation Euler angles (alpha, beta, gamma in deg) into
      3D yard camera { yaw (0=N, 90=E), pitch (-90..90 deg up), yAz (deg or null) }
      representing where the BACK of the phone points.
      If iOS webkitCompassHeading is provided, pass a stateful northOffset (or compute via yAz). */
  function orientationToLook(alpha, beta, gamma, webkitHeading, prevOffset) {
    if (beta == null || gamma == null) return null;
    const a = (alpha || 0) * D2R, b = beta * D2R, g = gamma * D2R;
    const ca = Math.cos(a), sa = Math.sin(a);
    const cb = Math.cos(b), sb = Math.sin(b);
    const cg = Math.cos(g), sg = Math.sin(g);
    // Back of phone (-z in device coords) transformed into ENU via Rz(a)*Rx(b)*Ry(g)
    const E = -(ca * sg + sa * sb * cg);
    const N = -(sa * sg - ca * sb * cg);
    const U = -cb * cg;
    const pitch = Math.asin(Math.max(-1, Math.min(1, U))) / D2R;
    const horiz = Math.hypot(E, N);
    let yaw = horiz > 0.05 ? ((Math.atan2(E, N) / D2R) + 360) % 360 : null;
    // Top-of-device (+y) horizontal azimuth in the same alpha frame, used to align iOS webkitCompassHeading without 180° sky-tilt flips
    const yE = -sa * cb, yN = ca * cb;
    const yHoriz = Math.hypot(yE, yN);
    let offset = prevOffset != null ? prevOffset : null;
    if (webkitHeading != null && Number.isFinite(webkitHeading)) {
      if (yHoriz > 0.15) {
        const yAz = ((Math.atan2(yE, yN) / D2R) + 360) % 360;
        const rawOff = ((webkitHeading - yAz + 540) % 360) - 180;
        if (offset == null) offset = rawOff;
        else {
          const diff = ((rawOff - offset + 540) % 360) - 180;
          offset = ((offset + diff * 0.15 + 540) % 360) - 180;
        }
      }
      if (yaw != null && offset != null) yaw = (yaw + offset + 360) % 360;
      else if (yaw == null) yaw = ((webkitHeading % 360) + 360) % 360;
    }
    return { yaw, pitch, offset };
  }

  const ALT_STOPS = [
    [0, 77, 255, 176],      // #4dffb0 emerald (surface / low GA)
    [7500, 255, 179, 71],   // #ffb347 amber (terminal airspace)
    [18000, 94, 200, 255],  // #5ec8ff cyan (FL180 transition)
    [28000, 116, 150, 255], // #7496ff radar blue (mid cruise)
    [40000, 184, 140, 255], // #b88cff violet (FL400+ high cruise)
  ];

  /** Smooth aviation altitude color (ft -> rgb/rgba string). */
  function altColor(altFt, alpha) {
    if (altFt == null || !Number.isFinite(altFt)) {
      return alpha != null ? `rgba(127,178,255,${alpha})` : 'rgb(127,178,255)';
    }
    const h = Math.max(0, altFt);
    let r = ALT_STOPS[ALT_STOPS.length - 1][1];
    let g = ALT_STOPS[ALT_STOPS.length - 1][2];
    let b = ALT_STOPS[ALT_STOPS.length - 1][3];
    for (let i = 0; i < ALT_STOPS.length - 1; i++) {
      const a = ALT_STOPS[i], c = ALT_STOPS[i + 1];
      if (h <= c[0]) {
        const t = Math.max(0, Math.min(1, (h - a[0]) / (c[0] - a[0])));
        r = Math.round(a[1] + (c[1] - a[1]) * t);
        g = Math.round(a[2] + (c[2] - a[2]) * t);
        b = Math.round(a[3] + (c[3] - a[3]) * t);
        break;
      }
    }
    return alpha != null ? `rgba(${r},${g},${b},${alpha})` : `rgb(${r},${g},${b})`;
  }

  /** Great-circle interpolation between two lat/lon points using spherical slerp.
      Returns [[lat, lon], ...] with longitudes unwrapped continuously so Pacific routes don't wrap-streak. */
  function greatCircle(lat1, lon1, lat2, lon2, steps) {
    const n = Math.max(2, Math.round(steps || 48));
    const p1 = lat1 * D2R, l1 = lon1 * D2R, p2 = lat2 * D2R, l2 = lon2 * D2R;
    const x1 = Math.cos(p1) * Math.cos(l1), y1 = Math.cos(p1) * Math.sin(l1), z1 = Math.sin(p1);
    const x2 = Math.cos(p2) * Math.cos(l2), y2 = Math.cos(p2) * Math.sin(l2), z2 = Math.sin(p2);
    const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2));
    const om = Math.acos(dot);
    if (om < 1e-6) return [[lat1, lon1], [lat2, lon2]];
    const sinOm = Math.sin(om);
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const a = Math.sin((1 - f) * om) / sinOm;
      const b = Math.sin(f * om) / sinOm;
      const x = a * x1 + b * x2, y = a * y1 + b * y2, z = a * z1 + b * z2;
      const la = Math.atan2(z, Math.hypot(x, y)) / D2R;
      let lo = Math.atan2(y, x) / D2R;
      if (pts.length) {
        const prevLo = pts[pts.length - 1][1];
        while (lo - prevLo > 180) lo -= 360;
        while (lo - prevLo < -180) lo += 360;
      }
      pts.push([la, lo]);
    }
    return pts;
  }

  const MI_TO_M = 1609.344;
  const MI_TO_KM = 1.609344;
  const KT_TO_KMH = 1.852;
  const KT_TO_MPH = 1.15078;
  const FPM_TO_MS = 0.00508;

  function normUnits(u) {
    const s = String(u || '').trim().toLowerCase();
    return (s === 'metric' || s === 'si' || s === 'km') ? 'metric' : 'imperial';
  }

  function fmtNum(n) {
    return Math.round(n).toLocaleString('en-US');
  }

  function fmtDist(mi, units, opts) {
    if (mi == null || !Number.isFinite(Number(mi))) return '—';
    const metric = normUnits(units) === 'metric';
    const val = Number(mi) * (metric ? MI_TO_KM : 1);
    const num = opts && opts.round ? Math.round(val) : Number(val.toFixed(1));
    return `${num} ${metric ? 'km' : 'mi'}`;
  }

  function fmtDistCompact(mi, units) {
    if (mi == null || !Number.isFinite(Number(mi))) return '—';
    const metric = normUnits(units) === 'metric';
    const val = Math.round(Number(mi) * (metric ? MI_TO_KM : 1));
    return `${val}${metric ? 'km' : 'mi'}`;
  }

  function fmtAlt(ft, units) {
    if (ft == null || !Number.isFinite(Number(ft))) return '—';
    const metric = normUnits(units) === 'metric';
    if (metric) return `${fmtNum(Number(ft) * FT)} m`;
    return `${fmtNum(Number(ft))} ft`;
  }

  function fmtSpeed(kt, units) {
    if (kt == null || !Number.isFinite(Number(kt))) return '—';
    const metric = normUnits(units) === 'metric';
    if (metric) return `${fmtNum(Number(kt) * KT_TO_KMH)} km/h`;
    return `${fmtNum(Number(kt))} kt`;
  }

  function fmtSpeedSecondary(kt, units) {
    if (kt == null || !Number.isFinite(Number(kt))) return '';
    const metric = normUnits(units) === 'metric';
    if (metric) return `${fmtNum(Number(kt))} kt`;
    return `${fmtNum(Number(kt) * KT_TO_MPH)} mph`;
  }

  function fmtVRate(fpm, units) {
    if (fpm == null || !Number.isFinite(Number(fpm))) return '';
    const v = Number(fpm);
    const arrow = v > 0 ? '▲ +' : '▼ ';
    if (normUnits(units) === 'metric') {
      const ms = (v * FPM_TO_MS).toFixed(1);
      return `${arrow}${ms} m/s`;
    }
    return `${arrow}${fmtNum(v)} fpm`;
  }

  function fmtTemp(tempF, units) {
    if (tempF == null || !Number.isFinite(Number(tempF))) return '';
    if (normUnits(units) === 'metric') return `${Math.round((Number(tempF) - 32) * 5 / 9)}°C`;
    return `${Math.round(Number(tempF))}°F`;
  }

  function rangeRingSteps(radiusMi, units) {
    const metric = normUnits(units) === 'metric';
    const rMi = Number(radiusMi) || 25;
    if (metric) {
      const outerKm = Math.round(rMi * MI_TO_KM);
      const inner = [10, 20, 30, 50, 75, 100]
        .filter((km) => km / MI_TO_KM < rMi - 3)
        .map((km) => ({ meters: km * 1000, label: `${km} km` }));
      return { inner, outer: { meters: rMi * MI_TO_M, label: `${outerKm} km` } };
    }
    const inner = [5, 10, 15, 25, 40]
      .filter((r) => r < rMi - 3)
      .map((r) => ({ meters: r * MI_TO_M, label: `${r} mi` }));
    return { inner, outer: { meters: rMi * MI_TO_M, label: `${rMi} mi` } };
  }

  // ── Multi-leg / round-trip routes: which leg is the aircraft flying now? ──────────────
  // Route points are the ordered airports [{ code, lat, lon, ... }] from /api/track route_pts
  // (or route.stops on /api/state). Aircraft: { lat, lon, track, vrate }.
  const R_MI = 3958.7613;
  const fin = (v) => (v == null || v === '' || typeof v === 'boolean' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
  function llOk(p) {
    if (!p || typeof p !== 'object') return false;
    const la = fin(p.lat), lo = fin(p.lon);
    return la != null && lo != null && Math.abs(la) <= 90 && Math.abs(lo) <= 180;
  }
  const codeUp = (p) => String((p && p.code) || '').trim().toUpperCase();

  function distMi(la1, lo1, la2, lo2) {
    const p1 = la1 * D2R, p2 = la2 * D2R, dp = p2 - p1, dl = (lo2 - lo1) * D2R;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function bearingDeg(la1, lo1, la2, lo2) {
    const p1 = la1 * D2R, p2 = la2 * D2R, dl = (lo2 - lo1) * D2R;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return ((Math.atan2(y, x) / D2R) + 360) % 360;
  }
  const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  /** Cross-track (mi, absolute) and along-track fraction of point P on segment A→B. */
  function segMetrics(P, A, B) {
    const dAB = distMi(A.lat, A.lon, B.lat, B.lon);
    const d13 = distMi(A.lat, A.lon, P.lat, P.lon) / R_MI;
    const dth = (bearingDeg(A.lat, A.lon, P.lat, P.lon) - bearingDeg(A.lat, A.lon, B.lat, B.lon)) * D2R;
    const xt = Math.asin(Math.max(-1, Math.min(1, Math.sin(d13) * Math.sin(dth)))) * R_MI;
    const at = Math.atan2(Math.sin(d13) * Math.cos(dth), Math.cos(d13)) * R_MI;
    return { xt: Math.abs(xt), frac: dAB > 0.5 ? at / dAB : 0, len: dAB };
  }

  /** True for A→B→A (exactly three stops, first and last the same airport). */
  function isRoundTrip(pts) {
    return Array.isArray(pts) && pts.length === 3 && !!codeUp(pts[0]) && codeUp(pts[0]) === codeUp(pts[2]);
  }

  function validRoutePts(rpts) {
    if (!Array.isArray(rpts)) return [];
    const out = rpts.filter(llOk).map((p) => ({ ...p, lat: Number(p.lat), lon: Number(p.lon) }));
    return out.length >= 2 ? out : [];
  }

    const VS_FPM = 250;

  /**
   * Active leg index i (leg pts[i] → pts[i+1]) for an aircraft on a route.
   * - 2 stops: always 0.
   * - Round trip A→B→A: heading alignment (track toward B = outbound leg 0, toward A = return
   *   leg 1). Near A both bearings are unstable, so climb = outbound, descent = return. With no
   *   heading at all: climb/descent first, then the segment the aircraft is aligned along.
   * - Linear multi-leg A→B→C…: segment with the smallest cross-track distance (penalised when the
   *   aircraft is before/after the segment ends), heading alignment as a tie-breaker.
   * Returns null when the route or position is unusable.
   */
  function activeLeg(rpts, ac) {
    const pts = validRoutePts(rpts);
    if (!pts.length || !llOk(ac)) return null;
    const P = { lat: Number(ac.lat), lon: Number(ac.lon) };
    const n = pts.length - 1;
    const trk = fin(ac.track);
    const vs = fin(ac.vrate);
    const mk = (i, roundTrip) => ({ index: i, from: pts[i], to: pts[i + 1], roundTrip, pts });
    if (n === 1) return mk(0, false);

    if (isRoundTrip(pts)) {
      const A = pts[0], B = pts[1];
      const dA = distMi(P.lat, P.lon, A.lat, A.lon);
      const dB = distMi(P.lat, P.lon, B.lat, B.lon);
      if (dB <= 3) {
        // Near the turnaround B: descending into B is still outbound (A→B); climbing out of B is the return (B→A).
        if (vs != null && vs <= -VS_FPM) return mk(0, true);
        if (vs != null && vs >= VS_FPM) return mk(1, true);
      } else if (trk == null || dA <= 3) {
        // Near A (or no heading): climbing out of A is outbound; descending into A is the return.
        if (vs != null && vs >= VS_FPM) return mk(0, true);
        if (vs != null && vs <= -VS_FPM) return mk(1, true);
      }
      if (trk != null && dA > 3 && dB > 3) {
        const toB = angDiff(trk, bearingDeg(P.lat, P.lon, B.lat, B.lon));
        const toA = angDiff(trk, bearingDeg(P.lat, P.lon, A.lat, A.lon));
        if (toB + 10 < toA) return mk(0, true);
        if (toA + 10 < toB) return mk(1, true);
      }
      if (trk != null) {
        // Very close to A or B, or heading ambiguous: compare heading with each leg's direction.
        const h0 = angDiff(trk, bearingDeg(A.lat, A.lon, B.lat, B.lon));
        const h1 = angDiff(trk, bearingDeg(B.lat, B.lon, A.lat, A.lon));
        if (h0 !== h1) return mk(h0 < h1 ? 0 : 1, true);
      }
      // No heading, level: whichever side of B along the corridor is ambiguous; prefer the leg
      // whose destination is ahead only if clearly nearer B than A is unknown -> default outbound.
      return mk(0, true);
    }

    let best = 0, bestScore = Infinity;
    for (let i = 0; i < n; i++) {
      const m = segMetrics(P, pts[i], pts[i + 1]);
      let score = m.xt;
      if (m.frac < 0) score += -m.frac * m.len;
      if (m.frac > 1) score += (m.frac - 1) * m.len;
      if (trk != null) score += angDiff(trk, bearingDeg(pts[i].lat, pts[i].lon, pts[i + 1].lat, pts[i + 1].lon)) * 0.5;
      if (score < bestScore - 1e-9) { bestScore = score; best = i; }
    }
    return mk(best, false);
  }

  /**
   * Geometry plan for the "Full path" overlay (pure; app.js turns it into Leaflet layers).
   * lines: [{ kind: 'flown' | 'remaining' | 'route', a: [lat, lon], b: [lat, lon] }]
   * markers: [{ code, lat, lon, dest }] with duplicate airports (round-trip ends) merged.
   */
  function fullPathPlan(rpts, curPos, ac) {
    const pts = validRoutePts(rpts);
    if (!pts.length) return { lines: [], markers: [], leg: null };
    const ll = (p) => [p.lat, p.lon];
    const hasPos = Array.isArray(curPos) && fin(curPos[0]) != null && fin(curPos[1]) != null;
    const P = hasPos ? [Number(curPos[0]), Number(curPos[1])] : null;
    const lines = [], markers = [];
    let leg = null, destIdx = pts.length - 1;
    if (P) {
      const state = ac && llOk(ac) ? ac : { lat: P[0], lon: P[1] };
      leg = activeLeg(pts, state);
      const i = leg ? leg.index : 0;
      destIdx = i + 1;
      if (leg && leg.roundTrip) {
        lines.push({ kind: 'flown', a: ll(pts[i]), b: P });
        lines.push({ kind: 'remaining', a: P, b: ll(pts[i + 1]) });
      } else {
        for (let k = 0; k < i; k++) lines.push({ kind: 'flown', a: ll(pts[k]), b: ll(pts[k + 1]) });
        lines.push({ kind: 'flown', a: ll(pts[i]), b: P });
        lines.push({ kind: 'remaining', a: P, b: ll(pts[i + 1]) });
        for (let k = i + 1; k < pts.length - 1; k++) lines.push({ kind: 'remaining', a: ll(pts[k]), b: ll(pts[k + 1]) });
      }
    } else {
      for (let k = 0; k < pts.length - 1; k++) lines.push({ kind: 'route', a: ll(pts[k]), b: ll(pts[k + 1]) });
      // no position: final destination still highlighted for linear routes
      if (isRoundTrip(pts)) destIdx = -1; // unknown which way without a position
    }
    const seen = new Map();
    pts.forEach((p, idx) => {
      const key = codeUp(p) || (p.lat.toFixed(3) + ',' + p.lon.toFixed(3));
      const dest = idx === destIdx;
      if (seen.has(key)) { if (dest) seen.get(key).dest = true; return; }
      const m = { code: p.code || '', lat: p.lat, lon: p.lon, dest };
      seen.set(key, m);
      markers.push(m);
    });
    const destCode = destIdx >= 0 && pts[destIdx] ? (pts[destIdx].code || '') : null;
    return { lines, markers, leg, destCode };
  }

  function formatClockTime(date, tz, opts) {
    const d = date instanceof Date ? date : new Date(date);
    if (!Number.isFinite(d.getTime())) return '';
    const base = opts || { hour: '2-digit', minute: '2-digit', second: '2-digit' };
    if (tz && typeof tz === 'string') {
      try {
        const browserTz = typeof Intl !== 'undefined' && Intl.DateTimeFormat
          ? Intl.DateTimeFormat().resolvedOptions().timeZone : null;
        const showZone = Boolean(base.showZoneIfDifferent && browserTz && browserTz !== tz);
        const fmtOpts = { ...base, timeZone: tz };
        delete fmtOpts.showZoneIfDifferent;
        if (showZone) fmtOpts.timeZoneName = 'short';
        return d.toLocaleTimeString([], fmtOpts);
      } catch (_) {
        // Unsupported/invalid IANA timezone -> fall back to browser local time
      }
    }
    const fallbackOpts = { ...base };
    delete fallbackOpts.showZoneIfDifferent;
    return d.toLocaleTimeString([], fallbackOpts);
  }

  const api = {
    azel, project, advance, extrapolate, ecef, orientationToLook, altColor, greatCircle, FT,
    MI_TO_KM, KT_TO_KMH, normUnits, fmtDist, fmtDistCompact, fmtAlt, fmtSpeed, fmtSpeedSecondary,
    fmtVRate, fmtTemp, rangeRingSteps, formatClockTime,
    activeLeg, fullPathPlan, isRoundTrip,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SkyMath = api;
})(typeof self !== 'undefined' ? self : this);
