'use strict';
const assert = require('assert');
const S = require('../static/satellites.js');

// Real CelesTrak OMM GP elements (ISS, Tiangong, Hubble)
const SAMPLE_SATS = [
  {
    id: 25544, name: 'ISS', full_name: 'International Space Station', kind: 'station', color: '#5ef2d6',
    epoch: '2026-12-13T20:08:02.501376Z',
    inclination: 51.6312, ra_of_asc_node: 130.959, eccentricity: 0.00071206,
    arg_of_pericenter: 126.1271, mean_anomaly: 234.0378, mean_motion: 15.49864811, mean_motion_dot: 0.00015,
  },
  {
    id: 48274, name: 'Tiangong', full_name: 'Tiangong Space Station (CSS)', kind: 'station', color: '#80e5ff',
    epoch: '2026-12-13T22:42:18.551520Z',
    inclination: 41.4711, ra_of_asc_node: 309.5147, eccentricity: 0.00066816,
    arg_of_pericenter: 71.6202, mean_anomaly: 288.5363, mean_motion: 15.60364537, mean_motion_dot: 0.00018,
  },
  {
    id: 20580, name: 'Hubble', full_name: 'Hubble Space Telescope', kind: 'telescope', color: '#c9a8ff',
    epoch: '2026-12-13T23:24:35.256384Z',
    inclination: 28.4738, ra_of_asc_node: 290.0755, eccentricity: 0.00020239,
    arg_of_pericenter: 351.7152, mean_anomaly: 8.3411, mean_motion: 15.32618643, mean_motion_dot: 0.00004,
  },
];

// 1. Propagate ISS at epoch: altitude ~400-440 km, speed ~7.6-7.75 km/s, latitude within +/- 52 deg
const t0 = new Date('2026-12-13T20:08:02Z');
const iss = S.propagate(SAMPLE_SATS[0], t0, 40.7128, -74.0060, 30);
assert(iss, 'ISS propagation returned state');
assert(iss.altKm > 390 && iss.altKm < 450, `ISS altitude reasonable: ${iss.altKm}`);
assert(iss.speedKms > 7.5 && iss.speedKms < 7.8, `ISS orbital speed reasonable: ${iss.speedKms}`);
assert(Math.abs(iss.lat) <= 52.2, `ISS latitude within inclination: ${iss.lat}`);
assert(iss.az >= 0 && iss.az < 360, `az in [0,360): ${iss.az}`);
assert(iss.el >= -90 && iss.el <= 90, `el in [-90,90]: ${iss.el}`);
console.log(`ISS at epoch: lat=${iss.lat.toFixed(2)} lon=${iss.lon.toFixed(2)} alt=${iss.altKm.toFixed(1)}km v=${iss.speedKms.toFixed(2)}km/s`);

// 2. Observer directly underneath ISS should see ~90 deg elevation and range ~= altKm
const overhead = S.propagate(SAMPLE_SATS[0], t0, iss.lat, iss.lon, 0);
assert(overhead.el > 89.0, `directly overhead elevation should be ~90 deg, got ${overhead.el}`);
assert(Math.abs(overhead.rangeKm - overhead.altKm) < 5, `range ~= alt directly overhead: ${overhead.rangeKm} vs ${overhead.altKm}`);
assert.strictEqual(overhead.aboveHorizon, true);

// 3. Sky arc over an overhead pass produces smooth horizon-to-horizon points
const arc = S.skyArc(SAMPLE_SATS[0], t0.getTime(), iss.lat, iss.lon, 0);
assert(arc.length >= 10, `skyArc has multiple points: ${arc.length}`);
assert(Math.max(...arc.map((p) => p.el)) > 80, 'skyArc peaks near zenith');

// 4. Ground track unwraps longitudes continuously (no antimeridian jump)
const gt = S.groundTrack(SAMPLE_SATS[0], t0.getTime(), 40.7128, -74.0060, 30);
assert(gt.length >= 20, `groundTrack length: ${gt.length}`);
for (let i = 1; i < gt.length; i++) {
  assert(Math.abs(gt[i][1] - gt[i - 1][1]) < 20, `groundTrack unwrapped step ${i}`);
}

// 5. 24-hour pass predictor over NYC finds multiple ISS/Tiangong passes
const passes = S.predictPasses(SAMPLE_SATS, 40.7128, -74.0060, 30, t0, 24, 12);
assert(passes.length >= 2, `expected >= 2 passes in 24h over NYC, got ${passes.length}`);
for (const p of passes) {
  assert(p.riseMs < p.peakMs && p.peakMs < p.setMs, 'pass timestamps ordered');
  assert(p.maxEl >= 12 && p.maxEl <= 90, `maxEl valid: ${p.maxEl}`);
}
console.log(`Predicted ${passes.length} passes over NYC in 24h; next: ${passes[0].name} peak ${passes[0].maxEl}° (${passes[0].visible ? 'visible' : 'non-visible'})`);

// 6. Sky Tonight bulletin builder produces aimable live + upcoming cards
const liveCards = S.buildPassItems(SAMPLE_SATS, iss.lat, iss.lon, 0, t0, 'metric');
assert(liveCards.length >= 1, 'live cards built when ISS overhead');
assert(liveCards[0].tone === 'sat' && liveCards[0].aimable, 'overhead ISS card is aimable sat tone');
assert(liveCards[0].body.includes('km'), 'metric card uses km');

const impCards = S.buildPassItems(SAMPLE_SATS, iss.lat, iss.lon, 0, t0, 'imperial');
assert(impCards[0].body.includes('mi'), 'imperial card uses mi');
console.log('ALL SATELLITE PROPAGATION & PASS CHECKS PASSED');
