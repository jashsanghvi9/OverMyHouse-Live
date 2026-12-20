// Run: node tests/cockpitnav.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const N = require('../static/cockpitnav.js');

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, (msg || '') + ' expected ' + b + ' got ' + a);

// 1. Distance labels follow the units setting
{
  assert.strictEqual(N.formatDistance(8.44, 'imperial'), '8.4 mi');
  assert.strictEqual(N.formatDistance(720.4, 'imperial'), '720 mi');
  assert.strictEqual(N.formatDistance(720.4, 'metric'), '1,159 km');
  assert.strictEqual(N.formatDistance(3, 'metric'), '4.8 km');
  assert.strictEqual(N.formatDistance(null, 'imperial'), '');
  assert.strictEqual(N.formatDistance(NaN, 'metric'), '');
  assert.strictEqual(N.formatDistance(5, 'KM'), '8.0 km');
}

// 2. Great-circle distance and bearing (DFW -> ORD about 802 mi, bearing ~ NNE)
{
  const d = N.distanceMi(32.8968, -97.038, 41.9786, -87.9048);
  near(d, 802, 6, 'DFW-ORD');
  const b = N.bearingDeg(32.8968, -97.038, 41.9786, -87.9048);
  assert.ok(b > 30 && b < 45, 'bearing ' + b);
  assert.strictEqual(N.distanceMi(null, 1, 2, 3), null);
}

// 3. routeKey changes only when the route changes
{
  assert.strictEqual(N.routeKey(null), '');
  assert.strictEqual(N.routeKey({}), '');
  const a = N.routeKey({ from: 'KDFW', to: 'KORD', uncertain: false });
  const b = N.routeKey({ from: 'kdfw', to: 'kord', uncertain: true, source: 'x' });
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, N.routeKey({ from: 'KDFW', to: 'KLAX' }));
  assert.notStrictEqual(a, N.routeKey({ from: 'KDFW', to: 'KORD', via: ['KMEM'] }));
}

// 4. Destination = last route_pts entry (round trips / training flights where to == from)
{
  assert.strictEqual(N.pickDestination(null), null);
  assert.strictEqual(N.pickDestination({ route_pts: [] }), null);
  assert.strictEqual(N.pickDestination({ route_pts: [{ code: 'KDFW', lat: 32.9, lon: -97 }] }), null);
  const tr = {
    route: { from: 'KDFW', to: 'KORD', uncertain: true },
    route_pts: [
      { code: 'KDFW', lat: 32.8968, lon: -97.038 },
      { code: 'KMEM', lat: 35.04, lon: -89.98 },
      { code: 'KORD', name: "Chicago O'Hare", city: 'Chicago', lat: 41.9786, lon: -87.9048 },
    ],
  };
  // Off-corridor (uncertain) route: no guessed destination on the Tail View pointer.
  assert.strictEqual(N.pickDestination(tr), null);
  const d = N.pickDestination({ ...tr, route: { ...tr.route, uncertain: false } });
  assert.strictEqual(d.code, 'KORD');
  assert.strictEqual(d.uncertain, false);
  near(d.lat, 41.9786, 1e-9);
  const rt = N.pickDestination({
    route: { from: 'KADS', to: 'KADS' },
    route_pts: [{ code: 'KADS', lat: 32.97, lon: -96.84 }, { code: 'KADS', lat: 32.97, lon: -96.84 }],
  });
  assert.strictEqual(rt.code, 'KADS');
  assert.strictEqual(rt.uncertain, false);
  // Missing code falls back to route.to; bad coordinates hide it.
  assert.strictEqual(N.pickDestination({ route: { to: 'KAUS' }, route_pts: [{ lat: 1, lon: 1 }, { lat: 30.19, lon: -97.67 }] }).code, 'KAUS');
  assert.strictEqual(N.pickDestination({ route_pts: [{ lat: 1, lon: 1 }, { code: 'X', lat: null, lon: 2 }] }), null);
}

