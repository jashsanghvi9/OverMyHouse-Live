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

  const api = {
    azel, project, advance, extrapolate, ecef, orientationToLook, altColor, greatCircle, FT,
    MI_TO_KM, KT_TO_KMH, normUnits, fmtDist, fmtDistCompact, fmtAlt, fmtSpeed, fmtSpeedSecondary,
    fmtVRate, fmtTemp, rangeRingSteps,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SkyMath = api;
})(typeof self !== 'undefined' ? self : this);
