'use strict';
/* Pure destination-pointer and minimap maths for experimental Tail View
 * (zero DOM / zero MapLibre calls; testable in Node).
 *
 * - pickDestination / routeKey: read the destination from an api/track response.
 * - projectPoint: project a lng/lat into screen space for a MapLibre-style camera
 *   (eye position, bearing, pitch, roll, vertical field of view, viewport). It works in
 *   Web Mercator like MapLibre, so on-screen points match map.project(), and it also
 *   reports points behind the camera so they can be pinned to the screen edge.
 * - placePointer: on-screen marker, or a clamped edge position with a chevron angle.
 * - Minimap helpers: radius steps, local plane-centred projection, trail merging.
 */
(function (root) {
  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;
  const EARTH_R_MI = 3958.7613;
  const EARTH_R_M = 6371008.8; // MapLibre earthRadius
  const MI_TO_KM = 1.609344;
  const DEFAULT_FOV_DEG = 36.87; // MapLibre default vertical field of view
  const POINTER_UPDATE_MS = 100; // <= 10 updates per second
  const MINIMAP_STEPS_MI = Object.freeze([5, 10, 25, 50, 100, 200]);
  const MINIMAP_LOOKAHEAD_MIN = 5;
  const MINIMAP_HOME_MAX_MI = 60;
  const TRAIL_MAX_POINTS = 720;

  const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function normUnits(u) {
    const s = String(u || '').trim().toLowerCase();
    return (s === 'metric' || s === 'si' || s === 'km') ? 'metric' : 'imperial';
  }

  /** Distance label in the app's units setting: "8.4 mi", "720 mi", "1,159 km". */
  function formatDistance(mi, units) {
    if (!isNum(mi) || Number(mi) < 0) return '';
    const metric = normUnits(units) === 'metric';
    const val = Number(mi) * (metric ? MI_TO_KM : 1);
    const txt = val < 10 ? val.toFixed(1) : Math.round(val).toLocaleString('en-US');
    return txt + (metric ? ' km' : ' mi');
  }

  function distanceMi(lat1, lon1, lat2, lon2) {
    if (![lat1, lon1, lat2, lon2].every(isNum)) return null;
    const p1 = lat1 * D2R;
    const p2 = lat2 * D2R;
    const dp = (lat2 - lat1) * D2R;
    const dl = (lon2 - lon1) * D2R;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * EARTH_R_MI * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    if (![lat1, lon1, lat2, lon2].every(isNum)) return null;
    const p1 = lat1 * D2R;
    const p2 = lat2 * D2R;
    const dl = (lon2 - lon1) * D2R;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return ((Math.atan2(y, x) * R2D) + 360) % 360;
  }

  /** Stable key for a /api/state route; changes only when the route itself changes. */
  function routeKey(route) {
    if (!route || typeof route !== 'object') return '';
    const from = String(route.from || '').trim().toUpperCase();
    const to = String(route.to || '').trim().toUpperCase();
    if (!from && !to) return '';
    const via = Array.isArray(route.via) ? route.via.map((v) => String(v || '').trim().toUpperCase()).join(',') : '';
    return from + '>' + via + '>' + to;
  }

  function skyMath() {
    if (root && root.SkyMath) return root.SkyMath;
    if (typeof require === 'function') { try { return require('./skymath.js'); } catch (_) { return null; } }
    return null;
  }

  /**
   * Destination = last entry of route_pts (handles round trips / training flights where
   * the destination equals the origin). Returns null when there is no usable route.
   */
  function pickDestination(track, aircraft) {
    if (!track || typeof track !== 'object') return null;
    if (track.route && typeof track.route === 'object' && track.route.uncertain) return null; // stale off-corridor route: no guessed destination
    const pts = Array.isArray(track.route_pts) ? track.route_pts : [];
    if (pts.length < 2) return null;
    const route = track.route && typeof track.route === 'object' ? track.route : null;
    let last = pts[pts.length - 1];
    let legCode = '';
    // Multi-leg / round-trip routes: point at the end of the leg being flown now (e.g. BMI while
    // outbound on DFW→BMI→DFW), when the aircraft state is known.
    const SM = skyMath();
    if (aircraft && typeof aircraft === 'object' && pts.length >= 3 && SM && typeof SM.activeLeg === 'function') {
      const leg = SM.activeLeg(pts, aircraft);
      if (leg && leg.to) { last = leg.to; legCode = String(leg.to.code || ''); }
    }
    if (!last || !isNum(last.lat) || !isNum(last.lon)) return null;
    const code = String(legCode || last.code || (route && route.to) || '').trim().toUpperCase().slice(0, 8);
    return {
      code: code || 'DEST',
      name: String(last.name || ''),
      city: String(last.city || ''),
      lat: Number(last.lat),
      lon: Number(last.lon),
      uncertain: Boolean(route && route.uncertain),
    };
  }

  /** Track trail ([lat, lon, ...] rows) to [[lat, lon], ...], dropping bad rows. */
  function normTrail(rows) {
    const out = [];
    if (!Array.isArray(rows)) return out;
    for (const p of rows) {
      if (Array.isArray(p) && isNum(p[0]) && isNum(p[1])) out.push([Number(p[0]), Number(p[1])]);
    }
    return out;
  }

  const samePt = (a, b) => a && b && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

  /**
   * Merge a newer, overlapping trail window (e.g. the last 30 points on /api/state) into a
   * longer trail without duplicating the overlap. Returns a new array capped at maxPoints.
   */
  function mergeTrail(existing, incoming, maxPoints) {
    const base = normTrail(existing);
    const add = normTrail(incoming);
    const cap = isNum(maxPoints) && maxPoints > 1 ? Math.floor(maxPoints) : TRAIL_MAX_POINTS;
    if (!add.length) return base.slice(-cap);
    if (!base.length) return add.slice(-cap);
    const last = base[base.length - 1];
    let idx = -1;
    for (let i = add.length - 1; i >= 0; i--) {
      if (samePt(add[i], last)) { idx = i; break; }
    }
    let merged;
    if (idx >= 0) {
      merged = base.concat(add.slice(idx + 1));
    } else {
      // No overlap: keep the base and append the new window, skipping any already-present tail.
      merged = base.concat(add.filter((p) => !samePt(p, last)));
    }
    return merged.slice(-cap);
  }

  // ── projection ─────────────────────────────────────────────────────────────────────────

  function mercX(lon) { return (180 + lon) / 360; }
  function mercY(lat) {
    const l = clamp(lat, -85.051129, 85.051129);
    return (180 - R2D * Math.log(Math.tan(Math.PI / 4 + (l * D2R) / 2))) / 360;
  }
  function mercPerMeter(lat) { return 1 / (2 * Math.PI * EARTH_R_M * Math.cos(clamp(lat, -85.05, 85.05) * D2R)); }

  /**
   * Camera basis in east/north/up for a MapLibre camera. pitch 0 looks straight down, 90 at
   * the horizon. Positive roll banks the camera right (the scene rotates anticlockwise).
   */
  function cameraBasis(bearing, pitch, roll) {
    const b = (Number(bearing) || 0) * D2R;
    const p = (Number(pitch) || 0) * D2R;
    const r = (Number(roll) || 0) * D2R;
    const f = [Math.sin(p) * Math.sin(b), Math.sin(p) * Math.cos(b), -Math.cos(p)];
    const rt = [Math.cos(b), -Math.sin(b), 0];
    const up = [ // rt x f
      rt[1] * f[2] - rt[2] * f[1],
      rt[2] * f[0] - rt[0] * f[2],
      rt[0] * f[1] - rt[1] * f[0],
    ];
    const c = Math.cos(r);
    const s = Math.sin(r);
    const right = [rt[0] * c - up[0] * s, rt[1] * c - up[1] * s, rt[2] * c - up[2] * s];
    const upR = [up[0] * c + rt[0] * s, up[1] * c + rt[1] * s, up[2] * c + rt[2] * s];
    return { forward: f, right, up: upR };
  }

  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  /**
   * Project a target into screen pixels.
   * camera: { lon, lat, altM, bearing, pitch, roll, fovDeg }, target: { lon, lat, altM },
   * viewport: { width, height }.
   * Returns { x, y, inFront, sx, sy } where (sx, sy) is the screen-plane direction from the
   * viewport centre toward the target (valid even when the target is behind the camera).
   */
  function projectPoint(camera, target, viewport) {
    if (!camera || !target || !viewport) return null;
    if (![camera.lon, camera.lat, camera.altM, target.lon, target.lat].every(isNum)) return null;
    const w = Number(viewport.width) || 0;
    const h = Number(viewport.height) || 0;
    if (w <= 0 || h <= 0) return null;
    const k = mercPerMeter(camera.lat);
    const v = [
      mercX(target.lon) - mercX(camera.lon),
      mercY(camera.lat) - mercY(target.lat),
      ((isNum(target.altM) ? Number(target.altM) : 0) - Number(camera.altM)) * k,
    ];
    const basis = cameraBasis(camera.bearing, camera.pitch, camera.roll);
    const depth = dot(v, basis.forward);
    const vr = dot(v, basis.right);
    const vu = dot(v, basis.up);
    const fov = (isNum(camera.fovDeg) && camera.fovDeg > 1 ? Number(camera.fovDeg) : DEFAULT_FOV_DEG) * D2R;
    const focal = (h / 2) / Math.tan(fov / 2);
    const inFront = depth > 1e-12;
    let x = NaN;
    let y = NaN;
    if (inFront) {
      x = w / 2 + (vr / depth) * focal;
      y = h / 2 - (vu / depth) * focal;
    }
    return { x, y, inFront, sx: vr, sy: -vu, depth };
  }

  function inRect(x, y, r) { return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; }

  const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  // The on-screen label normally sits above the marker. When that would cover a HUD panel
  // (or run under the top bar) try below, then right, then left; keep 'above' if all collide.
  function labelPos(x, y, label, rects, box) {
    if (!label || !isNum(label.width) || !isNum(label.height)) return 'above';
    const gap = isNum(label.gap) ? Number(label.gap) : 12;
    const w = Number(label.width);
    const h = Number(label.height);
    const cands = {
      above: { left: x - w / 2, right: x + w / 2, top: y - gap - h, bottom: y - gap },
      below: { left: x - w / 2, right: x + w / 2, top: y + gap, bottom: y + gap + h },
      right: { left: x + gap, right: x + gap + w, top: y - h / 2, bottom: y + h / 2 },
      left: { left: x - gap - w, right: x - gap, top: y - h / 2, bottom: y + h / 2 },
    };
    const ok = (r) => !rects.some((q) => overlaps(r, q)) && r.top >= box.top - 40 &&
      r.left >= 0 && r.right <= box.right + box.left && r.bottom <= box.bottom + 40;
    for (const k of ['above', 'below', 'right', 'left']) if (ok(cands[k])) return k;
    return 'above';
  }

  /**
   * Decide where the destination pointer goes.
   * insets: { top, right, bottom, left } keep-out margins for the clamped edge position.
   * avoid: rects ({left, top, right, bottom}) such as the HUD panels or the minimap; a clamped
   * pointer that lands in one is pushed out toward the screen centre.
   * label (optional): { width, height, gap } of the on-screen label, used to move it off HUD panels.
   * Returns { mode: 'onscreen' | 'edge', x, y, angleDeg, label } (angle 0 = right, 90 = down;
   * label is 'above' | 'below' | 'right' | 'left' on screen, 'center' at the edge).
   */
  function placePointer(proj, viewport, insets, avoid, label) {
    if (!proj || !viewport) return null;
    const w = Number(viewport.width) || 0;
    const h = Number(viewport.height) || 0;
    if (w <= 0 || h <= 0) return null;
    const ins = Object.assign({ top: 40, right: 40, bottom: 40, left: 40 }, insets || {});
    const box = {
      left: Math.min(ins.left, w / 2 - 1),
      right: Math.max(w - ins.right, w / 2 + 1),
      top: Math.min(ins.top, h / 2 - 1),
      bottom: Math.max(h - ins.bottom, h / 2 + 1),
    };
    const rects = Array.isArray(avoid) ? avoid.filter((r) => r && [r.left, r.top, r.right, r.bottom].every(isNum)) : [];
    if (proj.inFront && Number.isFinite(proj.x) && Number.isFinite(proj.y) &&
        proj.x >= 0 && proj.x <= w && proj.y >= 0 && proj.y <= h &&
        !rects.some((r) => inRect(proj.x, proj.y, r))) {
      return { mode: 'onscreen', x: proj.x, y: proj.y, angleDeg: 0, label: labelPos(proj.x, proj.y, label, rects, box) };
    }
    const cx = w / 2;
    const cy = h / 2;
    let dx = Number(proj.sx) || 0;
    let dy = Number(proj.sy) || 0;
    if (Math.hypot(dx, dy) < 1e-15) { dx = 0; dy = 1; } // dead astern: point down
    const tx = dx > 0 ? (box.right - cx) / dx : dx < 0 ? (box.left - cx) / dx : Infinity;
    const ty = dy > 0 ? (box.bottom - cy) / dy : dy < 0 ? (box.top - cy) / dy : Infinity;
    const t = Math.min(tx, ty);
    let x = cx + dx * t;
    let y = cy + dy * t;
    for (const r of rects) {
      if (inRect(x, y, r)) {
        const rcy = (r.top + r.bottom) / 2;
        y = rcy < cy ? r.bottom + 8 : r.top - 8;
        y = clamp(y, box.top, box.bottom);
      }
    }
    return { mode: 'edge', x, y, angleDeg: Math.atan2(dy, dx) * R2D, label: 'center' };
  }

  // ── api/track sync (destination pointer) ───────────────────────────────────────────────

  const TRACK_REFETCH_MIN_MS = 15000; // failed / changed-route reads are retried at most this often

  /** State for the one-per-open api/track read and its route-change refreshes. */
  function createTrackSync() {
    return { routeKey: '', dest: null, fetchedKey: null, pending: false, lastFetchAt: -Infinity };
  }

  /** Cockpit opened for an aircraft whose /api/state route is the given route. */
  function openTrackSync(sync, route) {
    sync.routeKey = routeKey(route);
    sync.dest = null;
    sync.fetchedKey = null;
    sync.pending = Boolean(sync.routeKey);
    return sync;
  }

  /**
   * A new /api/state route for the followed aircraft. When the route key changes, the old
   * destination is dropped at once (pointer and minimap diamond hide) and a refresh is armed
   * if the new route is non-empty.
   */
  function noteRoute(sync, route) {
    const key = routeKey(route);
    if (key === sync.routeKey) return false;
    sync.routeKey = key;
    sync.dest = null;
    sync.fetchedKey = null;
    sync.pending = Boolean(key);
    return true;
  }

  /** True when a refresh is armed and the retry window has passed. */
  function shouldFetchTrack(sync, nowMs, minMs) {
    const gap = isNum(minMs) ? Number(minMs) : TRACK_REFETCH_MIN_MS;
    return Boolean(sync && sync.pending && isNum(nowMs) && Number(nowMs) - sync.lastFetchAt >= gap);
  }

  function noteFetchStarted(sync, nowMs) {
    sync.lastFetchAt = isNum(nowMs) ? Number(nowMs) : 0;
  }

  /**
   * An api/track response arrived (or failed when tr is null/undefined). A failed read leaves
   * the refresh armed, so a later snapshot retries it. A response whose route does not match the
   * current route key is ignored (late response after the route changed again). A matching
   * response is accepted even without a destination (pointer stays hidden) so it is not re-read.
   * Returns true when the response was accepted.
   */
  function applyTrackResult(sync, tr) {
    if (!sync || !tr || typeof tr !== 'object') return false;
    const key = routeKey(tr.route);
    if (key !== sync.routeKey) return false;
    sync.dest = pickDestination(tr);
    sync.fetchedKey = key;
    sync.pending = false;
    return true;
  }

  // ── minimap ────────────────────────────────────────────────────────────────────────────

  /** Radius step (miles) covering ~5 minutes of flight and home when it is near. */
  function minimapRadiusMi(opts) {
    const o = opts || {};
    const gs = isNum(o.gsKt) ? Math.max(0, Number(o.gsKt)) : 0;
    let need = gs * 1.15078 * (MINIMAP_LOOKAHEAD_MIN / 60) * 1.15;
    if (isNum(o.homeDistMi) && Number(o.homeDistMi) <= MINIMAP_HOME_MAX_MI) {
      need = Math.max(need, Number(o.homeDistMi) * 1.12);
    }
    for (const s of MINIMAP_STEPS_MI) if (s >= need) return s;
    return MINIMAP_STEPS_MI[MINIMAP_STEPS_MI.length - 1];
  }

  /**
   * Plane-centred minimap position in pixels. headingUpDeg rotates the map so that heading
   * points up (pass 0 or null for north-up). Points beyond the radius are pinned to the rim
   * (clamped: true) so home and the destination always stay visible as direction markers.
   */
  function minimapPoint(lat, lon, center, radiusMi, sizePx, headingUpDeg) {
    if (![lat, lon].every(isNum) || !center || ![center.lat, center.lon].every(isNum)) return null;
    const half = (Number(sizePx) || 0) / 2;
    if (half <= 0 || !isNum(radiusMi) || radiusMi <= 0) return null;
    const cosLat = Math.cos(center.lat * D2R);
    let e = (lon - center.lon) * D2R * EARTH_R_MI * cosLat;
    let n = (lat - center.lat) * D2R * EARTH_R_MI;
    const rot = isNum(headingUpDeg) ? Number(headingUpDeg) * D2R : 0;
    if (rot) {
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const e2 = e * c - n * s;
      const n2 = e * s + n * c;
      e = e2;
      n = n2;
    }
    const dist = Math.hypot(e, n);
    const scale = half / radiusMi;
    let px = e * scale;
    let py = -n * scale;
    const rimPx = half - 9;
    const clamped = dist * scale > rimPx;
    if (clamped && dist > 0) {
      px = (e / dist) * rimPx;
      py = (-n / dist) * rimPx;
    }
    return { x: half + px, y: half + py, clamped, distMi: dist };
  }

  const api = {
    POINTER_UPDATE_MS,
    MINIMAP_STEPS_MI,
    TRAIL_MAX_POINTS,
    DEFAULT_FOV_DEG,
    TRACK_REFETCH_MIN_MS,
    createTrackSync,
    openTrackSync,
    noteRoute,
    shouldFetchTrack,
    noteFetchStarted,
    applyTrackResult,
    normUnits,
    formatDistance,
    distanceMi,
    bearingDeg,
    routeKey,
    pickDestination,
    normTrail,
    mergeTrail,
    cameraBasis,
    projectPoint,
    placePointer,
    minimapRadiusMi,
    minimapPoint,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CockpitNav = api;
})(typeof self !== 'undefined' ? self : this);
