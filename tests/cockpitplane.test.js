// Run: node tests/cockpitplane.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const M = require('../static/cockpitmath.js');
const P = require('../static/cockpitplane.js');

const near = (a, b, eps, msg) => assert(Math.abs(a - b) <= eps, (msg || 'near') + ': got ' + a + ', expected ' + b);
const SIZES = ['light', 'regional', 'narrow', 'wide', 'super'];

// 1. Per-category geometry, smooth normals, specular buffer, bounds, and clean palettes
{
  const meshes = {};
  for (const sz of SIZES) {
    const m = P.buildAirlinerMesh(sz);
    meshes[sz] = m;
    assert.strictEqual(m.sizeClass, sz);
    assert(m.vertexCount > 400 && m.vertexCount % 3 === 0, sz + ' detailed mesh');
    assert.strictEqual(m.positions.length, m.vertexCount * 3);
    assert.strictEqual(m.normals.length, m.vertexCount * 3);
    assert.strictEqual(m.colors.length, m.vertexCount * 3);
    assert(m.specular instanceof Float32Array && m.specular.length === m.vertexCount, sz + ' specular');
    for (let i = 0; i < m.vertexCount; i++) {
      const sp = m.specular[i];
      assert(Number.isFinite(sp) && sp >= 0 && sp <= 1, sz + ' spec in [0,1]');
      const nx = m.normals[i * 3], ny = m.normals[i * 3 + 1], nz = m.normals[i * 3 + 2];
      near(Math.hypot(nx, ny, nz), 1.0, 1e-4, sz + ' unit normal');
    }
    const tailOff = M.getMountOffset('tail', sz);
    assert(m.bounds.maxZ < tailOff.upM - 0.2, sz + ' fin top below tail camera');
  }
  assert(meshes.super.vertexCount > meshes.wide.vertexCount, 'super > wide');
  assert(meshes.narrow.vertexCount > meshes.light.vertexCount, 'narrow > light');
  assert(meshes.regional.vertexCount > meshes.light.vertexCount, 'regional > light');
  const accents = new Set(SIZES.map((sz) => P.PALETTES[sz].accent.join(',')));
  assert.strictEqual(accents.size, SIZES.length, 'distinct carrier-neutral accent per category');
  assert.strictEqual(P.buildAirlinerMesh('unknown').sizeClass, 'narrow');
  assert.strictEqual(P.buildAirlinerMesh(null).sizeClass, 'narrow');
}

// 2. Aviation lights: red port, green starboard, white tail, red beacons, white strobes
{
  for (const sz of SIZES) {
    const m = P.buildAirlinerMesh(sz);
    assert(Array.isArray(m.lights) && m.lights.length >= 8, sz + ' lights');
    const port = m.lights.filter((l) => l.kind === 'nav-port');
    const stbd = m.lights.filter((l) => l.kind === 'nav-starboard');
    const tail = m.lights.filter((l) => l.kind === 'nav-tail');
    const beacons = m.lights.filter((l) => l.kind === 'beacon');
    const strobes = m.lights.filter((l) => l.kind === 'strobe');
    assert.strictEqual(port.length, 1);
    assert.strictEqual(stbd.length, 1);
    assert.strictEqual(tail.length, 1);
    assert(beacons.length >= 2);
    assert(strobes.length >= 3);
    assert(port[0].pos[0] < 0 && port[0].color[0] > 0.8 && port[0].color[1] < 0.3);
    assert(stbd[0].pos[0] > 0 && stbd[0].color[1] > 0.8 && stbd[0].color[0] < 0.3);
    near(port[0].pos[0], -stbd[0].pos[0], 1e-4, sz + ' symmetric nav X');
    assert(tail[0].pos[1] < -15 * m.scale && tail[0].color[0] > 0.9 && tail[0].color[1] > 0.9 && tail[0].color[2] > 0.9);
    const dorsal = beacons.find((b) => b.pos[2] > 0);
    assert(dorsal && dorsal.color[0] > 0.9 && dorsal.color[1] < 0.25);
  }
}

