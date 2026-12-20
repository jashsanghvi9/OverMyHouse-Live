// Run: node tests/cockpitmath.test.js
'use strict';
const assert = require('assert');
const C = require('../static/cockpitmath.js');

const near = (a, b, tol, msg) => assert(Math.abs(a - b) <= tol, `${msg}: got ${a}, expected ${b} (±${tol})`);

// 1. ICAO typecode -> cockpit family & size class lookup
{
  // A380 family -> super
  for (const code of ['A388', 'A380', 'a388', ' A388 ']) {
    const r = C.lookupAircraft(code);
    assert.strictEqual(r.family, 'a380', `${code} family`);
    assert.strictEqual(r.sizeClass, 'super', `${code} sizeClass`);
  }

  // Boeing 777 family -> wide
  for (const code of ['B772', 'B773', 'B77L', 'B77W', 'B778', 'B779', 'B77X', 'B77F', 'b77w']) {
    const r = C.lookupAircraft(code);
    assert.strictEqual(r.family, 'b777', `${code} family`);
    assert.strictEqual(r.sizeClass, 'wide', `${code} sizeClass`);
  }

  // Boeing 737 Classic / NG / MAX -> narrow
  for (const code of ['B731', 'B733', 'B737', 'B738', 'B739', 'B37M', 'B38M', 'B39M', 'B3XM', ' b38m ']) {
    const r = C.lookupAircraft(code);
    assert.strictEqual(r.family, 'b737', `${code} family`);
    assert.strictEqual(r.sizeClass, 'narrow', `${code} sizeClass`);
  }

  // Airbus A320 ceo / neo family -> narrow
  for (const code of ['A318', 'A319', 'A320', 'A321', 'A19N', 'A20N', 'A21N', 'a20n']) {
    const r = C.lookupAircraft(code);
    assert.strictEqual(r.family, 'a320', `${code} family`);
    assert.strictEqual(r.sizeClass, 'narrow', `${code} sizeClass`);
  }

  // Generic family with distinct size classes
  for (const [code, size] of [
    ['B789', 'wide'], ['A359', 'wide'], ['B748', 'wide'], ['A333', 'wide'],
    ['B752', 'narrow'], ['BCS3', 'narrow'], ['MD90', 'narrow'],
    ['E75L', 'regional'], ['CRJ9', 'regional'], ['DH8D', 'regional'], ['GLEX', 'regional'],
    ['C172', 'light'], ['SR22', 'light'], ['R44', 'light'], ['C56X', 'light'], ['PC12', 'light'],
  ]) {
    const r = C.lookupAircraft(code);
    assert.strictEqual(r.family, 'generic', `${code} family`);
    assert.strictEqual(r.sizeClass, size, `${code} sizeClass`);
  }

  // Unknown, empty, null, undefined, non-string -> generic + default narrow
  for (const bad of [null, undefined, '', '   ', 'ZZZZ', 'UNKNOWN', 123, {}]) {
    const r = C.lookupAircraft(bad);
    assert.strictEqual(r.family, 'generic', `bad(${String(bad)}) family`);
    assert.strictEqual(r.sizeClass, 'narrow', `bad(${String(bad)}) sizeClass`);
  }
  console.log('ALL AIRCRAFT LOOKUP CHECKS PASSED');
}

