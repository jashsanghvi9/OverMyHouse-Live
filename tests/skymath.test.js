// Run: node tests/skymath.test.js   (sanity checks for the sky view geometry)
const assert = require('assert');
const M = require('../static/skymath.js');
const home = { lat: 40.7128, lon: -74.0060, h: 30 };
const R = 400, near = (a, b, t, m) => assert(Math.abs(a - b) <= t, `${m}: ${a} vs ${b}`);
const log = (...a) => console.log(...a);

// 1. directly overhead (same lat/lon, 3 km higher) -> centre
let o = M.azel(home, { lat: home.lat, lon: home.lon, h: 3200 }), p = M.project(o.az, o.el, R, 0);
near(o.el, 90, 0.01, 'overhead elevation'); near(p.x, 0, 0.5, 'overhead x'); near(p.y, 0, 0.5, 'overhead y');
log('overhead  el=%s  screen=(%s,%s)  -> centre', o.el.toFixed(2), p.x.toFixed(1), p.y.toFixed(1));

// 2. due east of the house (same latitude, +0.1 deg lon, 3 km up) -> LEFT of centre, same height
o = M.azel(home, { lat: home.lat, lon: home.lon + 0.1, h: 3200 }); p = M.project(o.az, o.el, R, 0);
near(o.az, 90, 0.2, 'east azimuth'); assert(p.x < -20, 'east must plot LEFT'); near(p.y, 0, 2, 'east y');
log('due east  az=%s el=%s screen=(%s,%s)  -> LEFT', o.az.toFixed(1), o.el.toFixed(1), p.x.toFixed(1), p.y.toFixed(1));

// 3. due north -> TOP; due south -> BOTTOM; due west -> RIGHT
o = M.azel(home, { lat: home.lat + 0.1, lon: home.lon, h: 3200 }); p = M.project(o.az, o.el, R, 0);
near(Math.min(o.az, 360 - o.az), 0, 0.2, 'north azimuth'); assert(p.y < -20, 'north must plot at the TOP'); near(p.x, 0, 2, 'north x');
log('due north az=%s screen=(%s,%s)  -> TOP', o.az.toFixed(1), p.x.toFixed(1), p.y.toFixed(1));
o = M.azel(home, { lat: home.lat - 0.1, lon: home.lon, h: 3200 }); p = M.project(o.az, o.el, R, 0);
assert(p.y > 20, 'south must plot at the BOTTOM'); log('due south screen=(%s,%s) -> BOTTOM', p.x.toFixed(1), p.y.toFixed(1));
o = M.azel(home, { lat: home.lat, lon: home.lon - 0.1, h: 3200 }); p = M.project(o.az, o.el, R, 0);
assert(p.x > 20, 'west must plot RIGHT'); log('due west  screen=(%s,%s) -> RIGHT', p.x.toFixed(1), p.y.toFixed(1));

// 4. rotation: rot=90 turns the dome clockwise, so East (left) moves to the TOP
o = M.azel(home, { lat: home.lat, lon: home.lon + 0.1, h: 3200 }); p = M.project(o.az, o.el, R, 90);
assert(p.y < -20 && Math.abs(p.x) < 5, 'rot=90 puts east at top'); log('rot=90 east  screen=(%s,%s) -> TOP', p.x.toFixed(1), p.y.toFixed(1));

// 5. earth curvature: 200 km away at 10 km altitude sits lower than a flat-earth estimate
const far = M.azel(home, { lat: home.lat, lon: home.lon + 2.15, h: 10000 });
const flat = Math.atan2(10000 - home.h, far.range) * 180 / Math.PI;
assert(far.el < flat - 0.5, 'curvature lowers distant planes'); log('far plane range=%skm el=%s (flat-earth would say %s)', (far.range / 1000).toFixed(0), far.el.toFixed(2), flat.toFixed(2));

// 6. horizon plots on the rim
p = M.project(0, 0, R, 0); near(Math.hypot(p.x, p.y), R, 0.01, 'rim radius'); log('elevation 0 -> radius %s = R', Math.hypot(p.x, p.y));
console.log('ALL SKY MATH CHECKS PASSED');
// 7. dead reckoning: 360 kt due east for 10 s moves ~1.85 km east, latitude unchanged
const q = M.extrapolate({ lat: 40, lon: -74, alt: 3000, gs: 360, track: 90, vrate: -600 }, 10);
near(q.lat, 40, 1e-6, 'extrapolate lat'); near((q.lon + 74) * 111320 * Math.cos(40 * Math.PI / 180), 1852, 5, 'extrapolate east metres'); near(q.alt, 2900, 0.01, 'extrapolate alt');
console.log('dead reckoning 360 kt east for 10 s ->', ((q.lon + 74) * 111320 * Math.cos(40 * Math.PI / 180)).toFixed(0), 'm east, alt', q.alt);

