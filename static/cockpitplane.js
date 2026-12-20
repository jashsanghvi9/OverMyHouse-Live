'use strict';
/* Original 3D aircraft mesh generator & lightweight WebGL overlay renderer
 * for the experimental Tail View camera.
 *
 * License: MIT (100% original procedural geometry authored for OverMyHouse; zero third-party
 * libraries, zero external assets, zero airline liveries, logos or wordmarks, CSP-clean).
 */
(function (root) {
  const CockpitMath = (typeof module !== 'undefined' && module.exports)
    ? require('./cockpitmath.js')
    : root.CockpitMath;

  const D2R = Math.PI / 180;
  const DEFAULT_FOV_DEG = 36.86989764584402;

  // Aviation light timing (milliseconds)
  const BEACON_PERIOD_MS = 1200;
  const STROBE_PERIOD_MS = 1500;

  // Light kind ids for GPU shader lookup (u_intensities = vec4(nav, beacon, strobe, landing))
  const LIGHT_KIND_ID = Object.freeze({
    'nav-port': 0,
    'nav-starboard': 0,
    'nav-tail': 0,
    beacon: 1,
    strobe: 2,
    landing: 3,
  });

  // Tasteful carrier-neutral original palettes (zero airline logos or wordmarks)
  const PALETTES = Object.freeze({
    narrow: Object.freeze({
      fuseTop:    [0.96, 0.97, 0.99],
      fuseMid:    [0.91, 0.93, 0.96],
      fuseBelly:  [0.64, 0.69, 0.77],
      accent:     [0.15, 0.42, 0.66], // horizon ocean-teal
      pinstripe:  [0.44, 0.74, 0.89],
      wingTop:    [0.86, 0.88, 0.92],
      wingBot:    [0.68, 0.72, 0.79],
      wingLE:     [0.78, 0.82, 0.87], // metallic leading edge slat
      wingFlap:   [0.66, 0.70, 0.77],
      wingPanel:  [0.76, 0.79, 0.85], // spoiler / walkway panel
      tailFin:    [0.17, 0.44, 0.68],
      tailTrim:   [0.44, 0.74, 0.89],
      winglet:    [0.16, 0.43, 0.67],
      engine:     [0.89, 0.91, 0.95],
      engineLip:  [0.76, 0.80, 0.86],
      engineBand: [0.16, 0.43, 0.67],
      engineIn:   [0.11, 0.14, 0.19],
      exhaust:    [0.28, 0.31, 0.37],
      glass:      [0.09, 0.15, 0.24],
      window:     [0.14, 0.20, 0.30],
      radome:     [0.93, 0.95, 0.98],
    }),
    wide: Object.freeze({
      fuseTop:    [0.96, 0.97, 0.99],
      fuseMid:    [0.91, 0.93, 0.96],
      fuseBelly:  [0.63, 0.68, 0.76],
      accent:     [0.19, 0.33, 0.62], // deep sapphire
      pinstripe:  [0.82, 0.68, 0.38], // subtle champagne-gold
      wingTop:    [0.86, 0.88, 0.92],
      wingBot:    [0.67, 0.71, 0.78],
      wingLE:     [0.79, 0.82, 0.88],
      wingFlap:   [0.65, 0.69, 0.76],
      wingPanel:  [0.76, 0.79, 0.85],
      tailFin:    [0.19, 0.33, 0.62],
      tailTrim:   [0.82, 0.68, 0.38],
      winglet:    [0.19, 0.33, 0.62],
      engine:     [0.90, 0.92, 0.96],
      engineLip:  [0.77, 0.81, 0.87],
      engineBand: [0.19, 0.33, 0.62],
      engineIn:   [0.10, 0.13, 0.18],
      exhaust:    [0.27, 0.30, 0.36],
      glass:      [0.09, 0.15, 0.24],
      window:     [0.14, 0.20, 0.30],
      radome:     [0.93, 0.95, 0.98],
    }),
    super: Object.freeze({
      fuseTop:    [0.96, 0.97, 0.99],
      fuseMid:    [0.91, 0.93, 0.96],
      fuseBelly:  [0.62, 0.67, 0.75],
      accent:     [0.17, 0.27, 0.48], // slate-navy
      pinstripe:  [0.36, 0.66, 0.88], // crisp sky-blue
      wingTop:    [0.85, 0.88, 0.92],
      wingBot:    [0.66, 0.70, 0.78],
      wingLE:     [0.78, 0.82, 0.87],
      wingFlap:   [0.64, 0.69, 0.76],
      wingPanel:  [0.75, 0.78, 0.84],
      tailFin:    [0.17, 0.27, 0.48],
      tailTrim:   [0.36, 0.66, 0.88],
      winglet:    [0.17, 0.27, 0.48],
      engine:     [0.89, 0.91, 0.95],
      engineLip:  [0.76, 0.80, 0.86],
      engineBand: [0.17, 0.27, 0.48],
      engineIn:   [0.10, 0.13, 0.18],
      exhaust:    [0.27, 0.30, 0.36],
      glass:      [0.09, 0.15, 0.24],
      window:     [0.14, 0.20, 0.30],
      radome:     [0.93, 0.95, 0.98],
    }),
    regional: Object.freeze({
      fuseTop:    [0.96, 0.97, 0.99],
      fuseMid:    [0.90, 0.92, 0.95],
      fuseBelly:  [0.65, 0.70, 0.77],
      accent:     [0.23, 0.40, 0.60], // slate-cobalt
      pinstripe:  [0.84, 0.48, 0.28], // warm sunset-amber
      wingTop:    [0.86, 0.88, 0.92],
      wingBot:    [0.68, 0.72, 0.79],
      wingLE:     [0.78, 0.82, 0.87],
      wingFlap:   [0.66, 0.70, 0.77],
      wingPanel:  [0.76, 0.79, 0.85],
      tailFin:    [0.23, 0.40, 0.60],
      tailTrim:   [0.84, 0.48, 0.28],
      winglet:    [0.23, 0.40, 0.60],
      engine:     [0.89, 0.91, 0.95],
      engineLip:  [0.76, 0.80, 0.86],
      engineBand: [0.84, 0.48, 0.28],
      engineIn:   [0.11, 0.14, 0.19],
      exhaust:    [0.28, 0.31, 0.37],
      glass:      [0.09, 0.15, 0.24],
      window:     [0.14, 0.20, 0.30],
      radome:     [0.93, 0.95, 0.98],
    }),
    light: Object.freeze({
      fuseTop:    [0.97, 0.97, 0.95], // warm ivory-white
      fuseMid:    [0.92, 0.93, 0.92],
      fuseBelly:  [0.70, 0.73, 0.76],
      accent:     [0.16, 0.46, 0.44], // classic GA forest-teal
      pinstripe:  [0.80, 0.54, 0.26], // warm ochre
      wingTop:    [0.94, 0.95, 0.94],
      wingBot:    [0.76, 0.79, 0.82],
      wingLE:     [0.82, 0.85, 0.86],
      wingFlap:   [0.74, 0.77, 0.81],
      wingPanel:  [0.16, 0.46, 0.44],
      tailFin:    [0.16, 0.46, 0.44],
      tailTrim:   [0.80, 0.54, 0.26],
      winglet:    [0.16, 0.46, 0.44],
      engine:     [0.24, 0.27, 0.32],
      engineLip:  [0.74, 0.77, 0.81],
      engineBand: [0.16, 0.46, 0.44],
      engineIn:   [0.12, 0.14, 0.18],
      exhaust:    [0.25, 0.28, 0.33],
      glass:      [0.10, 0.17, 0.26],
      window:     [0.13, 0.20, 0.29],
      radome:     [0.16, 0.46, 0.44],
    }),
  });

  const COL_NAV_RED    = [1.00, 0.16, 0.14];
  const COL_NAV_GREEN  = [0.12, 0.96, 0.38];
  const COL_NAV_WHITE  = [0.96, 0.98, 1.00];
  const COL_BEACON_RED = [1.00, 0.12, 0.08];
  const COL_STROBE_WHT = [0.95, 0.98, 1.00];
  const COL_LAND_WARM  = [1.00, 0.94, 0.80];

  function norm3(x, y, z) {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  }

  function lerp3(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }

  /**
   * Compute smooth aviation light intensities [0, 1] at a given timestamp in milliseconds.
   * Pure and deterministic (unit-testable in Node).
   */
  function computeLightIntensities(timeMs) {
    const t = Number.isFinite(timeMs) ? Math.max(0, timeMs) : 0;

    // Red anti-collision beacon: smooth raised-cosine pulse every 1.2 s with low warm glow between flashes
    const bPhase = (t % BEACON_PERIOD_MS) / BEACON_PERIOD_MS;
    let beacon = 0.22;
    if (bPhase < 0.24) {
      const u = bPhase / 0.24; // 0..1
      beacon = 0.22 + 0.78 * Math.pow(Math.sin(u * Math.PI), 1.5);
    }

    // White wingtip & tail strobes: crisp aviation double-flash every 1.5 s
    const sPhase = t % STROBE_PERIOD_MS;
    let strobe = 0.0;
    if (sPhase < 70) {
      strobe = Math.sin((sPhase / 70) * Math.PI);
    } else if (sPhase >= 150 && sPhase < 220) {
      strobe = Math.sin(((sPhase - 150) / 70) * Math.PI) * 0.92;
    }

    return {
      nav: 1.0,
      beacon,
      strobe,
      landing: 0.78,
    };
  }

  function createBuilder() {
    const pos = [];
    const norm = [];
    const col = [];
    const spec = [];
    const lights = [];

    function pushVert(v, n, c, sp) {
      pos.push(v[0], v[1], v[2]);
      norm.push(n[0], n[1], n[2]);
      col.push(c[0], c[1], c[2]);
      spec.push(sp);
    }

    function tri(a, b, c, color, sp) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const n = norm3(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      const s = sp != null ? sp : 0.35;
      pushVert(a, n, color, s);
      pushVert(b, n, color, s);
      pushVert(c, n, color, s);
    }

    function triSmooth(a, na, b, nb, c, nc, color, sp) {
      const s = sp != null ? sp : 0.45;
      pushVert(a, na, color, s);
      pushVert(b, nb, color, s);
      pushVert(c, nc, color, s);
    }

    function quad(a, b, c, d, color, sp) {
      tri(a, b, c, color, sp);
      tri(a, c, d, color, sp);
    }

    function quadSmooth(a, na, b, nb, c, nc, d, nd, color, sp) {
      triSmooth(a, na, b, nb, c, nc, color, sp);
      triSmooth(a, na, c, nc, d, nd, color, sp);
    }

    /** Loft an N-sided ring with smooth outward normals along Y (forward). */
    function loftRingsSmooth(r0, n0, r1, n1, colorFn, specFn) {
      const n = r0.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const c = colorFn ? colorFn(i, n) : [0.95, 0.96, 0.98];
        const sp = specFn ? specFn(i, n) : 0.45;
        quadSmooth(r0[i], n0[i], r0[j], n0[j], r1[j], n1[j], r1[i], n1[i], c, sp);
      }
    }

    function capRing(ring, center, flip, color, sp) {
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (flip) tri(center, ring[j], ring[i], color, sp);
        else tri(center, ring[i], ring[j], color, sp);
      }
    }

    /**
     * Add an extruded tapered slab (wings, winglets, stabilizers) with consistent outward normals
     * for both left (-X) and right (+X) sides.
     */
    function addSlab(rootLE, rootTE, tipLE, tipTE, rootThick, tipThick, colorTop, colorBot, colorTE, spTop) {
      const rt = rootThick * 0.5;
      const tt = tipThick * 0.5;
      const rLE_T = [rootLE[0], rootLE[1], rootLE[2] + rt];
      const rLE_B = [rootLE[0], rootLE[1], rootLE[2] - rt];
      const rTE_T = [rootTE[0], rootTE[1], rootTE[2] + rt * 0.42];
      const rTE_B = [rootTE[0], rootTE[1], rootTE[2] - rt * 0.42];
      const tLE_T = [tipLE[0], tipLE[1], tipLE[2] + tt];
      const tLE_B = [tipLE[0], tipLE[1], tipLE[2] - tt];
      const tTE_T = [tipTE[0], tipTE[1], tipTE[2] + tt * 0.42];
      const tTE_B = [tipTE[0], tipTE[1], tipTE[2] - tt * 0.42];
      const cBot = colorBot || [0.68, 0.72, 0.79];
      const cTE = colorTE || cBot;
      const sp = spTop != null ? spTop : 0.35;
      const isRight = tipLE[0] >= rootLE[0];
      if (isRight) {
        quad(rLE_T, rTE_T, tTE_T, tLE_T, colorTop, sp);
        quad(rLE_B, tLE_B, tTE_B, rTE_B, cBot, 0.2);
        quad(rLE_B, rLE_T, tLE_T, tLE_B, colorTop, sp);
        quad(rTE_T, rTE_B, tTE_B, tTE_T, cTE, 0.22);
        quad(tLE_B, tLE_T, tTE_T, tTE_B, colorTop, sp);
      } else {
        quad(rLE_T, tLE_T, tTE_T, rTE_T, colorTop, sp);
        quad(rLE_B, rTE_B, tTE_B, tLE_B, cBot, 0.2);
        quad(rLE_B, tLE_B, tLE_T, rLE_T, colorTop, sp);
        quad(rTE_T, tTE_T, tTE_B, rTE_B, cTE, 0.22);
        quad(tLE_B, tTE_B, tTE_T, tLE_T, colorTop, sp);
      }
    }

    /**
     * Add a 3-zone cambered wing (metallic LE slat strip, main upper wing skin, darker TE flap/aileron)
     * with clean symmetric upward normals on both port and starboard wings.
     */
    function addWing(rootLE, rootTE, tipLE, tipTE, rootThick, tipThick, pal) {
      const rt = rootThick * 0.5;
      const tt = tipThick * 0.5;
      const isRight = tipLE[0] >= rootLE[0];

      // Chord fractions: 0.00 (LE) -> 0.14 (slat/crown) -> 0.72 (main/flap) -> 1.00 (TE)
      const ch = (le, te, f, dz) => [
        le[0] + (te[0] - le[0]) * f,
        le[1] + (te[1] - le[1]) * f,
        le[2] + (te[2] - le[2]) * f + dz,
      ];

      // Upper surface cambered profile
      const r0T = ch(rootLE, rootTE, 0.00,  rt * 0.28);
      const r1T = ch(rootLE, rootTE, 0.14,  rt * 1.00);
      const r2T = ch(rootLE, rootTE, 0.72,  rt * 0.76);
      const r3T = ch(rootLE, rootTE, 1.00,  rt * 0.22);

      const t0T = ch(tipLE, tipTE, 0.00,  tt * 0.28);
      const t1T = ch(tipLE, tipTE, 0.14,  tt * 1.00);
      const t2T = ch(tipLE, tipTE, 0.72,  tt * 0.76);
      const t3T = ch(tipLE, tipTE, 1.00,  tt * 0.22);

      // Lower surface
      const r0B = ch(rootLE, rootTE, 0.00, -rt * 0.28);
      const r1B = ch(rootLE, rootTE, 0.25, -rt * 0.70);
      const r3B = ch(rootLE, rootTE, 1.00, -rt * 0.22);

      const t0B = ch(tipLE, tipTE, 0.00, -tt * 0.28);
      const t1B = ch(tipLE, tipTE, 0.25, -tt * 0.70);
      const t3B = ch(tipLE, tipTE, 1.00, -tt * 0.22);

      // Subtle mid-span spoiler / panel band on the main wing upper surface (between 0.56 and 0.72 chord)
      const rSp = ch(rootLE, rootTE, 0.56, rt * 0.85);
      const tSp = ch(tipLE, tipTE, 0.56, tt * 0.85);

      if (isRight) {
        // Upper surfaces (+Z normal)
        quad(r0T, r1T, t1T, t0T, pal.wingLE, 0.62);    // metallic LE slat
        quad(r1T, rSp, tSp, t1T, pal.wingTop, 0.36);   // main wing skin
        quad(rSp, r2T, t2T, tSp, pal.wingPanel, 0.28); // spoiler / speedbrake strip
        quad(r2T, r3T, t3T, t2T, pal.wingFlap, 0.25);  // trailing-edge flaps & aileron
        // Lower surfaces (-Z normal)
        quad(r0B, t0B, t1B, r1B, pal.wingBot, 0.18);
        quad(r1B, t1B, t3B, r3B, pal.wingBot, 0.18);
        // Leading edge nose, trailing edge, tip cap
        quad(r0B, r0T, t0T, t0B, pal.wingLE, 0.62);
        quad(r3T, r3B, t3B, t3T, pal.wingFlap, 0.22);
        quad(t0B, t0T, t1T, t1B, pal.wingTop, 0.35);
        quad(t1B, t1T, t3T, t3B, pal.wingTop, 0.35);
      } else {
        // Left side (-X): mirrored winding so upper normals stay +Z
        quad(r0T, t0T, t1T, r1T, pal.wingLE, 0.62);
        quad(r1T, t1T, tSp, rSp, pal.wingTop, 0.36);
        quad(rSp, tSp, t2T, r2T, pal.wingPanel, 0.28);
        quad(r2T, t2T, t3T, r3T, pal.wingFlap, 0.25);
        quad(r0B, r1B, t1B, t0B, pal.wingBot, 0.18);
        quad(r1B, r3B, t3B, t1B, pal.wingBot, 0.18);
        quad(r0B, t0B, t0T, r0T, pal.wingLE, 0.62);
        quad(r3T, t3T, t3B, r3B, pal.wingFlap, 0.22);
        quad(t0B, t1B, t1T, t0T, pal.wingTop, 0.35);
        quad(t1B, t3B, t3T, t1T, pal.wingTop, 0.35);
      }
    }

    /** Add a smooth 16-sided turbofan nacelle with chrome intake lip, accent cowling band, dark fan & exhaust core. */
    function addTurbofan(cx, cy, cz, radius, length, pal) {
      const sides = 16;
      const st = [
        { y: cy - length * 0.54, r: radius * 0.58, col: pal.exhaust,    sp: 0.55 },
        { y: cy - length * 0.34, r: radius * 0.80, col: pal.wingFlap,   sp: 0.42 },
        { y: cy - length * 0.08, r: radius * 0.98, col: pal.engine,     sp: 0.48 },
        { y: cy + length * 0.22, r: radius * 1.02, col: pal.engineBand, sp: 0.50 },
        { y: cy + length * 0.40, r: radius * 0.98, col: pal.engine,     sp: 0.48 },
        { y: cy + length * 0.50, r: radius * 0.92, col: pal.engineLip,  sp: 0.78 },
      ];
      const rings = [];
      const norms = [];
      for (let k = 0; k < st.length; k++) {
        const r = [];
        const nr = [];
        const prev = st[Math.max(0, k - 1)];
        const next = st[Math.min(st.length - 1, k + 1)];
        const dr = next.r - prev.r;
        const dy = Math.max(1e-4, next.y - prev.y);
        const nySlope = -dr / dy;
        for (let i = 0; i < sides; i++) {
          const a = (i / sides) * Math.PI * 2;
          const sx = Math.sin(a);
          const sz = Math.cos(a);
          r.push([cx + sx * st[k].r, st[k].y, cz + sz * st[k].r]);
          nr.push(norm3(sx, nySlope, sz));
        }
        rings.push(r);
        norms.push(nr);
      }
      for (let k = 0; k < st.length - 1; k++) {
        const segCol = st[k + 1].col;
        const segSp = st[k + 1].sp;
        loftRingsSmooth(rings[k], norms[k], rings[k + 1], norms[k + 1], (i) => {
          // Subtle darker underside on cowling body
          if (segCol === pal.engine && i >= 6 && i <= 10) return pal.wingBot;
          return segCol;
        }, () => segSp);
      }
      // Dark fan face recessed slightly inside intake + exhaust nozzle cap
      capRing(rings[rings.length - 1], [cx, cy + length * 0.42, cz], false, pal.engineIn, 0.25);
      capRing(rings[0], [cx, cy - length * 0.50, cz], true, pal.engineIn, 0.20);
    }

    /** Add a compact sculpted box/fairing (pylons, flap track canoes, satcom dome, antennas). */
    function addBox(cx, y0, y1, z0, z1, hx0, hx1, colorTop, colorSide, sp) {
      const cT = colorTop;
      const cS = colorSide || colorTop;
      const s = sp != null ? sp : 0.35;
      const b0L = [cx - hx0, y0, z0], b0R = [cx + hx0, y0, z0];
      const b1L = [cx - hx1, y1, z0], b1R = [cx + hx1, y1, z0];
      const t0L = [cx - hx0 * 0.85, y0, z1], t0R = [cx + hx0 * 0.85, y0, z1];
      const t1L = [cx - hx1 * 0.85, y1, z1], t1R = [cx + hx1 * 0.85, y1, z1];
      quad(t1L, t0L, t0R, t1R, cT, s);     // top (+Z)
      quad(b0L, b1L, b1R, b0R, cS, 0.2);   // bottom (-Z)
      quad(b1R, t1R, t0R, b0R, cS, s);     // right (+X)
      quad(b0L, t0L, t1L, b1L, cS, s);     // left (-X)
      quad(b1L, t1L, t1R, b1R, cS, s);     // front (+Y)
      quad(b0R, t0R, t0L, b0L, cS, s);     // back (-Y)
    }

    /** Add a smooth rounded dome/teardrop fairing (satcom radome, beacon lens). */
    function addDome(cx, cy, cz, rx, ry, rz, color, sp) {
      const segs = 12;
      const latSteps = 4;
      const c = color;
      const sVal = sp != null ? sp : 0.6;
      const ringAt = (phi) => {
        const cp = Math.cos(phi), sphi = Math.sin(phi);
        const r = [], nr = [];
        for (let i = 0; i < segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          const sa = Math.sin(a), ca = Math.cos(a);
          r.push([cx + sa * cp * rx, cy + ca * cp * ry, cz + sphi * rz]);
          nr.push(norm3(sa * cp / Math.max(1e-4, rx), ca * cp / Math.max(1e-4, ry), sphi / Math.max(1e-4, rz)));
        }
        return { r, nr };
      };
      let prev = ringAt(0);
      for (let k = 1; k < latSteps; k++) {
        const cur = ringAt((k / latSteps) * (Math.PI * 0.5));
        for (let i = 0; i < segs; i++) {
          const j = (i + 1) % segs;
          quadSmooth(prev.r[i], prev.nr[i], prev.r[j], prev.nr[j], cur.r[j], cur.nr[j], cur.r[i], cur.nr[i], c, sVal);
        }
        prev = cur;
      }
      const apex = [cx, cy, cz + rz];
      const apexN = [0, 0, 1];
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        triSmooth(prev.r[i], prev.nr[i], prev.r[j], prev.nr[j], apex, apexN, c, sVal);
      }
    }

    /** Add a sleek tapered engine pylon fairing blending into the wing upper surface. */
    function addPylon(cx, yBack, yFront, zBot, zTopFront, zTopBack, hxFront, hxBack, colorTop, colorSide) {
      const fBL = [cx - hxFront, yFront, zBot], fBR = [cx + hxFront, yFront, zBot];
      const bBL = [cx - hxBack,  yBack,  zBot], bBR = [cx + hxBack,  yBack,  zBot];
      const fTL = [cx - hxFront * 0.65, yFront, zTopFront], fTR = [cx + hxFront * 0.65, yFront, zTopFront];
      const bTL = [cx - hxBack  * 0.55, yBack,  zTopBack],  bTR = [cx + hxBack  * 0.55, yBack,  zTopBack];
      quad(fTL, bTL, bTR, fTR, colorTop, 0.45);
      quad(fBR, fTR, bTR, bBR, colorSide, 0.35);
      quad(bBL, bTL, fTL, fBL, colorSide, 0.35);
      quad(fBL, fTL, fTR, fBR, colorSide, 0.42);
      quad(bBR, bTR, bTL, bBL, colorSide, 0.25);
    }

    function addLight(kind, x, y, z, color, sizeM) {
      lights.push({
        kind,
        kindId: LIGHT_KIND_ID[kind] != null ? LIGHT_KIND_ID[kind] : 0,
        pos: [x, y, z],
        color: [color[0], color[1], color[2]],
        sizeM,
      });
    }

    function finish(sizeClass, scale) {
      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      return {
        sizeClass,
        scale,
        vertexCount: pos.length / 3,
        positions: new Float32Array(pos),
        normals: new Float32Array(norm),
        colors: new Float32Array(col),
        specular: new Float32Array(spec),
        lights,
        bounds: { minX, maxX, minY, maxY, minZ, maxZ },
      };
    }

    return { tri, triSmooth, quad, quadSmooth, loftRingsSmooth, capRing, addSlab, addWing, addTurbofan, addBox, addDome, addPylon, addLight, finish };
  }

  function makeFuselageRings(stations, sides) {
    const rings = [];
    const norms = [];
    for (let k = 0; k < stations.length; k++) {
      const st = stations[k];
      const prev = stations[Math.max(0, k - 1)];
      const next = stations[Math.min(stations.length - 1, k + 1)];
      const dy = Math.max(1e-4, next.y - prev.y);
      const drx = (next.rx - prev.rx) / dy;
      const drz = (next.rz - prev.rz) / dy;
      const dzc = (next.z - prev.z) / dy;
      const r = [];
      const nr = [];
      for (let i = 0; i < sides; i++) {
        // Angle 0 = +Z crown, clockwise when viewed from front (+X at pi/2, -Z at pi, -X at 3pi/2)
        const a = (i / sides) * Math.PI * 2;
        const sa = Math.sin(a);
        const ca = Math.cos(a);
        r.push([sa * st.rx, st.y, st.z + ca * st.rz]);
        // Analytical outward surface normal for lofted ellipse
        const nx = sa / Math.max(1e-4, st.rx);
        const nz = ca / Math.max(1e-4, st.rz);
        const ny = -(drx * sa * sa + drz * ca * ca + dzc * ca) / Math.max(1e-4, (st.rx + st.rz) * 0.5);
        nr.push(norm3(nx, ny, nz));
      }
      rings.push(r);
      norms.push(nr);
    }
    return { rings, norms };
  }

  /**
   * Build an original detailed 3D aircraft mesh in aircraft body-frame metres:
   *   x = rightM (+ starboard), y = forwardM (+ nose), z = upM (+ dorsal)
   * Scaled by CockpitMath.SIZE_CLASSES[sizeClass].
   */
  function buildAirlinerMesh(sizeClass) {
    const classes = (CockpitMath && CockpitMath.SIZE_CLASSES) || {
      light: { scale: 0.30 }, regional: { scale: 0.75 }, narrow: { scale: 1.00 },
      wide: { scale: 1.65 }, super: { scale: 1.95 },
    };
    const key = (typeof sizeClass === 'string' && Object.prototype.hasOwnProperty.call(classes, sizeClass.trim().toLowerCase()))
      ? sizeClass.trim().toLowerCase()
      : 'narrow';
    const s = classes[key].scale;
    const isSuper = key === 'super';
    const isWide = key === 'wide';
    const isRegional = key === 'regional';
    const isLight = key === 'light';
    const pal = PALETTES[key] || PALETTES.narrow;

    const b = createBuilder();
    const sides = 24;
    const fuseRx = (isSuper ? 2.28 : isWide ? 2.18 : isRegional ? 1.56 : isLight ? 1.48 : 1.92) * s;
    const fuseRz = (isSuper ? 2.72 : isWide ? 2.20 : isRegional ? 1.62 : isLight ? 1.46 : 1.98) * s;

    // 1. Smooth multi-station fuselage (tailcone -> aft taper -> cabin -> cockpit brow -> nose radome)
    const stations = [
      { y: -17.6 * s, rx: 0.24 * s,      rz: 0.30 * s,      z:  0.86 * s }, // 0: tailcone / APU tip
      { y: -15.0 * s, rx: fuseRx * 0.48, rz: fuseRz * 0.52, z:  0.54 * s }, // 1: aft tailcone
      { y: -11.6 * s, rx: fuseRx * 0.84, rz: fuseRz * 0.86, z:  0.22 * s }, // 2: rear cabin taper
      { y:  -8.0 * s, rx: fuseRx * 0.99, rz: fuseRz * 0.99, z:  0.04 * s }, // 3: aft cabin
      { y:   0.0 * s, rx: fuseRx,        rz: fuseRz,        z:  0.00 * s }, // 4: mid cabin
      { y:   9.8 * s, rx: fuseRx,        rz: fuseRz,        z:  0.00 * s }, // 5: forward cabin
      { y:  12.4 * s, rx: fuseRx * 0.94, rz: fuseRz * 0.92, z: -0.05 * s }, // 6: cockpit aft brow
      { y:  14.2 * s, rx: fuseRx * 0.78, rz: fuseRz * 0.74, z: -0.16 * s }, // 7: cockpit windshield
      { y:  15.6 * s, rx: fuseRx * 0.56, rz: fuseRz * 0.52, z: -0.28 * s }, // 8: nose brow
      { y:  16.9 * s, rx: fuseRx * 0.32, rz: fuseRz * 0.30, z: -0.36 * s }, // 9: radome cone
      { y:  17.7 * s, rx: fuseRx * 0.12, rz: fuseRz * 0.12, z: -0.39 * s }, // 10: nose tip
    ];
    const { rings, norms } = makeFuselageRings(stations, sides);

    const fuseColor = (segIdx) => (i, n) => {
      // Angular distance from crown (i=0): 0 = top crown, 0.5 = equator/flank, 1.0 = bottom belly
      const distFromTop = Math.min(i, n - i) / (n / 2);

      // Wrap-around cockpit windshield band on sloped nose brow (segments 6..7)
      // Keep a crisp center mullion at i=0 and i=n-1? No: facet i=0 spans 0..15 deg right, i=n-1 spans 0..15 deg left.
      if (segIdx === 7 && (i === 0 || i === 1 || i === 2 || i === n - 1 || i === n - 2 || i === n - 3)) {
        return pal.glass;
      }
      if (segIdx === 6 && (i === 1 || i === 2 || i === n - 2 || i === n - 3)) {
        return pal.glass;
      }
      // Radome nose cap (segments 9..10)
      if (segIdx >= 9) return pal.radome;

      // Tasteful original fuselage cheatline & pinstripe along upper-mid flanks (visible from Tail view!)
      // On a 24-sided ring: i=0..2 crown, i=3..4 upper shoulder, i=5 equator, i=6..7 lower flank, i=8..11 belly
      if (segIdx >= 1 && segIdx <= 8) {
        // Upper shoulder pinstripe (visible from Tail camera!)
        if (i === 3 || i === n - 4) return pal.pinstripe;
        // Main livery cheatline band along the side flank
        if (i === 4 || i === n - 5) return pal.accent;
      }

      if (distFromTop < 0.34) return pal.fuseTop;
      if (distFromTop < 0.56) return pal.fuseMid;
      return pal.fuseBelly;
    };

    const fuseSpec = (segIdx) => (i, n) => {
      if ((segIdx === 7 && (i <= 2 || i >= n - 3)) || (segIdx === 6 && (i === 1 || i === 2 || i === n - 2 || i === n - 3))) {
        return 0.92; // glossy cockpit glass
      }
      return 0.48;
    };

    for (let k = 0; k < rings.length - 1; k++) {
      b.loftRingsSmooth(rings[k], norms[k], rings[k + 1], norms[k + 1], fuseColor(k), fuseSpec(k));
    }
    // Tailcone APU exhaust cap & nose radome tip cap
    b.capRing(rings[0], [0, -17.95 * s, 0.88 * s], true, isLight ? pal.fuseMid : pal.exhaust, 0.3);
    b.capRing(rings[rings.length - 1], [0, 18.0 * s, -0.40 * s], false, pal.radome, 0.55);

    // 1b. Cabin window rows (flush dark ports along both upper flanks, slightly offset outside skin)
    const winStartY = isLight ? 1.5 * s : -7.2 * s;
    const winEndY = isLight ? 9.5 * s : 10.6 * s;
    const winStep = isLight ? 2.2 * s : (isSuper ? 1.25 * s : 1.35 * s);
    const winAngleMain = (isLight ? 44 : 58) * D2R;
    const winRows = isSuper ? [36 * D2R, 64 * D2R] : [winAngleMain];
    for (const ang of winRows) {
      const sa = Math.sin(ang);
      const ca = Math.cos(ang);
      const wHalfY = (isLight ? 0.65 : 0.36) * s;
      const wHalfA = (isLight ? 0.14 : 0.085);
      const pad = 1.012;
      for (let wy = winStartY; wy <= winEndY; wy += winStep) {
        for (const side of [-1, 1]) {
          const a0 = ang - wHalfA;
          const a1 = ang + wHalfA;
          const p00 = [side * Math.sin(a0) * fuseRx * pad, wy - wHalfY, Math.cos(a0) * fuseRz * pad];
          const p01 = [side * Math.sin(a1) * fuseRx * pad, wy - wHalfY, Math.cos(a1) * fuseRz * pad];
          const p11 = [side * Math.sin(a1) * fuseRx * pad, wy + wHalfY, Math.cos(a1) * fuseRz * pad];
          const p10 = [side * Math.sin(a0) * fuseRx * pad, wy + wHalfY, Math.cos(a0) * fuseRz * pad];
          const nrm = norm3(side * sa / fuseRx, 0, ca / fuseRz);
          if (side > 0) b.quadSmooth(p00, nrm, p01, nrm, p11, nrm, p10, nrm, pal.window, 0.85);
          else b.quadSmooth(p00, nrm, p10, nrm, p11, nrm, p01, nrm, pal.window, 0.85);
        }
      }
    }

    // 1c. Dorsal fuselage details (clearly visible from Tail camera on desktop & phone!)
    if (!isLight) {
      // Modern Ku-band satcom Wi-Fi radome hump on mid-aft fuselage crown (smooth teardrop dome)
      b.addDome(0, -2.0 * s, fuseRz * 0.94, 0.52 * s, 2.15 * s, 0.38 * s, pal.fuseTop, 0.58);
      // Two slim dorsal VHF/GPS blade antennas
      b.addBox(0,  6.2 * s,  7.0 * s, fuseRz * 0.98, fuseRz + 0.38 * s, 0.04 * s, 0.025 * s, pal.accent, pal.accent, 0.45);
      b.addBox(0, -6.6 * s, -5.9 * s, fuseRz * 0.98, fuseRz + 0.32 * s, 0.04 * s, 0.025 * s, pal.fuseMid, pal.fuseMid, 0.45);
      // Dorsal red anti-collision beacon lens (smooth rounded dome)
      b.addDome(0, 3.4 * s, fuseRz * 0.97, 0.16 * s, 0.24 * s, 0.18 * s, COL_BEACON_RED, 0.88);
      // Wing-to-fuselage center fairing blister
      b.addBox(0, -2.6 * s, 6.2 * s, -fuseRz * 0.96, -fuseRz * 0.18, fuseRx * 1.08, fuseRx * 1.05, pal.fuseMid, pal.fuseBelly, 0.35);
    } else {
      // Light GA aircraft: smooth dorsal beacon lens + sleek nose spinner & slim 2-blade prop
      b.addDome(0, -3.2 * s, fuseRz * 0.97, 0.14 * s, 0.20 * s, 0.16 * s, COL_BEACON_RED, 0.88);
      b.addBox(0, 17.6 * s, 18.7 * s, -0.54 * s, -0.24 * s, 0.28 * s, 0.05 * s, pal.accent, pal.accent, 0.72);
      b.addBox(0, 18.05 * s, 18.22 * s, -0.46 * s, -0.32 * s, 1.55 * s, 1.55 * s, pal.wingLE, pal.engineLip, 0.65);
    }

    // 2. Swept main wings (with cambered LE slats, spoiler panel, flaps, flap track fairings & winglets)
    const halfSpan = (isSuper ? 18.6 : isWide ? 17.6 : isRegional ? 15.2 : isLight ? 11.6 : 16.5) * s;
    const wingRootLE = (isLight ? 6.4 : 5.8) * s;
    const wingRootTE = (isLight ? 1.4 : -1.4) * s;
    const wingTipLE  = (isLight ? 5.2 : isRegional ? -0.4 : -1.2) * s;
    const wingTipTE  = (isLight ? 2.2 : isRegional ? -2.6 : -3.5) * s;
    const wingRootZ  = (isLight ? fuseRz * 0.82 : -0.52 * s);
    const wingTipZ   = wingRootZ + (isLight ? 0.45 : isSuper ? 1.85 : 1.50) * s;

    for (const side of [-1, 1]) {
      const rX = side * fuseRx * 0.78;
      const tX = side * halfSpan;

      b.addWing(
        [rX, wingRootLE, wingRootZ],
        [rX, wingRootTE, wingRootZ],
        [tX, wingTipLE, wingTipZ],
        [tX, wingTipTE, wingTipZ],
        (isLight ? 0.56 : 0.78) * s,
        (isLight ? 0.26 : 0.24) * s,
        pal,
      );

      // Wing struts for high-wing light GA aircraft
      if (isLight) {
        const s0 = [side * fuseRx * 0.90, 3.8 * s, -fuseRz * 0.55];
        const s1 = [side * halfSpan * 0.52, 4.2 * s, wingRootZ + 0.15 * s];
        b.addSlab(
          [s0[0], s0[1] + 0.14 * s, s0[2]],
          [s0[0], s0[1] - 0.14 * s, s0[2]],
          [s1[0], s1[1] + 0.12 * s, s1[2]],
          [s1[0], s1[1] - 0.12 * s, s1[2]],
          0.12 * s, 0.10 * s, pal.wingBot, pal.wingBot, pal.wingBot, 0.3,
        );
      } else {
        // Flap track fairings (canoes) along trailing edge
        const canoeFracs = isSuper || isWide ? [0.28, 0.48, 0.66, 0.82] : [0.30, 0.54, 0.76];
        for (const f of canoeFracs) {
          const cx = rX + (tX - rX) * f;
          const cy = wingRootTE + (wingTipTE - wingRootTE) * f;
          const cz = wingRootZ + (wingTipZ - wingRootZ) * f;
          b.addBox(cx, cy - 0.85 * s, cy + 0.75 * s, cz - 0.34 * s, cz - 0.04 * s, 0.14 * s, 0.12 * s, pal.wingFlap, pal.wingBot, 0.25);
        }

        // Upturned blended winglet
        const wlTopX = side * (halfSpan + 0.62 * s);
        const wlTopZ = wingTipZ + (isSuper ? 2.10 : 1.90) * s;
        b.addSlab(
          [tX, wingTipLE, wingTipZ],
          [tX, wingTipTE, wingTipZ],
          [wlTopX, wingTipLE - 0.90 * s, wlTopZ],
          [wlTopX, wingTipTE - 0.55 * s, wlTopZ],
          0.20 * s,
          0.10 * s,
          pal.winglet,
          pal.winglet,
          pal.tailTrim,
          0.52,
        );
      }

      // Wingtip nav light housing (red port / green starboard) + billboard lights (nav + white strobe)
      const navCol = side < 0 ? COL_NAV_RED : COL_NAV_GREEN;
      const navKind = side < 0 ? 'nav-port' : 'nav-starboard';
      const nx = tX + side * 0.06 * s;
      const ny = wingTipLE - 0.18 * s;
      const nz = wingTipZ + 0.10 * s;
      b.addLight(navKind, nx, ny, nz, navCol, (isLight ? 0.55 : 0.75) * s);
      b.addLight('strobe', tX + side * 0.10 * s, (wingTipLE + wingTipTE) * 0.5, wingTipZ + 0.14 * s, COL_STROBE_WHT, (isLight ? 0.80 : 1.15) * s);

      // Inboard wing-root leading-edge landing / recognition lights (visible on desktop & phone)
      if (!isLight) {
        b.addLight('landing', side * (fuseRx * 1.15), wingRootLE + 0.10 * s, wingRootZ + 0.16 * s, COL_LAND_WARM, 0.58 * s);
      }
    }

    // 3. Engines & pylons (4 underwing for super, 2 large underwing for wide, 2 underwing for narrow, 2 tail-mounted for regional)
    if (isRegional) {
      for (const side of [-1, 1]) {
        const ex = side * (fuseRx + 0.95 * s);
        const ey = -8.6 * s;
        const ez = 0.88 * s;
        b.addTurbofan(ex, ey, ez, 0.74 * s, 3.6 * s, pal);
        // Horizontal stub pylon joining rear fuselage to engine
        b.addSlab(
          [side * fuseRx * 0.78, ey + 1.1 * s, ez],
          [side * fuseRx * 0.78, ey - 1.1 * s, ez],
          [ex, ey + 0.9 * s, ez],
          [ex, ey - 0.9 * s, ez],
          0.32 * s, 0.24 * s, pal.wingTop, pal.wingBot, pal.wingFlap, 0.35,
        );
      }
    } else if (!isLight) {
      const engPositions = isSuper
        ? [
          { x:  5.6 * s, y: 5.2 * s, z: -1.45 * s, r: 1.04 * s, l: 4.3 * s },
          { x: 10.4 * s, y: 2.6 * s, z: -0.95 * s, r: 0.98 * s, l: 4.0 * s },
        ]
        : isWide
          ? [{ x: 5.6 * s, y: 5.4 * s, z: -1.55 * s, r: 1.18 * s, l: 4.6 * s }]
          : [{ x: 4.95 * s, y: 5.1 * s, z: -1.35 * s, r: 0.96 * s, l: 4.1 * s }];
      for (const side of [-1, 1]) {
        for (const e of engPositions) {
          const px = side * e.x;
          b.addTurbofan(px, e.y, e.z, e.r, e.l, pal);
          // Sculpted over-wing engine pylon fairing extending back onto the wing LE (visible from Tail view!)
          const frac = Math.max(0, Math.min(1, (Math.abs(px) - fuseRx * 0.78) / (halfSpan - fuseRx * 0.78)));
          const localWingZ = wingRootZ + (wingTipZ - wingRootZ) * frac;
          const localLE = wingRootLE + (wingTipLE - wingRootLE) * frac;
          b.addPylon(px, localLE - 2.4 * s, e.y + e.l * 0.12, e.z + e.r * 0.52, localWingZ + 0.18 * s, localWingZ + 0.04 * s, 0.18 * s, 0.12 * s, pal.wingTop, pal.wingFlap);
        }
      }
    }

    // 4. Horizontal tailplane stabilizers (T-tail on regional, low-tail on all others)
    const hStabZ = isRegional ? 7.55 * s : 0.78 * s;
    const hStabTipZ = isRegional ? 7.40 * s : 1.38 * s;
    const hStabRootLE = isRegional ? -15.4 * s : -13.0 * s;
    const hStabRootTE = isRegional ? -17.6 * s : -16.6 * s;
    const hStabTipLE = isRegional ? -16.8 * s : -15.6 * s;
    const hStabTipTE = isRegional ? -18.0 * s : -17.4 * s;
    const hStabSpan = (isLight ? 4.8 : isRegional ? 5.6 : 6.4) * s;

    for (const side of [-1, 1]) {
      const rX = side * (isRegional ? 0.12 * s : fuseRx * 0.34);
      const tX = side * hStabSpan;
      b.addSlab(
        [rX, hStabRootLE, hStabZ],
        [rX, hStabRootTE, hStabZ],
        [tX, hStabTipLE, hStabTipZ],
        [tX, hStabTipTE, hStabTipZ],
        0.34 * s,
        0.14 * s,
        pal.wingTop,
        pal.wingBot,
        pal.wingFlap,
        0.35,
      );
    }

    // 5. Vertical stabilizer fin (stops cleanly below Tail camera eye at upM = 9.5 * s)
    const finTopZ = 8.20 * s;
    const finRootZ = fuseRz * 0.74;
    const finHalfT = 0.28 * s;
    const finTopT = 0.08 * s;
    const rLE = -11.2 * s, rTE = -17.0 * s;
    const tLE = -15.5 * s, tTE = -17.8 * s;
    // Lower/upper split on vertical fin for clean two-tone livery accent (zero logos)
    const midZ = finRootZ + (finTopZ - finRootZ) * 0.30;
    const midLE = rLE + (tLE - rLE) * 0.30;
    const midTE = rTE + (tTE - rTE) * 0.30;
    const midT = finHalfT + (finTopT - finHalfT) * 0.30;
    for (const side of [-1, 1]) {
      const a = [side * finHalfT, rLE, finRootZ];
      const c = [side * finHalfT, rTE, finRootZ];
      const m1 = [side * midT, midLE, midZ];
      const m2 = [side * midT, midTE, midZ];
      const d = [side * finTopT, tTE, finTopZ];
      const e = [side * finTopT, tLE, finTopZ];
      if (side > 0) {
        b.quad(a, m1, m2, c, pal.tailTrim, 0.45);
        b.quad(m1, e, d, m2, pal.tailFin, 0.45);
      } else {
        b.quad(a, c, m2, m1, pal.tailTrim, 0.45);
        b.quad(m1, m2, d, e, pal.tailFin, 0.45);
      }
    }
    // Fin leading edge, trailing edge & top cap
    b.quad(
      [-finHalfT, rLE, finRootZ], [-finTopT, tLE, finTopZ],
      [finTopT, tLE, finTopZ], [finHalfT, rLE, finRootZ],
      pal.wingLE, 0.60,
    );
    b.quad(
      [-finTopT, tTE, finTopZ], [finTopT, tTE, finTopZ],
      [finTopT, tLE, finTopZ], [-finTopT, tLE, finTopZ],
      pal.tailTrim, 0.45,
    );
    b.quad(
      [finHalfT, rTE, finRootZ], [finTopT, tTE, finTopZ],
      [-finTopT, tTE, finTopZ], [-finHalfT, rTE, finRootZ],
      pal.wingFlap, 0.25,
    );

    // 6. Fuselage anti-collision beacons & white tail nav / strobe lights
    const dorsalBeaconY = isLight ? -3.2 * s : 3.4 * s;
    b.addLight('beacon', 0, dorsalBeaconY, fuseRz + 0.28 * s, COL_BEACON_RED, (isLight ? 0.75 : 1.15) * s);
    b.addLight('beacon', 0, -1.6 * s, -fuseRz - 0.25 * s, COL_BEACON_RED, (isLight ? 0.55 : 0.85) * s);
    b.addLight('nav-tail', 0, -18.02 * s, 0.88 * s, COL_NAV_WHITE, (isLight ? 0.50 : 0.70) * s);
    b.addLight('strobe', 0, -18.05 * s, 0.96 * s, COL_STROBE_WHT, (isLight ? 0.75 : 1.05) * s);

    return b.finish(key, s);
  }


  // ── Helicopter (rotorcraft) ────────────────────────────────────────────────────────────
  // Original procedural helicopter in real metres: x = right, y = forward, z = up.
  const HELI_PALETTE = Object.freeze({
    body:      [0.95, 0.96, 0.97],
    bodyMid:   [0.88, 0.90, 0.93],
    belly:     [0.62, 0.67, 0.74],
    accent:    [0.12, 0.40, 0.52], // carrier-neutral deep teal
    stripe:    [0.92, 0.62, 0.22], // warm amber pinstripe
    cowl:      [0.30, 0.34, 0.40],
    cowlTop:   [0.40, 0.44, 0.50],
    glass:     [0.07, 0.12, 0.20],
    glassHi:   [0.12, 0.20, 0.31],
    boom:      [0.90, 0.92, 0.94],
    fin:       [0.12, 0.40, 0.52],
    finTrim:   [0.92, 0.62, 0.22],
    stab:      [0.84, 0.86, 0.90],
    skid:      [0.46, 0.49, 0.54],
    skidDark:  [0.30, 0.32, 0.36],
    hub:       [0.36, 0.39, 0.44],
    blade:     [0.20, 0.22, 0.26],
    bladeTop:  [0.34, 0.37, 0.42],
    bladeTip:  [0.95, 0.82, 0.28],
    bladeTipAlt: [0.93, 0.94, 0.95],
    disc:      [0.80, 0.85, 0.92],
    discRim:   [0.16, 0.20, 0.28],
    exhaust:   [0.22, 0.24, 0.28],
  });

  const HELI_MAIN_ROTOR = Object.freeze({ pivot: Object.freeze([0, 0.35, 2.95]), radiusM: 5.3, blades: 4 });
  const HELI_TAIL_ROTOR = Object.freeze({ pivot: Object.freeze([0.34, -6.95, 1.62]), radiusM: 1.05, blades: 2 });
  // Rotor speeds (rad/s). Tail rotor turns faster, as on real helicopters.
  const HELI_MAIN_ROTOR_RAD_S = 4.2;
  const HELI_TAIL_ROTOR_RAD_S = 9.5;
  const HELI_DISC_ALPHA = 0.40;

  /**
   * Rotor spin angles (radians) at timeMs. With reducedMotion the rotors hold a fixed,
   * pleasant pose (blades clearly visible, no animation) and the blur disc is hidden.
   */
  function computeRotorSpin(timeMs, reducedMotion) {
    if (reducedMotion) {
      return { mainRad: 0.42, tailRad: 0.65, spinning: false, showDisc: false };
    }
    const t = Number.isFinite(timeMs) ? Math.max(0, timeMs) / 1000 : 0;
    const wrap = (a) => a % (Math.PI * 2);
    return {
      mainRad: wrap(t * HELI_MAIN_ROTOR_RAD_S),
      tailRad: wrap(t * HELI_TAIL_ROTOR_RAD_S + 0.3),
      spinning: true,
      showDisc: true,
    };
  }

  function rotateZ(p, pivot, a) {
    const c = Math.cos(a), s = Math.sin(a);
    const x = p[0] - pivot[0], y = p[1] - pivot[1];
    return [pivot[0] + x * c - y * s, pivot[1] + x * s + y * c, p[2]];
  }
  function rotateX(p, pivot, a) {
    const c = Math.cos(a), s = Math.sin(a);
    const y = p[1] - pivot[1], z = p[2] - pivot[2];
    return [p[0], pivot[1] + y * c - z * s, pivot[2] + y * s + z * c];
  }

  /** Build the original helicopter mesh: static body + spinning main & tail rotor parts + blur disc. */
  function buildHelicopterMesh() {
    const pal = HELI_PALETTE;
    const b = createBuilder();

    // Generic loft between cross-section rings along an arbitrary axis.
    function ringPoints(center, uAxis, vAxis, ru, rv, sides, phase) {
      const pts = [];
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2 + (phase || 0);
        const cu = Math.cos(a) * ru, cv = Math.sin(a) * rv;
        pts.push([
          center[0] + uAxis[0] * cu + vAxis[0] * cv,
          center[1] + uAxis[1] * cu + vAxis[1] * cv,
          center[2] + uAxis[2] * cu + vAxis[2] * cv,
        ]);
      }
      return pts;
    }
    function loftClosed(rings, colorFn, sp) {
      for (let k = 0; k < rings.length - 1; k++) {
        const r0 = rings[k], r1 = rings[k + 1];
        const n = r0.length;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          b.quad(r0[i], r0[j], r1[j], r1[i], colorFn ? colorFn(k, i, n) : pal.body, sp);
        }
      }
    }
    function tube(p0, p1, r0, r1, sides, color, sp) {
      const d = norm3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const ref = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const u = norm3(d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]);
      const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      const a = ringPoints(p0, u, v, r0, r0, sides);
      const c = ringPoints(p1, u, v, r1, r1, sides);
      loftClosed([a, c], () => color, sp);
      b.capRing(a, p0, false, color, sp);
      b.capRing(c, p1, true, color, sp);
    }

    // 1. Cabin / fuselage: rounded stations from nose to cabin rear (y, half-width, half-height, centre z)
    const sides = 20;
    const stations = [
      { y:  4.35, rx: 0.16, rz: 0.14, z: -0.22 },
      { y:  4.05, rx: 0.58, rz: 0.46, z: -0.16 },
      { y:  3.45, rx: 0.90, rz: 0.78, z: -0.06 },
      { y:  2.60, rx: 1.08, rz: 1.00, z:  0.02 },
      { y:  1.40, rx: 1.16, rz: 1.10, z:  0.06 },
      { y:  0.10, rx: 1.14, rz: 1.10, z:  0.08 },
      { y: -1.00, rx: 0.98, rz: 0.98, z:  0.14 },
      { y: -1.90, rx: 0.66, rz: 0.70, z:  0.28 },
      { y: -2.45, rx: 0.40, rz: 0.44, z:  0.40 },
    ];
    const { rings } = makeFuselageRings(stations, sides);
    for (let k = 0; k < rings.length - 1; k++) {
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        // angle index: 0 crown, sides/4 = starboard equator, sides/2 = belly
        const topDist = Math.min(i, sides - i) / (sides / 2); // 0 top .. 1 bottom
        let col = pal.body;
        let sp = 0.5;
        const front = k <= 3; // nose & cockpit area
        if (front && k >= 1 && topDist > 0.12 && topDist < 0.62) { col = (k === 1 || k === 2) ? pal.glass : pal.glassHi; sp = 0.95; }
        else if (k === 0 && topDist > 0.2 && topDist < 0.55) { col = pal.glassHi; sp = 0.9; }
        else if (k >= 3 && k <= 5 && (i === 6 || i === sides - 6)) { col = pal.glassHi; sp = 0.9; } // cabin side windows
        else if (k >= 1 && k <= 6 && (i === 8 || i === sides - 8)) col = pal.stripe;
        else if (k >= 1 && k <= 6 && (i === 9 || i === sides - 9)) col = pal.accent;
        else if (topDist > 0.72) col = pal.belly;
        else if (topDist > 0.5) col = pal.bodyMid;
        b.quad(rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i], col, sp);
      }
    }
    b.capRing(rings[0], [0, stations[0].y + 0.02, stations[0].z], true, pal.body, 0.5);
    b.capRing(rings[rings.length - 1], [0, stations[stations.length - 1].y, stations[stations.length - 1].z], false, pal.boom, 0.4);

    // 2. Engine cowling / transmission hump on the cabin roof
    const cowlSt = [
      { y: 1.55, rx: 0.42, rz: 0.10, z: 1.02 },
      { y: 1.25, rx: 0.62, rz: 0.34, z: 1.08 },
      { y: 0.20, rx: 0.66, rz: 0.46, z: 1.12 },
      { y: -0.90, rx: 0.60, rz: 0.42, z: 1.12 },
      { y: -1.70, rx: 0.40, rz: 0.26, z: 1.02 },
      { y: -2.10, rx: 0.18, rz: 0.12, z: 0.92 },
    ];
    const cowl = makeFuselageRings(cowlSt, 16);
    for (let k = 0; k < cowl.rings.length - 1; k++) {
      for (let i = 0; i < 16; i++) {
        const j = (i + 1) % 16;
        const td = Math.min(i, 16 - i) / 8;
        const col = td < 0.3 ? pal.cowlTop : pal.cowl;
        b.quad(cowl.rings[k][i], cowl.rings[k][j], cowl.rings[k + 1][j], cowl.rings[k + 1][i], col, 0.55);
      }
    }
    b.capRing(cowl.rings[0], [0, cowlSt[0].y, cowlSt[0].z], true, pal.cowl, 0.4);
    // Exhaust stacks on both sides of the cowling
    tube([0.52, -0.9, 1.30], [0.62, -1.75, 1.34], 0.13, 0.11, 10, pal.exhaust, 0.6);
    tube([-0.52, -0.9, 1.30], [-0.62, -1.75, 1.34], 0.13, 0.11, 10, pal.exhaust, 0.6);

    // 3. Tapered tail boom
    tube([0, -2.2, 0.42], [0, -6.85, 0.92], 0.40, 0.15, 14, pal.boom, 0.45);
    // accent band near boom root
    tube([0, -3.3, 0.54], [0, -3.55, 0.57], 0.365, 0.355, 14, pal.accent, 0.45);

    // 4. Vertical tail fin (swept) + tail rotor gearbox
    const fLE0 = [-0.05, -6.00, 0.80], fLE1 = [0.05, -6.00, 0.80];
    const fTE0 = [-0.05, -7.25, 0.78], fTE1 = [0.05, -7.25, 0.78];
    const fTT0 = [-0.04, -7.40, 2.50], fTT1 = [0.04, -7.40, 2.50];
    const fLT0 = [-0.04, -6.62, 2.62], fLT1 = [0.04, -6.62, 2.62];
    b.quad(fLE0, fTE0, fTT0, fLT0, pal.fin, 0.45);
    b.quad(fLT1, fTT1, fTE1, fLE1, pal.fin, 0.45);
    b.quad(fLT0, fLT1, fLE1, fLE0, pal.finTrim, 0.45);
    b.quad(fTE0, fTE1, fTT1, fTT0, pal.fin, 0.4);
    b.quad(fLT0, fTT0, fTT1, fLT1, pal.finTrim, 0.45);
    b.quad(fLE0, fLE1, fTE1, fTE0, pal.fin, 0.3);
    // lower ventral fin
    b.quad([-0.04, -6.35, 0.75], [-0.04, -7.15, 0.72], [-0.04, -6.95, -0.05], [-0.04, -6.55, 0.05], pal.fin, 0.4);
    b.quad([0.04, -7.15, 0.72], [0.04, -6.35, 0.75], [0.04, -6.55, 0.05], [0.04, -6.95, -0.05], pal.fin, 0.4);

    // 5. Horizontal stabilizers with end plates
    b.addSlab([-0.10, -5.75, 0.92], [-0.10, -6.55, 0.90], [-1.55, -6.05, 0.96], [-1.55, -6.62, 0.94], 0.10, 0.06, pal.stab, pal.belly, pal.stab, 0.4);
    b.addSlab([0.10, -5.75, 0.92], [0.10, -6.55, 0.90], [1.55, -6.05, 0.96], [1.55, -6.62, 0.94], 0.10, 0.06, pal.stab, pal.belly, pal.stab, 0.4);
    for (const sx of [-1, 1]) {
      const x = sx * 1.55;
      b.quad([x, -6.02, 0.62], [x, -6.66, 0.62], [x, -6.70, 1.34], [x, -6.10, 1.34], pal.fin, 0.4);
      b.quad([x + sx * 0.03, -6.66, 0.62], [x + sx * 0.03, -6.02, 0.62], [x + sx * 0.03, -6.10, 1.34], [x + sx * 0.03, -6.70, 1.34], pal.fin, 0.4);
    }

    // 6. Landing skids: two curved tubes + two cross tubes + short struts
    for (const sx of [-1, 1]) {
      const x = sx * 1.12;
      const pts = [
        [x, 3.05, -1.22], [x, 2.75, -1.62], [x, 2.25, -1.78], [x, -1.9, -1.80], [x, -2.35, -1.72],
      ];
      for (let k = 0; k < pts.length - 1; k++) tube(pts[k], pts[k + 1], 0.075, 0.075, 8, pal.skid, 0.6);
      // struts from skid up to belly
      tube([x, 1.55, -1.76], [sx * 0.62, 1.50, -0.92], 0.055, 0.05, 8, pal.skidDark, 0.5);
      tube([x, -1.05, -1.78], [sx * 0.58, -1.05, -0.78], 0.055, 0.05, 8, pal.skidDark, 0.5);
    }
    tube([-1.12, 1.55, -1.62], [1.12, 1.55, -1.62], 0.06, 0.06, 8, pal.skidDark, 0.5);
    tube([-1.12, -1.05, -1.64], [1.12, -1.05, -1.64], 0.06, 0.06, 8, pal.skidDark, 0.5);

    // 7. Rotor mast + hub (static)
    const mp = HELI_MAIN_ROTOR.pivot;
    tube([0, mp[1], 1.45], [0, mp[1], mp[2] - 0.12], 0.13, 0.11, 12, pal.hub, 0.7);
    tube([0, mp[1], mp[2] - 0.14], [0, mp[1], mp[2] + 0.10], 0.30, 0.26, 12, pal.hub, 0.75);
    b.addDome(0, mp[1], mp[2] + 0.08, 0.26, 0.26, 0.14, pal.hub, 0.75);
    // tail rotor hub on the starboard side of the fin
    const tp = HELI_TAIL_ROTOR.pivot;
    tube([0.04, tp[1], tp[2]], [tp[0] + 0.08, tp[1], tp[2]], 0.13, 0.10, 10, pal.hub, 0.7);

    // 8. Lights: red port / green starboard on the cabin flanks & skids, white tail, beacons, strobe, nose light
    b.addLight('nav-port', -1.20, 0.6, 0.10, COL_NAV_RED, 0.42);
    b.addLight('nav-starboard', 1.20, 0.6, 0.10, COL_NAV_GREEN, 0.42);
    b.addLight('nav-tail', 0, -7.42, 2.52, COL_NAV_WHITE, 0.40);
    b.addLight('strobe', 0, -7.40, 1.60, COL_STROBE_WHT, 0.62);
    b.addLight('strobe', -1.14, -2.30, -1.70, COL_STROBE_WHT, 0.50);
    b.addLight('strobe', 1.14, -2.30, -1.70, COL_STROBE_WHT, 0.50);
    b.addLight('beacon', 0, -1.55, 1.36, COL_BEACON_RED, 0.62);
    b.addLight('beacon', 0, -0.2, -1.08, COL_BEACON_RED, 0.50);
    b.addLight('landing', 0, 3.95, -0.66, COL_LAND_WARM, 0.55);

    const body = b.finish('helicopter', 1.0);

    // ── Rotating parts (built at angle 0) ──
    // Main rotor blades: radial blades with the chord perpendicular to the radius, in the rotor plane.
    const mb = createBuilder();
    const R = HELI_MAIN_ROTOR.radiusM;
    for (let k = 0; k < HELI_MAIN_ROTOR.blades; k++) {
      const a = (k / HELI_MAIN_ROTOR.blades) * Math.PI * 2;
      const dx = Math.cos(a), dy = Math.sin(a);      // radial
      const cx = -dy, cy = dx;                        // chord direction
      const r0 = 0.32, r1 = R;
      const chord = 0.52, th = 0.10;
      const P = (r, c, z) => [mp[0] + dx * r + cx * c, mp[1] + dy * r + cy * c, mp[2] + z];
      const rLE_T = P(r0, chord * 0.5, th / 2), rTE_T = P(r0, -chord * 0.5, th / 2);
      const tLE_T = P(r1, chord * 0.42, th / 2), tTE_T = P(r1, -chord * 0.42, th / 2);
      const rLE_B = P(r0, chord * 0.5, -th / 2), rTE_B = P(r0, -chord * 0.5, -th / 2);
      const tLE_B = P(r1, chord * 0.42, -th / 2), tTE_B = P(r1, -chord * 0.42, -th / 2);
      mb.quad(rLE_T, tLE_T, tTE_T, rTE_T, pal.bladeTop, 0.5);
      mb.quad(rTE_B, tTE_B, tLE_B, rLE_B, [0.30, 0.32, 0.36], 0.3);
      mb.quad(tLE_T, tLE_B, tTE_B, tTE_T, pal.bladeTip, 0.5);
      mb.quad(rLE_T, rTE_T, rTE_B, rLE_B, pal.blade, 0.4);
      mb.quad(rLE_B, tLE_B, tLE_T, rLE_T, pal.blade, 0.4);
      mb.quad(rTE_T, rTE_B, tTE_B, tTE_T, pal.blade, 0.4);
      // painted tip stripes on top: amber / white / amber, carrier-neutral conspicuity bands
      const bands = [[R - 0.95, R - 0.64, pal.bladeTip], [R - 0.64, R - 0.33, pal.bladeTipAlt], [R - 0.33, R, pal.bladeTip]];
      for (const [qa, qb, bc] of bands) {
        const ca = chord * 0.5 * (1 - 0.16 * (qa - r0) / (R - r0));
        const cb = chord * 0.5 * (1 - 0.16 * (qb - r0) / (R - r0));
        mb.quad(P(qa, ca, th / 2 + 0.004), P(qb, cb, th / 2 + 0.004), P(qb, -cb, th / 2 + 0.004), P(qa, -ca, th / 2 + 0.004), bc, 0.4);
      }
      // blade grip
      tubeOn(mb, P(0.22, 0, 0), P(0.5, 0, 0), 0.07, pal.hub);
    }
    function tubeOn(builder, p0, p1, r, color) {
      const d = norm3(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const ref = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const u = norm3(d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]);
      const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      const sidesN = 6;
      const A = [], C = [];
      for (let i = 0; i < sidesN; i++) {
        const an = (i / sidesN) * Math.PI * 2;
        const off = [u[0] * Math.cos(an) * r + v[0] * Math.sin(an) * r, u[1] * Math.cos(an) * r + v[1] * Math.sin(an) * r, u[2] * Math.cos(an) * r + v[2] * Math.sin(an) * r];
        A.push([p0[0] + off[0], p0[1] + off[1], p0[2] + off[2]]);
        C.push([p1[0] + off[0], p1[1] + off[1], p1[2] + off[2]]);
      }
      for (let i = 0; i < sidesN; i++) {
        const j = (i + 1) % sidesN;
        builder.quad(A[i], A[j], C[j], C[i], color, 0.6);
      }
    }
    const mainRotor = mb.finish('main-rotor', 1.0);

    // Tail rotor: blades in the Y-Z plane, spinning about X through tp, mounted on starboard side.
    const tb = createBuilder();
    const TR = HELI_TAIL_ROTOR.radiusM;
    for (let k = 0; k < HELI_TAIL_ROTOR.blades; k++) {
      const a = (k / HELI_TAIL_ROTOR.blades) * Math.PI * 2 + Math.PI / 2;
      const dy = Math.cos(a), dz = Math.sin(a);
      const cy = -dz, cz = dy;
      const chord = 0.30, th = 0.06;
      const P = (r, c, x) => [tp[0] + x, tp[1] + dy * r + cy * c, tp[2] + dz * r + cz * c];
      const A = P(0.12, chord / 2, th / 2), B = P(TR, chord * 0.4, th / 2), C = P(TR, -chord * 0.4, th / 2), D = P(0.12, -chord / 2, th / 2);
      const A2 = P(0.12, chord / 2, -th / 2), B2 = P(TR, chord * 0.4, -th / 2), C2 = P(TR, -chord * 0.4, -th / 2), D2 = P(0.12, -chord / 2, -th / 2);
      tb.quad(A, B, C, D, pal.blade, 0.5);
      tb.quad(D2, C2, B2, A2, pal.blade, 0.4);
      tb.quad(B, B2, C2, C, pal.bladeTip, 0.5);
      tb.quad(A, A2, B2, B, pal.blade, 0.4);
      tb.quad(D, C, C2, D2, pal.blade, 0.4);
    }
    const tailRotor = tb.finish('tail-rotor', 1.0);

    const db = createBuilder();
    // Blur disc: translucent annulus in the rotor plane with a darker outer rim band, so the
    // spinning disc reads against both bright sky and dark terrain.
    const seg = 64;
    const inner = 0.9, rimIn = R - 0.42, outer = R + 0.08;
    const band = (ra, rb, col, dz) => {
      for (let i = 0; i < seg; i++) {
        const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
        const pt = (r, a, d) => [mp[0] + Math.cos(a) * r, mp[1] + Math.sin(a) * r, mp[2] - 0.03 + dz + d];
        db.quad(pt(ra, a0, 0), pt(rb, a0, 0), pt(rb, a1, 0), pt(ra, a1, 0), col, 0.1);
        db.quad(pt(ra, a1, -0.01), pt(rb, a1, -0.01), pt(rb, a0, -0.01), pt(ra, a0, -0.01), col, 0.1);
      }
    };
    band(inner, rimIn, pal.disc, 0);
    band(rimIn, outer, pal.discRim, 0.002);
    const disc = db.finish('disc', 1.0);

    return {
      variant: 'helicopter',
      sizeClass: 'helicopter',
      scale: 1.0,
      body,
      mainRotor,
      tailRotor,
      disc,
      lights: body.lights,
      bounds: body.bounds,
      vertexCount: body.vertexCount,
    };
  }

  // ── Tiny 4x4 matrix math (column-major, Float32Array) ──────────────────────
  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1 / Math.tan(fovRad * 0.5);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }

  function mat4LookAt(eye, target, up) {
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    let len = Math.hypot(zx, zy, zz) || 1;
    zx /= len; zy /= len; zz /= len;

    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len; xy /= len; xz /= len;

    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;

    return {
      mat: new Float32Array([
        xx, yx, zx, 0,
        xy, yy, zy, 0,
        xz, yz, zz, 0,
        -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
        -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
        -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
        1,
      ]),
      right: [xx, xy, xz],
      up: [yx, yy, yz],
    };
  }

  function mat4Multiply(a, b) {
    const out = new Float32Array(16);
    for (let col = 0; col < 4; col++) {
      const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
      out[col * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
      out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
      out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  /** Transform a world ENU sun direction into aircraft body coordinates (right, forward, up). */
  function sunDirInBodyFrame(sunAzDeg, sunElDeg, trackDeg, pitchDeg, bankDeg) {
    const az = (sunAzDeg || 160) * D2R;
    const el = Math.max(-15, Math.min(90, sunElDeg != null ? sunElDeg : 35)) * D2R;
    const ce = Math.cos(el);
    const sE = ce * Math.sin(az);
    const sN = ce * Math.cos(az);
    const sU = Math.sin(el);

    const h = (trackDeg || 0) * D2R;
    const ch = Math.cos(h), sh = Math.sin(h);
    const rx0 = sE * ch - sN * sh;
    const ry0 = sE * sh + sN * ch;
    const rz0 = sU;

    const p = (pitchDeg || 0) * D2R;
    const cp = Math.cos(p), sp = Math.sin(p);
    const rx1 = rx0;
    const ry1 = ry0 * cp + rz0 * sp;
    const rz1 = -ry0 * sp + rz0 * cp;

    const r = (bankDeg || 0) * D2R;
    const cr = Math.cos(r), sr = Math.sin(r);
    const bx = rx1 * cr - rz1 * sr;
    const by = ry1;
    const bz = rx1 * sr + rz1 * cr;
    const len = Math.hypot(bx, by, bz) || 1;
    return [bx / len, by / len, bz / len];
  }

  // ── Airframe shader (smooth normals, hemisphere sky/ground bounce, Blinn-Phong specular, subtle rim) ──
  const VERT_SRC = [
    'attribute vec3 a_pos;',
    'attribute vec3 a_norm;',
    'attribute vec3 a_col;',
    'attribute float a_spec;',
    'uniform mat4 u_mvp;',
    'varying vec3 v_pos;',
    'varying vec3 v_norm;',
    'varying vec3 v_col;',
    'varying float v_spec;',
    'void main() {',
    '  v_pos = a_pos;',
    '  v_norm = a_norm;',
    '  v_col = a_col;',
    '  v_spec = a_spec;',
    '  gl_Position = u_mvp * vec4(a_pos, 1.0);',
    '}',
  ].join('\n');

  const FRAG_SRC = [
    'precision mediump float;',
    'uniform vec3 u_lightDir;',
    'uniform vec3 u_eyePos;',
    'uniform float u_ambient;',
    'uniform float u_sunGain;',
    'uniform float u_alpha;',
    'varying vec3 v_pos;',
    'varying vec3 v_norm;',
    'varying vec3 v_col;',
    'varying float v_spec;',
    'void main() {',
    '  vec3 n = normalize(v_norm);',
    '  vec3 l = normalize(u_lightDir);',
    '  vec3 v = normalize(u_eyePos - v_pos);',
    '  float ndl = max(dot(n, l), 0.0);',
    '  float wrap = max((dot(n, l) + 0.25) / 1.25, 0.0);',
    '  float hemi = 0.5 + 0.5 * n.z;',
    '  vec3 skyCol = vec3(0.84, 0.91, 1.00);',
    '  vec3 gndCol = vec3(0.56, 0.58, 0.62);',
    '  vec3 ambTint = mix(gndCol, skyCol, hemi) * u_ambient;',
    '  vec3 sunCol = vec3(1.00, 0.98, 0.94) * (u_sunGain * (0.72 * ndl + 0.28 * wrap));',
    '  vec3 h = normalize(l + v);',
    '  float specPow = mix(18.0, 56.0, v_spec);',
    '  float spec = pow(max(dot(n, h), 0.0), specPow) * v_spec * (0.28 + 0.45 * u_sunGain);',
    '  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.2) * 0.10 * u_ambient;',
    '  vec3 rgb = v_col * (ambTint + sunCol) + vec3(spec) + skyCol * rim;',
    '  float a = u_alpha <= 0.0 ? 1.0 : u_alpha;',
    '  gl_FragColor = vec4(clamp(rgb, 0.0, 1.0) * a, a);',
    '}',
  ].join('\n');

  // ── Additive billboard aviation-lights shader ──
  const LIGHT_VERT_SRC = [
    'attribute vec3 a_pos;',
    'attribute vec2 a_quad;',
    'attribute vec3 a_lcol;',
    'attribute vec2 a_lmeta;',
    'uniform mat4 u_mvp;',
    'uniform vec3 u_camRight;',
    'uniform vec3 u_camUp;',
    'uniform vec4 u_intensities;',
    'varying vec2 v_uv;',
    'varying vec3 v_col;',
    'varying float v_int;',
    'void main() {',
    '  float k = a_lmeta.y;',
    '  float inten = u_intensities.x;',
    '  if (k > 0.5 && k < 1.5) inten = u_intensities.y;',
    '  else if (k >= 1.5 && k < 2.5) inten = u_intensities.z;',
    '  else if (k >= 2.5) inten = u_intensities.w;',
    '  float sz = a_lmeta.x * (0.45 + 0.65 * inten);',
    '  vec3 world = a_pos + (u_camRight * a_quad.x + u_camUp * a_quad.y) * sz;',
    '  v_uv = a_quad;',
    '  v_col = a_lcol;',
    '  v_int = inten;',
    '  gl_Position = u_mvp * vec4(world, 1.0);',
    '}',
  ].join('\n');

  const LIGHT_FRAG_SRC = [
    'precision mediump float;',
    'varying vec2 v_uv;',
    'varying vec3 v_col;',
    'varying float v_int;',
    'void main() {',
    '  float r2 = dot(v_uv, v_uv);',
    '  if (r2 > 1.0 || v_int <= 0.01) discard;',
    '  float core = exp(-r2 * 14.0);',
    '  float halo = exp(-r2 * 3.6) * 0.72;',
    '  vec3 rgb = mix(v_col, vec3(1.0), core * 0.65) * (core + halo) * v_int;',
    '  float alpha = clamp((core + halo) * v_int, 0.0, 1.0);',
    '  gl_FragColor = vec4(rgb, alpha);',
    '}',
  ].join('\n');

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function linkProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      gl.deleteProgram(p);
      return null;
    }
    return p;
  }

  function buildLightBuffers(lights) {
    const count = lights.length;
    const pos = new Float32Array(count * 6 * 3);
    const quad = new Float32Array(count * 6 * 2);
    const col = new Float32Array(count * 6 * 3);
    const meta = new Float32Array(count * 6 * 2);
    const qv = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
    let pI = 0, qI = 0, cI = 0, mI = 0;
    for (let i = 0; i < count; i++) {
      const l = lights[i];
      for (let j = 0; j < 6; j++) {
        pos[pI++] = l.pos[0]; pos[pI++] = l.pos[1]; pos[pI++] = l.pos[2];
        quad[qI++] = qv[j][0]; quad[qI++] = qv[j][1];
        col[cI++] = l.color[0]; col[cI++] = l.color[1]; col[cI++] = l.color[2];
        meta[mI++] = l.sizeM; meta[mI++] = l.kindId;
      }
    }
    return { vertexCount: count * 6, pos, quad, col, meta };
  }

  /**
   * Lightweight transparent WebGL overlay renderer for the 3D aircraft in Tail View.
   * Handles webglcontextlost/webglcontextrestored cleanly; returns null if WebGL is unavailable.
   */
  function createPlaneRenderer(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: true,
      depth: true,
      premultipliedAlpha: true,
      powerPreference: 'default',
    });
    if (!gl) return null;

    let prog = null;
    let locPos = -1, locNorm = -1, locCol = -1, locSpec = -1;
    let locMvp = null, locLight = null, locEye = null, locAmb = null, locSun = null, locAlpha = null;
    let bufPos = null, bufNorm = null, bufCol = null, bufSpec = null;

    let lProg = null;
    let lLocPos = -1, lLocQuad = -1, lLocCol = -1, lLocMeta = -1;
    let lLocMvp = null, lLocRight = null, lLocUp = null, lLocInt = null;
    let lBufPos = null, lBufQuad = null, lBufCol = null, lBufMeta = null;

    let loadedSizeClass = '';
    let heli = null; // helicopter part buffers { main, tail, disc }

    function makePartBuffers(mesh) {
      const mk = (arr) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); return b; };
      return { pos: mk(mesh.positions), norm: mk(mesh.normals), col: mk(mesh.colors), spec: mk(mesh.specular), count: mesh.vertexCount, src: mesh };
    }
    // Delete the helicopter-only part buffers (main rotor, tail rotor, blur disc: 4 buffers each).
    // The body and light buffers are shared with fixed-wing meshes and are refilled, not recreated.
    function releaseHeliBuffers() {
      if (!heli) return;
      if (!contextLost) {
        for (const part of [heli.main, heli.tail, heli.disc]) {
          if (!part) continue;
          for (const b of [part.pos, part.norm, part.col, part.spec]) {
            if (b) gl.deleteBuffer(b);
          }
        }
      }
      heli = null;
    }
    function drawPart(part, positions, normals) {
      gl.bindBuffer(gl.ARRAY_BUFFER, part.pos);
      if (positions) gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(locPos);
      gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, part.norm);
      if (normals) gl.bufferData(gl.ARRAY_BUFFER, normals, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(locNorm);
      gl.vertexAttribPointer(locNorm, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, part.col);
      gl.enableVertexAttribArray(locCol);
      gl.vertexAttribPointer(locCol, 3, gl.FLOAT, false, 0, 0);
      if (locSpec >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.spec);
        gl.enableVertexAttribArray(locSpec);
        gl.vertexAttribPointer(locSpec, 1, gl.FLOAT, false, 0, 0);
      }
      gl.drawArrays(gl.TRIANGLES, 0, part.count);
    }
    function rotatedArrays(mesh, fn, piv) {
      piv = piv || [0, 0, 0];
      const P = new Float32Array(mesh.positions.length);
      const N = new Float32Array(mesh.normals.length);
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const p = fn([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
        P[i] = p[0]; P[i + 1] = p[1]; P[i + 2] = p[2];
        // normals are directions: rotate them about the same axis without the pivot translation
        const n0 = [mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]];
        const nr = fn([n0[0] + piv[0], n0[1] + piv[1], n0[2] + piv[2]]);
        const n = [nr[0] - piv[0], nr[1] - piv[1], nr[2] - piv[2]];
        N[i] = n[0]; N[i + 1] = n[1]; N[i + 2] = n[2];
      }
      return [P, N];
    }
    let vertexCount = 0;
    let lightVertexCount = 0;
    let meshScale = 1.0;
    let isCleared = true;
    let contextLost = false;

    function initGL() {
      const p = linkProgram(gl, VERT_SRC, FRAG_SRC);
      if (!p) return false;
      prog = p;
      locPos = gl.getAttribLocation(prog, 'a_pos');
      locNorm = gl.getAttribLocation(prog, 'a_norm');
      locCol = gl.getAttribLocation(prog, 'a_col');
      locSpec = gl.getAttribLocation(prog, 'a_spec');
      locMvp = gl.getUniformLocation(prog, 'u_mvp');
      locLight = gl.getUniformLocation(prog, 'u_lightDir');
      locEye = gl.getUniformLocation(prog, 'u_eyePos');
      locAmb = gl.getUniformLocation(prog, 'u_ambient');
      locSun = gl.getUniformLocation(prog, 'u_sunGain');
      locAlpha = gl.getUniformLocation(prog, 'u_alpha');
      bufPos = gl.createBuffer();
      bufNorm = gl.createBuffer();
      bufCol = gl.createBuffer();
      bufSpec = gl.createBuffer();

      const lp = linkProgram(gl, LIGHT_VERT_SRC, LIGHT_FRAG_SRC);
      if (lp) {
        lProg = lp;
        lLocPos = gl.getAttribLocation(lProg, 'a_pos');
        lLocQuad = gl.getAttribLocation(lProg, 'a_quad');
        lLocCol = gl.getAttribLocation(lProg, 'a_lcol');
        lLocMeta = gl.getAttribLocation(lProg, 'a_lmeta');
        lLocMvp = gl.getUniformLocation(lProg, 'u_mvp');
        lLocRight = gl.getUniformLocation(lProg, 'u_camRight');
        lLocUp = gl.getUniformLocation(lProg, 'u_camUp');
        lLocInt = gl.getUniformLocation(lProg, 'u_intensities');
        lBufPos = gl.createBuffer();
        lBufQuad = gl.createBuffer();
        lBufCol = gl.createBuffer();
        lBufMeta = gl.createBuffer();
      }
      loadedSizeClass = '';
      heli = null; // after a context restore the old helicopter buffers are gone with the lost context
      return true;
    }

    function ensureMesh(sizeClass) {
      const key = (typeof sizeClass === 'string' && sizeClass.trim()) ? sizeClass.trim().toLowerCase() : 'narrow';
      if (key === loadedSizeClass && vertexCount > 0) return;
      const isHeli = key === 'helicopter';
      const hmesh = isHeli ? buildHelicopterMesh() : null;
      const mesh = isHeli ? hmesh.body : buildAirlinerMesh(key);
      loadedSizeClass = isHeli ? 'helicopter' : mesh.sizeClass;
      vertexCount = mesh.vertexCount;
      meshScale = mesh.scale;
      releaseHeliBuffers(); // free the previous helicopter's rotor/disc buffers before switching variant
      if (isHeli) {
        heli = {
          main: makePartBuffers(hmesh.mainRotor),
          tail: makePartBuffers(hmesh.tailRotor),
          disc: makePartBuffers(hmesh.disc),
        };
      }

      gl.bindBuffer(gl.ARRAY_BUFFER, bufPos);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufNorm);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufCol);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.colors, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, bufSpec);
      gl.bufferData(gl.ARRAY_BUFFER, mesh.specular, gl.STATIC_DRAW);

      if (lProg && mesh.lights && mesh.lights.length) {
        const lb = buildLightBuffers(mesh.lights);
        lightVertexCount = lb.vertexCount;
        gl.bindBuffer(gl.ARRAY_BUFFER, lBufPos);
        gl.bufferData(gl.ARRAY_BUFFER, lb.pos, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, lBufQuad);
        gl.bufferData(gl.ARRAY_BUFFER, lb.quad, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, lBufCol);
        gl.bufferData(gl.ARRAY_BUFFER, lb.col, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, lBufMeta);
        gl.bufferData(gl.ARRAY_BUFFER, lb.meta, gl.STATIC_DRAW);
      } else {
        lightVertexCount = 0;
      }
    }

    function syncViewport() {
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      const cssW = canvas.clientWidth || 1;
      const cssH = canvas.clientHeight || 1;
      const w = Math.max(1, Math.round(cssW * dpr));
      const h = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      return cssW / cssH;
    }

    function clear() {
      if (contextLost || isCleared) return;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      isCleared = true;
    }

    const onContextLost = (e) => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      contextLost = true;
      prog = null;
      lProg = null;
      loadedSizeClass = '';
      heli = null; // buffers belonging to the lost context cannot be deleted; just drop the references
    };
    const onContextRestored = () => {
      contextLost = false;
      initGL();
    };
    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('webglcontextlost', onContextLost, false);
      canvas.addEventListener('webglcontextrestored', onContextRestored, false);
    }

    if (!initGL()) return null;

    function render(params) {
      if (contextLost || !prog) return;
      const p = params || {};
      if (p.mount !== 'tail') {
        clear();
        return;
      }
      const wantHeli = p.variant === 'helicopter' || p.sizeClass === 'helicopter';
      ensureMesh(wantHeli ? 'helicopter' : p.sizeClass);
      const aspect = syncViewport();

      // Helicopter framing depends on the viewport aspect (portrait phones pull back), so it is
      // recomputed here from the live canvas aspect rather than taken from the caller's offset.
      const off = (wantHeli && CockpitMath && CockpitMath.helicopterTailOffset ? CockpitMath.helicopterTailOffset('light', aspect) : null)
        || p.offset
        || (CockpitMath ? CockpitMath.getMountOffset('tail', loadedSizeClass) : {
        forwardM: -18 * meshScale, rightM: 0, upM: 9.5 * meshScale, pitchOffsetDeg: -10, headingOffsetDeg: 0,
      });

      const eye = [off.rightM || 0, off.forwardM || (-18 * meshScale), off.upM || (9.5 * meshScale)];
      // When the map camera pitch is capped for 3D terrain (pitchClampDeg > 0), the rendered
      // horizon sits higher than the uncapped chase camera intended. Tilt this overlay camera
      // down by the same angle so the plane rises with the horizon and keeps its climb attitude.
      const pitchClamp = Number.isFinite(p.pitchClampDeg) ? Math.max(0, p.pitchClampDeg) : 0;
      const lookPitch = ((off.pitchOffsetDeg != null ? off.pitchOffsetDeg : -10) - pitchClamp) * D2R;
      const lookHdg = (off.headingOffsetDeg || 0) * D2R;
      const fwdDist = 40 * meshScale;
      const target = [
        eye[0] + Math.sin(lookHdg) * Math.cos(lookPitch) * fwdDist,
        eye[1] + Math.cos(lookHdg) * Math.cos(lookPitch) * fwdDist,
        eye[2] + Math.sin(lookPitch) * fwdDist,
      ];

      const fovRad = (p.fovDeg || DEFAULT_FOV_DEG) * D2R;
      const proj = mat4Perspective(fovRad, aspect, 0.35 * meshScale, 260 * meshScale);
      const viewInfo = mat4LookAt(eye, target, [0, 0, 1]);
      const mvp = mat4Multiply(proj, viewInfo.mat);

      const sunEl = p.sunEl != null ? p.sunEl : 35;
      const sunAz = p.sunAz != null ? p.sunAz : 160;
      const lightDir = sunDirInBodyFrame(sunAz, sunEl, p.track || 0, p.pitchDeg || 0, p.bankDeg || 0);
      const ambient = sunEl >= 6 ? 0.56 : (sunEl >= -6 ? 0.44 : 0.32);
      const sunGain = sunEl >= 6 ? 0.54 : (sunEl >= -6 ? 0.40 : 0.16);

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);

      // Pass 1: Airframe geometry
      gl.useProgram(prog);
      gl.uniformMatrix4fv(locMvp, false, mvp);
      gl.uniform3f(locLight, lightDir[0], lightDir[1], lightDir[2]);
      gl.uniform3f(locEye, eye[0], eye[1], eye[2]);
      gl.uniform1f(locAmb, ambient);
      gl.uniform1f(locSun, sunGain);
      if (locAlpha) gl.uniform1f(locAlpha, 1.0);

      gl.bindBuffer(gl.ARRAY_BUFFER, bufPos);
      gl.enableVertexAttribArray(locPos);
      gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, bufNorm);
      gl.enableVertexAttribArray(locNorm);
      gl.vertexAttribPointer(locNorm, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, bufCol);
      gl.enableVertexAttribArray(locCol);
      gl.vertexAttribPointer(locCol, 3, gl.FLOAT, false, 0, 0);

      if (locSpec >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, bufSpec);
        gl.enableVertexAttribArray(locSpec);
        gl.vertexAttribPointer(locSpec, 1, gl.FLOAT, false, 0, 0);
      }

      gl.drawArrays(gl.TRIANGLES, 0, vertexCount);

      // Pass 1b: helicopter spinning rotors + translucent rotor-disc blur (helicopter only)
      if (heli) {
        const tNow = p.timeMs != null ? p.timeMs : ((typeof performance !== 'undefined' && performance.now) ? performance.now() : 0);
        const spin = computeRotorSpin(tNow, Boolean(p.reducedMotion));
        const mp = HELI_MAIN_ROTOR.pivot;
        const tp = HELI_TAIL_ROTOR.pivot;
        const mRot = rotatedArrays(heli.main.src, (q) => rotateZ(q, mp, spin.mainRad), mp);
        drawPart(heli.main, mRot[0], mRot[1]);
        const tRot = rotatedArrays(heli.tail.src, (q) => rotateX(q, tp, spin.tailRad), tp);
        drawPart(heli.tail, tRot[0], tRot[1]);
        if (spin.showDisc) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.depthMask(false);
          if (locAlpha) gl.uniform1f(locAlpha, HELI_DISC_ALPHA);
          drawPart(heli.disc);
          if (locAlpha) gl.uniform1f(locAlpha, 1.0);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
        }
      }

      // Pass 2: Animated aviation lights (additive billboards, depth-tested against airframe)
      if (lProg && lightVertexCount > 0) {
        const tMs = p.timeMs != null ? p.timeMs : ((typeof performance !== 'undefined' && performance.now) ? performance.now() : 0);
        const li = computeLightIntensities(tMs);
        const nightBoost = sunEl < 6 ? 1.25 : 1.0;

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.depthMask(false);

        gl.useProgram(lProg);
        gl.uniformMatrix4fv(lLocMvp, false, mvp);
        gl.uniform3f(lLocRight, viewInfo.right[0], viewInfo.right[1], viewInfo.right[2]);
        gl.uniform3f(lLocUp, viewInfo.up[0], viewInfo.up[1], viewInfo.up[2]);
        gl.uniform4f(lLocInt, li.nav * nightBoost, li.beacon * nightBoost, li.strobe * nightBoost, li.landing);

        gl.bindBuffer(gl.ARRAY_BUFFER, lBufPos);
        gl.enableVertexAttribArray(lLocPos);
        gl.vertexAttribPointer(lLocPos, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, lBufQuad);
        gl.enableVertexAttribArray(lLocQuad);
        gl.vertexAttribPointer(lLocQuad, 2, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, lBufCol);
        gl.enableVertexAttribArray(lLocCol);
        gl.vertexAttribPointer(lLocCol, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, lBufMeta);
        gl.enableVertexAttribArray(lLocMeta);
        gl.vertexAttribPointer(lLocMeta, 2, gl.FLOAT, false, 0, 0);

        gl.drawArrays(gl.TRIANGLES, 0, lightVertexCount);

        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }

      isCleared = false;
    }

    function destroy() {
      if (typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('webglcontextlost', onContextLost, false);
        canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
      }
      try {
        if (!contextLost) {
          for (const b of [bufPos, bufNorm, bufCol, bufSpec, lBufPos, lBufQuad, lBufCol, lBufMeta]) {
            if (b) gl.deleteBuffer(b);
          }
          releaseHeliBuffers();
          if (prog) gl.deleteProgram(prog);
          if (lProg) gl.deleteProgram(lProg);
          const lose = gl.getExtension('WEBGL_lose_context');
          if (lose) lose.loseContext();
        }
      } catch (_) {}
      prog = null;
      lProg = null;
      bufPos = null; bufNorm = null; bufCol = null; bufSpec = null;
      lBufPos = null; lBufQuad = null; lBufCol = null; lBufMeta = null;
      heli = null;
      vertexCount = 0;
      lightVertexCount = 0;
      loadedSizeClass = '';
    }

    return { render, clear, destroy };
  }

  const api = {
    DEFAULT_FOV_DEG,
    BEACON_PERIOD_MS,
    STROBE_PERIOD_MS,
    PALETTES,
    computeLightIntensities,
    buildAirlinerMesh,
    buildHelicopterMesh,
    computeRotorSpin,
    HELI_PALETTE,
    HELI_MAIN_ROTOR,
    HELI_TAIL_ROTOR,
    sunDirInBodyFrame,
    createPlaneRenderer,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CockpitPlane = api;
})(typeof self !== 'undefined' ? self : this);