// 5. Trail merge: overlapping /api/state windows do not duplicate points
{
  const base = [[1, 1, 100, 0], [2, 2, 100, 1], [3, 3, 100, 2]];
  const inc = [[2, 2, 100], [3, 3, 100], [4, 4, 100], [5, 5, 100]];
  assert.deepStrictEqual(N.mergeTrail(base, inc), [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]]);
  assert.deepStrictEqual(N.mergeTrail([], inc), [[2, 2], [3, 3], [4, 4], [5, 5]]);
  assert.deepStrictEqual(N.mergeTrail(base, []), [[1, 1], [2, 2], [3, 3]]);
  assert.deepStrictEqual(N.mergeTrail(base, [[9, 9]]), [[1, 1], [2, 2], [3, 3], [9, 9]]);
  assert.strictEqual(N.mergeTrail(base, inc, 3).length, 3);
  assert.deepStrictEqual(N.mergeTrail(base, inc, 3)[2], [5, 5]);
  assert.deepStrictEqual(N.normTrail([[1, 2], ['x', 3], null, [4, 5]]), [[1, 2], [4, 5]]);
}

// 6. Projection: centre, sides, behind, pitch and roll
const VP = { width: 1440, height: 900 };
const cam = (o) => Object.assign({ lon: -97.0, lat: 33.0, altM: 3000, bearing: 0, pitch: 90, roll: 0, fovDeg: 36.87 }, o);
{
  // Level camera facing north, target 50 km north at camera height -> dead centre.
  const p = N.projectPoint(cam({}), { lon: -97.0, lat: 33.45, altM: 3000 }, VP);
  assert.ok(p.inFront);
  near(p.x, 720, 0.5, 'centre x');
  near(p.y, 450, 0.5, 'centre y');
  // Target slightly east -> right of centre; below camera height -> below centre.
  const r = N.projectPoint(cam({}), { lon: -96.9, lat: 33.45, altM: 0 }, VP);
  assert.ok(r.x > 720 && r.y > 450);
  // Facing east, the same northern target is to the left (off screen) and sx < 0.
  const l = N.projectPoint(cam({ bearing: 90 }), { lon: -97.0, lat: 33.45, altM: 3000 }, VP);
  assert.ok(l.sx < 0);
  // Facing south, a northern target is behind the camera.
  const b = N.projectPoint(cam({ bearing: 180 }), { lon: -97.0, lat: 33.45, altM: 0 }, VP);
  assert.strictEqual(b.inFront, false);
  assert.ok(Number.isNaN(b.x));
  // Looking straight down (pitch 0) at the point below: centre of the screen.
  const d = N.projectPoint(cam({ pitch: 0 }), { lon: -97.0, lat: 33.0, altM: 0 }, VP);
  near(d.x, 720, 0.5);
  near(d.y, 450, 0.5);
  // Positive roll (right bank) moves a target that was to the right upward on screen.
  const r0 = N.projectPoint(cam({}), { lon: -96.95, lat: 33.45, altM: 3000 }, VP);
  const r1 = N.projectPoint(cam({ roll: 20 }), { lon: -96.95, lat: 33.45, altM: 3000 }, VP);
  assert.ok(r1.y < r0.y, 'roll lifts right-side target');
  // Bad input
  assert.strictEqual(N.projectPoint(cam({}), { lon: null, lat: 1 }, VP), null);
  assert.strictEqual(N.projectPoint(cam({}), { lon: 1, lat: 1 }, { width: 0, height: 0 }), null);
  // Basis stays orthonormal for any pose.
  const B = N.cameraBasis(37, 73, -14);
  const dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
  near(dot(B.forward, B.right), 0, 1e-12);
  near(dot(B.forward, B.up), 0, 1e-12);
  near(dot(B.right, B.up), 0, 1e-12);
  near(dot(B.up, B.up), 1, 1e-12);
}

