'use strict';
// Multi-leg (A→B→C) and round-trip (A→B→A) route paths, active leg, and destination row.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SkyMath = require('../static/skymath.js');

const DFW = { code: 'DFW', lat: 32.8968, lon: -97.0380 };
const BMI = { code: 'BMI', lat: 40.4771, lon: -88.9159 };
const RT = [DFW, BMI, DFW];
const near = (p, q, eps = 1e-6) => Math.abs(p[0] - q[0]) < eps && Math.abs(p[1] - q[1]) < eps;
const ll = (p) => [p.lat, p.lon];

// Round trip outbound: climbing north out of DFW toward BMI
{
  const plane = { lat: 33.45, lon: -96.75, track: 20, vrate: 1800 };
  const pos = [plane.lat, plane.lon];
  assert.strictEqual(SkyMath.activeLeg(RT, plane).index, 0, 'outbound leg DFW→BMI');
  const plan = SkyMath.fullPathPlan(RT, pos, plane);
  assert.deepStrictEqual(plan.lines.map((l) => l.kind), ['flown', 'remaining']);
  assert.ok(near(plan.lines[0].a, ll(DFW)) && near(plan.lines[0].b, pos), 'DFW → plane solid');
  assert.ok(near(plan.lines[1].a, pos) && near(plan.lines[1].b, ll(BMI)), 'plane → BMI dashed');
  assert.deepStrictEqual(plan.markers.map((m) => m.code).sort(), ['BMI', 'DFW'], '2 distinct markers');
  assert.strictEqual(plan.destCode, 'BMI');
  assert.deepStrictEqual(plan.markers.filter((m) => m.dest).map((m) => m.code), ['BMI']);
}

// Round trip inbound: heading south toward DFW, past BMI
{
  const plane = { lat: 38.0, lon: -92.0, track: 215, vrate: -300 };
  const pos = [plane.lat, plane.lon];
  assert.strictEqual(SkyMath.activeLeg(RT, plane).index, 1, 'return leg BMI→DFW');
  const plan = SkyMath.fullPathPlan(RT, pos, plane);
  assert.deepStrictEqual(plan.lines.map((l) => l.kind), ['flown', 'remaining']);
  assert.ok(near(plan.lines[0].a, ll(BMI)) && near(plan.lines[0].b, pos), 'BMI → plane solid');
  assert.ok(near(plan.lines[1].a, pos) && near(plan.lines[1].b, ll(DFW)), 'plane → DFW dashed');
  assert.strictEqual(plan.markers.length, 2, '2 distinct markers (DFW not duplicated)');
  assert.strictEqual(plan.destCode, 'DFW');
  assert.deepStrictEqual(plan.markers.filter((m) => m.dest).map((m) => m.code), ['DFW']);
}

// Missing-track fallback near A: climbing = outbound, descending = return
{
  assert.strictEqual(SkyMath.activeLeg(RT, { lat: 33.0, lon: -97.0, track: null, vrate: 1500 }).index, 0);
  assert.strictEqual(SkyMath.activeLeg(RT, { lat: 33.0, lon: -97.0, track: null, vrate: -900 }).index, 1);
  assert.strictEqual(SkyMath.activeLeg(RT, { lat: 32.91, lon: -97.03, track: 200, vrate: 1500 }).index, 0, 'very close to A, climbing');
  assert.strictEqual(SkyMath.activeLeg(RT, { lat: 36.5, lon: -91.0, vrate: -800 }).index, 1, 'no track, descending away from A');
  assert.strictEqual(SkyMath.activeLeg(RT, { lat: 36.5, lon: -91.0, vrate: 800 }).index, 0, 'no track, climbing away from A');
}