// 8. device orientation -> 3D yard camera look (portrait, landscape, sky tilt, and iOS webkitCompassHeading)
let lk = M.orientationToLook(0, 90, 0);
near(lk.yaw, 0, 0.1, 'upright north yaw'); near(lk.pitch, 0, 0.1, 'upright north pitch');
lk = M.orientationToLook(270, 90, 0);
near(lk.yaw, 90, 0.1, 'upright east yaw'); near(lk.pitch, 0, 0.1, 'upright east pitch');
lk = M.orientationToLook(0, 120, 0);
near(lk.yaw, 0, 0.1, 'sky tilt north yaw'); near(lk.pitch, 30, 0.1, 'sky tilt +30 pitch');
lk = M.orientationToLook(90, 0, -90);
near(lk.yaw, 0, 0.1, 'landscape north yaw'); near(lk.pitch, 0, 0.1, 'landscape north pitch');
// iOS Safari: arbitrary alpha=40, facing north while tilted back 30° (beta=120 -> top points south so webkitHeading=180)
lk = M.orientationToLook(40, 120, 0, 180, null);
near(lk.yaw, 0, 0.1, 'iOS sky-tilt no 180 flip'); near(lk.pitch, 30, 0.1, 'iOS sky-tilt pitch');
console.log('ALL ORIENTATION CHECKS PASSED');

// 9. altitude color gradient
assert.strictEqual(M.altColor(0), 'rgb(77,255,176)');
assert.strictEqual(M.altColor(7500), 'rgb(255,179,71)');
assert.strictEqual(M.altColor(40000), 'rgb(184,140,255)');
assert.strictEqual(M.altColor(null, 0.5), 'rgba(127,178,255,0.5)');

// 10. great-circle interpolation + antimeridian continuity (DFW -> Tokyo HND crosses ±180°)
const gc = M.greatCircle(32.8998, -97.0403, 35.5494, 139.7798, 40);
assert.strictEqual(gc.length, 41);
near(gc[0][0], 32.8998, 1e-4, 'gc start lat');
near(gc[40][0], 35.5494, 1e-4, 'gc end lat');
for (let i = 1; i < gc.length; i++) {
  assert(Math.abs(gc[i][1] - gc[i - 1][1]) < 20, `gc unwrapped step ${i}`);
}
// Transpolar/northern arc DFW -> HND should curve well north of both endpoints (> 55°N)
assert(Math.max(...gc.map((p) => p[0])) > 55, 'DFW->HND great circle arcs north');
console.log('ALL ALT COLOR & GREAT CIRCLE CHECKS PASSED');

// 11. imperial / metric unit formatting helpers
assert.strictEqual(M.normUnits('metric'), 'metric');
assert.strictEqual(M.normUnits('SI'), 'metric');
assert.strictEqual(M.normUnits('km'), 'metric');
assert.strictEqual(M.normUnits('imperial'), 'imperial');
assert.strictEqual(M.normUnits(''), 'imperial');

assert.strictEqual(M.fmtDist(10, 'imperial'), '10 mi');
assert.strictEqual(M.fmtDist(10, 'metric'), '16.1 km');
assert.strictEqual(M.fmtDist(25, 'metric', { round: true }), '40 km');
assert.strictEqual(M.fmtDistCompact(14.9, 'imperial'), '15mi');
assert.strictEqual(M.fmtDistCompact(14.9, 'metric'), '24km');

assert.strictEqual(M.fmtAlt(10000, 'imperial'), '10,000 ft');
assert.strictEqual(M.fmtAlt(10000, 'metric'), '3,048 m');
assert.strictEqual(M.fmtSpeed(250, 'imperial'), '250 kt');
assert.strictEqual(M.fmtSpeed(250, 'metric'), '463 km/h');
assert.strictEqual(M.fmtSpeedSecondary(250, 'imperial'), '288 mph');
assert.strictEqual(M.fmtSpeedSecondary(250, 'metric'), '250 kt');

assert.strictEqual(M.fmtVRate(1200, 'imperial'), '▲ +1,200 fpm');
assert.strictEqual(M.fmtVRate(-1000, 'metric'), '▼ -5.1 m/s');
assert.strictEqual(M.fmtTemp(68, 'imperial'), '68°F');
assert.strictEqual(M.fmtTemp(68, 'metric'), '20°C');

const impRings = M.rangeRingSteps(25, 'imperial');
assert.deepStrictEqual(impRings.inner.map((x) => x.label), ['5 mi', '10 mi', '15 mi']);
assert.strictEqual(impRings.outer.label, '25 mi');
const metRings = M.rangeRingSteps(25, 'metric');
assert.deepStrictEqual(metRings.inner.map((x) => x.label), ['10 km', '20 km', '30 km']);
assert.strictEqual(metRings.outer.label, '40 km');
console.log('ALL UNIT CONVERSION CHECKS PASSED');

// Home timezone clock formatting (fixed winter UTC instant: 2026-12-27T07:25:03Z -> 02:25:03 AM EST / 01:25:03 AM CST)
const sampleDate = new Date('2026-12-27T07:25:03Z');
const nycTime = M.formatClockTime(sampleDate, 'America/New_York', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const chiTime = M.formatClockTime(sampleDate, 'America/Chicago', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
assert.strictEqual(nycTime, '02:25:03', `expected NYC 02:25:03, got ${nycTime}`);
assert.strictEqual(chiTime, '01:25:03', `expected Chicago 01:25:03, got ${chiTime}`);
// Missing or invalid timezone falls back cleanly to browser local time without throwing
assert.ok(M.formatClockTime(sampleDate, null).length >= 5);
assert.ok(M.formatClockTime(sampleDate, 'Invalid/Zone_Name').length >= 5);
assert.strictEqual(M.formatClockTime(NaN, 'America/New_York'), '');
console.log('ALL CLOCK TIMEZONE CHECKS PASSED');
