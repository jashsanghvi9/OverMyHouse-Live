'use strict';
/* Pure chase-camera math & aircraft lookup for the experimental Tail View (zero DOM / zero MapLibre calls).
 *
 * Conventions:
 * - Headings / bearings: compass degrees [0, 360), 0 = true North, 90 = East.
 * - Body-frame offsets (metres from aircraft mid-fuselage GPS reference):
 *     forwardM (+ toward nose, - toward tail)
 *     rightM   (+ toward starboard/right wing, - toward port/left wing)
 *     upM      (+ above fuselage centerline)
 * - Aviation pitch (deg): + nose up above horizon, - nose down below horizon (clamped -15..+20).
 * - MapLibre camera pitch (deg): 0 = looking straight down (nadir), 90 = level horizon,
 *     > 90 = looking above horizon. With 3D terrain, MapLibre GL JS v5 drops near terrain tiles
 *     and shows stretched vertical tile skirts once the pitch passes ~85 deg, so the camera pitch
 *     is capped at MAX_MAPLIBRE_PITCH_DEG (84). The uncapped pitch is returned as desiredPitch so
 *     the 3D plane overlay can keep the aircraft's real climb attitude relative to the horizon.
 * - Roll / bank (deg): + right wing down (right turn), - left wing down (left turn), clamped -35..+35.
 *     Matches MapLibre GL JS v5 roll sign (positive roll rotates the scene CCW via rotateZ(-roll),
 *     tilting the horizon CCW during a right bank; visually verify on live map in Task 3).
 * - Field elevation: fieldElevM / fieldElevFt defaults to 0 m MSL when omitted; callers rendering
 *     on-ground views should pass local airport/terrain elevation so the camera sits above terrain.
 */