// Linear A→B→C: leg 0 and leg 1, prior / active / future styling, B never skipped
{
  const A = { code: 'A', lat: 33, lon: -97 }, B = { code: 'B', lat: 36, lon: -90 }, C = { code: 'C', lat: 40, lon: -80 };
  const L = [A, B, C];
  const p0 = { lat: 34.5, lon: -93.5, track: 60, vrate: 0 };
  const plan0 = SkyMath.fullPathPlan(L, [p0.lat, p0.lon], p0);
  assert.strictEqual(plan0.leg.index, 0);
  assert.deepStrictEqual(plan0.lines.map((l) => l.kind), ['flown', 'remaining', 'remaining']);
  assert.ok(near(plan0.lines[1].b, ll(B)) && near(plan0.lines[2].a, ll(B)) && near(plan0.lines[2].b, ll(C)), 'B→C future leg drawn, B not skipped');
  assert.deepStrictEqual(plan0.markers.map((m) => m.code), ['A', 'B', 'C']);
  assert.strictEqual(plan0.destCode, 'B');

  const p1 = { lat: 38, lon: -85, track: 65, vrate: 0 };
  const plan1 = SkyMath.fullPathPlan(L, [p1.lat, p1.lon], p1);
  assert.strictEqual(plan1.leg.index, 1);
  assert.deepStrictEqual(plan1.lines.map((l) => l.kind), ['flown', 'flown', 'remaining']);
  assert.ok(near(plan1.lines[0].a, ll(A)) && near(plan1.lines[0].b, ll(B)), 'prior leg A→B flown');
  assert.ok(near(plan1.lines[1].a, ll(B)) && near(plan1.lines[2].b, ll(C)), 'active leg B → plane → C');
  assert.strictEqual(plan1.destCode, 'C');

  const none = SkyMath.fullPathPlan(L, null, null);
  assert.deepStrictEqual(none.lines.map((l) => l.kind), ['route', 'route']);
  assert.deepStrictEqual(none.markers.map((m) => m.code), ['A', 'B', 'C']);
}

// curPos null round trip: segment loop, deduplicated endpoint markers
{
  const plan = SkyMath.fullPathPlan(RT, null, null);
  assert.deepStrictEqual(plan.lines.map((l) => l.kind), ['route', 'route']);
  assert.deepStrictEqual(plan.markers.map((m) => m.code).sort(), ['BMI', 'DFW']);
}

// Standard 2-stop A→B regression
{
  const A = { code: 'A', lat: 33, lon: -97 }, B = { code: 'B', lat: 36, lon: -90 };
  const pos = [34.5, -93.5];
  const plan = SkyMath.fullPathPlan([A, B], pos, { lat: 34.5, lon: -93.5, track: 60 });
  assert.deepStrictEqual(plan.lines.map((l) => l.kind), ['flown', 'remaining']);
  assert.ok(near(plan.lines[0].a, ll(A)) && near(plan.lines[1].b, ll(B)));
  assert.strictEqual(plan.destCode, 'B');
  const none = SkyMath.fullPathPlan([A, B], null, null);
  assert.deepStrictEqual(none.lines.map((l) => l.kind), ['route']);
  assert.strictEqual(none.destCode, 'B');
  assert.deepStrictEqual(none.markers.map((m) => [m.code, m.dest]), [['A', false], ['B', true]]);
  assert.deepStrictEqual(SkyMath.fullPathPlan([], pos, null), { lines: [], markers: [], leg: null });
  assert.strictEqual(SkyMath.activeLeg(RT, { lat: null }), null);
  assert.doesNotThrow(() => SkyMath.fullPathPlan([null, { lat: 'x' }, DFW], [NaN, Infinity], { lat: 'a' }));
  assert.doesNotThrow(() => SkyMath.activeLeg(null, null));
}

// drawFullPath uses the plan; marker labels stay escaped
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'static', 'app.js'), 'utf8');
  assert.ok(src.includes('SkyMath.fullPathPlan(rpts, curPos, state)'), 'drawFullPath uses SkyMath.fullPathPlan');
  assert.ok(!/const orig = rpts\[0\], dest = rpts\[rpts\.length - 1\]/.test(src), 'old first→plane→last drawing removed');
  assert.ok(src.includes('$' + '{esc(m.code)}'), 'route marker code escaped');
}