// 2. Tail-only camera mount & size-class offset scaling
{
  assert.deepStrictEqual(C.MOUNT_NAMES, ['tail'], 'only the tail mount remains');
  assert.strictEqual(C.DEFAULT_MOUNT, 'tail');
  for (const legacy of ['NOSE', ' tail ', 'cockpit', 'unknown', null, undefined]) {
    assert.strictEqual(C.normalizeMount(legacy), 'tail', `normalizeMount(${JSON.stringify(legacy)}) -> tail`);
    const off = C.getMountOffset(legacy, 'narrow');
    assert.strictEqual(off.mount, 'tail');
    assert.deepStrictEqual(off, C.getMountOffset('tail', 'narrow'), 'legacy mount names give the tail offset');
  }
  for (const k of ['FORWARD_MAX_MAP_PITCH_DEG', 'forwardMaxPitchDeg']) {
    assert.strictEqual(C[k], undefined, `${k} (forward-mount only) removed`);
  }
  assert.strictEqual(C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 5000, track: 90, mount: 'nose' }).groundLookAt, undefined,
    'groundLookAt (forward-mount only) removed');

  const tail = C.getMountOffset('tail', 'narrow');
  assert(tail.forwardM < 0, 'tail camera is aft of center');
  assert(tail.upM > 0, 'tail camera is above the fuselage');
  assert(tail.pitchOffsetDeg < 0, 'tail looks downward over the fuselage');
  assert.strictEqual(tail.headingOffsetDeg, 0);

  // Monotonic scaling across all 5 size classes (angles stay invariant)
  const sizes = ['light', 'regional', 'narrow', 'wide', 'super'];
  for (const mount of C.MOUNT_NAMES) {
    let prevFwd = 0;
    let prevUp = 0;
    for (const sz of sizes) {
      const off = C.getMountOffset(mount, sz);
      assert.strictEqual(off.sizeClass, sz);
      assert(Math.abs(off.forwardM) > prevFwd, `${mount} |forwardM| grows for ${sz}`);
      assert(Math.abs(off.upM) > prevUp, `${mount} |upM| grows for ${sz}`);
      assert.strictEqual(off.pitchOffsetDeg, C.BASE_MOUNTS[mount].pitchOffsetDeg, `${mount} pitchOffset invariant`);
      assert.strictEqual(off.headingOffsetDeg, C.BASE_MOUNTS[mount].headingOffsetDeg, `${mount} headingOffset invariant`);
      prevFwd = Math.abs(off.forwardM);
      prevUp = Math.abs(off.upM);
    }
  }

  // Passing an ICAO typecode directly resolves its size class
  const a380Tail = C.getMountOffset('tail', 'A388');
  const b777Tail = C.getMountOffset('tail', 'B77W');
  const c172Tail = C.getMountOffset('tail', 'C172');
  assert.strictEqual(a380Tail.sizeClass, 'super');
  assert.strictEqual(b777Tail.sizeClass, 'wide');
  assert.strictEqual(c172Tail.sizeClass, 'light');
  assert(a380Tail.upM > b777Tail.upM && b777Tail.upM > c172Tail.upM, 'A380 tail > 777 tail > C172 tail');
  console.log('ALL TAIL MOUNT OFFSET & SCALING CHECKS PASSED');
}