// 3. Smooth deterministic light animation curves
{
  const peakBeacon = P.computeLightIntensities(P.BEACON_PERIOD_MS * 0.12);
  const idleBeacon = P.computeLightIntensities(P.BEACON_PERIOD_MS * 0.70);
  assert.strictEqual(peakBeacon.nav, 1.0);
  assert(peakBeacon.beacon > 0.9);
  assert(idleBeacon.beacon < 0.3 && idleBeacon.beacon > 0.1);
  assert(P.computeLightIntensities(35).strobe > 0.85);
  assert.strictEqual(P.computeLightIntensities(110).strobe, 0);
  assert(P.computeLightIntensities(185).strobe > 0.80);
  assert.strictEqual(P.computeLightIntensities(900).strobe, 0);
  const safe = P.computeLightIntensities(NaN);
  assert(Number.isFinite(safe.nav) && Number.isFinite(safe.beacon) && Number.isFinite(safe.strobe));
}

// 4. Static wiring & standing-rules guard (zero external URLs, zero retired names, timeMs wired)
{
  const root = path.join(__dirname, '..');
  const planeSrc = fs.readFileSync(path.join(root, 'static', 'cockpitplane.js'), 'utf8');
  const cockpitSrc = fs.readFileSync(path.join(root, 'static', 'cockpit.js'), 'utf8');
  assert(!/https?:\/\//i.test(planeSrc), 'cockpitplane.js has zero external URLs/CDNs');
  assert(!/sky\s*dome/i.test(planeSrc), 'no retired names in cockpitplane.js');
  assert(cockpitSrc.includes('timeMs: now'), 'cockpit.js passes animation timestamp to planeRenderer.render');
}

console.log('ALL COCKPIT PLANE POLISH CHECKS PASSED');

// Helicopter mesh, rotor spin and reduced motion
{
  assert.strictEqual(typeof P.buildHelicopterMesh, 'function', 'buildHelicopterMesh exported');
  assert.strictEqual(typeof P.computeRotorSpin, 'function', 'computeRotorSpin exported');
  const h = P.buildHelicopterMesh();
  assert.strictEqual(h.variant, 'helicopter');
  for (const part of ['body', 'mainRotor', 'tailRotor', 'disc']) {
    assert(h[part] && h[part].vertexCount > 0, `helicopter ${part} has geometry`);
    assert.strictEqual(h[part].positions.length, h[part].vertexCount * 3, `${part} positions length`);
    for (const v of h[part].positions) assert(Number.isFinite(v), `${part} finite positions`);
  }
  // Main rotor spans ~10.6 m across; tail boom reaches well behind the cabin (y ~ -7 m).
  let maxR = 0;
  for (let i = 0; i < h.mainRotor.positions.length; i += 3) {
    maxR = Math.max(maxR, Math.hypot(h.mainRotor.positions[i], h.mainRotor.positions[i + 1] - P.HELI_MAIN_ROTOR.pivot[1]));
  }
  assert(maxR > 5 && maxR < 5.6, `main rotor radius ~5.3 m, got ${maxR}`);
  let minY = Infinity;
  for (let i = 1; i < h.body.positions.length; i += 3) minY = Math.min(minY, h.body.positions[i]);
  assert(minY < -6.5, `tail boom/fin extend behind cabin, min y ${minY}`);
  // Navigation / beacon / strobe lights present, same kinds as fixed-wing lighting
  const kinds = new Set(h.lights.map((l) => l.kind || l.type || l.name));
  assert(h.lights.length >= 6, 'helicopter has nav/beacon/strobe lights');
  assert(kinds.size >= 3, 'helicopter lights use several distinct light kinds');

  // Spin: continuous over time when motion is allowed, blur disc shown
  const s0 = P.computeRotorSpin(0, false);
  const s1 = P.computeRotorSpin(250, false);
  const s2 = P.computeRotorSpin(500, false);
  assert.strictEqual(s0.spinning, true);
  assert.strictEqual(s0.showDisc, true);
  assert(s1.mainRad !== s0.mainRad && s2.mainRad !== s1.mainRad, 'main rotor angle advances with time');
  assert(s1.tailRad !== s0.tailRad, 'tail rotor angle advances with time');
  for (const t of [0, 100, 5000, 123456, 1e9]) {
    const s = P.computeRotorSpin(t, false);
    assert(s.mainRad >= 0 && s.mainRad < Math.PI * 2, 'main angle wrapped');
    assert(s.tailRad >= 0 && s.tailRad < Math.PI * 2, 'tail angle wrapped');
  }
  // Tail rotor turns faster than the main rotor
  const a = P.computeRotorSpin(100, false), b = P.computeRotorSpin(200, false);
  assert((b.tailRad - a.tailRad) > (b.mainRad - a.mainRad), 'tail rotor faster than main rotor');
  // Reduced motion: fixed pleasant pose at any time, no blur disc
  const r1 = P.computeRotorSpin(0, true);
  const r2 = P.computeRotorSpin(98765, true);
  assert.strictEqual(r1.spinning, false);
  assert.strictEqual(r1.showDisc, false, 'blur disc hidden with reduced motion');
  assert.strictEqual(r1.mainRad, r2.mainRad, 'reduced motion main rotor fixed');
  assert.strictEqual(r1.tailRad, r2.tailRad, 'reduced motion tail rotor fixed');
  for (const bad of [NaN, undefined, -5]) assert(Number.isFinite(P.computeRotorSpin(bad, false).mainRad), 'robust time input');

  // Wiring: cockpit.js passes variant + reducedMotion to the overlay renderer
  const cockpitSrc = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpit.js'), 'utf8');
  assert(cockpitSrc.includes('variant: cam.aircraft.variant'), 'cockpit.js passes aircraft variant');
  assert(cockpitSrc.includes('reducedMotion: reducedMotion'), 'cockpit.js passes reducedMotion');
  assert(cockpitSrc.includes('prefers-reduced-motion'), 'cockpit.js reads prefers-reduced-motion');
  const followSrc = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpitfollow.js'), 'utf8');
  assert(followSrc.includes('category: state.category'), 'follow state carries ADS-B category');
  console.log('ALL HELICOPTER MESH & ROTOR CHECKS PASSED');
}

// Review #39: helicopter WebGL buffers are disposed on variant switch and destroy (no leaks)
{
  function makeFakeGL() {
    let next = 1;
    const live = new Set();
    const stats = { created: 0, deleted: 0, doubleDelete: 0 };
    const gl = new Proxy({}, {
      get(_, prop) {
        if (typeof prop !== 'string') return undefined;
        if (prop === 'createBuffer') return () => { const b = { id: next++ }; live.add(b); stats.created++; return b; };
        if (prop === 'deleteBuffer') return (b) => {
          if (!b) return;
          if (!live.has(b)) { stats.doubleDelete++; return; }
          live.delete(b); stats.deleted++;
        };
        if (prop === 'createShader' || prop === 'createProgram') return () => ({ id: next++ });
        if (prop === 'getShaderParameter' || prop === 'getProgramParameter') return () => true;
        if (prop === 'getAttribLocation') return () => 0;
        if (prop === 'getUniformLocation') return () => ({});
        if (prop === 'getExtension') return () => ({ loseContext() {} });
        if (/^[A-Z0-9_]+$/.test(prop)) return 1;
        return () => undefined;
      },
    });
    return { gl, live, stats };
  }
  function makeCanvas(gl) {
    return {
      width: 0, height: 0, clientWidth: 390, clientHeight: 844,
      getContext: () => gl,
      addEventListener() {}, removeEventListener() {},
    };
  }
  const SHARED = 8; // body pos/norm/col/spec + light pos/quad/col/meta
  const HELI_PARTS = 12; // main rotor, tail rotor, blur disc: pos/norm/col/spec each

  // Helicopter from the start, then destroy
  {
    const f = makeFakeGL();
    const r = P.createPlaneRenderer(makeCanvas(f.gl));
    assert(r, 'renderer created with fake GL');
    assert.strictEqual(f.live.size, SHARED, 'init allocates the shared body + light buffers');
    r.render({ mount: 'tail', variant: 'helicopter', timeMs: 100 });
    assert.strictEqual(f.live.size, SHARED + HELI_PARTS, 'helicopter adds 12 rotor/disc buffers');
    r.render({ mount: 'tail', variant: 'helicopter', timeMs: 200 });
    assert.strictEqual(f.live.size, SHARED + HELI_PARTS, 'same variant does not reallocate');
    r.destroy();
    assert.strictEqual(f.live.size, 0, 'destroy() deletes every buffer including helicopter parts');
    assert.strictEqual(f.stats.doubleDelete, 0, 'no double deletes');
  }
  // Switching helicopter <-> fixed-wing repeatedly never accumulates buffers
  {
    const f = makeFakeGL();
    const r = P.createPlaneRenderer(makeCanvas(f.gl));
    r.render({ mount: 'tail', sizeClass: 'narrow', timeMs: 0 });
    assert.strictEqual(f.live.size, SHARED, 'fixed-wing uses only shared buffers');
    for (let i = 0; i < 5; i++) {
      r.render({ mount: 'tail', variant: 'helicopter', timeMs: i * 50 });
      assert.strictEqual(f.live.size, SHARED + HELI_PARTS, 'switch to helicopter: exactly 12 extra live buffers');
      r.render({ mount: 'tail', sizeClass: 'wide', timeMs: i * 50 });
      assert.strictEqual(f.live.size, SHARED, 'switch back to fixed-wing frees helicopter buffers');
    }
    r.render({ mount: 'tail', variant: 'helicopter', timeMs: 999 });
    r.destroy();
    assert.strictEqual(f.live.size, 0, 'destroy() after switches leaves zero live buffers');
    assert.strictEqual(f.stats.created, f.stats.deleted, 'created == deleted');
    assert.strictEqual(f.stats.doubleDelete, 0, 'no double deletes');
    r.destroy(); // idempotent
    assert.strictEqual(f.stats.doubleDelete, 0, 'second destroy() does not double-delete');
  }
  console.log('ALL HELICOPTER BUFFER DISPOSAL CHECKS PASSED');
}

// Review #39: cockpit.js passes the live viewport aspect to computeCamera()
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'static', 'cockpit.js'), 'utf8');
  const calls = src.split('computeCamera({').slice(1);
  assert.strictEqual(calls.length, 2, 'cockpit.js has two computeCamera() call sites');
  for (const c of calls) {
    const body = c.slice(0, c.indexOf('})'));
    assert(body.includes('viewportAspect: viewportAspect(canvasWrap)'), 'each computeCamera() call passes viewportAspect');
  }
  const base = { lat: 32.92, lon: -96.95, altitudeM: 450, gs: 115, track: 319, typecode: 'EC135', category: 'A7' };
  const land = M.computeCamera(Object.assign({ viewportAspect: 1440 / 900 }, base)).offset;
  const port = M.computeCamera(Object.assign({ viewportAspect: 390 / 844 }, base)).offset;
  const none = M.computeCamera(base).offset;
  assert(Math.abs(port.forwardM) > Math.abs(land.forwardM), 'portrait viewportAspect pulls helicopter camera back');
  assert.strictEqual(none.forwardM, land.forwardM, 'missing viewportAspect falls back to landscape framing');
  assert.deepStrictEqual(land, M.helicopterTailOffset(land.sizeClass, 1440 / 900), 'computeCamera landscape offset matches helicopterTailOffset');
  assert.deepStrictEqual(port, M.helicopterTailOffset(port.sizeClass, 390 / 844), 'computeCamera portrait offset matches helicopterTailOffset');
  console.log('ALL VIEWPORT ASPECT PASSTHROUGH CHECKS PASSED');
}