// Destination row follows the active leg
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'static', 'app.js'), 'utf8');
  const start = src.indexOf('const coordOk = ');
  const end = src.indexOf('const ownerShort = ');
  const ctx = { SkyMath, selectedTrack: null };
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end) + '\nthis.destRowInfo = destRowInfo;', ctx);
  const HUB = { code: 'DFW' };
  const rte = { from: 'DFW', to: 'DFW', uncertain: false };
  const track = (hex) => ({ hex, route_pts: RT, route: rte });

  ctx.selectedTrack = track('abc');
  const out = ctx.destRowInfo({ hex: 'abc', lat: 33.45, lon: -96.75, track: 20, vrate: 1800 }, rte, HUB, 'imperial');
  assert.ok(out && out.label === 'To BMI', 'outbound round trip shows TO BMI, got ' + JSON.stringify(out));
  const back = ctx.destRowInfo({ hex: 'abc', lat: 38.0, lon: -92.0, track: 215, vrate: -300, eta_min: 40 }, rte, HUB, 'imperial');
  assert.strictEqual(back.label, 'To DFW', 'return leg shows TO DFW');
  assert.ok(/~40 min ETA/.test(back.value), 'hub destination keeps ETA suffix: ' + back.value);
  const metric = ctx.destRowInfo({ hex: 'abc', lat: 33.45, lon: -96.75, track: 20, vrate: 1800 }, rte, HUB, 'metric');
  assert.ok(/km$/.test(metric.value), 'metric units');

  const L = [{ code: 'A', lat: 33, lon: -97 }, { code: 'B', lat: 36, lon: -90 }, { code: 'C', lat: 40, lon: -80 }];
  ctx.selectedTrack = null;
  assert.strictEqual(ctx.destRowInfo({ hex: 'z', lat: 34.5, lon: -93.5, track: 60 }, { from: 'A', to: 'C', stops: L }, null, 'imperial').label, 'To B');
  assert.strictEqual(ctx.destRowInfo({ hex: 'z', lat: 38, lon: -85, track: 65 }, { from: 'A', to: 'C', stops: L }, null, 'imperial').label, 'To C');

  ctx.selectedTrack = track('other');
  assert.strictEqual(ctx.destRowInfo({ hex: 'abc', lat: 33.45, lon: -96.75 }, { from: 'DFW', to: 'BMI', to_lat: BMI.lat, to_lon: BMI.lon }, HUB, 'imperial').label, 'To BMI');
  assert.strictEqual(ctx.destRowInfo({ hex: 'abc', lat: 33.45, lon: -96.75 }, { ...rte, uncertain: true }, HUB, 'imperial'), null);
}

// Review #52: near the turnaround B the climb/descent fallback is inverted.
{
  const nearB = { lat: 40.50, lon: -88.92 };
  assert.strictEqual(SkyMath.activeLeg(RT, { ...nearB, track: null, vrate: 1500 }).index, 1, 'near B, no track, climbing out -> return leg B→A');
  assert.strictEqual(SkyMath.activeLeg(RT, { ...nearB, track: null, vrate: -900 }).index, 0, 'near B, no track, descending in -> outbound leg A→B');
  assert.strictEqual(SkyMath.activeLeg(RT, { ...nearB, track: 30, vrate: 1500 }).index, 1, 'near B, climbing out -> return even with a track');
  assert.strictEqual(SkyMath.activeLeg(RT, { ...nearB, track: 210, vrate: -900 }).index, 0, 'near B, descending in -> outbound even with a track');
  assert.strictEqual(SkyMath.activeLeg(RT, { lat: 32.90, lon: -97.04, track: null, vrate: 1500 }).index, 0, 'near A climbing -> outbound (unchanged)');
  assert.strictEqual(SkyMath.activeLeg(RT, { lat: 32.90, lon: -97.04, track: null, vrate: -900 }).index, 1, 'near A descending -> return (unchanged)');
  const back = SkyMath.fullPathPlan(RT, [nearB.lat, nearB.lon], { ...nearB, track: null, vrate: 1500 });
  assert.strictEqual(back.destCode, 'DFW', 'climbing out of B: active destination is DFW');
}

// Review #52: whole-route line sits under the banner; dead code removed; navTrack reset.
{
  const app = fs.readFileSync(path.join(__dirname, '..', 'static', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'static', 'style.css'), 'utf8');
  const cockpit = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpit.js'), 'utf8');
  assert.ok(/\.dlg-route \{[^}]*flex-wrap: wrap/.test(css), '.dlg-route wraps');
  assert.ok(/\.dlg-route-legs \{[^}]*flex: 1 0 100%/.test(css), '.dlg-route-legs takes a full row');
  assert.ok(app.includes('dlg-route-legs'), 'banner renders whole-route line');
  assert.ok(!app.includes('ln.legDone'), 'dead legDone branch removed');
  assert.strictEqual((cockpit.match(/navTrack = null;/g) || []).length, 4, 'navTrack declared null and reset in start, route change, close');
}
console.log('ALL MULTI-LEG ROUTE PATH CHECKS PASSED');