// 3. Heading normalization & 0/360 wraparound
{
  assert.strictEqual(C.normalizeHeading(0), 0);
  assert(!Object.is(C.normalizeHeading(-0), -0), 'no -0');
  assert.strictEqual(C.normalizeHeading(360), 0);
  assert.strictEqual(C.normalizeHeading(-360), 0);
  assert.strictEqual(C.normalizeHeading(720), 0);
  assert.strictEqual(C.normalizeHeading(-10), 350);
  assert.strictEqual(C.normalizeHeading(370), 10);
  near(C.normalizeHeading(-0.5), 359.5, 1e-9, 'wrap -0.5');
  assert.strictEqual(C.normalizeHeading(null), 0);

  // Shortest signed angular difference across 0/360
  near(C.angleDeltaDeg(359, 1), 2, 1e-9, '359 -> 1 = +2');
  near(C.angleDeltaDeg(1, 359), -2, 1e-9, '1 -> 359 = -2');
  near(C.angleDeltaDeg(350, 10), 20, 1e-9, '350 -> 10 = +20');
  near(C.angleDeltaDeg(10, 350), -20, 1e-9, '10 -> 350 = -20');
  near(C.angleDeltaDeg(0, 180), 180, 1e-9, '0 -> 180 = 180');
  near(C.angleDeltaDeg(90, 90), 0, 1e-9, '90 -> 90 = 0');

  // computeCamera heading wrap & track/heading fallback
  const cWrapNeg = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 3000, track: -15, mount: 'cockpit' });
  assert.strictEqual(cWrapNeg.bearing, 345, 'negative track wraps to 345');

  const cWrapOver = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 3000, track: 365.5, mount: 'cockpit' });
  near(cWrapOver.bearing, 5.5, 1e-4, 'over-360 track wraps to 5.5');

  const cWrapZero = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 3000, track: 360, mount: 'cockpit' });
  assert.strictEqual(cWrapZero.bearing, 0, '360 wraps to 0');

  const cHdgFallback = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 3000, track: null, heading: 272, mount: 'nose' });
  assert.strictEqual(cHdgFallback.bearing, 272, 'heading used when track missing');

  const cNoHdg = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 3000, mount: 'nose' });
  assert.strictEqual(cNoHdg.bearing, 0, 'defaults to 0 when track & heading missing');

  // Directional offset signs: the tail camera always sits behind the aircraft and looks forward
  const northTail = C.computeCamera({ lat: 40, lon: -74, altitude: 5000, track: 0, mount: 'nose', typecode: 'A388' });
  assert(northTail.cameraLngLat[1] < 40, 'North: tail camera south of aircraft');
  assert(northTail.center[1] > northTail.cameraLngLat[1], 'North: look-at center north of camera');

  const eastTail = C.computeCamera({ lat: 40, lon: -74, altitude: 5000, track: 90, mount: 'cockpit', typecode: 'B77W' });
  assert(eastTail.cameraLngLat[0] < -74, 'East: tail camera west of aircraft');
  assert(eastTail.center[0] > eastTail.cameraLngLat[0], 'East: look-at center east of camera');

  const southTail = C.computeCamera({ lat: 40, lon: -74, altitude: 5000, track: 180, typecode: 'B738' });
  assert(southTail.cameraLngLat[1] > 40, 'South: tail camera north of aircraft');
  assert(southTail.center[1] < southTail.cameraLngLat[1], 'South: look-at center south of camera');

  const westTail = C.computeCamera({ lat: 40, lon: -74, altitude: 5000, track: 270, mount: 'nose', typecode: 'A320' });
  assert(westTail.cameraLngLat[0] > -74, 'West: tail camera east of aircraft');
  assert(westTail.center[0] < westTail.cameraLngLat[0], 'West: look-at center west of camera');

  // Antimeridian longitude wraparound
  const dateline = C.computeCamera({ lat: 0, lon: 179.9999, altitude: 10000, track: 270, mount: 'nose', typecode: 'A388' });
  assert(dateline.cameraLngLat[0] < -179.99 && dateline.cameraLngLat[0] >= -180, 'antimeridian camera lon wraps cleanly');
  assert(dateline.center[0] >= -180 && dateline.center[0] <= 180, 'antimeridian center lon in [-180, 180]');
  console.log('ALL HEADING WRAP & DIRECTION CHECKS PASSED');
}

