'use strict';
// Flight detail "To ..." row (PR #61): known destination, hub approach, or no row.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SkyMath = require('../static/skymath.js');

const src = fs.readFileSync(path.join(__dirname, '..', 'static', 'app.js'), 'utf8');
const start = src.indexOf('const coordOk = ');
const end = src.indexOf('const ownerShort = ');
assert(start > 0 && end > start, 'destination row helpers found in app.js');
const ctx = { SkyMath };
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + '\nthis.destRowInfo = destRowInfo; this.distMiBetween = distMiBetween;', ctx);
const { destRowInfo, distMiBetween } = ctx;

const HUB = { code: 'JFK', lat: 40.6398, lon: -73.7789 };
const LAX = { to: 'LAX', to_lat: 33.9425, to_lon: -118.4081, uncertain: false };
// Aircraft near Chicago
const plane = { lat: 41.88, lon: -87.63, d_dfw: 12.3, landing_dfw: false, toward_dfw: false };

// 1) Known non-hub destination with coordinates
{
  const r = destRowInfo(plane, LAX, HUB, 'imperial');
  const d = distMiBetween(plane.lat, plane.lon, LAX.to_lat, LAX.to_lon);
  assert(d > 1700 && d < 1800, 'ORD area to LAX is about 1745 mi, got ' + d);
  assert.deepStrictEqual({ ...r }, { label: 'To LAX', value: SkyMath.fmtDist(d, 'imperial') });
  assert(/mi$/.test(r.value), 'imperial distance in miles');
  const m = destRowInfo(plane, LAX, HUB, 'metric');
  assert.strictEqual(m.value, SkyMath.fmtDist(d, 'metric'));
  assert(/km$/.test(m.value), 'metric distance in km');
  assert.notStrictEqual(m.value, r.value);
  // No hub configured at all: a known destination still shows.
  assert.strictEqual(destRowInfo(plane, LAX, null, 'imperial').label, 'To LAX');
  // XSS: hostile destination code is returned raw here and escaped by the caller.
  const evil = destRowInfo(plane, { ...LAX, to: '<img src=x onerror=alert(1)>' }, HUB, 'imperial');
  assert.strictEqual(evil.label, 'To <IMG SRC=X ONERROR=ALERT(1)>');
  assert(src.includes("${destRow ? row(esc(destRow.label), esc(destRow.value)) : ''}"), 'detail row escapes label and value');
  assert(!src.includes("row(`To ${esc(hc)}`, esc(dfwVal))"), 'old always-on TO <HUB> row removed');
}

// 2) Hub destination confirmed by a known route keeps the hub ETA/phase suffix
{
  const toHub = destRowInfo({ ...plane, d_dfw: 8.5, eta_min: 4 }, { from: 'LAX', to: 'JFK', to_lat: HUB.lat, to_lon: HUB.lon, uncertain: false }, HUB, 'imperial');
  assert.strictEqual(toHub.label, 'To JFK');
  assert(/^\d+\.\d mi · ~4 min ETA$/.test(toHub.value), 'hub destination keeps ETA suffix: ' + toHub.value);
  // Hub destination without coordinates falls back to the server hub distance.
  const noCoord = destRowInfo({ ...plane, d_dfw: 8.5 }, { from: 'LAX', to: 'jfk', uncertain: false }, HUB, 'imperial');
  assert.deepStrictEqual({ ...noCoord }, { label: 'To JFK', value: '8.5 mi' });
}

// 3) Unknown or uncertain route: no row, even when geometry says heading toward / landing at the hub
{
  const vfr = { ...plane, d_dfw: 25, toward_dfw: true };
  assert.strictEqual(destRowInfo({ ...plane }, null, HUB, 'imperial'), null, 'VFR GA with no route: no TO row');
  assert.strictEqual(destRowInfo(vfr, null, HUB, 'imperial'), null, 'no route + toward_dfw: no TO HUB row');
  assert.strictEqual(destRowInfo({ ...vfr, toward_dfw: false, landing_dfw: true }, null, HUB, 'imperial'), null, 'no route + landing_dfw: no TO HUB row');
  assert.strictEqual(destRowInfo({ ...vfr }, { ...LAX, uncertain: true }, HUB, 'imperial'), null, 'uncertain route + toward_dfw: no TO row');
  assert.strictEqual(destRowInfo({ ...vfr, landing_dfw: true }, { to: 'JFK', uncertain: true }, HUB, 'imperial'), null, 'uncertain hub route + landing_dfw: no TO row');
  assert.strictEqual(destRowInfo({ ...plane }, { to: 'ZZZZ', uncertain: false }, HUB, 'imperial'), null, 'destination without coordinates and not hub: no TO row');
  assert.strictEqual(destRowInfo({ ...plane }, { ...LAX, to_lat: 'NaN' }, HUB, 'imperial'), null, 'bad coordinates: no TO row');
}

// Full path gating: only with a known, non-uncertain route (from + to).
{
  const ks = src.indexOf('const knownRoute = ');
  vm.runInContext(src.slice(ks, src.indexOf('\n', ks)) + '\nthis.knownRoute = knownRoute;', ctx);
  const known = { from: 'ORD', to: 'LAX', uncertain: false };
  assert.strictEqual(ctx.knownRoute(known), true);
  assert.strictEqual(ctx.knownRoute({ ...known, to: 'JFK' }), true, 'hub destination counts as known');
  assert.strictEqual(ctx.knownRoute(null), false, 'unknown route');
  assert.strictEqual(ctx.knownRoute(undefined), false);
  assert.strictEqual(ctx.knownRoute({ ...known, uncertain: true }), false, 'uncertain route');
  assert.strictEqual(ctx.knownRoute({ to: 'LAX', uncertain: false }), false, 'missing origin');
  assert.strictEqual(ctx.knownRoute({ from: 'ORD', uncertain: false }), false, 'missing destination');
  assert(/if \(a\.hex && knownRoute\(rte\)\) focusBtns\.push\(.[^\n]*data-act="fullpath"/.test(src), 'detail Full path button requires a known route');
  assert(!/if \(a\.hex\) focusBtns\.push\(.[^\n]*data-act="fullpath"/.test(src), 'old unconditional Full path button removed');
  assert(src.includes("(knownRoute(rte) ? 'Full path' : 'Selected flight')"), 'track pill fallback label says Full path only for a known route');
}
console.log('ALL FLIGHT DETAIL DESTINATION ROW & FULL PATH CHECKS PASSED');