// 7. Pointer placement: on screen vs clamped edge with chevron angle
{
  const ins = { top: 100, bottom: 80, left: 70, right: 70 };
  const on = N.placePointer({ inFront: true, x: 900, y: 400, sx: 1, sy: 0 }, VP, ins, []);
  assert.strictEqual(on.mode, 'onscreen');
  assert.strictEqual(on.x, 900);
  const right = N.placePointer({ inFront: true, x: 4000, y: 450, sx: 2, sy: 0 }, VP, ins, []);
  assert.strictEqual(right.mode, 'edge');
  near(right.x, 1370, 1e-9);
  near(right.y, 450, 1e-9);
  near(right.angleDeg, 0, 1e-9);
  const left = N.placePointer({ inFront: false, x: NaN, y: NaN, sx: -1, sy: 0.1 }, VP, ins, []);
  assert.strictEqual(left.mode, 'edge');
  near(left.x, 70, 1e-9);
  assert.ok(left.y > 450);
  const astern = N.placePointer({ inFront: false, x: NaN, y: NaN, sx: 0, sy: 0 }, VP, ins, []);
  near(astern.y, 820, 1e-9);
  near(astern.angleDeg, 90, 1e-9);
  const up = N.placePointer({ inFront: true, x: 720, y: -5000, sx: 0, sy: -1 }, VP, ins, []);
  near(up.y, 100, 1e-9);
  // A clamped pointer never sits on the minimap: it is pushed above it.
  const mini = { left: 12, top: 640, right: 180, bottom: 808 };
  const sw = N.placePointer({ inFront: false, x: NaN, y: NaN, sx: -1, sy: 0.55 }, VP, ins, [mini]);
  assert.ok(!(sw.x >= mini.left && sw.x <= mini.right && sw.y >= mini.top && sw.y <= mini.bottom), JSON.stringify(sw));
  assert.ok(sw.y <= mini.top);
  // An on-screen point hidden behind a HUD panel is clamped and pushed below the panel.
  const hud = { left: 1240, top: 70, right: 1420, bottom: 200 };
  const under = N.placePointer({ inFront: true, x: 1300, y: 120, sx: 1, sy: -0.6 }, VP, ins, [hud]);
  assert.strictEqual(under.mode, 'edge');
  assert.ok(under.y > hud.bottom);
  assert.strictEqual(N.placePointer(null, VP, ins, []), null);
  // On-screen label flips below the marker when the label above would cover a HUD panel.
  const lbl = { width: 60, height: 40, gap: 12 };
  const hudL = { left: 18, top: 54, right: 180, bottom: 155 };
  const flip = N.placePointer({ inFront: true, x: 200, y: 170, sx: 0, sy: 0 }, { width: 844, height: 390 }, ins, [hudL], lbl);
  assert.strictEqual(flip.mode, 'onscreen');
  assert.strictEqual(flip.label, 'below');
  const keep = N.placePointer({ inFront: true, x: 420, y: 200, sx: 0, sy: 0 }, { width: 844, height: 390 }, ins, [hudL], lbl);
  assert.strictEqual(keep.label, 'above');
  assert.strictEqual(N.placePointer({ inFront: true, x: 200, y: 170, sx: 0, sy: 0 }, { width: 844, height: 390 }, ins, [hudL]).label, 'above');
  // Above and below both cover the panel: the label moves to the side.
  const side = N.placePointer({ inFront: true, x: 200, y: 110, sx: 0, sy: 0 }, { width: 844, height: 390 }, ins, [hudL], lbl);
  assert.strictEqual(side.label, 'right');
  assert.strictEqual(right.label, 'center');
}

// 8. Minimap radius and plane-centred points
{
  assert.strictEqual(N.minimapRadiusMi({ gsKt: 0 }), 5);
  assert.strictEqual(N.minimapRadiusMi({ gsKt: 150 }), 25);
  assert.strictEqual(N.minimapRadiusMi({ gsKt: 450 }), 50);
  assert.strictEqual(N.minimapRadiusMi({ gsKt: 150, homeDistMi: 40 }), 50);
  assert.strictEqual(N.minimapRadiusMi({ gsKt: 150, homeDistMi: 300 }), 25); // far home is a rim marker
  assert.strictEqual(N.minimapRadiusMi({ gsKt: 5000 }), 200);
  const c = { lat: 33, lon: -97 };
  const ctr = N.minimapPoint(33, -97, c, 25, 200, null);
  near(ctr.x, 100, 1e-9);
  near(ctr.y, 100, 1e-9);
  const north = N.minimapPoint(33.1, -97, c, 25, 200, null);
  assert.ok(north.y < 100 && Math.abs(north.x - 100) < 1e-6 && !north.clamped);
  const far = N.minimapPoint(41.97, -87.9, c, 25, 200, null);
  assert.ok(far.clamped);
  near(Math.hypot(far.x - 100, far.y - 100), 91, 1e-6);
  // Heading-up (track 90): a point due east is drawn straight up.
  const east = N.minimapPoint(33, -96.9, c, 25, 200, 90);
  assert.ok(east.y < 100 && Math.abs(east.x - 100) < 1e-6);
  assert.strictEqual(N.minimapPoint(null, 1, c, 25, 200), null);
}