// 4. Altitude precedence, on-ground, and missing-altitude cases
{
  // alt_geom preferred over alt_baro
  const geomCam = C.computeCamera({
    lat: 32.9, lon: -97.0, alt_geom: 10000, alt_baro: 9500, track: 180, mount: 'cockpit', typecode: 'B738',
  });
  assert.strictEqual(geomCam.altitudeSource, 'geom');
  near(geomCam.altitude, 10000 * 0.3048 + 9.5, 0.05, 'uses alt_geom + tail upM');

  // alt_baro fallback when alt_geom absent
  const baroCam = C.computeCamera({
    lat: 32.9, lon: -97.0, alt_baro: 9500, track: 180, mount: 'cockpit', typecode: 'B738',
  });
  assert.strictEqual(baroCam.altitudeSource, 'baro');
  near(baroCam.altitude, 9500 * 0.3048 + 9.5, 0.05, 'uses alt_baro + tail upM');

  // Explicit metres input
  const mCam = C.computeCamera({
    lat: 32.9, lon: -97.0, altitudeM: 1200, track: 180, mount: 'tail', typecode: 'B738',
  });
  assert.strictEqual(mCam.altitudeSource, 'meters');
  near(mCam.altitude, 1200 + 9.5, 0.05, 'uses altitudeM + tail upM');

  // On-ground via boolean flag: uses fieldElevM + groundBaseM + upM, zeroes pitch & roll
  const gndCam = C.computeCamera({
    lat: 39.8561, lon: -104.6737, altitude: 5400, ground: true, fieldElevM: 1655,
    track: 350, pitch: 12, roll: 25, mount: 'cockpit', typecode: 'B738',
  });
  assert.strictEqual(gndCam.onGround, true);
  assert.strictEqual(gndCam.altitudeSource, 'ground');
  near(gndCam.altitude, 1655 + 3.8 + 9.5, 0.01, 'on-ground tail alt = fieldElev + groundBase + tail upM');
  assert.strictEqual(gndCam.aviationPitchDeg, 0, 'on-ground aviation pitch forced 0');
  assert.strictEqual(gndCam.pitch, 80, 'on-ground tail MapLibre pitch = 90 - 10 (legacy cockpit mount ignored)');
  assert.strictEqual(gndCam.roll, 0, 'on-ground roll forced 0');

  // On-ground via raw ADS-B string "ground"
  const gndStrCam = C.computeCamera({
    lat: 32.8998, lon: -97.0403, alt_baro: 'ground', fieldElevFt: 607, track: 180, mount: 'tail', typecode: 'A388',
  });
  assert.strictEqual(gndStrCam.onGround, true);
  assert.strictEqual(gndStrCam.altitudeSource, 'ground');
  near(gndStrCam.altitude, 607 * 0.3048 + 6.5 + 9.5 * 1.95, 0.05, 'A380 on-ground tail height');

  // Missing altitude (null / undefined / NaN) stays finite and safely above ground, flags altitudeMissing
  for (const missingAlt of [null, undefined, NaN]) {
    const cam = C.computeCamera({
      lat: 32.9, lon: -97.0, altitude: missingAlt, fieldElevM: 185, track: 90, mount: 'nose', typecode: 'C172',
    });
    assert(cam !== null, 'missing alt still returns camera');
    assert.strictEqual(cam.altitudeSource, 'fallback');
    assert.strictEqual(cam.altitudeMissing, true);
    assert(Number.isFinite(cam.altitude) && cam.altitude >= 186, 'fallback alt finite and >= fieldElev + 1 m');
    assert(Number.isFinite(cam.zoom) && cam.zoom >= 0 && cam.zoom <= 22, 'fallback zoom valid');
    assert(Number.isFinite(cam.center[0]) && Number.isFinite(cam.center[1]), 'fallback center valid');
  }

  // Missing airborne altitude with lastKnownAltM / lastKnownAltFt holds cruise height instead of dropping to ground
  const heldM = C.computeCamera({
    lat: 32.9, lon: -97.0, altitude: null, lastKnownAltM: 10000, track: 90, gs: 450, mount: 'cockpit', typecode: 'B77W',
  });
  assert.strictEqual(heldM.altitudeSource, 'lastKnown');
  assert.strictEqual(heldM.altitudeMissing, false);
  near(heldM.altitude, 10000 + 9.5 * 1.65, 0.05, 'holds lastKnownAltM + tail upM');

  const heldFt = C.computeCamera({
    lat: 32.9, lon: -97.0, altitude: undefined, lastKnownAltFt: 35000, track: 270, gs: 460, mount: 'nose', typecode: 'A320',
  });
  assert.strictEqual(heldFt.altitudeSource, 'lastKnown');
  assert.strictEqual(heldFt.altitudeMissing, false);
  near(heldFt.altitude, 35000 * 0.3048 + 9.5, 0.05, 'holds lastKnownAltFt + tail upM');

  // Higher altitude zooms out further than lower altitude on downward-tilted tail camera
  const lowTail = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 3000, track: 180, mount: 'tail', typecode: 'B738' });
  const highTail = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 30000, track: 180, mount: 'tail', typecode: 'B738' });
  assert(lowTail.zoom > highTail.zoom, `low alt zoom (${lowTail.zoom}) > high alt zoom (${highTail.zoom})`);

  // Eye/center geometric round-trip consistency (normal airborne, horizon look, and low steep clamped distance)
  const M_PER_DEG_LAT = 111320;
  const D2R = Math.PI / 180;
  function assertEyeMatchesCenter(cam, label) {
    const pitchRad = cam.pitch * D2R;
    const bearingRad = cam.bearing * D2R;
    const d = cam.distanceToCenterM;
    const vz = -Math.cos(pitchRad);
    const horiz = d * Math.sin(pitchRad);
    const cosLat = Math.cos(cam.cameraLngLat[1] * D2R);
    const rebuiltLat = cam.center[1] - (horiz * Math.cos(bearingRad)) / M_PER_DEG_LAT;
    const rebuiltLon = cam.center[0] - (horiz * Math.sin(bearingRad)) / (M_PER_DEG_LAT * cosLat);
    const rebuiltAlt = cam.elevation - d * vz;
    near(rebuiltLat, cam.cameraLngLat[1], 1e-6, `${label} rebuilt eye lat`);
    near(rebuiltLon, cam.cameraLngLat[0], 1e-6, `${label} rebuilt eye lon`);
    near(rebuiltAlt, cam.altitude, 0.05, `${label} rebuilt eye alt`);
  }
  // 1) Normal downward-tilted airborne tail view
  assertEyeMatchesCenter(lowTail, 'airborne tail');
  // 2) Near-horizon view (uses 10 km virtual look distance)
  assertEyeMatchesCenter(geomCam, 'horizon view');
  // 3) Low steep ground/approach view where -dz/vz < MIN_LOOK_DIST_M (25 m) -> clamped distance
  const clampedLow = C.computeCamera({
    lat: 32.8998, lon: -97.0403, altitudeM: 188, fieldElevM: 185,
    track: 180, pitch: -15, mount: 'tail', typecode: 'C172',
  });
  assert.strictEqual(clampedLow.distanceToCenterM, 25, 'low steep view clamps distance to 25 m');
  assertEyeMatchesCenter(clampedLow, 'clamped low steep tail');
  console.log('ALL ALTITUDE, GROUND, ROUND-TRIP & MISSING-ALT CHECKS PASSED');
}

