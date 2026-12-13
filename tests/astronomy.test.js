'use strict';
const assert = require('assert');
const A = require('../static/astronomy.js');

const NYC_LAT = 40.7128, NYC_LON = -74.0060;

// 1. Polaris is always near true North (az within 2° of 0/360) and elevation ≈ observer latitude (~40.7°)
for (const iso of ['2026-01-15T04:00:00Z', '2026-06-21T06:00:00Z', '2026-12-14T03:00:00Z']) {
  const snap = A.skySnapshot(NYC_LAT, NYC_LON, new Date(iso));
  const pol = snap.stars.polaris;
  const azErr = Math.min(pol.az, 360 - pol.az);
  assert(azErr < 1.5, `Polaris azimuth should be ~0°, got ${pol.az.toFixed(2)}`);
  assert(Math.abs(pol.el - NYC_LAT) < 1.5, `Polaris el should match lat ~${NYC_LAT}, got ${pol.el.toFixed(2)}`);
}

// 2. Solar noon in NYC (~16:56 UTC) on summer solstice (high ~73° S) vs winter solstice (~26° S)
const summerNoon = A.sunPosition(NYC_LAT, NYC_LON, new Date('2026-06-21T16:58:00Z'));
assert(summerNoon.el > 70 && summerNoon.el < 75, `Summer solstice noon el expected ~73°, got ${summerNoon.el.toFixed(1)}`);
assert(summerNoon.phase.id === 'day', `Expected daylight at noon, got ${summerNoon.phase.id}`);

const winterNoon = A.sunPosition(NYC_LAT, NYC_LON, new Date('2026-12-21T16:54:00Z'));
assert(winterNoon.el > 24 && winterNoon.el < 28, `Winter solstice noon el expected ~26°, got ${winterNoon.el.toFixed(1)}`);
assert(Math.abs(winterNoon.az - 180) < 5, `Winter noon should be due South, got az=${winterNoon.az.toFixed(1)}`);

// Midnight in NYC (~05:00 UTC) should be dark night
const midnight = A.sunPosition(NYC_LAT, NYC_LON, new Date('2026-12-14T05:00:00Z'));
assert(midnight.el < -45, `Midnight sun should be deep below horizon, got ${midnight.el.toFixed(1)}`);
assert(midnight.phase.id === 'night' && midnight.phase.dark, 'Midnight should be dark night');

// 3. Moon phase check: known Full Moon (2024-01-25 17:54 UTC) and New Moon (2024-01-11 11:57 UTC)
const fullM = A.moonPosition(NYC_LAT, NYC_LON, new Date('2024-01-25T17:54:00Z'));
assert(fullM.illumPct >= 97, `Expected Full Moon >=97% lit, got ${fullM.illumPct}%`);
assert.strictEqual(fullM.phaseName, 'Full Moon');

const newM = A.moonPosition(NYC_LAT, NYC_LON, new Date('2024-01-11T11:57:00Z'));
assert(newM.illumPct <= 3, `Expected New Moon <=3% lit, got ${newM.illumPct}%`);
assert.strictEqual(newM.phaseName, 'New Moon');

// 4. Planets compute finite coordinates & sensible distances
const snapNight = A.skySnapshot(NYC_LAT, NYC_LON, new Date('2026-12-14T03:00:00Z'));
assert.strictEqual(snapNight.planets.length, 5);
for (const p of snapNight.planets) {
  assert(Number.isFinite(p.az) && p.az >= 0 && p.az < 360, `Bad az for ${p.name}: ${p.az}`);
  assert(Number.isFinite(p.el) && p.el >= -90 && p.el <= 90, `Bad el for ${p.name}: ${p.el}`);
  assert(p.distAu > 0.2 && p.distAu < 12, `Bad dist for ${p.name}: ${p.distAu}`);
}

// 5. Meteor shower detection: Geminids peak on Dec 13-14, Perseids peak on Aug 12
const decShowers = A.meteorShowers(NYC_LAT, NYC_LON, new Date('2026-12-14T03:00:00Z'));
assert(decShowers.length > 0 && decShowers[0].id === 'geminids', `Expected Geminids first on Dec 14, got ${JSON.stringify(decShowers[0])}`);
assert.strictEqual(decShowers[0].status, 'peak');
assert(decShowers[0].el > 35, `Geminids radiant should be high at 10 PM EST in Dec, got ${decShowers[0].el.toFixed(1)}`);

const augShowers = A.meteorShowers(NYC_LAT, NYC_LON, new Date('2026-08-12T06:00:00Z'));
assert(augShowers[0].id === 'perseids' && augShowers[0].status === 'peak', 'Expected Perseids peak on Aug 12');

// 6. Bulletin produces rich news-style items including Geminids peak + Moon + stars/constellations
const bull = A.buildBulletin(snapNight);
assert(bull.headline.includes('Dark night'), `Expected Dark night headline, got ${bull.headline}`);
assert(bull.items.some((it) => it.id === 'sh-geminids' && it.badge === 'PEAK NOW'), 'Expected Geminids PEAK NOW item');
assert(bull.items.some((it) => it.id === 'moon'), 'Expected Moon report item');
assert(bull.items.some((it) => it.id.startsWith('co-')), 'Expected at least one constellation item');

console.log('Polaris N/el check:', snapNight.stars.polaris.az.toFixed(2), snapNight.stars.polaris.el.toFixed(2));
console.log('Dec 14 10pm EST Geminids:', decShowers[0].status, decShowers[0].dir, `${Math.round(decShowers[0].el)}°`);
console.log('Bulletin items:', bull.items.map((x) => `${x.badge}: ${x.title}`).join(' | '));
console.log('ALL ASTRONOMY CHECKS PASSED');