// 9. Wiring guards: lazy-loaded, display-only, text via textContent, safe-area CSS
{
  const root = path.join(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'static', 'app.js'), 'utf8');
  const cockpit = fs.readFileSync(path.join(root, 'static', 'cockpit.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'static', 'style.css'), 'utf8');
  const index = fs.readFileSync(path.join(root, 'static', 'index.html'), 'utf8');
  assert.ok(app.includes("loadScript('cockpitnav.js')"), 'cockpitnav.js lazy-loaded');
  assert.ok(!index.toLowerCase().includes('cockpitnav'), 'not eagerly loaded');
  const navStart = cockpit.indexOf('function buildNavDOM');
  const navEnd = cockpit.indexOf('function tick()');
  assert.ok(navStart > 0 && navEnd > navStart);
  const navSrc = cockpit.slice(navStart, navEnd);
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(navSrc), 'pointer/minimap text only via textContent');
  assert.ok(navSrc.includes("'api/track/' + encodeURIComponent(hex)"));
  assert.ok(!/navPendingKey\s*=\s*null/.test(cockpit), 'pending refresh is not cleared before the response');
  assert.ok(cockpit.includes('N.applyTrackResult(navSync, tr)'), 'responses go through the route-key check');
  assert.ok(cockpit.includes('N.noteRoute(navSync, hit.route)'), 'route changes go through noteRoute');
  assert.strictEqual((cockpit.match(/fetch\('api\/track\//g) || []).length, 1, 'a single api/track fetch site');
  // The only other fetch is the Tail View fast-poll lease (POST api/tail-lease).
  assert.strictEqual((cockpit.match(/fetch\(/g) || []).length, 2, 'only api/track and api/tail-lease fetches');
  assert.strictEqual((cockpit.match(/fetch\('api\/tail-lease'/g) || []).length, 1, 'a single lease fetch site');
  const block = (sel) => {
    const i = css.indexOf(sel + ' {');
    assert.ok(i >= 0, sel);
    return css.slice(i, css.indexOf('}', i));
  };
  assert.ok(block('.cockpit-dest').includes('pointer-events: none'));
  assert.ok(block('.cockpit-minimap').includes('pointer-events: none'));
  const bar = block('.cockpit-bar');
  const shorthand = bar.indexOf('padding: .75rem 1rem');
  assert.ok(shorthand >= 0 && bar.indexOf('padding-top: max(.75rem, env(safe-area-inset-top') > shorthand, 'safe-area longhand after shorthand');
  assert.ok(bar.indexOf('env(safe-area-inset-left') > shorthand && bar.indexOf('env(safe-area-inset-right') > shorthand);
  const land = css.slice(css.indexOf('@media (max-height: 480px) and (orientation: landscape)'));
  assert.ok(/\.cockpit-bar \{[^}]*safe-area-inset-left[^}]*safe-area-inset-left|\.cockpit-bar \{[^}]*safe-area-inset-right[^}]*safe-area-inset-left/.test(land), 'landscape bar keeps side insets');
}

// 10. Track sync: route change hides the old destination; failures retry; stale responses ignored
{
  const R1 = { from: 'KDFW', to: 'KORD' };
  const R2 = { from: 'KDFW', to: 'KAUS' };
  const T1 = { route: R1, route_pts: [{ code: 'KDFW', lat: 32.9, lon: -97.04 }, { code: 'KORD', lat: 41.98, lon: -87.9 }] };
  const T2 = { route: R2, route_pts: [{ code: 'KDFW', lat: 32.9, lon: -97.04 }, { code: 'KAUS', lat: 30.19, lon: -97.67 }] };
  const MIN = N.TRACK_REFETCH_MIN_MS;
  assert.strictEqual(MIN, 15000);

  // Open: one read, accepted.
  const sy = N.openTrackSync(N.createTrackSync(), R1);
  assert.strictEqual(sy.dest, null);
  assert.strictEqual(N.shouldFetchTrack(sy, 0), true);
  N.noteFetchStarted(sy, 0);
  assert.strictEqual(N.applyTrackResult(sy, T1), true);
  assert.strictEqual(sy.dest.code, 'KORD');
  assert.strictEqual(N.noteRoute(sy, { from: 'kdfw', to: 'kord', uncertain: true }), false); // same route
  assert.strictEqual(N.shouldFetchTrack(sy, 60000), false); // no re-read while the route is unchanged

  // Route changes and then the fetch fails: no stale destination is shown, and it retries.
  assert.strictEqual(N.noteRoute(sy, R2), true);
  assert.strictEqual(sy.dest, null, 'old destination dropped as soon as the route changes');
  assert.strictEqual(N.shouldFetchTrack(sy, 5000), false, 'throttled within 15 s of the last read');
  assert.strictEqual(N.shouldFetchTrack(sy, MIN), true);
  N.noteFetchStarted(sy, MIN);
  assert.strictEqual(N.applyTrackResult(sy, null), false); // network error / non-OK / bad JSON
  assert.strictEqual(sy.dest, null);
  assert.strictEqual(N.shouldFetchTrack(sy, MIN + 2000), false);
  assert.strictEqual(N.shouldFetchTrack(sy, 2 * MIN), true, 'failed refresh stays armed for a retry');
  N.noteFetchStarted(sy, 2 * MIN);
  assert.strictEqual(N.applyTrackResult(sy, T1), false, 'late response for the old route is ignored');
  assert.strictEqual(sy.dest, null);
  assert.strictEqual(N.shouldFetchTrack(sy, 3 * MIN), true);
  N.noteFetchStarted(sy, 3 * MIN);
  assert.strictEqual(N.applyTrackResult(sy, T2), true);
  assert.strictEqual(sy.dest.code, 'KAUS');
  assert.strictEqual(N.shouldFetchTrack(sy, 10 * MIN), false);

  // Route disappears: hidden, nothing to fetch.
  assert.strictEqual(N.noteRoute(sy, null), true);
  assert.strictEqual(sy.dest, null);
  assert.strictEqual(N.shouldFetchTrack(sy, 20 * MIN), false);

  // Failed first read at open is retried after the window.
  const so = N.openTrackSync(N.createTrackSync(), R1);
  N.noteFetchStarted(so, 1000);
  assert.strictEqual(N.applyTrackResult(so, undefined), false);
  assert.strictEqual(N.shouldFetchTrack(so, 1000 + MIN - 1), false);
  assert.strictEqual(N.shouldFetchTrack(so, 1000 + MIN), true);
  N.noteFetchStarted(so, 1000 + MIN);
  assert.strictEqual(N.applyTrackResult(so, T1), true);
  assert.strictEqual(so.dest.code, 'KORD');

  // Matching response without usable route_pts: accepted, pointer stays hidden, no re-read loop.
  const sn = N.openTrackSync(N.createTrackSync(), R1);
  N.noteFetchStarted(sn, 0);
  assert.strictEqual(N.applyTrackResult(sn, { route: R1, route_pts: [] }), true);
  assert.strictEqual(sn.dest, null);
  assert.strictEqual(N.shouldFetchTrack(sn, 10 * MIN), false);

  // Open with no route: nothing armed.
  const se = N.openTrackSync(N.createTrackSync(), null);
  assert.strictEqual(N.shouldFetchTrack(se, 10 * MIN), false);
}
console.log('cockpitnav tests passed');