// 5. Pitch clamping & bank/roll calculation
{
  // Explicit pitch clamps to [-15, +20]
  assert.strictEqual(C.computePitchDeg({ pitch: 45 }), 20);
  assert.strictEqual(C.computePitchDeg({ pitch: -30 }), -15);
  assert.strictEqual(C.computePitchDeg({ pitch: 5 }), 5);
  assert.strictEqual(C.computePitchDeg({ pitch: 10, ground: true }), 0);

  // Vrate + gs pitch adds ~2.5 deg airborne attitude
  near(C.computePitchDeg({ vrate: 0, gs: 250, ground: false }), 2.5, 0.01, 'level cruise +2.5 attitude');
  const climbPitch = C.computePitchDeg({ vrate: 2500, gs: 250, ground: false });
  assert(climbPitch > 6 && climbPitch < 12, `climb pitch reasonable (${climbPitch})`);
  const descPitch = C.computePitchDeg({ vrate: -1500, gs: 250, ground: false });
  assert(descPitch < 0 && descPitch > -5, `descent pitch negative (${descPitch})`);
  assert.strictEqual(C.computePitchDeg({ vrate: 10000, gs: 120, ground: false }), 20, 'steep climb clamped +20');
  assert.strictEqual(C.computePitchDeg({ vrate: -10000, gs: 120, ground: false }), -15, 'steep descent clamped -15');

  // MapLibre camera pitch reflects aviation pitch + mount pitchOffsetDeg
  const climbCam = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 5000, track: 180, pitch: 8, mount: 'cockpit' });
  assert.strictEqual(climbCam.aviationPitchDeg, 8);
  assert.strictEqual(climbCam.desiredPitch, 88, 'legacy cockpit mount ignored: tail pitch 90 + 8 - 10 = 88');
  assert.strictEqual(climbCam.pitch, 84, 'terrain cap limits the rendered camera pitch to 84');
  const climbTail = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: 5000, track: 180, pitch: 8, mount: 'tail' });
  assert.strictEqual(climbTail.desiredPitch, 88, 'tail unchanged: 90 + 8 - 10 = 88');
  assert.strictEqual(climbTail.pitch, 84, 'terrain cap limits the rendered camera pitch to 84');
  assert.deepStrictEqual(climbCam, climbTail, 'legacy mount argument does not change the camera');

  // Bank sign: right turn positive, left turn negative, handles 359 <-> 1 wrap
  const rightBank = C.computeBankDeg({ prevTrack: 359, track: 2, dtSec: 1, gs: 250 });
  const leftBank = C.computeBankDeg({ prevTrack: 2, track: 359, dtSec: 1, gs: 250 });
  assert(rightBank > 10 && rightBank <= 35, `right turn bank positive (${rightBank})`);
  near(leftBank, -rightBank, 1e-9, 'left turn bank symmetric negative');

  // Bank clamp +/-35 and EMA smoothing
  assert.strictEqual(C.computeBankDeg({ prevTrack: 0, track: 30, dtSec: 1, gs: 450 }), 35, 'right clamp +35');
  assert.strictEqual(C.computeBankDeg({ prevTrack: 30, track: 0, dtSec: 1, gs: 450 }), -35, 'left clamp -35');
  const smoothed = C.computeBankDeg({ prevTrack: 0, track: 30, dtSec: 1, gs: 450, prevBank: 0, alpha: 0.25 });
  near(smoothed, 8.75, 1e-6, 'EMA alpha=0.25 from 0 toward +35');
  assert.strictEqual(C.computeBankDeg({ prevTrack: 0, track: 20, dtSec: 1, gs: 150, ground: true }), 0, 'ground bank 0');
  console.log('ALL PITCH & BANK CHECKS PASSED');
}

