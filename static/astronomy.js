'use strict';
/* Pure-JS astronomical ephemeris & "Sky Tonight" observatory engine (zero dependencies).
   Computes real-time Sun, Moon (+ phase), bright naked-eye planets, curated constellations & stars,
   and annual meteor shower radiants for any observer (lat, lon, date). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SkyAstro = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;
  const norm360 = (x) => ((x % 360) + 360) % 360;
  const norm180 = (x) => ((x + 180) % 360 + 360) % 360 - 180;

  function toDays(date) {
    const ms = date instanceof Date ? date.getTime() : Number(date);
    return ms / 86400000 - 10957.5; // days since J2000.0 (2000-01-01 12:00 UTC)
  }

  function obliquity(d) {
    return 23.4393 - 3.563e-7 * d;
  }

  function gmstDeg(d) {
    return norm360(280.46061837 + 360.98564736629 * d);
  }

  function compassDir(az) {
    const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return dirs[Math.round(norm360(az) / 22.5) % 16];
  }

  function eclipticToRaDec(lonDeg, latDeg, epsDeg) {
    const l = lonDeg * D2R, b = latDeg * D2R, e = epsDeg * D2R;
    const sinDec = Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l);
    const dec = Math.asin(Math.max(-1, Math.min(1, sinDec))) * R2D;
    const y = Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e);
    const x = Math.cos(l);
    const ra = norm360(Math.atan2(y, x) * R2D);
    return { ra, dec };
  }

  function raDecToAzEl(raDeg, decDeg, latDeg, lonDeg, d) {
    const lst = norm360(gmstDeg(d) + lonDeg);
    const ha = norm180(lst - raDeg) * D2R;
    const dec = decDeg * D2R;
    const lat = latDeg * D2R;
    const sinEl = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(lat) * Math.cos(ha);
    let el = Math.asin(Math.max(-1, Math.min(1, sinEl))) * R2D;
    // Standard Bennett atmospheric refraction near horizon
    if (el > -1.0) {
      const rArcmin = 1.02 / Math.tan((el + 10.3 / (el + 5.11)) * D2R);
      if (rArcmin > 0 && rArcmin < 45) el += rArcmin / 60;
    }
    const y = -Math.sin(ha) * Math.cos(dec);
    const x = Math.sin(dec) * Math.cos(lat) - Math.cos(dec) * Math.sin(lat) * Math.cos(ha);
    const az = norm360(Math.atan2(y, x) * R2D);
    return { az, el };
  }

  function sunCoords(d) {
    const M = norm360(357.5291 + 0.98560028 * d);
    const Mr = M * D2R;
    const C = 1.9148 * Math.sin(Mr) + 0.0200 * Math.sin(2 * Mr) + 0.0003 * Math.sin(3 * Mr);
    const L = norm360(M + C + 102.9372 + 180);
    const eps = obliquity(d);
    const eq = eclipticToRaDec(L, 0, eps);
    return { lon: L, ra: eq.ra, dec: eq.dec };
  }

  function skyPhaseFromSunEl(el) {
    if (el >= 6) return { id: 'day', label: 'Daylight', dark: false, starsAlpha: 0.0 };
    if (el >= 0) return { id: 'golden', label: 'Golden hour', dark: false, starsAlpha: 0.14 };
    if (el >= -6) return { id: 'civil', label: 'Civil twilight', dark: false, starsAlpha: 0.42 };
    if (el >= -12) return { id: 'nautical', label: 'Nautical twilight', dark: true, starsAlpha: 0.78 };
    if (el >= -18) return { id: 'astro', label: 'Astro twilight', dark: true, starsAlpha: 0.94 };
    return { id: 'night', label: 'Dark night', dark: true, starsAlpha: 1.0 };
  }

  function nextSunCrossing(lat, lon, date, targetEl) {
    const t0 = date instanceof Date ? date.getTime() : Number(date);
    const stepMs = 15 * 60 * 1000;
    const elAt = (t) => {
      const d = toDays(t);
      const s = sunCoords(d);
      return raDecToAzEl(s.ra, s.dec, lat, lon, d).el;
    };
    let prevT = t0, prevEl = elAt(t0);
    for (let i = 1; i <= 96; i++) {
      const curT = t0 + i * stepMs;
      const curEl = elAt(curT);
      if ((prevEl < targetEl && curEl >= targetEl) || (prevEl >= targetEl && curEl < targetEl)) {
        const rising = curEl >= prevEl;
        let lo = prevT, hi = curT;
        for (let k = 0; k < 12; k++) {
          const mid = (lo + hi) / 2;
          const mEl = elAt(mid);
          if ((rising && mEl < targetEl) || (!rising && mEl >= targetEl)) lo = mid;
          else hi = mid;
        }
        return { kind: rising ? 'sunrise' : 'sunset', time: new Date((lo + hi) / 2) };
      }
      prevT = curT; prevEl = curEl;
    }
    return null;
  }

  function sunPosition(lat, lon, date) {
    const d = toDays(date);
    const c = sunCoords(d);
    const ae = raDecToAzEl(c.ra, c.dec, lat, lon, d);
    const phase = skyPhaseFromSunEl(ae.el);
    return {
      id: 'sun', name: 'Sun', kind: 'sun',
      az: ae.az, el: ae.el, ra: c.ra, dec: c.dec, lon: c.lon,
      dir: compassDir(ae.az), phase,
    };
  }

  function moonPhaseName(frac) {
    const f = ((frac % 1) + 1) % 1;
    if (f < 0.03 || f >= 0.97) return 'New Moon';
    if (f < 0.22) return 'Waxing Crescent';
    if (f < 0.28) return 'First Quarter';
    if (f < 0.47) return 'Waxing Gibbous';
    if (f < 0.53) return 'Full Moon';
    if (f < 0.72) return 'Waning Gibbous';
    if (f < 0.78) return 'Last Quarter';
    return 'Waning Crescent';
  }

  function moonPosition(lat, lon, date, sunLon) {
    const d = toDays(date);
    const L = norm360(218.316 + 13.176396 * d);
    const M = norm360(134.963 + 13.064993 * d);
    const F = norm360(93.272 + 13.229350 * d);
    const lam = norm360(L + 6.289 * Math.sin(M * D2R));
    const bet = 5.128 * Math.sin(F * D2R);
    const eps = obliquity(d);
    const eq = eclipticToRaDec(lam, bet, eps);
    const ae = raDecToAzEl(eq.ra, eq.dec, lat, lon, d);
    // Horizontal parallax correction (~0.95° at horizon)
    const elCorr = ae.el - 0.95 * Math.cos(Math.max(0, ae.el) * D2R);
    const sLon = sunLon != null ? sunLon : sunCoords(d).lon;
    const elong = norm360(lam - sLon);
    const phaseFrac = elong / 360;
    const illum = (1 - Math.cos(elong * D2R)) / 2;
    return {
      id: 'moon', name: 'Moon', kind: 'moon',
      az: ae.az, el: elCorr, ra: eq.ra, dec: eq.dec,
      dir: compassDir(ae.az),
      phaseFrac, illum, illumPct: Math.round(illum * 100),
      phaseName: moonPhaseName(phaseFrac),
      waxing: phaseFrac < 0.5,
    };
  }

  // J2000 low-precision orbital elements (Paul Schlyter): [N0, Ndot, i0, idot, w0, wdot, a, e0, edot, M0, Mdot]
  const PLANET_ELS = [
    { id: 'mercury', name: 'Mercury', color: '#cfd8e8', note: 'Swift inner planet near the horizon',
      N0: 48.3313, Nd: 3.24587e-5, i0: 7.0047, id: 5.00e-8, w0: 29.1241, wd: 1.01444e-5,
      a: 0.387098, e0: 0.205635, ed: 5.59e-10, M0: 168.6562, Md: 4.0923344368, minElong: 14 },
    { id: 'venus', name: 'Venus', color: '#fff4d2', note: 'Brilliant evening/morning star',
      N0: 76.6799, Nd: 2.46590e-5, i0: 3.3946, id: 2.75e-8, w0: 54.8910, wd: 1.38374e-5,
      a: 0.723330, e0: 0.006773, ed: -1.302e-9, M0: 48.0052, Md: 1.6021302244, minElong: 10 },
    { id: 'mars', name: 'Mars', color: '#ff9466', note: 'Distinctive rusty-red glow',
      N0: 49.5574, Nd: 2.11081e-5, i0: 1.8497, id: -1.78e-8, w0: 286.5016, wd: 2.92961e-5,
      a: 1.523688, e0: 0.093405, ed: 2.516e-9, M0: 18.6021, Md: 0.5240207766, minElong: 15 },
    { id: 'jupiter', name: 'Jupiter', color: '#ffe5b8', note: 'King of planets — bright & steady',
      N0: 100.4542, Nd: 2.76854e-5, i0: 1.3030, id: -1.557e-7, w0: 273.8777, wd: 1.64505e-5,
      a: 5.20256, e0: 0.048498, ed: 4.469e-9, M0: 19.8950, Md: 0.0830853001, minElong: 12 },
    { id: 'saturn', name: 'Saturn', color: '#f2d99b', note: 'Warm golden glow — ringed giant',
      N0: 113.6634, Nd: 2.38980e-5, i0: 2.4886, id: -1.081e-7, w0: 339.3939, wd: 2.97661e-5,
      a: 9.55475, e0: 0.055546, ed: -9.499e-9, M0: 316.9670, Md: 0.0334442282, minElong: 14 },
  ];

  function helioEcliptic(el, d) {
    const N = (el.N0 + el.Nd * d) * D2R;
    const i = (el.i0 + el.id * d) * D2R;
    const w = (el.w0 + el.wd * d) * D2R;
    const e = el.e0 + el.ed * d;
    const M = norm360(el.M0 + el.Md * d) * D2R;
    let E = M + e * Math.sin(M) * (1 + e * Math.cos(M));
    for (let k = 0; k < 4; k++) {
      E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    }
    const xv = el.a * (Math.cos(E) - e);
    const yv = el.a * Math.sqrt(1 - e * e) * Math.sin(E);
    const v = Math.atan2(yv, xv);
    const r = Math.hypot(xv, yv);
    const xh = r * (Math.cos(N) * Math.cos(v + w) - Math.sin(N) * Math.sin(v + w) * Math.cos(i));
    const yh = r * (Math.sin(N) * Math.cos(v + w) + Math.cos(N) * Math.sin(v + w) * Math.cos(i));
    const zh = r * (Math.sin(v + w) * Math.sin(i));
    return { x: xh, y: yh, z: zh };
  }

  function earthHelio(d) {
    const w = (282.9404 + 4.70935e-5 * d) * D2R;
    const e = 0.016709 - 1.151e-9 * d;
    const M = norm360(356.0470 + 0.9856002585 * d) * D2R;
    const E = M + e * Math.sin(M) * (1 + e * Math.cos(M));
    const xv = Math.cos(E) - e;
    const yv = Math.sqrt(1 - e * e) * Math.sin(E);
    const v = Math.atan2(yv, xv);
    const r = Math.hypot(xv, yv);
    const lon = v + w;
    // Earth's heliocentric position is opposite the Sun's geocentric longitude
    return { x: -r * Math.cos(lon), y: -r * Math.sin(lon), z: 0 };
  }

  function planetPositions(lat, lon, date, sunLon) {
    const d = toDays(date);
    const eps = obliquity(d);
    const earth = earthHelio(d);
    const sLon = sunLon != null ? sunLon : sunCoords(d).lon;
    const out = [];
    for (const p of PLANET_ELS) {
      const h = helioEcliptic(p, d);
      const xg = h.x - earth.x, yg = h.y - earth.y, zg = h.z - earth.z;
      const distAu = Math.hypot(xg, yg, zg);
      const pLon = norm360(Math.atan2(yg, xg) * R2D);
      const pLat = Math.atan2(zg, Math.hypot(xg, yg)) * R2D;
      const eq = eclipticToRaDec(pLon, pLat, eps);
      const ae = raDecToAzEl(eq.ra, eq.dec, lat, lon, d);
      const elongDeg = Math.abs(norm180(pLon - sLon));
      out.push({
        id: p.id, name: p.name, kind: 'planet', color: p.color, note: p.note,
        az: ae.az, el: ae.el, ra: eq.ra, dec: eq.dec, dir: compassDir(ae.az),
        distAu: Math.round(distAu * 100) / 100,
        elongDeg: Math.round(elongDeg),
        clearOfSun: elongDeg >= p.minElong,
      });
    }
    return out;
  }

  // Curated J2000 bright stars (RA in hours, Dec in degrees, visual magnitude, tint)
  const STARS = {
    // Ursa Major (Big Dipper)
    dubhe:      { name: 'Dubhe',      ra: 11.062, dec:  61.751, mag: 1.8, col: '#ffe0b5' },
    merak:      { name: 'Merak',      ra: 11.031, dec:  56.382, mag: 2.4, col: '#dce8ff' },
    phecda:     { name: 'Phecda',     ra: 11.897, dec:  53.695, mag: 2.4, col: '#dce8ff' },
    megrez:     { name: 'Megrez',     ra: 12.257, dec:  57.033, mag: 3.3, col: '#dce8ff' },
    alioth:     { name: 'Alioth',     ra: 12.900, dec:  55.960, mag: 1.8, col: '#e2ecff' },
    mizar:      { name: 'Mizar',      ra: 13.399, dec:  54.925, mag: 2.2, col: '#e2ecff' },
    alkaid:     { name: 'Alkaid',     ra: 13.792, dec:  49.313, mag: 1.9, col: '#cfe0ff' },
    // Ursa Minor / Polaris
    polaris:    { name: 'Polaris',    ra:  2.530, dec:  89.264, mag: 2.0, col: '#fff2cc', beacon: true, tip: 'North Star — anchors true north' },
    kochab:     { name: 'Kochab',     ra: 14.845, dec:  74.156, mag: 2.1, col: '#ffd9a8' },
    pherkad:    { name: 'Pherkad',    ra: 15.345, dec:  71.834, mag: 3.0, col: '#dce8ff' },
    yildun:     { name: 'Yildun',     ra: 17.537, dec:  86.586, mag: 4.3, col: '#dce8ff' },
    eps_umi:    { name: 'ε UMi',      ra: 16.766, dec:  82.037, mag: 4.2, col: '#ffe8c2' },
    zeta_umi:   { name: 'ζ UMi',      ra: 15.734, dec:  77.795, mag: 4.3, col: '#dce8ff' },
    // Cassiopeia (W)
    caph:       { name: 'Caph',       ra:  0.153, dec:  59.150, mag: 2.3, col: '#fff1d6' },
    schedar:    { name: 'Schedar',    ra:  0.675, dec:  56.537, mag: 2.2, col: '#ffd59c' },
    gamma_cas:  { name: 'γ Cas',      ra:  0.945, dec:  60.717, mag: 2.5, col: '#cce0ff' },
    ruchbah:    { name: 'Ruchbah',    ra:  1.430, dec:  60.235, mag: 2.7, col: '#dce8ff' },
    segin:      { name: 'Segin',      ra:  1.907, dec:  63.670, mag: 3.4, col: '#cce0ff' },
    // Orion
    betelgeuse: { name: 'Betelgeuse', ra:  5.919, dec:   7.407, mag: 0.5, col: '#ffaa70', beacon: true, tip: 'Red supergiant shoulder of Orion' },
    bellatrix:  { name: 'Bellatrix',  ra:  5.419, dec:   6.350, mag: 1.6, col: '#c6dcff' },
    mintaka:    { name: 'Mintaka',    ra:  5.533, dec:  -0.299, mag: 2.2, col: '#c6dcff' },
    alnilam:    { name: 'Alnilam',    ra:  5.604, dec:  -1.202, mag: 1.7, col: '#c6dcff' },
    alnitak:    { name: 'Alnitak',    ra:  5.679, dec:  -1.943, mag: 1.8, col: '#c6dcff' },
    saiph:      { name: 'Saiph',      ra:  5.796, dec:  -9.670, mag: 2.1, col: '#c6dcff' },
    rigel:      { name: 'Rigel',      ra:  5.242, dec:  -8.202, mag: 0.1, col: '#c4dcff', beacon: true, tip: 'Blue supergiant foot of Orion' },
    // Taurus & Pleiades
    aldebaran:  { name: 'Aldebaran',  ra:  4.599, dec:  16.509, mag: 0.9, col: '#ffb87a', beacon: true, tip: 'Fiery eye of Taurus the Bull' },
    elnath:     { name: 'Elnath',     ra:  5.438, dec:  28.607, mag: 1.7, col: '#d2e2ff' },
    zeta_tau:   { name: 'ζ Tau',      ra:  5.627, dec:  21.143, mag: 3.0, col: '#cce0ff' },
    ain:        { name: 'Ain',        ra:  4.477, dec:  19.180, mag: 3.5, col: '#ffd9a8' },
    gamma_tau:  { name: 'γ Tau',      ra:  4.330, dec:  15.628, mag: 3.6, col: '#ffd9a8' },
    pleiades:   { name: 'Pleiades (M45)', ra: 3.790, dec: 24.117, mag: 1.6, col: '#a8d4ff', cluster: true, beacon: true, tip: 'Seven Sisters open star cluster' },
    // Gemini
    castor:     { name: 'Castor',     ra:  7.577, dec:  31.888, mag: 1.6, col: '#e2ecff' },
    pollux:     { name: 'Pollux',     ra:  7.755, dec:  28.026, mag: 1.1, col: '#ffd399' },
    alhena:     { name: 'Alhena',     ra:  6.629, dec:  16.399, mag: 1.9, col: '#e2ecff' },
    wasat:      { name: 'Wasat',      ra:  7.335, dec:  21.982, mag: 3.5, col: '#fff0d6' },
    mebsuta:    { name: 'Mebsuta',    ra:  6.732, dec:  25.131, mag: 3.0, col: '#ffe2b8' },
    // Canis Major
    sirius:     { name: 'Sirius',     ra:  6.752, dec: -16.716, mag: -1.46, col: '#d8ecff', beacon: true, tip: 'Brightest star in Earth’s night sky' },
    mirzam:     { name: 'Mirzam',     ra:  6.378, dec: -17.956, mag: 2.0, col: '#cce0ff' },
    wezen:      { name: 'Wezen',      ra:  7.140, dec: -26.393, mag: 1.8, col: '#fff2cf' },
    adhara:     { name: 'Adhara',     ra:  6.977, dec: -28.972, mag: 1.5, col: '#c6dcff' },
    // Cygnus (Northern Cross)
    deneb:      { name: 'Deneb',      ra: 20.690, dec:  45.280, mag: 1.25, col: '#dceaff', beacon: true, tip: 'Luminous tail star of Cygnus' },
    sadr:       { name: 'Sadr',       ra: 20.370, dec:  40.257, mag: 2.2, col: '#fff0cc' },
    albireo:    { name: 'Albireo',    ra: 19.512, dec:  27.960, mag: 3.1, col: '#ffd699' },
    gienah_cyg: { name: 'ε Cyg',      ra: 20.770, dec:  33.970, mag: 2.5, col: '#ffd9a8' },
    fawaris:    { name: 'δ Cyg',      ra: 19.750, dec:  45.131, mag: 2.9, col: '#dceaff' },
    // Leo
    regulus:    { name: 'Regulus',    ra: 10.139, dec:  11.967, mag: 1.35, col: '#cce2ff' },
    algieba:    { name: 'Algieba',    ra: 10.333, dec:  19.841, mag: 2.0, col: '#ffd699' },
    denebola:   { name: 'Denebola',   ra: 11.817, dec:  14.572, mag: 2.1, col: '#e4eeff' },
    zosma:      { name: 'Zosma',      ra: 11.235, dec:  20.524, mag: 2.6, col: '#e4eeff' },
    adhafera:   { name: 'ζ Leo',      ra: 10.278, dec:  23.417, mag: 3.4, col: '#fff0d6' },
    // Scorpius
    antares:    { name: 'Antares',    ra: 16.490, dec: -26.432, mag: 1.0, col: '#ff9666', beacon: true, tip: 'Red heart of Scorpius' },
    dschubba:   { name: 'Dschubba',   ra: 16.006, dec: -22.622, mag: 2.3, col: '#c6dcff' },
    sargas:     { name: 'Sargas',     ra: 17.622, dec: -42.998, mag: 1.9, col: '#fff0cc' },
    shaula:     { name: 'Shaula',     ra: 17.560, dec: -37.104, mag: 1.6, col: '#c6dcff' },
    eps_sco:    { name: 'ε Sco',      ra: 16.836, dec: -34.293, mag: 2.3, col: '#ffd096' },
    // Standalone bright beacons
    vega:       { name: 'Vega',       ra: 18.616, dec:  38.784, mag: 0.03, col: '#d4e8ff', beacon: true, tip: 'Brilliant blue-white Summer Triangle star' },
    capella:    { name: 'Capella',    ra:  5.278, dec:  45.998, mag: 0.08, col: '#ffefc2', beacon: true, tip: 'Golden beacon of Auriga' },
    arcturus:   { name: 'Arcturus',   ra: 14.261, dec:  19.182, mag: -0.05, col: '#ffc685', beacon: true, tip: 'Orange giant — brightest in Northern sky' },
    procyon:    { name: 'Procyon',    ra:  7.655, dec:   5.225, mag: 0.34, col: '#fff4d6', beacon: true, tip: 'Winter Triangle companion to Sirius' },
    altair:     { name: 'Altair',     ra: 19.846, dec:   8.868, mag: 0.77, col: '#e2ecff', beacon: true, tip: 'Fast-spinning Summer Triangle star' },
  };

  const CONSTELLATIONS = [
    { id: 'uma', name: 'Big Dipper', note: 'Pointer stars aim straight at Polaris',
      lines: [['alkaid', 'mizar'], ['mizar', 'alioth'], ['alioth', 'megrez'], ['megrez', 'dubhe'], ['dubhe', 'merak'], ['merak', 'phecda'], ['phecda', 'megrez']] },
    { id: 'umi', name: 'Little Dipper', note: 'Anchored by Polaris (North Star)',
      lines: [['polaris', 'yildun'], ['yildun', 'eps_umi'], ['eps_umi', 'zeta_umi'], ['zeta_umi', 'kochab'], ['kochab', 'pherkad'], ['pherkad', 'zeta_umi']] },
    { id: 'cas', name: 'Cassiopeia', note: 'Distinctive W-shape across the northern sky',
      lines: [['caph', 'schedar'], ['schedar', 'gamma_cas'], ['gamma_cas', 'ruchbah'], ['ruchbah', 'segin']] },
    { id: 'ori', name: 'Orion', note: 'Iconic 3-star Belt between Betelgeuse & Rigel',
      lines: [['betelgeuse', 'bellatrix'], ['bellatrix', 'mintaka'], ['mintaka', 'alnilam'], ['alnilam', 'alnitak'], ['alnitak', 'betelgeuse'], ['mintaka', 'rigel'], ['alnitak', 'saiph'], ['rigel', 'saiph']] },
    { id: 'tau', name: 'Taurus', note: 'Aldebaran V-shape & the Pleiades cluster',
      lines: [['elnath', 'ain'], ['ain', 'gamma_tau'], ['gamma_tau', 'aldebaran'], ['aldebaran', 'zeta_tau']] },
    { id: 'gem', name: 'Gemini', note: 'Twins Castor & Pollux — home of the Geminids',
      lines: [['castor', 'pollux'], ['castor', 'mebsuta'], ['pollux', 'wasat'], ['wasat', 'alhena']] },
    { id: 'cma', name: 'Canis Major', note: 'Led by Sirius, the brightest star in the sky',
      lines: [['sirius', 'mirzam'], ['sirius', 'wezen'], ['wezen', 'adhara']] },
    { id: 'cyg', name: 'Cygnus', note: 'Northern Cross flying along the Milky Way',
      lines: [['deneb', 'sadr'], ['sadr', 'albireo'], ['fawaris', 'sadr'], ['sadr', 'gienah_cyg']] },
    { id: 'leo', name: 'Leo', note: 'Spring lion marked by Regulus & Denebola',
      lines: [['regulus', 'algieba'], ['algieba', 'adhafera'], ['algieba', 'zosma'], ['zosma', 'denebola'], ['regulus', 'denebola']] },
    { id: 'sco', name: 'Scorpius', note: 'Summer scorpion anchored by red Antares',
      lines: [['dschubba', 'antares'], ['antares', 'eps_sco'], ['eps_sco', 'sargas'], ['sargas', 'shaula']] },
  ];

  // Major annual meteor showers (radiant J2000 RA hours / Dec deg)
  const SHOWERS = [
    { id: 'quadrantids', name: 'Quadrantids', start: [12, 28], end: [1, 12], peak: [1, 4], zhr: 80, speed: 41, ra: 15.3, dec: 49, parent: 'Asteroid 2003 EH1', tip: 'Sharp pre-dawn peak with bright fireballs' },
    { id: 'lyrids', name: 'Lyrids', start: [4, 14], end: [4, 30], peak: [4, 22], zhr: 18, speed: 49, ra: 18.1, dec: 34, parent: 'Comet Thatcher', tip: 'Fast meteors radiating near Vega after midnight' },
    { id: 'eta-aquariids', name: 'Eta Aquariids', start: [4, 19], end: [5, 28], peak: [5, 6], zhr: 50, speed: 66, ra: 22.5, dec: -1, parent: 'Comet Halley', tip: 'Long, swift earthgrazers best in the pre-dawn east' },
    { id: 'delta-aquariids', name: 'Delta Aquariids', start: [7, 12], end: [8, 23], peak: [7, 30], zhr: 25, speed: 41, ra: 22.7, dec: -16, parent: 'Comet 96P/Machholz', tip: 'Steady summer shower radiating from the southern sky' },
    { id: 'perseids', name: 'Perseids', start: [7, 17], end: [8, 24], peak: [8, 12], zhr: 100, speed: 59, ra: 3.2, dec: 58, parent: 'Comet Swift-Tuttle', tip: 'Summer favorite — bright, frequent meteors from NE' },
    { id: 'draconids', name: 'Draconids', start: [10, 6], end: [10, 10], peak: [10, 8], zhr: 10, speed: 20, ra: 17.5, dec: 54, parent: 'Comet Giacobini-Zinner', tip: 'Rare evening-friendly shower, best right after dusk' },
    { id: 'orionids', name: 'Orionids', start: [10, 2], end: [11, 7], peak: [10, 21], zhr: 20, speed: 66, ra: 6.3, dec: 16, parent: 'Comet Halley', tip: 'Fast streaks radiating just north of Betelgeuse' },
    { id: 'leonids', name: 'Leonids', start: [11, 6], end: [11, 30], peak: [11, 17], zhr: 15, speed: 71, ra: 10.1, dec: 22, parent: 'Comet Tempel-Tuttle', tip: 'Ultra-fast meteors best after midnight from the east' },
    { id: 'geminids', name: 'Geminids', start: [12, 4], end: [12, 20], peak: [12, 14], zhr: 120, speed: 35, ra: 7.5, dec: 33, parent: 'Asteroid 3200 Phaethon', tip: 'Year’s richest shower — bright, colorful meteors from evening through dawn' },
    { id: 'ursids', name: 'Ursids', start: [12, 17], end: [12, 26], peak: [12, 22], zhr: 10, speed: 33, ra: 14.5, dec: 76, parent: 'Comet 8P/Tuttle', tip: 'Solstice shower radiating from the Little Dipper' },
  ];

  function dayOfYearUTC(date) {
    const dt = date instanceof Date ? date : new Date(date);
    const start = Date.UTC(dt.getUTCFullYear(), 0, 1);
    return (dt.getTime() - start) / 86400000 + 1;
  }

  function mdToDoy(year, m, day) {
    const start = Date.UTC(year, 0, 1);
    return (Date.UTC(year, m - 1, day, 12) - start) / 86400000 + 1;
  }

  function cyclicDayDiff(a, b, yearDays) {
    let diff = b - a;
    if (diff > yearDays / 2) diff -= yearDays;
    if (diff < -yearDays / 2) diff += yearDays;
    return diff;
  }

  function meteorShowers(lat, lon, date) {
    const dt = date instanceof Date ? date : new Date(date);
    const d = toDays(dt);
    const year = dt.getUTCFullYear();
    const yearDays = (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) ? 366 : 365;
    const doy = dayOfYearUTC(dt);
    const out = [];
    for (const sh of SHOWERS) {
      const sDoy = mdToDoy(year, sh.start[0], sh.start[1]);
      const eDoy = mdToDoy(year, sh.end[0], sh.end[1]);
      const pDoy = mdToDoy(year, sh.peak[0], sh.peak[1]);
      const active = sDoy <= eDoy ? (doy >= sDoy && doy <= eDoy) : (doy >= sDoy || doy <= eDoy);
      const daysToPeak = cyclicDayDiff(doy, pDoy, yearDays);
      const peak = active && Math.abs(daysToPeak) <= 1.6;
      const upcoming = !active && daysToPeak > 0 && daysToPeak <= 45;
      if (!active && !upcoming) continue;
      const ae = raDecToAzEl(sh.ra * 15, sh.dec, lat, lon, d);
      out.push({
        id: sh.id, name: sh.name, kind: 'meteor',
        status: peak ? 'peak' : active ? 'active' : 'upcoming',
        daysToPeak: Math.round(daysToPeak),
        zhr: sh.zhr, speed: sh.speed, parent: sh.parent, tip: sh.tip,
        peakLabel: `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][sh.peak[0] - 1]} ${sh.peak[1]}`,
        az: ae.az, el: ae.el, dir: compassDir(ae.az),
      });
    }
    const rank = { peak: 0, active: 1, upcoming: 2 };
    out.sort((a, b) => rank[a.status] - rank[b.status] || Math.abs(a.daysToPeak) - Math.abs(b.daysToPeak) || b.zhr - a.zhr);
    return out;
  }

  function skySnapshot(lat, lon, date) {
    const dt = date instanceof Date ? date : new Date(date || Date.now());
    const d = toDays(dt);
    const sun = sunPosition(lat, lon, dt);
    const moon = moonPosition(lat, lon, dt, sun.lon);
    const planets = planetPositions(lat, lon, dt, sun.lon);
    const stars = {};
    for (const [id, st] of Object.entries(STARS)) {
      const ae = raDecToAzEl(st.ra * 15, st.dec, lat, lon, d);
      stars[id] = { id, ...st, az: ae.az, el: ae.el, dir: compassDir(ae.az) };
    }
    const constellations = CONSTELLATIONS.map((c) => {
      const segs = [];
      let sumAzSin = 0, sumAzCos = 0, sumEl = 0, visN = 0;
      const seen = new Set();
      for (const [aId, bId] of c.lines) {
        const a = stars[aId], b = stars[bId];
        if (!a || !b) continue;
        segs.push([a, b]);
        for (const s of [a, b]) {
          if (seen.has(s.id)) continue;
          seen.add(s.id);
          if (s.el > 0) {
            sumAzSin += Math.sin(s.az * D2R);
            sumAzCos += Math.cos(s.az * D2R);
            sumEl += s.el;
            visN++;
          }
        }
      }
      const centerAz = visN ? norm360(Math.atan2(sumAzSin, sumAzCos) * R2D) : 0;
      const centerEl = visN ? sumEl / visN : -90;
      return {
        id: c.id, name: c.name, note: c.note, kind: 'constellation',
        segs, visibleCount: visN, totalCount: seen.size,
        az: centerAz, el: centerEl, dir: compassDir(centerAz),
      };
    });
    const showers = meteorShowers(lat, lon, dt);
    const nextSun = nextSunCrossing(lat, lon, dt, -0.833);
    return { date: dt, lat, lon, sun, moon, planets, stars, constellations, showers, nextSun };
  }

  function fmtLocalClock(d) {
    if (!d) return '';
    try {
      return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    } catch (_) {
      return d.toISOString().slice(11, 16) + ' UTC';
    }
  }

  function buildBulletin(snap) {
    if (!snap) return { headline: '', items: [] };
    const { sun, moon, planets, constellations, showers, nextSun } = snap;
    const isDark = sun.phase.dark;
    const nextStr = nextSun ? `${nextSun.kind === 'sunset' ? 'Sunset' : 'Sunrise'} ~${fmtLocalClock(nextSun.time)}` : '';
    const headline = `${sun.phase.label}${nextStr ? ` · ${nextStr}` : ''}`;
    const items = [];

    // 1. Active / peak / upcoming meteor showers (top news item!)
    for (const sh of showers.slice(0, 2)) {
      const badge = sh.status === 'peak' ? 'PEAK NOW' : sh.status === 'active' ? 'ACTIVE SHOWER' : `IN ${sh.daysToPeak}D`;
      const tone = sh.status === 'peak' ? 'alert' : sh.status === 'active' ? 'meteor' : 'dim';
      const where = sh.el >= 5
        ? `Radiant ${sh.dir} · ${Math.round(sh.el)}° up`
        : (sh.status === 'upcoming' ? `Peaks ${sh.peakLabel}` : `Radiant below horizon (${sh.dir}) — rises later`);
      const body = sh.status === 'upcoming'
        ? `Up to ~${sh.zhr}/hr · ${sh.tip}.`
        : `Up to ~${sh.zhr}/hr (${sh.speed} km/s) · ${where}. ${sh.tip}.`;
      items.push({
        id: `sh-${sh.id}`, badge, tone, title: `${sh.name} Meteor Shower`, body,
        az: sh.az, el: sh.el, aimable: sh.status !== 'upcoming' && sh.el >= 2,
      });
    }

    // 2. Moon report
    if (moon.el >= 0) {
      items.push({
        id: 'moon', badge: `${moon.illumPct}% LIT`, tone: 'moon',
        title: `Moon · ${moon.phaseName}`,
        body: `Visible ${moon.dir} at ${Math.round(moon.el)}° elevation.${moon.illumPct > 70 && isDark ? ' Bright moonlight may wash out faint meteors.' : ''}`,
        az: moon.az, el: moon.el, aimable: true,
      });
    } else {
      items.push({
        id: 'moon', badge: 'DARK SKIES', tone: 'moon',
        title: `Moon below horizon (${moon.phaseName})`,
        body: `${moon.illumPct}% lit — absent from the sky right now, great contrast for stars & meteors.`,
        az: moon.az, el: moon.el, aimable: false,
      });
    }

    // 3. Bright visible planets
    const visPlanets = planets
      .filter((p) => p.el >= 4 && p.clearOfSun)
      .sort((a, b) => b.el - a.el);
    for (const p of visPlanets.slice(0, 4)) {
      const visNote = !isDark && p.id !== 'venus' ? 'Visible after sunset · ' : '';
      items.push({
        id: `pl-${p.id}`, badge: 'PLANET', tone: 'planet',
        title: `${p.name} · ${p.dir} (${Math.round(p.el)}° up)`,
        body: `${visNote}${p.note}.`,
        az: p.az, el: p.el, aimable: true, color: p.color,
      });
    }

    // 4. Sun (when up)
    if (sun.el >= -1) {
      items.push({
        id: 'sun', badge: 'LIVE', tone: 'sun',
        title: `Sun · ${sun.dir} (${Math.round(Math.max(0, sun.el))}° up)`,
        body: sun.el < 8 ? 'Low on the horizon — golden hour lighting.' : `${nextStr ? `${nextStr}. ` : ''}Stars & planets appear automatically as twilight falls.`,
        az: sun.az, el: sun.el, aimable: true,
      });
    }

    // 5. High visible constellations right now
    const visConst = constellations
      .filter((c) => c.el >= 18 && c.visibleCount >= 3)
      .sort((a, b) => b.el - a.el);
    for (const c of visConst.slice(0, 2)) {
      items.push({
        id: `co-${c.id}`, badge: isDark ? 'OVERHEAD' : 'TONIGHT', tone: 'star',
        title: `${c.name} · ${c.dir} (${Math.round(c.el)}° up)`,
        body: `${c.note}.`,
        az: c.az, el: c.el, aimable: true,
      });
    }

    // 6. Brightest standalone star / cluster high up (Sirius or Pleiades)
    const favBeacons = ['sirius', 'pleiades', 'vega', 'capella', 'arcturus']
      .map((k) => snap.stars[k])
      .filter((s) => s && s.el >= 16)
      .sort((a, b) => a.mag - b.mag);
    if (favBeacons.length) {
      const b = favBeacons[0];
      items.push({
        id: `st-${b.id}`, badge: b.cluster ? 'CLUSTER' : 'BRIGHT STAR', tone: 'star',
        title: `${b.name} · ${b.dir} (${Math.round(b.el)}° up)`,
        body: `${b.tip}.`,
        az: b.az, el: b.el, aimable: true,
      });
    }

    return { headline, isDark, items };
  }

  return {
    toDays, obliquity, gmstDeg, compassDir, eclipticToRaDec, raDecToAzEl,
    sunPosition, moonPosition, planetPositions, meteorShowers,
    skySnapshot, buildBulletin, STARS, CONSTELLATIONS, SHOWERS,
  };
}));