(function (root) {
  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;
  const FT_TO_M = 0.3048;
  const KT_TO_MS = 0.514444;
  const FPM_TO_MS = 0.00508;
  const GRAVITY = 9.80665;
  const EARTH_RADIUS_M = 6378137;
  const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * EARTH_RADIUS_M;
  const M_PER_DEG_LAT = 111320;
  const MAX_MERCATOR_LAT = 85.051129;

  const MIN_AVIATION_PITCH_DEG = -15;
  const MAX_AVIATION_PITCH_DEG = 20;
  const AIRBORNE_NOSE_UP_DEG = 2.5;
  const MIN_MAPLIBRE_PITCH_DEG = 0;
  // Terrain-safe ceiling: 85 deg already shows skirts at ~10,000 ft on steep climbs (real-GPU check).
  const MAX_MAPLIBRE_PITCH_DEG = 84;
  const MAX_UNCLAMPED_PITCH_DEG = 110;
  const MAX_BANK_DEG = 35;
  const DEFAULT_BANK_EMA_ALPHA = 0.25;

  // MapLibre v5 camera projection defaults (matches Transform defaults: 512 px tile, ~36.87 deg vertical FOV)
  const DEFAULT_FOV_DEG = 36.86989764584402;
  const DEFAULT_VIEWPORT_HEIGHT = 720;
  const DEFAULT_TILE_SIZE = 512;
  const HORIZON_LOOK_DIST_M = 10000;
  const MIN_LOOK_DIST_M = 25;
  const MAX_LOOK_DIST_M = 200000;
  const MIN_AGL_M = 1.0;

  // Size classes scale physical body offsets relative to a standard narrowbody reference (~38 m length).
  // groundBaseM is the approximate fuselage-centerline height above runway tarmac when on the ground.
  const SIZE_CLASSES = Object.freeze({
    light:    Object.freeze({ scale: 0.30, groundBaseM: 1.8 }),
    regional: Object.freeze({ scale: 0.75, groundBaseM: 3.0 }),
    narrow:   Object.freeze({ scale: 1.00, groundBaseM: 3.8 }),
    wide:     Object.freeze({ scale: 1.65, groundBaseM: 5.5 }),
    super:    Object.freeze({ scale: 1.95, groundBaseM: 6.5 }),
  });

  // Base offsets for a 1.0x narrowbody airliner (e.g. A320 / B737-800: ~38 m long, ~12 m tail height).
  // Linear distances (forwardM, rightM, upM) scale with size class; angular offsets stay fixed.
  const BASE_MOUNTS = Object.freeze({
    tail: Object.freeze({
      forwardM: -18.0,
      rightM: 0.0,
      upM: 9.5,
      pitchOffsetDeg: -10.0,
      headingOffsetDeg: 0.0,
    }),
  });

  const DEFAULT_MOUNT = 'tail';
  const DEFAULT_SIZE_CLASS = 'narrow';
  const MOUNT_NAMES = Object.freeze(Object.keys(BASE_MOUNTS));

  // Explicit ICAO typecode sets for size classes outside the 4 named cockpit families.
  const SUPER_CODES = new Set(['A388', 'A380', 'A225']);
  const WIDE_CODES = new Set([
    'B741', 'B742', 'B743', 'B744', 'B748', 'B74R', 'B74S',
    'B762', 'B763', 'B764',
    'B788', 'B789', 'B78X',
    'A306', 'A30B', 'A310',
    'A332', 'A333', 'A337', 'A338', 'A339',
    'A342', 'A343', 'A345', 'A346',
    'A359', 'A35K',
    'MD11', 'DC10', 'L101', 'C17', 'C5M', 'KC46', 'K35R', 'IL76', 'IL96', 'A124',
  ]);
  const NARROW_CODES = new Set([
    'B712', 'B721', 'B722', 'B752', 'B753',
    'BCS1', 'BCS3',
    'MD80', 'MD81', 'MD82', 'MD83', 'MD87', 'MD88', 'MD90',
    'C919', 'P8',
  ]);
  const REGIONAL_CODES = new Set([
    'E120', 'E135', 'E145', 'E170', 'E75S', 'E75L', 'E190', 'E195', 'E290', 'E295',
    'CRJ1', 'CRJ2', 'CRJ7', 'CRJ9', 'CRJX',
    'DH8A', 'DH8B', 'DH8C', 'DH8D',
    'AT42', 'AT43', 'AT45', 'AT72', 'AT75', 'AT76',
    'SF34', 'SB20', 'B190', 'C130', 'C30J',
    'GLEX', 'GL5T', 'GL7T', 'GLF4', 'GLF5', 'GLF6', 'GA5C', 'GA6C',
    'FA7X', 'FA8X', 'F900',
  ]);
  const LIGHT_CODES = new Set([
    // Light / midsize business jets
    'C25A', 'C25B', 'C25C', 'C25M', 'C500', 'C501', 'C510', 'C525', 'C550', 'C560',
    'C56X', 'C650', 'C680', 'C68A', 'C700', 'C750',
    'CL30', 'CL35', 'CL60',
    'GLF2', 'GLF3', 'G150', 'G280',
    'E50P', 'E55P', 'E545', 'E550',
    'LJ31', 'LJ35', 'LJ40', 'LJ45', 'LJ60', 'LJ75',
    'H25B', 'H25C', 'HA4T', 'BE40', 'PRM1',
    'FA10', 'FA20', 'FA50', 'F2TH',
    'HDJT', 'SF50', 'PC24', 'EA50',
    // GA pistons & turboprops
    'C150', 'C152', 'C162', 'C170', 'C172', 'C177', 'C180', 'C182', 'C185',
    'C206', 'C208', 'C210', 'C310', 'C340', 'C402', 'C414', 'C421', 'C441',
    'SR20', 'SR22', 'S22T',
    'P28A', 'P28B', 'P28R', 'P28T', 'PA18', 'PA28', 'PA32', 'P32R', 'PA34', 'PA44', 'PA46', 'P46T',
    'BE23', 'BE33', 'BE35', 'BE36', 'BE55', 'BE58', 'BE76', 'BE9L', 'BE20', 'B350',
    'PC12', 'TBM7', 'TBM8', 'TBM9',
    'DA20', 'DA40', 'DA42', 'DA62',
    'M20P', 'M20T',
    'RV4', 'RV6', 'RV7', 'RV8', 'RV10', 'RV12', 'RV14',
    'AA5', 'LNC4', 'COL3', 'COL4', 'P180', 'SW4', 'DHC6',
    // Helicopters
    'R22', 'R44', 'R66',
    'B06', 'B206', 'B407', 'B412', 'B429', 'B505', 'B212', 'B222', 'B47G',
    'AS50', 'AS55', 'EC30', 'EC35', 'EC45', 'H125', 'H130', 'H135', 'H145', 'H160', 'BK17',
    'A109', 'A119', 'A139', 'S76', 'S92', 'H60', 'UH60',
    'MD52', 'MD60', 'EXPL', 'CH47', 'V22',
    // Trainers & tactical jets
    'T38', 'T6', 'T45', 'F16', 'F18', 'F18H', 'F18S', 'F35',
  ]);

  // Helicopter ICAO typecodes (rotorcraft). Includes the helicopter codes in LIGHT_CODES plus common
  // ADS-B aliases (EC135/EC145/AS350/AW139/...). MD90 is deliberately excluded: it is the MD-90 airliner.
  const HELI_CODES = new Set([
    'R22', 'R44', 'R66',
    'B06', 'B105', 'B205', 'B206', 'B212', 'B214', 'B222', 'B407', 'B412', 'B429', 'B430', 'B47G', 'B505', 'B525',
    'AS50', 'AS55', 'AS65', 'AS350', 'AS355', 'AS365',
    'EC20', 'EC25', 'EC30', 'EC35', 'EC45', 'EC55', 'EC75', 'EC120', 'EC130', 'EC135', 'EC145', 'EC155', 'EC175', 'EC225',
    'H125', 'H130', 'H135', 'H145', 'H155', 'H160', 'H175', 'H215', 'H225',
    'BK17', 'A109', 'A119', 'A139', 'A169', 'A189', 'AW09', 'AW109', 'AW119', 'AW139', 'AW169', 'AW189',
    'S61', 'S64', 'S70', 'S76', 'S92', 'H60', 'UH60', 'UH1', 'OH58', 'AH64',
    'MD52', 'MD60', 'MD500', 'MD520', 'MD600', 'EXPL', 'CH47', 'V22', 'KMAX', 'G2CA', 'CABR',
  ]);

  function normCode(v) {
    return typeof v === 'string' ? v.trim().toUpperCase() : '';
  }

  /**
   * True when an aircraft is a rotorcraft: ADS-B emitter category A7, server kind 'heli',
   * or a helicopter ICAO typecode (case-insensitive, trimmed).
   */
  function isHelicopter(input) {
    if (typeof input === 'string') return HELI_CODES.has(normCode(input));
    if (!input || typeof input !== 'object') return false;
    if (normCode(input.category) === 'A7') return true;
    if (typeof input.kind === 'string' && input.kind.trim().toLowerCase() === 'heli') return true;
    const code = input.typecode !== undefined ? input.typecode : input.type;
    return HELI_CODES.has(normCode(code));
  }

  const A320_CODES = new Set(['A318', 'A319', 'A320', 'A321', 'A19N', 'A20N', 'A21N']);

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function finiteNum(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function roundTo(v, decimals) {
    const p = Math.pow(10, decimals);
    const r = Math.round(v * p) / p;
    return r === 0 ? 0 : r;
  }

  /** Normalize any heading/bearing angle to [0, 360) with no -0. */
  function normalizeHeading(deg) {
    const n = finiteNum(deg);
    if (n === null) return 0;
    const r = ((n % 360) + 360) % 360;
    return r === 0 ? 0 : r;
  }

  /** Shortest signed angular difference (toDeg - fromDeg) in (-180, +180]. */
  function angleDeltaDeg(fromDeg, toDeg) {
    const a = normalizeHeading(fromDeg);
    const b = normalizeHeading(toDeg);
    let d = ((b - a + 540) % 360) - 180;
    if (d === -180) d = 180;
    return d === 0 ? 0 : d;
  }

  /** Wrap longitude to [-180, 180] across the antimeridian. */
  function wrapLon(lon) {
    let l = ((lon + 180) % 360 + 360) % 360 - 180;
    if (l === -180 && lon > 0) l = 180;
    return l === 0 ? 0 : l;
  }

  /**
   * Look up cockpit family & airframe size class from an ICAO aircraft typecode.
   * Families: 'a380' | 'b777' | 'b737' | 'a320' | 'generic'
   * Size classes: 'super' | 'wide' | 'narrow' | 'regional' | 'light'
   */
  function lookupAircraft(typecode) {
    const code = typeof typecode === 'string' ? typecode.trim().toUpperCase() : '';
    if (!code) {
      return { typecode: '', family: 'generic', sizeClass: DEFAULT_SIZE_CLASS };
    }
    // Official ICAO code is A388; accept informal 'A380' alias as well.
    if (code === 'A388' || code === 'A380') {
      return { typecode: code, family: 'a380', sizeClass: 'super' };
    }
    // Official ICAO codes: B772/B773/B77L/B77W/B778/B779; B777/B77F/B77X kept as informal aliases.
    if (/^B77[237FLW89X]$/.test(code)) {
      return { typecode: code, family: 'b777', sizeClass: 'wide' };
    }
    if (/^B73[1-9]$/.test(code) || /^B3[789X]M$/.test(code)) {
      return { typecode: code, family: 'b737', sizeClass: 'narrow' };
    }
    if (A320_CODES.has(code)) {
      return { typecode: code, family: 'a320', sizeClass: 'narrow' };
    }
    let sizeClass = DEFAULT_SIZE_CLASS;
    if (SUPER_CODES.has(code)) sizeClass = 'super';
    else if (WIDE_CODES.has(code)) sizeClass = 'wide';
    else if (NARROW_CODES.has(code)) sizeClass = 'narrow';
    else if (REGIONAL_CODES.has(code)) sizeClass = 'regional';
    else if (LIGHT_CODES.has(code)) sizeClass = 'light';
    return { typecode: code, family: 'generic', sizeClass };
  }

  /** Tail View has a single camera mount: always 'tail' (any legacy mount name maps to it). */
  function normalizeMount() {
    return DEFAULT_MOUNT;
  }

  /**
   * Return scaled Tail-camera offsets (the mount argument is ignored; always 'tail') and
   * either a size class ('light' | 'regional' | 'narrow' | 'wide' | 'super') or an ICAO typecode.
   */
  function getMountOffset(mount, sizeClassOrTypecode) {
    const m = normalizeMount();
    const base = BASE_MOUNTS[m];
    let sizeClass = DEFAULT_SIZE_CLASS;
    if (typeof sizeClassOrTypecode === 'string' && sizeClassOrTypecode.trim()) {
      const lower = sizeClassOrTypecode.trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(SIZE_CLASSES, lower)) {
        sizeClass = lower;
      } else {
        sizeClass = lookupAircraft(sizeClassOrTypecode).sizeClass;
      }
    }
    const spec = SIZE_CLASSES[sizeClass];
    return {
      mount: m,
      sizeClass,
      scale: spec.scale,
      groundBaseM: spec.groundBaseM,
      forwardM: roundTo(base.forwardM * spec.scale, 3),
      rightM: roundTo(base.rightM * spec.scale, 3),
      upM: roundTo(base.upM * spec.scale, 3),
      pitchOffsetDeg: base.pitchOffsetDeg,
      headingOffsetDeg: base.headingOffsetDeg,
    };
  }

  /**
   * Tail View chase-camera offset for the helicopter mesh (real metres, independent of size class).
   * Elevated rear-quarter (above, behind and slightly to starboard) so the tapered tail boom,
   * horizontal stabiliser, vertical fin and tail rotor project out past the cabin instead of
   * hiding directly behind it, and the rotor disc is seen from above as an ellipse.
   * landscape*: desktop / landscape framing. portrait*: narrow portrait phones, where the
   * horizontal field of view is much narrower, so the camera pulls back to keep the full rotor
   * disc, tail boom, skids and tail rotor inside the frame. Aspects in between blend linearly.
   */
  const HELI_TAIL_CAMERA = Object.freeze({
    landscapeAspect: 1.30,
    portraitAspect: 0.50,
    landscape: Object.freeze({ backM: 20.0, rightM: 8.5, upM: 10.5 }),
    portrait: Object.freeze({ backM: 31.0, rightM: 12.0, upM: 14.5 }),
    aimAt: Object.freeze([0, -1.3, 0.9]),
  });

  function helicopterTailOffset(sizeKey, aspect) {
    const spec = SIZE_CLASSES[sizeKey] || SIZE_CLASSES.light;
    const a = (typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0) ? aspect : HELI_TAIL_CAMERA.landscapeAspect;
    const lo = HELI_TAIL_CAMERA.portraitAspect, hi = HELI_TAIL_CAMERA.landscapeAspect;
    const t = clamp((a - lo) / (hi - lo), 0, 1); // 0 = portrait, 1 = landscape
    const L = HELI_TAIL_CAMERA.landscape, Pp = HELI_TAIL_CAMERA.portrait;
    const mix = (k) => Pp[k] + (L[k] - Pp[k]) * t;
    const backM = mix('backM'), rightM = mix('rightM'), upM = mix('upM');
    // Aim the overlay camera at the middle of the airframe (cabin + boom) so the helicopter stays centred.
    const aim = HELI_TAIL_CAMERA.aimAt;
    const dx = aim[0] - rightM, dy = aim[1] - (-backM), dz = aim[2] - upM;
    const horiz = Math.hypot(dx, dy);
    return {
      mount: DEFAULT_MOUNT,
      sizeClass: sizeKey,
      variant: 'helicopter',
      scale: spec.scale,
      groundBaseM: spec.groundBaseM,
      forwardM: roundTo(-backM, 3),
      rightM: roundTo(rightM, 3),
      upM: roundTo(upM, 3),
      pitchOffsetDeg: roundTo(Math.atan2(dz, horiz) / D2R, 3),
      headingOffsetDeg: roundTo(Math.atan2(dx, dy) / D2R, 3),
      aspect: roundTo(a, 4),
    };
  }

  /**
   * Compute aviation pitch (deg above/below horizon) from vertical rate (fpm) and groundspeed (kt).
   * Adds ~2.5 deg airborne nose-up attitude and clamps to [-15, +20]; returns 0 on the ground.
   */
  function computePitchDeg(opts) {
    const o = opts || {};
    if (o.ground) return 0;
    const explicit = finiteNum(o.pitch !== undefined ? o.pitch : o.pitchDeg);
    if (explicit !== null) return clamp(explicit, MIN_AVIATION_PITCH_DEG, MAX_AVIATION_PITCH_DEG);
    const vrate = finiteNum(o.vrate !== undefined ? o.vrate : o.vrateFpm);
    const gs = finiteNum(o.gs !== undefined ? o.gs : o.gsKt);
    if (vrate === null || gs === null || gs <= 1) return 0;
    const fpaDeg = Math.atan2(vrate * FPM_TO_MS, gs * KT_TO_MS) * R2D;
    return clamp(fpaDeg + AIRBORNE_NOSE_UP_DEG, MIN_AVIATION_PITCH_DEG, MAX_AVIATION_PITCH_DEG);
  }

  /**
   * Estimate coordinated-turn bank angle (deg, + right / - left) from track change over dtSec.
   * Handles 359 -> 0 wraparound, EMA smoothing, +/-35 deg clamp, and 0 on the ground.
   */
  function computeBankDeg(opts) {
    const o = opts || {};
    if (o.ground) return 0;
    const prevBank = finiteNum(o.prevBank);
    const dtSec = finiteNum(o.dtSec);
    const gs = finiteNum(o.gs !== undefined ? o.gs : o.gsKt);
    const prevTrack = finiteNum(o.prevTrack);
    const track = finiteNum(o.track);
    if (dtSec === null || dtSec <= 0 || gs === null || gs <= 0 || prevTrack === null || track === null) {
      return prevBank !== null ? clamp(prevBank, -MAX_BANK_DEG, MAX_BANK_DEG) : 0;
    }
    const dTrackDeg = angleDeltaDeg(prevTrack, track);
    const omega = (dTrackDeg * D2R) / dtSec;
    const vMs = gs * KT_TO_MS;
    const rawBank = clamp(Math.atan((vMs * omega) / GRAVITY) * R2D, -MAX_BANK_DEG, MAX_BANK_DEG);
    if (prevBank === null) return rawBank;
    const alphaRaw = finiteNum(o.alpha);
    const alpha = alphaRaw !== null ? clamp(alphaRaw, 0, 1) : DEFAULT_BANK_EMA_ALPHA;
    return clamp(prevBank + alpha * (rawBank - prevBank), -MAX_BANK_DEG, MAX_BANK_DEG);
  }

  /** Offset a WGS84 lat/lon/altM point by local body-frame (forwardM, rightM, upM) at heading & aviation pitch. */
  function offsetPosition(lat, lon, altM, headingDeg, aviationPitchDeg, offset) {
    const hdgRad = normalizeHeading(headingDeg) * D2R;
    const pitchRad = (finiteNum(aviationPitchDeg) || 0) * D2R;
    const fwd = offset.forwardM || 0;
    const right = offset.rightM || 0;
    const up = offset.upM || 0;

    // Rotate (forward, up) in the aircraft longitudinal symmetry plane by pitch (+ nose up)
    const horizForward = fwd * Math.cos(pitchRad) - up * Math.sin(pitchRad);
    const vertUp = fwd * Math.sin(pitchRad) + up * Math.cos(pitchRad);

    // Rotate horizontal body axes into local East/North by true heading (0 = N, 90 = E)
    const dEast = horizForward * Math.sin(hdgRad) + right * Math.cos(hdgRad);
    const dNorth = horizForward * Math.cos(hdgRad) - right * Math.sin(hdgRad);

    const cosLat = Math.max(1e-6, Math.cos(lat * D2R));
    const camLat = clamp(lat + dNorth / M_PER_DEG_LAT, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
    const camLon = wrapLon(lon + dEast / (M_PER_DEG_LAT * cosLat));
    return { lat: camLat, lon: camLon, altM: altM + vertUp };
  }

  /**
   * Project MapLibre look-at center & zoom from camera eye (lat, lon, altM), ground elevation,
   * compass bearing, and MapLibre pitch (0 = nadir, 90 = horizon, > 90 = skyward).
   * Matches MapLibre GL JS v5 Transform.calculateCenterFromCameraLngLatAlt geometry.
   */
  function cameraEyeToMapLibreCenterZoom(camLat, camLon, camAltM, groundElevM, bearingDeg, mapPitchDeg, opts) {
    const o = opts || {};
    const fovDeg = finiteNum(o.fovDeg) || DEFAULT_FOV_DEG;
    const viewportHeight = finiteNum(o.viewportHeight) || DEFAULT_VIEWPORT_HEIGHT;
    const tileSize = finiteNum(o.tileSize) || DEFAULT_TILE_SIZE;

    const pitchRad = mapPitchDeg * D2R;
    const bearingRad = bearingDeg * D2R;
    // Vertical component of camera look vector: -cos(pitch) (< 0 looking down, 0 horizon, > 0 looking up)
    const vz = -Math.cos(pitchRad);
    const dz = camAltM - groundElevM;

    let distM;
    if (vz < -0.1 && dz > 0) {
      distM = clamp(-dz / vz, MIN_LOOK_DIST_M, MAX_LOOK_DIST_M);
    } else {
      distM = HORIZON_LOOK_DIST_M;
    }
    // Always derive look-at elevation from the actual (possibly clamped) ray distance so
    // center/elevation/zoom remain geometrically consistent with cameraLngLat/altitude.
    const elevation = camAltM + distM * vz;

    const horizM = distM * Math.sin(pitchRad);
    const dEast = horizM * Math.sin(bearingRad);
    const dNorth = horizM * Math.cos(bearingRad);

    const cosLat = Math.max(1e-6, Math.cos(camLat * D2R));
    const centerLat = clamp(camLat + dNorth / M_PER_DEG_LAT, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
    const centerLon = wrapLon(camLon + dEast / (M_PER_DEG_LAT * cosLat));

    const centerCosLat = Math.max(1e-6, Math.cos(centerLat * D2R));
    const metersPerWorld = EARTH_CIRCUMFERENCE_M * centerCosLat;
    const mercatorDist = distM / metersPerWorld;
    const rawZoom = Math.log2((viewportHeight / 2) / Math.tan((fovDeg * D2R) / 2) / mercatorDist / tileSize);
    const zoom = clamp(Number.isFinite(rawZoom) ? rawZoom : 12, 0, 22);

    return {
      center: [centerLon, centerLat],
      elevation: roundTo(elevation, 3),
      zoom: roundTo(zoom, 4),
      distanceToCenterM: roundTo(distM, 2),
    };
  }

  function resolveFieldElevationM(input) {
    const m = finiteNum(input.fieldElevM);
    if (m !== null) return m;
    const ft = finiteNum(input.fieldElevFt);
    if (ft !== null) return ft * FT_TO_M;
    return 0;
  }

  function isGroundString(v) {
    return typeof v === 'string' && v.trim().toLowerCase() === 'ground';
  }

  /**
   * Compute a MapLibre GL JS v5 Tail-view chase camera from aircraft telemetry.
   *
   * Inputs:
   * - lat, lon (deg, required)
   * - altitude / alt / altitudeFt / alt_baro / alt_geom (ft, or 'ground'), or altitudeM (m)
   * - lastKnownAltM / lastKnownAltFt (optional fallback when airborne altitude drops out)
   * - ground (boolean, optional)
   * - fieldElevM / fieldElevFt (optional runway/terrain elevation MSL; defaults to 0 m MSL —
   *     callers should pass local airport/terrain elevation for ground views)
   * - track (true deg, primary) or heading (deg, fallback)
   * - pitch / pitchDeg (optional aviation pitch deg, + nose up), or vrate (fpm) + gs (kt)
   * - roll / rollDeg (optional bank deg, + right wing down, forced 0 on ground)
   * - mount (ignored: Tail View is always used)
   * - type / typecode (optional ICAO typecode for cockpit family & size class)
   * - sizeClass (optional override: 'light' | 'regional' | 'narrow' | 'wide' | 'super')
   *
   * Returns null if lat or lon is missing/non-finite.
   */
  function computeCamera(input) {
    if (!input || typeof input !== 'object') return null;
    const lat = finiteNum(input.lat);
    const lon = finiteNum(input.lon);
    if (lat === null || lon === null || lat < -90 || lat > 90) return null;

    const ac = lookupAircraft(input.typecode !== undefined ? input.typecode : input.type);
    const sizeKey = (typeof input.sizeClass === 'string' && Object.prototype.hasOwnProperty.call(SIZE_CLASSES, input.sizeClass.trim().toLowerCase()))
      ? input.sizeClass.trim().toLowerCase()
      : ac.sizeClass;
    const heli = isHelicopter({ typecode: ac.typecode, category: input.category, kind: input.kind });
    const aircraft = { typecode: ac.typecode, family: ac.family, sizeClass: sizeKey, variant: heli ? 'helicopter' : 'fixed-wing' };
    const offset = heli ? helicopterTailOffset(sizeKey, finiteNum(input.viewportAspect) || undefined) : getMountOffset(input.mount, sizeKey);
    const fieldElevM = resolveFieldElevationM(input);

    // Determine ground status & aircraft reference altitude (metres MSL)
    const rawGroundFlag = Boolean(input.ground)
      || isGroundString(input.altitude)
      || isGroundString(input.alt)
      || isGroundString(input.alt_baro);

    let refAltM = null;
    let altitudeSource = 'fallback';
    let altitudeMissing = false;
    if (rawGroundFlag) {
      refAltM = fieldElevM + offset.groundBaseM;
      altitudeSource = 'ground';
    } else {
      const explicitM = finiteNum(input.altitudeM);
      const geomFt = finiteNum(input.alt_geom !== undefined ? input.alt_geom : input.altGeomFt);
      const baroFt = finiteNum(input.alt_baro !== undefined ? input.alt_baro : input.altBaroFt);
      const genericFt = finiteNum(
        input.altitudeFt !== undefined ? input.altitudeFt
          : (input.altitude !== undefined ? input.altitude : input.alt)
      );
      const lastKnownM = finiteNum(input.lastKnownAltM);
      const lastKnownFt = finiteNum(input.lastKnownAltFt);

      if (explicitM !== null) {
        refAltM = explicitM;
        altitudeSource = 'meters';
      } else if (geomFt !== null) {
        refAltM = geomFt * FT_TO_M;
        altitudeSource = 'geom';
      } else if (baroFt !== null) {
        refAltM = baroFt * FT_TO_M;
        altitudeSource = 'baro';
      } else if (genericFt !== null) {
        refAltM = genericFt * FT_TO_M;
        altitudeSource = 'alt';
      } else if (lastKnownM !== null) {
        refAltM = lastKnownM;
        altitudeSource = 'lastKnown';
      } else if (lastKnownFt !== null) {
        refAltM = lastKnownFt * FT_TO_M;
        altitudeSource = 'lastKnown';
      } else {
        refAltM = fieldElevM + offset.groundBaseM;
        altitudeSource = 'fallback';
        altitudeMissing = true;
      }
    }

    const onGround = rawGroundFlag;
    const trackNum = finiteNum(input.track);
    const headingNum = finiteNum(input.heading);
    const aircraftHeading = normalizeHeading(trackNum !== null ? trackNum : (headingNum !== null ? headingNum : 0));

    const aviationPitchDeg = computePitchDeg({
      ground: onGround,
      pitch: input.pitch !== undefined ? input.pitch : input.pitchDeg,
      vrate: input.vrate !== undefined ? input.vrate : input.vrateFpm,
      gs: input.gs !== undefined ? input.gs : input.gsKt,
    });

    const rawRoll = finiteNum(input.roll !== undefined ? input.roll : input.rollDeg);
    const roll = onGround ? 0 : (rawRoll !== null ? clamp(rawRoll, -MAX_BANK_DEG, MAX_BANK_DEG) : 0);

    const eye = offsetPosition(lat, lon, refAltM, aircraftHeading, aviationPitchDeg, offset);
    const camAltM = Math.max(fieldElevM + MIN_AGL_M, eye.altM);

    const bearing = normalizeHeading(aircraftHeading + offset.headingOffsetDeg);
    const desiredPitch = clamp(90 + aviationPitchDeg + offset.pitchOffsetDeg, MIN_MAPLIBRE_PITCH_DEG, MAX_UNCLAMPED_PITCH_DEG);
    const mapPitch = Math.min(desiredPitch, MAX_MAPLIBRE_PITCH_DEG);

    const proj = cameraEyeToMapLibreCenterZoom(
      eye.lat,
      eye.lon,
      camAltM,
      fieldElevM,
      bearing,
      mapPitch,
      input,
    );

    return {
      // Standard MapLibre CameraOptions
      center: proj.center,
      elevation: proj.elevation,
      zoom: proj.zoom,
      bearing: roundTo(bearing, 4),
      pitch: roundTo(mapPitch, 4),
      // Pitch the camera would have without the terrain cap, and how much the cap tilted it down.
      desiredPitch: roundTo(desiredPitch, 4),
      pitchClampDeg: roundTo(desiredPitch - mapPitch, 4),
      roll: roundTo(roll, 4),
      // Camera eye pose for MapLibre v5 calculateCameraOptionsFromCameraLngLatAltRotation
      cameraLngLat: [eye.lon, eye.lat],
      altitude: roundTo(camAltM, 3),
      distanceToCenterM: proj.distanceToCenterM,
      // Metadata
      mount: offset.mount,
      aircraft,
      offset,
      aviationPitchDeg: roundTo(aviationPitchDeg, 4),
      onGround,
      altitudeSource,
      altitudeMissing,
    };
  }

  const api = {
    FT_TO_M,
    KT_TO_MS,
    FPM_TO_MS,
    SIZE_CLASSES,
    BASE_MOUNTS,
    MOUNT_NAMES,
    DEFAULT_MOUNT,
    DEFAULT_SIZE_CLASS,
    normalizeHeading,
    angleDeltaDeg,
    lookupAircraft,
    HELI_CODES,
    isHelicopter,
    HELI_TAIL_CAMERA,
    helicopterTailOffset,
    normalizeMount,
    getMountOffset,
    computePitchDeg,
    computeBankDeg,
    offsetPosition,
    computeCamera,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CockpitMath = api;
})(typeof self !== 'undefined' ? self : this);