// 6. Invalid coordinates return null cleanly
{
  assert.strictEqual(C.computeCamera(null), null);
  assert.strictEqual(C.computeCamera({}), null);
  assert.strictEqual(C.computeCamera({ lat: null, lon: -97.0 }), null);
  assert.strictEqual(C.computeCamera({ lat: 32.9, lon: NaN }), null);
  assert.strictEqual(C.computeCamera({ lat: 95, lon: 0 }), null);
  console.log('ALL INPUT VALIDATION CHECKS PASSED');
}

// 7. Tail-only: legacy Nose / Cockpit mount requests produce exactly the Tail camera
{
  for (const altFt of [1000, 5000, 35000, 41000]) {
    const tailCam = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: altFt, fieldElevM: 180, track: 60, vrate: 0, gs: 450, mount: 'tail', typecode: 'B738' });
    near(tailCam.pitch, 82.5, 1e-9, 'tail pitch unchanged at ' + altFt + ' ft');
    assert.strictEqual(tailCam.mount, 'tail');
    for (const mount of ['nose', 'cockpit', undefined]) {
      const cam = C.computeCamera({ lat: 32.9, lon: -97.0, altitude: altFt, fieldElevM: 180, track: 60, vrate: 0, gs: 450, mount, typecode: 'B738' });
      assert.deepStrictEqual(cam, tailCam, `${mount} request at ${altFt} ft gives the tail camera`);
    }
  }
  console.log('ALL TAIL-ONLY CAMERA CHECKS PASSED');
}

