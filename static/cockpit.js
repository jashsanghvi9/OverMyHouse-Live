'use strict';
/* Experimental Tail View: live-follow chase camera behind the aircraft, the 3D
 * aircraft model with animated lights, green HUD, destination pointer & minimap.
 * Free sources only: OpenFreeMap (OpenMapTiles/OSM ODbL) + AWS Open Data Terrarium DEM + MapLibre GL JS (BSD-3).
 */
window.CockpitView = (() => {
  const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
  const TERRAIN_TILES = ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'];
  const SKY_REFRESH_MS = 30000;
  const TERRAIN_QUERY_MS = 250;

  let overlay = null;
  let map = null;
  let planeCanvas = null;
  let planeRenderer = null;
  let keyHandler = null;
  const reducedMotion = (typeof matchMedia === 'function') && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let visHandler = null;
  let resizeHandler = null;
  let rafId = 0;
  let terrainApplied = false;
  let lastTileErrAt = 0;

  let followState = null;
  let hudState = null;
  let fallbackElevM = 0;
  let cachedFieldElevM = null;
  let lastTerrainQueryAt = 0;
  let lastSkyRefreshAt = 0;
  let cachedSun = { el: 25, az: 160, label: 'Daylight' };
  let lastRenderedFrozenKey = '';
  let dirtyCamera = true;
  let lastAppliedSig = '';
  let lastHud = null; // last HUD snapshot from the rAF loop (keyboard / toggle reuse it)

  let metaEl = null;
  let signalEl = null;
  let hudEl = null;
  let hudToggleBtn = null;
  let hudFields = null;

  // Destination pointer + minimap (PR 5b)
  let navUnits = 'imperial';
  let navHome = null; // { lat, lon } from /api/meta or /api/state home (never visitor location)
  let navDest = null; // CockpitNav.pickDestination result
  let navTrack = null; // last accepted api/track response (multi-leg active-leg destination)
  let navSync = null; // CockpitNav track-sync state (route key, pending refresh, retry timing)
  let navTrail = []; // [[lat, lon], ...]
  let navTrackSeq = 0;
  let navLastAt = 0;
  let navEl = null;
  let navFields = null;
  let miniCanvas = null;
  let miniRadiusMi = 0;
  let navLayout = null;

  function skyPaletteForPoint(lat, lon) {
    let sunEl = 25;
    let sunAz = 160;
    try {
      if (window.Astronomy && typeof window.Astronomy.skySnapshot === 'function') {
        const snap = window.Astronomy.skySnapshot(new Date(), lat, lon);
        if (snap && snap.sun) {
          if (Number.isFinite(snap.sun.el)) sunEl = snap.sun.el;
          if (Number.isFinite(snap.sun.az)) sunAz = snap.sun.az;
        }
      }
    } catch (_) {}

    if (sunEl >= 6) {
      return {
        label: 'Daylight',
        sunEl,
        sunAz,
        sky: {
          'sky-color': '#2f6fc4',
          'sky-horizon-blend': 0.55,
          'horizon-color': '#c7def6',
          'horizon-fog-blend': 0.72,
          'fog-color': '#dce8f5',
          'fog-ground-blend': 0.55,
          'atmosphere-blend': 0.85,
        },
      };
    }
    if (sunEl >= -6) {
      return {
        label: 'Twilight',
        sunEl,
        sunAz,
        sky: {
          'sky-color': '#18284e',
          'sky-horizon-blend': 0.62,
          'horizon-color': '#df8a58',
          'horizon-fog-blend': 0.7,
          'fog-color': '#3b4260',
          'fog-ground-blend': 0.5,
          'atmosphere-blend': 0.85,
        },
      };
    }
    return {
      label: 'Night',
      sunEl,
      sunAz,
      sky: {
        'sky-color': '#040814',
        'sky-horizon-blend': 0.5,
        'horizon-color': '#101d38',
        'horizon-fog-blend': 0.7,
        'fog-color': '#091224',
        'fog-ground-blend': 0.55,
        'atmosphere-blend': 0.7,
      },
    };
  }

  function refreshSky(lat, lon, force) {
    const now = performance.now();
    if (!force && (now - lastSkyRefreshAt) < SKY_REFRESH_MS) return;
    lastSkyRefreshAt = now;
    const pal = skyPaletteForPoint(lat, lon);
    cachedSun = { el: pal.sunEl, az: pal.sunAz, label: pal.label };
    if (map && typeof map.setSky === 'function') {
      try { map.setSky(pal.sky); } catch (_) {}
    }
  }

  function resolveFieldElevM(lon, lat, now) {
    if (map && terrainApplied && typeof map.queryTerrainElevation === 'function'
        && (now - lastTerrainQueryAt) >= TERRAIN_QUERY_MS) {
      lastTerrainQueryAt = now;
      try {
        const elev = map.queryTerrainElevation([lon, lat]);
        if (typeof elev === 'number' && Number.isFinite(elev)) {
          cachedFieldElevM = elev;
        }
      } catch (_) {}
    }
    if (typeof cachedFieldElevM === 'number' && Number.isFinite(cachedFieldElevM)) {
      return cachedFieldElevM;
    }
    return fallbackElevM;
  }

  function ensure3DBuildings() {
    if (!map) return;
    try {
      const existing = map.getLayer('building-3d');
      if (existing) {
        map.setLayerZoomRange('building-3d', 13, 24);
        map.setPaintProperty('building-3d', 'fill-extrusion-opacity', 0.88);
        return;
      }
      if (!map.getSource('openmaptiles') || map.getLayer('cockpit-buildings-3d')) return;
      map.addLayer({
        id: 'cockpit-buildings-3d',
        type: 'fill-extrusion',
        source: 'openmaptiles',
        'source-layer': 'building',
        minzoom: 13,
        filter: ['!', ['has', 'hide_3d']],
        paint: {
          'fill-extrusion-color': '#d8d5ce',
          'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 10],
          'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': 0.88,
        },
      });
    } catch (_) {}
  }

  function ensureTerrainAndSky(lat, lon) {
    if (!map) return;
    try {
      if (!map.getSource('terrain-dem')) {
        map.addSource('terrain-dem', {
          type: 'raster-dem',
          tiles: TERRAIN_TILES,
          tileSize: 256,
          encoding: 'terrarium',
          maxzoom: 14,
        });
      }
      if (!terrainApplied) {
        map.setTerrain({ source: 'terrain-dem', exaggeration: 1.0 });
        terrainApplied = true;
      }
    } catch (_) {}

    ensure3DBuildings();
    refreshSky(lat, lon, true);
  }

  function setStatus(text, isError, isBanner) {
    if (!overlay) return;
    const el = overlay.querySelector('.cockpit-status');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.classList.toggle('is-error', Boolean(isError));
    el.classList.toggle('is-banner', Boolean(isBanner));
  }

  function syncHeaderMeta(pose, signalLost) {
    if (metaEl && pose) {
      const id = pose.callsign || pose.reg || pose.hex || 'Aircraft';
      const type = pose.typecode ? ` · ${pose.typecode}` : '';
      const text = `${id}${type}`;
      if (metaEl.textContent !== text) metaEl.textContent = text;
    }
    if (signalEl) {
      signalEl.hidden = !signalLost;
    }
  }

  function getHudState() {
    if (!hudState && window.CockpitHud) {
      hudState = window.CockpitHud.createHudState({ initialVisible: true });
    }
    return hudState;
  }

  function syncHudVisibility() {
    const hs = getHudState();
    const visible = hs ? hs.isVisible() : false;
    if (hudEl) {
      hudEl.hidden = !visible;
    }
    if (hudToggleBtn) {
      hudToggleBtn.classList.toggle('is-active', visible);
      hudToggleBtn.setAttribute('aria-pressed', String(visible));
    }
  }

  function setTextIfChanged(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function updateHudDOM(hudTelemetry, now, force) {
    if (!hudEl || !hudFields || !window.CockpitHud) return;
    const hs = getHudState();
    if (!hs || !hs.isVisible()) return;
    if (!hs.shouldUpdate(now, force)) return;

    const fmt = window.CockpitHud.formatHudData(hudTelemetry);
    setTextIfChanged(hudFields.callsign, fmt.callsign);
    setTextIfChanged(hudFields.type, fmt.type);
    setTextIfChanged(hudFields.altitude, fmt.altitude);
    setTextIfChanged(hudFields.groundSpeed, fmt.groundSpeed);
    setTextIfChanged(hudFields.heading, fmt.heading);
    setTextIfChanged(hudFields.verticalSpeed, fmt.verticalSpeed);
    setTextIfChanged(hudFields.dataAge, fmt.dataAge);

    if (hudFields.ageRow) {
      hudFields.ageRow.dataset.ageLevel = fmt.ageLevel;
    }
    if (hudFields.frozenTag) {
      hudFields.frozenTag.hidden = !fmt.signalLost;
    }
    hudEl.classList.toggle('is-frozen', fmt.signalLost);
  }

  function toggleHud() {
    const hs = getHudState();
    if (!hs) return false;
    const res = hs.toggle();
    syncHudVisibility();
    if (res.visible && lastHud) {
      updateHudDOM(lastHud, performance.now(), true);
    }
    return res.visible;
  }

  // Live viewport aspect (width / height) for helicopter chase-camera framing; undefined when unknown.
  function viewportAspect(el) {
    if (!el) return undefined;
    const w = el.clientWidth, h = el.clientHeight;
    return (w > 0 && h > 0) ? w / h : undefined;
  }

  function applyCameraPose(pose, now) {
    if (!map || !pose || !window.CockpitMath) return;
    const fieldElevM = resolveFieldElevM(pose.lon, pose.lat, now);
    const canvasWrap = overlay ? overlay.querySelector('#cockpit-map') : null;
    const cam = window.CockpitMath.computeCamera({
      lat: pose.lat,
      lon: pose.lon,
      altitudeM: pose.altM,
      lastKnownAltM: pose.lastKnownAltM,
      ground: pose.ground,
      fieldElevM,
      track: pose.track,
      pitch: pose.pitchDeg,
      roll: pose.bankDeg,
      typecode: pose.typecode,
      category: pose.category,
      kind: pose.kind,
      viewportHeight: canvasWrap ? canvasWrap.clientHeight : 720,
      viewportAspect: viewportAspect(canvasWrap),
    });
    if (!cam) return;

    const sig = `${cam.cameraLngLat[0].toFixed(6)},${cam.cameraLngLat[1].toFixed(6)},${cam.altitude.toFixed(2)},${cam.bearing.toFixed(2)},${cam.pitch.toFixed(2)},${cam.roll.toFixed(2)}`;
    if (sig !== lastAppliedSig || dirtyCamera) {
      lastAppliedSig = sig;
      dirtyCamera = false;
      try {
        if (typeof map.calculateCameraOptionsFromCameraLngLatAltRotation === 'function') {
          const opts = map.calculateCameraOptionsFromCameraLngLatAltRotation(
            cam.cameraLngLat,
            cam.altitude,
            cam.bearing,
            cam.pitch,
            cam.roll,
          );
          map.jumpTo(opts);
        } else {
          map.jumpTo({
            center: cam.center,
            elevation: cam.elevation,
            zoom: cam.zoom,
            bearing: cam.bearing,
            pitch: cam.pitch,
            roll: cam.roll,
          });
        }
      } catch (_) {}

    }

    // Always update the Tail plane overlay on tail frames so aviation beacons & strobes
    // animate smoothly even when the camera pose is steady or frozen.
    if (planeRenderer) {
      planeRenderer.render({
        mount: 'tail',
          sizeClass: cam.aircraft.sizeClass,
          variant: cam.aircraft.variant,
          reducedMotion: reducedMotion,
          offset: cam.offset,
          track: pose.track,
          pitchDeg: cam.aviationPitchDeg,
          // Terrain pitch cap tilted the map camera down; tilt the plane overlay camera the same
          // amount so the aircraft keeps its real attitude relative to the horizon.
          pitchClampDeg: cam.pitchClampDeg,
          bankDeg: cam.roll,
          sunAz: cachedSun.az,
          sunEl: cachedSun.el,
          timeMs: now,
      });
    }
  }

  // ── destination pointer + minimap (PR 5b) ─────────────────────────────────────────────

  function buildNavDOM() {
    const pointer = document.createElement('div');
    pointer.className = 'cockpit-dest';
    pointer.setAttribute('aria-hidden', 'true');
    pointer.hidden = true;
    const mark = document.createElement('span');
    mark.className = 'cockpit-dest-mark';
    const chev = document.createElement('span');
    chev.className = 'cockpit-dest-chev';
    const tag = document.createElement('span');
    tag.className = 'cockpit-dest-tag';
    const code = document.createElement('b');
    code.className = 'cockpit-dest-code';
    const dist = document.createElement('span');
    dist.className = 'cockpit-dest-dist';
    const unc = document.createElement('span');
    unc.className = 'cockpit-dest-unc';
    unc.textContent = 'uncertain';
    unc.hidden = true;
    tag.append(code, dist, unc);
    pointer.append(mark, chev, tag);

    miniCanvas = document.createElement('canvas');
    miniCanvas.className = 'cockpit-minimap';
    miniCanvas.setAttribute('aria-hidden', 'true');

    navEl = pointer;
    navFields = { mark, chev, tag, code, dist, unc, codeText: '', distText: '', uncShown: false, mode: '', label: '' };
    return { pointer, minimap: miniCanvas };
  }

  function rectOf(el, base) {
    if (!el || el.hidden || !el.getBoundingClientRect) return null;
    const r = el.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) return null;
    return { left: r.left - base.left, top: r.top - base.top, right: r.right - base.left, bottom: r.bottom - base.top };
  }

  // Measure the fixed chrome once (open / resize): keeps the minimap above the credits strip
  // and gives the pointer its keep-out margins.
  function layoutNav() {
    if (!overlay) return;
    const base = overlay.getBoundingClientRect();
    const attrSpan = overlay.querySelector('.cockpit-attr span');
    const bar = overlay.querySelector('.cockpit-bar');
    const attrR = rectOf(attrSpan, base);
    const barR = rectOf(bar, base);
    if (miniCanvas) {
      const gap = 8;
      const bottomPx = attrR ? Math.max(0, base.height - attrR.top + gap) : 40;
      miniCanvas.style.bottom = bottomPx + 'px';
      const css = miniCanvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const px = Math.max(1, Math.round((css.width || 120) * dpr));
      if (miniCanvas.width !== px) { miniCanvas.width = px; miniCanvas.height = px; }
    }
    navLayout = {
      width: base.width,
      height: base.height,
      top: (barR ? barR.bottom : 56) + 52,
      bottom: (attrR ? base.height - attrR.top : 36) + 52,
      side: base.width <= 720 ? 60 : 74,
      attr: attrR,
      mini: rectOf(miniCanvas, base),
    };
  }

  function setUnits(u) {
    navUnits = u === 'metric' ? 'metric' : 'imperial';
    if (navFields) navFields.distText = null;
    miniRadiusMi = 0;
    navLastAt = 0;
  }

  // Accept a track only if its route matches the current route key (late responses after a
  // route change are ignored); the trail is merged either way.
  function applyTrack(tr) {
    const N = window.CockpitNav;
    if (!N || !tr || !navSync) return false;
    if (Array.isArray(tr.trail) && tr.trail.length) {
      navTrail = N.mergeTrail(tr.trail, navTrail.length ? navTrail : [], N.TRAIL_MAX_POINTS);
    }
    const ok = N.applyTrackResult(navSync, tr);
    if (ok) navTrack = tr;
    navDest = navSync.dest;
    navLastAt = 0;
    return ok;
  }

  function fetchNavTrack(hex) {
    if (!hex || typeof fetch !== 'function') return;
    const seq = ++navTrackSeq;
    if (navSync && window.CockpitNav) window.CockpitNav.noteFetchStarted(navSync, performance.now());
    // navSync.pending is cleared only when a matching track is accepted, so a failed read
    // (network error, non-OK, bad JSON) or a stale response is retried by a later snapshot.
    fetch('api/track/' + encodeURIComponent(hex), { cache: 'no-store' })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((tr) => {
        if (seq !== navTrackSeq || !overlay || !tr) return;
        applyTrack(tr);
      })
      .catch(() => {});
  }

  // One api/track read when Cockpit opens (the same endpoint the detail view already uses);
  // reuse the detail view's copy when it matches the current route.
  function startNavTrack(aircraft, cachedTrack) {
    const N = window.CockpitNav;
    if (!N || !followState) return;
    navSync = N.openTrackSync(N.createTrackSync(), aircraft && aircraft.route);
    navDest = null;
    navTrack = null;
    navTrail = N.normTrail(aircraft && aircraft.trail);
    const cachedHex = cachedTrack && String(cachedTrack.hex || '').toUpperCase().replace(/^~/, '');
    const cachedOk = cachedTrack && cachedHex && cachedHex === String(followState.hex || '').toUpperCase().replace(/^~/, '') &&
      N.routeKey(cachedTrack.route) === navSync.routeKey;
    if (cachedOk && applyTrack(cachedTrack)) {
      return;
    }
    fetchNavTrack(followState.hex);
  }

  function ingestNavSnapshot(snapshot) {
    const N = window.CockpitNav;
    if (!N || !followState || !snapshot) return;
    if (snapshot.home && Number.isFinite(Number(snapshot.home.lat)) && Number.isFinite(Number(snapshot.home.lon))) {
      navHome = { lat: Number(snapshot.home.lat), lon: Number(snapshot.home.lon) };
    }
    const list = Array.isArray(snapshot.aircraft) ? snapshot.aircraft : [];
    const want = String(followState.hex || '').toUpperCase().replace(/^~/, '');
    const hit = list.find((a) => a && String(a.hex || '').toUpperCase().replace(/^~/, '') === want);
    if (!hit) return;
    if (Array.isArray(hit.trail)) navTrail = N.mergeTrail(navTrail, hit.trail, N.TRAIL_MAX_POINTS);
    if (!navSync) return;
    if (N.noteRoute(navSync, hit.route)) {
      navDest = null;
      navTrack = null; // route changed: hide the old destination until a track for the new route arrives
      navLastAt = 0;
    }
    // Refresh only when armed (route changed, or an earlier read failed / went stale), and never
    // more than once per TRACK_REFETCH_MIN_MS.
    if (N.shouldFetchTrack(navSync, performance.now())) {
      fetchNavTrack(followState.hex);
    }
  }

  function navCamera() {
    if (!map) return null;
    try {
      const tr = map.transform;
      const ll = tr && typeof tr.getCameraLngLat === 'function' ? tr.getCameraLngLat() : null;
      const alt = tr && typeof tr.getCameraAltitude === 'function' ? tr.getCameraAltitude() : null;
      if (!ll || !Number.isFinite(alt)) return null;
      return {
        lon: ll.lng,
        lat: ll.lat,
        altM: alt,
        bearing: map.getBearing(),
        pitch: map.getPitch(),
        roll: typeof map.getRoll === 'function' ? map.getRoll() : 0,
        fovDeg: typeof map.getVerticalFieldOfView === 'function' ? map.getVerticalFieldOfView() : undefined,
      };
    } catch (_) {
      return null;
    }
  }

  // Label size (CSS px) for the flip-below check; offsetWidth ignores the transform.
  function tagSize() {
    const t = navFields && navFields.tag;
    if (!t || navEl.hidden) return null;
    return { width: t.offsetWidth, height: t.offsetHeight };
  }

  function updatePointer(pose) {
    const N = window.CockpitNav;
    if (!navEl || !navFields) return;
    // Re-resolve multi-leg / round-trip destinations against the current position and heading.
    if (N && navTrack && pose && Array.isArray(navTrack.route_pts) && navTrack.route_pts.length >= 3 && navDest) {
      navDest = N.pickDestination(navTrack, { lat: pose.lat, lon: pose.lon, track: pose.track, vrate: pose.vrateFpm }) || navDest;
    }
    const cam = navDest ? navCamera() : null;
    if (!N || !navDest || !cam || !navLayout) {
      navEl.hidden = true;
      return;
    }
    const L = navLayout;
    const vp = { width: L.width, height: L.height };
    const proj = N.projectPoint(cam, { lon: navDest.lon, lat: navDest.lat, altM: fallbackElevM }, vp);
    const base = overlay.getBoundingClientRect();
    const avoid = [L.mini, L.attr];
    const hudVisible = hudEl && !hudEl.hidden;
    if (hudVisible) {
      for (const panel of hudEl.querySelectorAll('.cockpit-hud-panel')) avoid.push(rectOf(panel, base));
    }
    const tagW = tagSize();
    const place = N.placePointer(proj, vp, { top: L.top, bottom: L.bottom, left: L.side, right: L.side }, avoid,
      tagW ? { width: tagW.width, height: tagW.height, gap: 12 } : null);
    if (!place) {
      navEl.hidden = true;
      return;
    }
    const f = navFields;
    const code = navDest.code;
    const distMi = N.distanceMi(pose.lat, pose.lon, navDest.lat, navDest.lon);
    const distText = N.formatDistance(distMi, navUnits);
    if (f.codeText !== code) { f.code.textContent = code; f.codeText = code; }
    if (f.distText !== distText) { f.dist.textContent = distText; f.distText = distText; }
    if (f.uncShown !== navDest.uncertain) { f.unc.hidden = !navDest.uncertain; f.uncShown = navDest.uncertain; }
    if (f.mode !== place.mode) { navEl.dataset.mode = place.mode; f.mode = place.mode; }
    if (f.label !== place.label) { navEl.dataset.label = place.label; f.label = place.label; }
    navEl.style.transform = 'translate3d(' + place.x.toFixed(1) + 'px,' + place.y.toFixed(1) + 'px,0)';
    if (place.mode === 'edge') {
      f.chev.style.transform = 'rotate(' + place.angleDeg.toFixed(1) + 'deg) translateX(2.9rem)';
    }
    navEl.hidden = false;
  }

  function drawMinimap(pose) {
    const N = window.CockpitNav;
    if (!N || !miniCanvas || !pose) return;
    const ctx = miniCanvas.getContext('2d');
    if (!ctx) return;
    const size = miniCanvas.width;
    const dpr = size / Math.max(1, miniCanvas.getBoundingClientRect().width || size);
    const half = size / 2;
    const homeDist = navHome ? N.distanceMi(pose.lat, pose.lon, navHome.lat, navHome.lon) : null;
    const want = N.minimapRadiusMi({ gsKt: pose.gsKt, homeDistMi: homeDist });
    if (!miniRadiusMi || want !== miniRadiusMi) miniRadiusMi = want;
    const R = miniRadiusMi;
    const center = { lat: pose.lat, lon: pose.lon };
    const pt = (lat, lon) => N.minimapPoint(lat, lon, center, R, size, null); // north-up

    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(half, half, half - 1 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(4, 10, 20, 0.74)';
    ctx.fill();
    ctx.lineWidth = 1 * dpr;
    ctx.strokeStyle = 'rgba(148, 190, 255, 0.35)';
    ctx.stroke();
    ctx.clip();

    // half-range ring
    ctx.beginPath();
    ctx.arc(half, half, half / 2, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(148, 190, 255, 0.16)';
    ctx.stroke();

    // trail (unclamped so it simply leaves the clipped circle)
    if (navTrail.length > 1) {
      ctx.beginPath();
      const scale = half / R;
      const cosLat = Math.cos(center.lat * Math.PI / 180);
      const K = Math.PI / 180 * 3958.7613;
      let started = false;
      for (const p of navTrail) {
        const x = half + (p[1] - center.lon) * K * cosLat * scale;
        const y = half - (p[0] - center.lat) * K * scale;
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.lineTo(half, half);
      ctx.strokeStyle = 'rgba(94, 220, 255, 0.9)';
      ctx.lineWidth = 2 * dpr;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.restore();

    // north tick
    ctx.fillStyle = 'rgba(210, 225, 255, 0.85)';
    ctx.font = (9 * dpr) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('N', half, 3 * dpr);

    // home
    if (navHome) {
      const h = pt(navHome.lat, navHome.lon);
      if (h) {
        const s = (h.clamped ? 3.5 : 4.5) * dpr;
        ctx.fillStyle = h.clamped ? 'rgba(255, 255, 255, 0.75)' : '#ffffff';
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
        ctx.lineWidth = 1 * dpr;
        ctx.fillRect(h.x - s, h.y - s, s * 2, s * 2);
        ctx.strokeRect(h.x - s, h.y - s, s * 2, s * 2);
      }
    }

    // destination
    if (navDest) {
      const d = pt(navDest.lat, navDest.lon);
      if (d) {
        const s = 5 * dpr;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y - s);
        ctx.lineTo(d.x + s, d.y);
        ctx.lineTo(d.x, d.y + s);
        ctx.lineTo(d.x - s, d.y);
        ctx.closePath();
        ctx.fillStyle = '#ffc24a';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
        ctx.lineWidth = 1 * dpr;
        ctx.stroke();
        ctx.font = 'bold ' + (9 * dpr) + 'px ui-monospace, monospace';
        ctx.fillStyle = '#ffd98a';
        ctx.textBaseline = 'middle';
        const left = d.x > half;
        ctx.textAlign = left ? 'right' : 'left';
        ctx.fillText(navDest.code, d.x + (left ? -8 : 8) * dpr, d.y);
      }
    }

    // plane arrow at the centre, rotated to the track
    const trk = Number.isFinite(pose.track) ? pose.track : 0;
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate(trk * Math.PI / 180);
    ctx.beginPath();
    ctx.moveTo(0, -8 * dpr);
    ctx.lineTo(5.5 * dpr, 6 * dpr);
    ctx.lineTo(0, 3 * dpr);
    ctx.lineTo(-5.5 * dpr, 6 * dpr);
    ctx.closePath();
    ctx.fillStyle = '#7dffb2';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.lineWidth = 1 * dpr;
    ctx.stroke();
    ctx.restore();

    // range label
    ctx.font = (9.5 * dpr) + 'px ui-monospace, monospace';
    ctx.fillStyle = 'rgba(210, 225, 255, 0.85)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(N.formatDistance(R, navUnits).replace('.0 ', ' '), half, size - 4 * dpr);
  }

  function updateNav(pose) {
    if (!pose) return;
    if (!navLayout) layoutNav();
    updatePointer(pose);
    drawMinimap(pose);
  }

  // Tail View refresh-rate picker: 2 s (Fast) / 4 s (Balanced) / 10 s (Gentle, default), persisted in
  // localStorage. The choice is sent with every lease heartbeat as interval_s.
  let refreshSec = 10;
  let refreshPickerEl = null;

  function hudApi() {
    return window.CockpitHud || null;
  }

  function loadRefreshChoice() {
    const H = hudApi();
    const demo = leaseDisabled();
    if (demo) {
      refreshSec = H && typeof H.TAIL_REFRESH_DEMO_SEC === 'number' ? H.TAIL_REFRESH_DEMO_SEC : 10;
      return refreshSec;
    }
    refreshSec = H && typeof H.loadTailRefresh === 'function' ? H.loadTailRefresh(null, false) : 10;
    return refreshSec;
  }

  function syncRefreshPicker() {
    if (!refreshPickerEl) return;
    const demo = leaseDisabled();
    if (demo) refreshSec = 10;
    for (const b of refreshPickerEl.querySelectorAll('button[data-refresh]')) {
      const sec = Number(b.dataset.refresh);
      const lockedOut = demo && sec !== 10;
      b.disabled = lockedOut;
      b.setAttribute('aria-disabled', String(lockedOut));
      if (lockedOut) b.title = 'Demo locked to 10s';
      const on = sec === refreshSec;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('is-active', on);
    }
  }

  function chooseRefresh(v) {
    if (leaseDisabled()) {
      refreshSec = 10;
      syncRefreshPicker();
      return;
    }
    const H = hudApi();
    const n = H && typeof H.saveTailRefresh === 'function' ? H.saveTailRefresh(null, v, false) : 10;
    const changed = n !== refreshSec;
    refreshSec = n;
    syncRefreshPicker();
    // Re-send the lease right away so the server applies the new interval without waiting for the heartbeat.
    if (changed && overlay && leaseHeld && !document.hidden) sendLease(false, false);
    try {
      window.dispatchEvent(new CustomEvent('tailrefreshchange', { detail: { interval_s: refreshSec } }));
    } catch (_) {}
  }

  function buildRefreshPicker() {
    const H = hudApi();
    const demo = leaseDisabled();
    const opts = H && Array.isArray(H.TAIL_REFRESH_OPTIONS) ? H.TAIL_REFRESH_OPTIONS
      : [{ s: 2, label: '2s', name: 'Fast' }, { s: 4, label: '4s', name: 'Balanced' }, { s: 10, label: '10s', name: 'Gentle' }];
    loadRefreshChoice();
    const wrap = document.createElement('div');
    wrap.className = 'cockpit-refresh' + (demo ? ' is-demo-locked' : '');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', demo ? 'Tail View refresh rate (demo locked to 10s)' : 'Tail View refresh rate');
    const row = document.createElement('div');
    row.className = 'cockpit-refresh-row';
    const lbl = document.createElement('span');
    lbl.className = 'cockpit-refresh-lbl';
    lbl.textContent = 'REFRESH';
    lbl.setAttribute('aria-hidden', 'true');
    const seg = document.createElement('div');
    seg.className = 'cockpit-refresh-seg';
    for (const o of opts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cockpit-refresh-btn';
      b.dataset.refresh = String(o.s);
      b.textContent = o.label;
      const lockedOut = demo && o.s !== 10;
      b.disabled = lockedOut;
      b.setAttribute('aria-disabled', String(lockedOut));
      b.title = lockedOut ? 'Demo locked to 10s' : `${o.name}: refresh every ${o.s} s`;
      b.setAttribute('aria-label', lockedOut ? `${o.label} unavailable: demo locked to 10s` : `${o.name}: refresh every ${o.s} seconds`);
      b.addEventListener('click', () => chooseRefresh(o.s));
      seg.appendChild(b);
    }
    row.append(lbl, seg);
    wrap.appendChild(row);
    if (demo) {
      const hint = document.createElement('span');
      hint.className = 'cockpit-refresh-hint';
      hint.textContent = 'Demo locked to 10s';
      wrap.appendChild(hint);
    }
    refreshPickerEl = wrap;
    syncRefreshPicker();
    return wrap;
  }

  // Tail View fast-poll lease: while Tail View is open and the tab is visible, ask the server to
  // poll the shared ADS-B feed every TAIL_POLL_SEC (2 s). Heartbeat every 9 s; the server drops a
  // lease 20 s after its last heartbeat, so a crashed tab falls back to the normal interval.
  // Released on close, pagehide, and when the tab is hidden. Never sent in DEMO_MODE.
  const LEASE_HEARTBEAT_MS = 9000;
  let leaseId = null;
  let leaseTimer = 0;
  let leaseHeld = false;
  let leasePageHideHandler = null;
  let leasePageShowHandler = null;

  function leaseDisabled() {
    return document.body.classList.contains('demo-mode') || Boolean(document.getElementById('demo-modal'));
  }

  // Stable per-tab client id (sessionStorage), so a reloaded tab reuses its lease instead of leaving a
  // stale one until the 20 s TTL. Falls back to a fresh random id when storage is unavailable.
  const LEASE_ID_KEY = 'tailLeaseClientId';
  const LEASE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

  function newLeaseId() {
    try {
      const saved = window.sessionStorage && window.sessionStorage.getItem(LEASE_ID_KEY);
      if (saved && LEASE_ID_RE.test(saved)) return saved;
    } catch (_) {}
    let id = '';
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        id = window.crypto.randomUUID().replace(/-/g, '');
      }
    } catch (_) {}
    if (!id) {
      for (let i = 0; i < 24; i++) id += Math.floor(Math.random() * 36).toString(36);
    }
    try {
      if (window.sessionStorage) window.sessionStorage.setItem(LEASE_ID_KEY, id);
    } catch (_) {}
    return id;
  }

  function sendLease(release, unload) {
    if (!leaseId || leaseDisabled()) return;
    const H = hudApi();
    const body = JSON.stringify(H && typeof H.tailLeasePayload === 'function'
      ? H.tailLeasePayload(leaseId, refreshSec, release)
      : { id: leaseId, interval_s: refreshSec, release: Boolean(release) });
    try {
      fetch('api/tail-lease', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'overhead' },
        body,
        cache: 'no-store',
        keepalive: Boolean(unload),
      }).catch(() => {});
    } catch (_) {}
  }

  function stopLeaseHeartbeat() {
    if (leaseTimer) {
      clearInterval(leaseTimer);
      leaseTimer = 0;
    }
  }

  function acquireLease() {
    if (!overlay || leaseDisabled() || document.hidden) return;
    if (!leaseId) leaseId = newLeaseId();
    leaseHeld = true;
    sendLease(false, false);
    if (!leaseTimer) {
      leaseTimer = setInterval(() => {
        if (overlay && leaseHeld && !document.hidden) sendLease(false, false);
      }, LEASE_HEARTBEAT_MS);
    }
  }

  function releaseLease(unload) {
    stopLeaseHeartbeat();
    if (leaseHeld) {
      leaseHeld = false;
      sendLease(true, unload);
    }
  }

  function startLease() {
    leaseId = newLeaseId();
    leaseHeld = false;
    leasePageHideHandler = () => releaseLease(true);
    window.addEventListener('pagehide', leasePageHideHandler);
    // Restored from the back/forward cache: take the lease again.
    leasePageShowHandler = () => acquireLease();
    window.addEventListener('pageshow', leasePageShowHandler);
    acquireLease();
  }

  function stopLease() {
    releaseLease(true);
    if (leasePageHideHandler) {
      window.removeEventListener('pagehide', leasePageHideHandler);
      leasePageHideHandler = null;
    }
    if (leasePageShowHandler) {
      window.removeEventListener('pageshow', leasePageShowHandler);
      leasePageShowHandler = null;
    }
    leaseId = null;
  }

  function tick() {
    rafId = 0;
    if (!overlay || !map) return;
    if (document.hidden) return;

    const now = performance.now();

    if (followState && window.CockpitFollow) {
      const step = window.CockpitFollow.stepFrame(followState, now);
      lastHud = step.hud || lastHud;
      if (step.ready && step.pose) {
        syncHeaderMeta(step.pose, step.signalLost);
        updateHudDOM(step.hud, now, false);
        refreshSky(step.pose.lat, step.pose.lon, false);

        if (step.signalLost) {
          const frozenKey = `${step.pose.lat.toFixed(6)}:${step.pose.lon.toFixed(6)}:${step.pose.track.toFixed(2)}`;
          // Keep redrawing so the aircraft lights keep blinking while the pose is frozen.
          lastRenderedFrozenKey = frozenKey;
          applyCameraPose(step.pose, now);
        } else {
          lastRenderedFrozenKey = '';
          applyCameraPose(step.pose, now);
        }
        const navEvery = window.CockpitNav ? window.CockpitNav.POINTER_UPDATE_MS : 100;
        if (now - navLastAt >= navEvery) {
          navLastAt = now;
          updateNav(step.pose);
        }
      } else if (step.hud) {
        updateHudDOM(step.hud, now, false);
      }
    }

    rafId = requestAnimationFrame(tick);
  }

  function startLoop() {
    if (!rafId && overlay && map && !document.hidden) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function stopLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  // Feed health pill next to DATA AGE (rate-limited / backing off / unavailable / reconnecting).
  let feedHealthInfo = null;
  function renderFeedPill() {
    if (!hudFields || !hudFields.feedPill) return;
    const pill = hudFields.feedPill;
    const H = window.CockpitHud;
    const v = feedHealthInfo && H && typeof H.formatFeedHealth === 'function'
      ? H.formatFeedHealth(feedHealthInfo) : { show: false, text: '', kind: '' };
    pill.hidden = !v.show;
    if (pill.textContent !== (v.show ? v.text : '')) pill.textContent = v.show ? v.text : '';
    pill.dataset.kind = v.kind || '';
  }
  function setFeedHealth(info) {
    feedHealthInfo = info || null;
    renderFeedPill();
  }

  function onState(snapshot) {
    if (!overlay || !followState || !window.CockpitFollow) return;
    if (snapshot && snapshot.home && Number.isFinite(Number(snapshot.home.elev_m))) {
      fallbackElevM = Number(snapshot.home.elev_m);
    }
    window.CockpitFollow.ingestFeedSnapshot(followState, snapshot, performance.now());
    if (!followState.signalLost) {
      dirtyCamera = true;
    }
    ingestNavSnapshot(snapshot);
    // Feed flags ride along in every /api/state snapshot (link flags come from app.js setFeedHealth).
    if (snapshot && typeof snapshot === 'object') {
      feedHealthInfo = Object.assign({}, feedHealthInfo || {}, { state: snapshot });
      renderFeedPill();
    }
  }

  function close() {
    stopLoop();
    if (keyHandler) {
      document.removeEventListener('keydown', keyHandler);
      keyHandler = null;
    }
    if (visHandler) {
      document.removeEventListener('visibilitychange', visHandler);
      visHandler = null;
    }
    if (resizeHandler) {
      window.removeEventListener('resize', resizeHandler);
      resizeHandler = null;
    }
    stopLease();
    terrainApplied = false;
    lastTileErrAt = 0;
    followState = null;
    cachedFieldElevM = null;
    lastTerrainQueryAt = 0;
    lastSkyRefreshAt = 0;
    lastRenderedFrozenKey = '';
    lastAppliedSig = '';
    lastHud = null;
    dirtyCamera = true;
    metaEl = null;
    signalEl = null;
    hudEl = null;
    hudToggleBtn = null;
    hudFields = null;
    navTrackSeq += 1; // drop any in-flight api/track response
    navDest = null;
    navTrack = null;
    navSync = null;
    navTrail = [];
    navLastAt = 0;
    navEl = null;
    navFields = null;
    miniCanvas = null;
    miniRadiusMi = 0;
    navLayout = null;
    if (hudState) {
      hudState.resetThrottle();
    }

    if (planeRenderer) {
      planeRenderer.destroy();
      planeRenderer = null;
    }
    planeCanvas = null;

    if (map) {
      try { map.remove(); } catch (_) {}
      map = null;
    }
    if (overlay) {
      overlay.remove();
      overlay = null;
    }
    document.body.classList.remove('cockpit-open');
  }

  function open(aircraft, opts) {
    close();

    const o = opts || {};
    fallbackElevM = Number.isFinite(Number(o.homeElevM)) ? Number(o.homeElevM) : 0;
    navUnits = o.units === 'metric' ? 'metric' : 'imperial';
    navHome = (o.home && Number.isFinite(Number(o.home.lat)) && Number.isFinite(Number(o.home.lon)))
      ? { lat: Number(o.home.lat), lon: Number(o.home.lon) }
      : null;

    if (!window.CockpitMath || !window.CockpitFollow) {
      return;
    }

    const now = performance.now();
    followState = window.CockpitFollow.createFollowState(aircraft, now, { ageSec: o.ageSec, pollSec: o.pollSec });
    const initStep = window.CockpitFollow.stepFrame(followState, now);
    const initPose = initStep.pose;
    lastHud = initStep.hud;
    const initLat = initPose ? initPose.lat : 32.9480;
    const initLon = initPose ? initPose.lon : -97.0403;
    const pal = skyPaletteForPoint(initLat, initLon);
    cachedSun = { el: pal.sunEl, az: pal.sunAz, label: pal.label };

    overlay = document.createElement('section');
    overlay.id = 'cockpit-overlay';
    overlay.className = 'cockpit-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Tail View');

    const top = document.createElement('header');
    top.className = 'cockpit-bar';

    const badge = document.createElement('div');
    badge.className = 'cockpit-badge';
    const tag = document.createElement('span');
    tag.className = 'cockpit-pill';
    tag.textContent = 'TAIL VIEW';
    metaEl = document.createElement('span');
    metaEl.className = 'cockpit-meta';
    signalEl = document.createElement('span');
    signalEl.className = 'cockpit-signal-lost';
    signalEl.textContent = 'Signal lost';
    signalEl.hidden = !initStep.signalLost;
    badge.append(tag, metaEl, signalEl);

    const ctrls = document.createElement('div');
    ctrls.className = 'cockpit-ctrls';

    hudToggleBtn = document.createElement('button');
    hudToggleBtn.type = 'button';
    hudToggleBtn.className = 'cockpit-btn cockpit-hud-toggle';
    hudToggleBtn.innerHTML = '<kbd>H</kbd>HUD';
    hudToggleBtn.setAttribute('aria-label', 'Toggle Tail View HUD (shortcut H)');
    hudToggleBtn.addEventListener('click', toggleHud);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cockpit-btn primary';
    closeBtn.textContent = '× Close';
    closeBtn.setAttribute('aria-label', 'Close Tail View');
    closeBtn.addEventListener('click', close);

    ctrls.append(hudToggleBtn, closeBtn);
    top.append(badge, ctrls);

    const canvasWrap = document.createElement('div');
    canvasWrap.id = 'cockpit-map';
    canvasWrap.className = 'cockpit-map';

    planeCanvas = document.createElement('canvas');
    planeCanvas.className = 'cockpit-plane-canvas';
    planeCanvas.setAttribute('aria-hidden', 'true');

    hudEl = document.createElement('div');
    hudEl.className = 'cockpit-hud';
    hudEl.setAttribute('role', 'region');
    hudEl.setAttribute('aria-label', 'Flight telemetry HUD');
    hudEl.setAttribute('aria-live', 'off');

    const makeHudRow = (labelText, extraClass) => {
      const row = document.createElement('div');
      row.className = extraClass ? `cockpit-hud-row ${extraClass}` : 'cockpit-hud-row';
      const lbl = document.createElement('span');
      lbl.className = 'cockpit-hud-lbl';
      lbl.textContent = labelText;
      const val = document.createElement('span');
      val.className = 'cockpit-hud-val';
      val.textContent = '--';
      row.append(lbl, val);
      return { row, val };
    };

    const hudLeft = document.createElement('div');
    hudLeft.className = 'cockpit-hud-panel cockpit-hud-left';
    const rCall = makeHudRow('CALLSIGN', 'is-ident');
    const rType = makeHudRow('TYPE');
    const rGs = makeHudRow('GS');
    const rHdg = makeHudRow('HDG');
    hudLeft.append(rCall.row, rType.row, rGs.row, rHdg.row);

    const hudRight = document.createElement('div');
    hudRight.className = 'cockpit-hud-panel cockpit-hud-right';
    const rAlt = makeHudRow('ALT');
    const rVs = makeHudRow('VS');
    const rAge = makeHudRow('DATA AGE', 'is-age');
    const frozenTag = document.createElement('span');
    frozenTag.className = 'cockpit-hud-frozen';
    frozenTag.textContent = 'HOLD';
    frozenTag.hidden = true;
    rAge.row.appendChild(frozenTag);
    const feedPill = document.createElement('div');
    feedPill.className = 'cockpit-feed-health';
    feedPill.setAttribute('role', 'status');
    feedPill.setAttribute('aria-live', 'polite');
    feedPill.hidden = true;
    const refreshPicker = buildRefreshPicker();
    hudRight.append(rAlt.row, rVs.row, rAge.row, feedPill, refreshPicker);

    hudEl.append(hudLeft, hudRight);
    hudFields = {
      callsign: rCall.val,
      type: rType.val,
      groundSpeed: rGs.val,
      heading: rHdg.val,
      altitude: rAlt.val,
      verticalSpeed: rVs.val,
      dataAge: rAge.val,
      ageRow: rAge.row,
      frozenTag,
      feedPill,
    };
    renderFeedPill();

    const status = document.createElement('div');
    status.className = 'cockpit-status';
    status.textContent = 'Loading OpenFreeMap 3D buildings & AWS terrain…';

    const attr = document.createElement('footer');
    attr.className = 'cockpit-attr';
    attr.innerHTML =
      '<span>Map: <a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">&copy; OpenFreeMap</a> ' +
      '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">&copy; OpenMapTiles</a> · ' +
      'Data: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">&copy; OpenStreetMap</a> (ODbL) · ' +
      'Terrain: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noopener noreferrer">Mapzen / AWS Open Data</a> · ' +
      '<a href="https://maplibre.org" target="_blank" rel="noopener noreferrer">MapLibre GL JS</a> (BSD-3)</span>';

    const nav = buildNavDOM();

    overlay.append(canvasWrap, planeCanvas, hudEl, nav.pointer, nav.minimap, top, status, attr);
    document.body.appendChild(overlay);
    document.body.classList.add('cockpit-open');

    syncHeaderMeta(initPose, initStep.signalLost);
    syncHudVisibility();
    updateHudDOM(initStep.hud, now, true);
    layoutNav();
    startNavTrack(aircraft, o.track);

    keyHandler = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      const target = e.target;
      const isEditable = Boolean(
        target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(target.tagName))
      );
      const keyOpts = {
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        isEditable,
      };
      const hs = getHudState();
      if (hs) {
        const hRes = hs.handleShortcutKey(e.key, keyOpts);
        if (hRes.handled) {
          e.preventDefault();
          syncHudVisibility();
          if (hRes.visible && lastHud) {
            updateHudDOM(lastHud, performance.now(), true);
          }
          return;
        }
      }
    };
    document.addEventListener('keydown', keyHandler);

    visHandler = () => {
      if (document.hidden) {
        stopLoop();
        releaseLease(true);
      } else {
        dirtyCamera = true;
        startLoop();
        acquireLease();
      }
    };
    document.addEventListener('visibilitychange', visHandler);

    resizeHandler = () => {
      dirtyCamera = true;
      lastRenderedFrozenKey = '';
      layoutNav();
      navLastAt = 0;
    };
    window.addEventListener('resize', resizeHandler);

    if (!window.maplibregl) {
      setStatus('MapLibre GL JS failed to load.', true);
      return;
    }

    const initCam = initPose ? window.CockpitMath.computeCamera({
      lat: initPose.lat,
      lon: initPose.lon,
      altitudeM: initPose.altM,
      lastKnownAltM: initPose.lastKnownAltM,
      ground: initPose.ground,
      fieldElevM: fallbackElevM,
      track: initPose.track,
      pitch: initPose.pitchDeg,
      roll: initPose.bankDeg,
      typecode: initPose.typecode,
      category: initPose.category,
      kind: initPose.kind,
      viewportHeight: canvasWrap.clientHeight || 720,
      viewportAspect: viewportAspect(canvasWrap),
    }) : null;

    try {
      map = new window.maplibregl.Map({
        container: canvasWrap,
        style: STYLE_URL,
        center: initCam ? initCam.center : [initLon, initLat],
        zoom: initCam ? initCam.zoom : 13.5,
        bearing: initCam ? initCam.bearing : 0,
        // new maplibregl.Map() throws for pitch > 90 ("Invalid LngLat (NaN, NaN)"); start at <= 85
        // and let style.load apply the exact pose with jumpTo.
        pitch: initCam ? Math.min(initCam.pitch, 84) : 84,
        roll: initCam ? initCam.roll : 0,
        maxPitch: 84, // terrain-safe ceiling (matches CockpitMath MAX_MAPLIBRE_PITCH_DEG)
        rollEnabled: true,
        interactive: false,
        attributionControl: false,
        antialias: true,
        fadeDuration: 150,
      });
    } catch (err) {
      setStatus('WebGL is unavailable in this browser — Tail View requires WebGL.', true);
      return;
    }

    if (window.CockpitPlane) {
      planeRenderer = window.CockpitPlane.createPlaneRenderer(planeCanvas);
    }

    map.on('style.load', () => {
      ensureTerrainAndSky(initLat, initLon);
      dirtyCamera = true;
      if (initPose) applyCameraPose(initPose, performance.now());
    });

    map.on('load', () => {
      ensureTerrainAndSky(initLat, initLon);
      dirtyCamera = true;
      setStatus('', false, false);
      startLoop();
    });

    map.on('error', (e) => {
      if (!e || !e.error) return;
      lastTileErrAt = performance.now();
      if (!terrainApplied) {
        setStatus('Could not load 3D tiles (check network connection to OpenFreeMap / AWS Terrain).', true, false);
      } else {
        setStatus('Some 3D map or terrain tiles failed to load — check network connection.', true, true);
      }
    });

    map.on('idle', () => {
      if (terrainApplied && lastTileErrAt && (performance.now() - lastTileErrAt) > 4000) {
        lastTileErrAt = 0;
        setStatus('', false, false);
      }
    });

    startLoop();
    startLease();
    closeBtn.focus();
  }

  return {
    open,
    close,
    onState,
    setFeedHealth,
    getRefreshSec: () => refreshSec,
    setUnits,
    toggleHud,
    isHudVisible: () => {
      const hs = getHudState();
      return hs ? hs.isVisible() : false;
    },
    getMount: () => 'tail',
    isOpen: () => Boolean(overlay),
  };
})();