// 8. Steep climbs: MapLibre camera pitch stays within the 3D-terrain-safe cap (84 deg), while the
//    uncapped chase pitch is preserved in desiredPitch / pitchClampDeg for the plane overlay.
{
  const CAP = 84;
  const cases = [
    // name, alt ft, gs kt, vrate fpm, expect capped
    ['SWA2563 climb', 3400, 231, 3136, true],
    ['extreme climb 1,500 ft', 1500, 180, 4500, true],
    ['extreme climb 10,000 ft', 10000, 250, 4500, true],
    ['cruise', 35000, 450, 0, false],
    ['descent', 4000, 220, -1500, false],
    ['on ground', 0, 0, 0, false],
  ];
  for (const [name, alt, gs, vrate, capped] of cases) {
    const cam = C.computeCamera({
      lat: 32.92, lon: -96.95, altitude: alt, gs, vrate, track: 319, typecode: 'B737', fieldElevFt: 600,
      ground: name === 'on ground',
    });
    const want = 90 + cam.aviationPitchDeg - 10;
    near(cam.desiredPitch, want, 1e-3, `${name}: desired pitch = 90 + aviation pitch - 10`);
    assert(cam.pitch <= CAP, `${name}: camera pitch ${cam.pitch} within terrain cap ${CAP}`);
    if (capped) {
      assert(want > CAP, `${name}: uncapped pitch ${want} exceeds cap`);
      assert.strictEqual(cam.pitch, CAP, `${name}: camera pitch capped at ${CAP}`);
      near(cam.pitchClampDeg, want - CAP, 1e-3, `${name}: pitchClampDeg is the capped amount`);
    } else {
      near(cam.pitch, want, 1e-3, `${name}: below the cap, camera pitch unchanged`);
      assert.strictEqual(cam.pitchClampDeg, 0, `${name}: no clamp`);
    }
  }
  // Aviation (aircraft) pitch itself is not flattened by the terrain cap.
  const swa = C.computeCamera({ lat: 32.92, lon: -96.95, altitude: 3400, gs: 231, vrate: 3136, track: 319, typecode: 'B737' });
  near(swa.aviationPitchDeg, 10.1354, 1e-3, 'SWA2563 climb attitude preserved');
  near(swa.desiredPitch, 90.1354, 1e-3, 'SWA2563 uncapped chase pitch ~90.1');
  const ext = C.computeCamera({ lat: 32.92, lon: -96.95, altitude: 1500, gs: 180, vrate: 4500, track: 319, typecode: 'B737' });
  near(ext.desiredPitch, 96.3672, 1e-3, 'extreme climb uncapped chase pitch ~96.4');
  near(ext.pitchClampDeg, 96.3672 - CAP, 1e-3, 'extreme climb clamp amount');
  // Camera geometry stays consistent with the capped pitch (eye -> center projection uses cam.pitch).
  assert(Number.isFinite(ext.zoom) && Number.isFinite(ext.elevation), 'capped camera projection finite');
  // Maximum aviation pitch (+20) still capped.
  const maxClimb = C.computeCamera({ lat: 32.92, lon: -96.95, altitude: 3000, pitch: 20, track: 319, typecode: 'B737' });
  assert.strictEqual(maxClimb.pitch, CAP, 'max climb pitch capped');
  assert.strictEqual(maxClimb.desiredPitch, 100, 'max climb uncapped pitch 90 + 20 - 10');
  console.log('ALL TERRAIN PITCH CAP CHECKS PASSED');
}

// Helicopter detection (rotorcraft) for Tail View
{
  const BRIEF = ['R22', 'R44', 'R66', 'B06', 'B206', 'B407', 'B412', 'B429', 'B505', 'B212', 'B222', 'B47G',
    'AS50', 'AS55', 'EC30', 'EC35', 'EC45', 'H125', 'H130', 'H135', 'H145', 'H160', 'BK17', 'A109', 'A119', 'A139',
    'S76', 'S92', 'H60', 'UH60', 'MD52', 'MD60', 'EXPL', 'CH47', 'V22'];
  const ALIASES = ['EC135', 'EC145', 'AS350', 'AW139'];
  const variantOf = (o) => C.computeCamera(Object.assign({ lat: 32.92, lon: -96.95, altitude: 1500, gs: 115, track: 319 }, o)).aircraft.variant;
  for (const code of BRIEF.concat(ALIASES)) {
    assert.strictEqual(C.isHelicopter(code), true, `${code} string is helicopter`);
    assert.strictEqual(C.isHelicopter({ typecode: code }), true, `${code} typecode is helicopter`);
    assert.strictEqual(C.isHelicopter({ typecode: ` ${code.toLowerCase()} ` }), true, `${code} case-insensitive/trimmed`);
    assert.strictEqual(variantOf({ typecode: code }), 'helicopter', `${code} camera variant helicopter`);
    assert(C.HELI_CODES.has(code), `${code} in HELI_CODES`);
  }
  // Emitter category A7 (case-insensitive, trimmed), even with an unknown or fixed-wing-looking typecode
  for (const cat of ['A7', 'a7', ' A7 ', 'a7\t']) {
    assert.strictEqual(C.isHelicopter({ category: cat }), true, `category ${JSON.stringify(cat)} is helicopter`);
    assert.strictEqual(variantOf({ typecode: 'ZZZZ', category: cat }), 'helicopter', `category ${JSON.stringify(cat)} camera variant`);
  }
  assert.strictEqual(variantOf({ typecode: 'B738', category: 'A7' }), 'helicopter', 'A7 wins over fixed-wing typecode');
  // Server kind 'heli'
  for (const kind of ['heli', 'HELI', ' Heli ']) {
    assert.strictEqual(C.isHelicopter({ kind }), true, `kind ${JSON.stringify(kind)} is helicopter`);
    assert.strictEqual(variantOf({ kind }), 'helicopter', `kind ${JSON.stringify(kind)} camera variant`);
  }
  // Non-helicopters stay fixed-wing
  for (const code of ['B738', 'A320', 'C172', 'MD90', 'B38M', 'A388', 'E75L', '']) {
    assert.strictEqual(C.isHelicopter({ typecode: code }), false, `${code || '(empty)'} not helicopter`);
    assert.strictEqual(variantOf({ typecode: code }), 'fixed-wing', `${code || '(empty)'} camera variant fixed-wing`);
  }
  assert.strictEqual(variantOf({ typecode: 'B738', category: 'A3' }), 'fixed-wing', 'category A3 fixed-wing');
  assert.strictEqual(C.isHelicopter({ category: 'A3' }), false, 'A3 not helicopter');
  assert.strictEqual(C.isHelicopter({ kind: 'jet' }), false, 'kind jet not helicopter');
  for (const bad of [null, undefined, 42, {}, { typecode: null }]) assert.strictEqual(C.isHelicopter(bad), false, 'invalid input not helicopter');
  console.log('ALL HELICOPTER DETECTION CHECKS PASSED');
}

// Helicopter Tail View chase-camera framing
{
  const base = { lat: 32.92, lon: -96.95, altitude: 1500, gs: 115, track: 319 };
  const heli = C.computeCamera(Object.assign({ typecode: 'EC135', category: 'A7' }, base));
  const fw = C.computeCamera(Object.assign({ typecode: 'B738' }, base));
  assert.strictEqual(heli.offset.variant, 'helicopter', 'heli offset variant');
  assert.notStrictEqual(fw.offset.variant, 'helicopter', 'fixed-wing offset not helicopter');
  assert(heli.offset.forwardM < 0 && fw.offset.forwardM < 0, 'both cameras behind the aircraft');
  assert(Math.abs(heli.offset.forwardM) > Math.abs(fw.offset.forwardM), 'helicopter camera farther back than fixed-wing tail mount');
  assert(heli.offset.upM > fw.offset.upM, 'helicopter camera higher (elevated rear-quarter view)');
  assert(heli.offset.rightM > 0, 'helicopter camera offset to starboard (rear-quarter)');
  assert.strictEqual(fw.offset.rightM, 0, 'fixed-wing tail camera stays centred');
  assert(heli.offset.pitchOffsetDeg < -15, 'helicopter camera tilted down toward the airframe');
  assert(heli.offset.headingOffsetDeg < 0, 'helicopter camera yawed back toward the airframe from starboard');
  // Responsive framing: portrait phones pull back and rise so the rotor disc fits the narrow horizontal FOV.
  const land = C.helicopterTailOffset('light', 1440 / 900);
  const port = C.helicopterTailOffset('light', 390 / 844);
  assert(Math.abs(port.forwardM) > Math.abs(land.forwardM), 'portrait pulls back');
  assert(port.upM > land.upM, 'portrait camera higher');
  assert(Math.abs(land.forwardM) >= 18 && Math.abs(land.forwardM) <= 27, 'landscape distance balanced (~20-26 m)');
  const mid = C.helicopterTailOffset('light', 0.9);
  assert(Math.abs(mid.forwardM) > Math.abs(land.forwardM) && Math.abs(mid.forwardM) < Math.abs(port.forwardM), 'intermediate aspect blends');
  for (const bad of [undefined, NaN, 0, -1, 'x']) {
    const o = C.helicopterTailOffset('light', bad);
    assert.strictEqual(o.forwardM, land.forwardM, 'invalid aspect falls back to landscape framing');
    assert(Number.isFinite(o.pitchOffsetDeg) && Number.isFinite(o.headingOffsetDeg), 'finite look angles');
  }
  // Framing does not change the map camera itself relative to fixed-wing? Only overlay offset differs; map pitch stays finite.
  assert(Number.isFinite(heli.pitch) && Number.isFinite(heli.zoom), 'heli map camera finite');
  console.log('ALL HELICOPTER FRAMING CHECKS PASSED');
}
