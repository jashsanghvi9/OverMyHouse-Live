'use strict';
/* 3D backyard view: stand in the yard and look up. Drag to turn, scroll/pinch to zoom.
   True perspective projection through the same WGS84 az/el math as the sky view. */
const Fpv = (() => {
  const M = SkyMath;
  const cv = document.getElementById('fpv');
  const ctx = cv.getContext('2d');
  const qs = new URLSearchParams(location.search);
  const FF = '"IBM Plex Mono", ui-monospace, monospace';
  const showStars = qs.get('stars') !== '0';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const D2R = Math.PI / 180;
  let st = null, recvAt = 0, active = false, W = 0, H = 0, cx = 0, cy = 0, focal = 500, dpr = 1;
  let yaw = 0, pitch = 22, fov = 75;            // camera: yaw = compass bearing you face, pitch = degrees up
  let radiusMi = 25, units = 'imperial', onPick = null, hits = [], selectedHex = null, fullTrack = null, filterFn = null;
  let aimed = false, starPts = null, astroSnap = null, astroAt = 0, highlight = null, satList = [], satArcCache = new Map();
  const skyTimeParam = qs.get('skytime');
  const skyNowDate = () => (skyTimeParam && !Number.isNaN(Date.parse(skyTimeParam)) ? new Date(skyTimeParam) : new Date());

  function getAstro(now) {
    if (typeof SkyAstro === 'undefined' || !st || !st.home) return null;
    if (!astroSnap || now - astroAt > 30000) {
      astroSnap = SkyAstro.skySnapshot(st.home.lat, st.home.lon, skyNowDate());
      astroAt = now;
    }
    return astroSnap;
  }
  let anim = null;                              // { start, dur, y0, dy, p0, dp, f0, df }
  let compassOn = false, compassOffset = null, compassAbs = false, compassGot = false, compassTimer = 0, onCompassChange = null;
  const ptrs = new Map();
  let dragging = false, px = 0, py = 0, movedPx = 0, pinchDist = 0, pinchFov = 75;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    cx = W / 2; cy = H / 2;
    focal = (H / 2) / Math.tan((fov / 2) * D2R);
    starPts = null;
  }
  addEventListener('resize', () => { resize(); if (active) draw(performance.now()); });
  resize();

  const obs = () => ({ lat: st.home.lat, lon: st.home.lon, h: st.home.elev_m ?? 200 });
  const normDeg = (d) => ((d % 360) + 360) % 360;
  const angDelta = (from, to) => ((to - from + 540) % 360) - 180;
  const compassCard = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(normDeg(deg) / 45) % 8];

  // Local ENU unit vector -> camera coords -> screen. Returns null when the point is behind you.
  function project(azDeg, elDeg) {
    const a = azDeg * D2R, e = elDeg * D2R;
    const E = Math.cos(e) * Math.sin(a), N = Math.cos(e) * Math.cos(a), U = Math.sin(e);
    const ya = yaw * D2R, pa = pitch * D2R;
    const cya = Math.cos(ya), sya = Math.sin(ya), cpa = Math.cos(pa), spa = Math.sin(pa);
    const Xp = E * cya - N * sya;                       // right
    const Yp = E * sya + N * cya;                       // forward (horizontal)
    const zc = Yp * cpa + U * spa;
    if (zc <= 0.02) return null;
    const yc = U * cpa - Yp * spa;                      // up
    return { x: cx + focal * Xp / zc, y: cy - focal * yc / zc };
  }

  function genStars() {
    let seed = 11; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const s = [];
    for (let i = 0; i < 280; i++) s.push({ az: rnd() * 360, el: (Math.asin(rnd()) / D2R), sz: 0.4 + rnd() * rnd() * 1.4, a: 0.12 + rnd() * 0.4 });
    return s;
  }

  function elapsedFor(a, now) {
    return Math.min(25, (a.seen_pos || 0) + (st.age_s || 0) + (now - recvAt) / 1000);
  }
  function place(a, now, extra) {
    const e = M.extrapolate(a, elapsedFor(a, now) + (extra || 0));
    if (e.alt == null) return null;
    const ae = M.azel(obs(), { lat: e.lat, lon: e.lon, h: e.alt * M.FT });
    return { az: ae.az, el: ae.el, range: ae.range, s: project(ae.az, ae.el) };
  }

  function stepAnim(now) {
    if (!anim) return;
    const t = Math.min(1, (now - anim.start) / anim.dur);
    const ease = 1 - Math.pow(1 - t, 3);
    yaw = normDeg(anim.y0 + anim.dy * ease);
    pitch = Math.max(-5, Math.min(88, anim.p0 + anim.dp * ease));
    if (anim.df) {
      fov = anim.f0 + anim.df * ease;
      focal = (H / 2) / Math.tan((fov / 2) * D2R);
    }
    if (t >= 1) anim = null;
  }

  function aimAt(targetYaw, targetPitch, targetFov) {
    if (compassOn) stopCompass();
    const ty = normDeg(targetYaw);
    const tp = Math.max(-5, Math.min(88, targetPitch));
    const tf = targetFov != null ? Math.max(35, Math.min(100, targetFov)) : fov;
    aimed = true;
    if (reduced || !active) {
      yaw = ty; pitch = tp; fov = tf;
      focal = (H / 2) / Math.tan((fov / 2) * D2R);
      anim = null;
      if (active) draw(performance.now());
      return;
    }
    anim = { start: performance.now(), dur: 380, y0: yaw, dy: angDelta(yaw, ty), p0: pitch, dp: tp - pitch, f0: fov, df: tf - fov };
  }

  function drawSky(dfw, astro) {
    const ph = astro && astro.sun && astro.sun.phase ? astro.sun.phase.id : 'night';
    const g = ctx.createLinearGradient(0, 0, 0, H);
    if (ph === 'day') {
      g.addColorStop(0, '#0a1c3a'); g.addColorStop(0.5, '#12294d'); g.addColorStop(0.84, '#0f223d'); g.addColorStop(1, '#050c18');
    } else if (ph === 'golden' || ph === 'civil') {
      g.addColorStop(0, '#09142c'); g.addColorStop(0.48, '#131d3b'); g.addColorStop(0.82, '#241b2f'); g.addColorStop(1, '#090912');
    } else {
      g.addColorStop(0, '#071024'); g.addColorStop(0.5, '#0b1933'); g.addColorStop(0.84, '#081224'); g.addColorStop(1, '#03060d');
    }
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // warm twilight glow near Sun azimuth when low
    if (astro && astro.sun && astro.sun.el > -12 && astro.sun.el < 15) {
      const sp = project(astro.sun.az, Math.max(0, astro.sun.el));
      if (sp && sp.x > -W * 0.7 && sp.x < W * 1.7 && sp.y > -H * 0.5 && sp.y < H * 1.4) {
        const sg = ctx.createRadialGradient(sp.x, sp.y, 16, sp.x, sp.y, Math.max(W, H) * 0.48);
        sg.addColorStop(0, 'rgba(255, 175, 88, .22)');
        sg.addColorStop(0.45, 'rgba(195, 105, 95, .09)');
        sg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = sg; ctx.fillRect(0, 0, W, H);
      }
    }
    // subtle warm city-light dome glow on the horizon toward DFW / Metroplex
    if (dfw) {
      const dp = project(dfw.az, 1.5);
      if (dp && dp.x > -W * 0.6 && dp.x < W * 1.6 && dp.y > -H * 0.4 && dp.y < H * 1.3) {
        const rg = ctx.createRadialGradient(dp.x, dp.y, 12, dp.x, dp.y, Math.max(W, H) * 0.42);
        rg.addColorStop(0, 'rgba(255, 168, 76, .11)');
        rg.addColorStop(0.45, 'rgba(130, 155, 220, .055)');
        rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = rg;
        ctx.fillRect(0, 0, W, H);
      }
    }
  }

  function drawStars(astro) {
    if (!showStars) return;
    if (!starPts) starPts = genStars();
    const sAlpha = astro ? Math.max(0.16, astro.sun.phase.starsAlpha) : 1;
    ctx.fillStyle = '#c8dcff';
    for (const s of starPts) {
      const p = project(s.az, s.el); if (!p) continue;
      if (p.x < -4 || p.x > W + 4 || p.y < -4 || p.y > H + 4) continue;
      ctx.globalAlpha = s.a * sAlpha; ctx.beginPath(); ctx.arc(p.x, p.y, s.sz, 0, 6.2832); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawMoonDisc(x, y, rad, moon) {
    ctx.save(); ctx.translate(x, y);
    const glow = ctx.createRadialGradient(0, 0, rad * 0.5, 0, 0, rad * 3.4);
    glow.addColorStop(0, 'rgba(228,238,255,.34)'); glow.addColorStop(1, 'rgba(228,238,255,0)');
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(0, 0, rad * 3.4, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#182236'; ctx.strokeStyle = 'rgba(215,228,250,.5)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, rad, 0, 6.2832); ctx.fill(); ctx.stroke();
    ctx.save();
    ctx.beginPath(); ctx.arc(0, 0, rad, 0, 6.2832); ctx.clip();
    const k = Math.cos(moon.phaseFrac * 2 * Math.PI);
    ctx.fillStyle = '#edf3ff';
    ctx.beginPath();
    if (moon.waxing) {
      ctx.arc(0, 0, rad, -Math.PI / 2, Math.PI / 2, false);
      ctx.ellipse(0, 0, Math.abs(k) * rad, rad, 0, Math.PI / 2, -Math.PI / 2, k > 0);
    } else {
      ctx.arc(0, 0, rad, Math.PI / 2, -Math.PI / 2, false);
      ctx.ellipse(0, 0, Math.abs(k) * rad, rad, 0, -Math.PI / 2, Math.PI / 2, k > 0);
    }
    ctx.closePath(); ctx.fill();
    ctx.restore(); ctx.restore();
  }

  function drawCelestial(now, astro) {
    if (!showStars || !astro) return;
    const vis = Math.max(0.24, astro.sun.phase.starsAlpha);
    ctx.save();
    // 1. Constellations
    ctx.strokeStyle = `rgba(128,176,242,${(0.22 * vis).toFixed(3)})`;
    ctx.lineWidth = 1.1;
    for (const c of astro.constellations) {
      if (c.visibleCount < 2) continue;
      ctx.beginPath();
      for (const [a, b] of c.segs) {
        if (a.el < 1 || b.el < 1) continue;
        const pa = project(a.az, a.el), pb = project(b.az, b.el);
        if (!pa || !pb) continue;
        if (Math.hypot(pa.x - pb.x, pa.y - pb.y) > Math.max(W, H) * 0.9) continue;
        ctx.moveTo(pa.x, pa.y); ctx.lineTo(pb.x, pb.y);
      }
      ctx.stroke();
      if (c.el >= 8 && c.visibleCount >= 3) {
        const pc = project(c.az, c.el);
        if (pc && pc.x > 20 && pc.x < W - 20 && pc.y > 54 && pc.y < H - 30) {
          ctx.fillStyle = `rgba(148,192,250,${(0.46 * vis).toFixed(3)})`;
          ctx.font = `600 10px ${FF}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(c.name.toUpperCase(), pc.x, pc.y);
        }
      }
    }

    // 2. Real bright catalog stars
    for (const stStar of Object.values(astro.stars)) {
      if (stStar.el < 1) continue;
      const p = project(stStar.az, stStar.el);
      if (!p || p.x < -12 || p.x > W + 12 || p.y < 42 || p.y > H + 12) continue;
      const rStar = Math.max(1.2, 3.4 - stStar.mag * 0.55);
      ctx.fillStyle = stStar.col || '#dceaff';
      ctx.globalAlpha = Math.min(0.95, (0.38 + (3.6 - Math.min(3.5, stStar.mag)) * 0.18) * vis);
      if (stStar.cluster) {
        for (const [dx, dy] of [[-3, -1.8], [2.4, -2.2], [0, 0], [-2, 2.2], [3, 1.8]]) {
          ctx.beginPath(); ctx.arc(p.x + dx, p.y + dy, 1.25, 0, 6.2832); ctx.fill();
        }
      } else {
        ctx.beginPath(); ctx.arc(p.x, p.y, rStar, 0, 6.2832); ctx.fill();
      }
      if (stStar.beacon && stStar.el >= 6) {
        ctx.globalAlpha = 0.58 * vis;
        ctx.font = `500 10px ${FF}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(stStar.name, p.x + rStar + 5, p.y);
      }
    }
    ctx.globalAlpha = 1;

    // 3. Active / peak meteor shower radiants
    for (const sh of astro.showers) {
      if (sh.status === 'upcoming' || sh.el < 1) continue;
      const p = project(sh.az, sh.el);
      if (!p || p.x < -30 || p.x > W + 30 || p.y < 46 || p.y > H + 20) continue;
      const col = sh.status === 'peak' ? '#c8a6ff' : '#7ae8ff';
      ctx.save(); ctx.globalAlpha = Math.max(0.48, vis);
      ctx.strokeStyle = col; ctx.lineWidth = 1.3;
      for (let i = 0; i < 6; i++) {
        const ang = (i * Math.PI) / 3 + 0.25;
        ctx.beginPath();
        ctx.moveTo(p.x + Math.cos(ang) * 6, p.y + Math.sin(ang) * 6);
        ctx.lineTo(p.x + Math.cos(ang) * 14, p.y + Math.sin(ang) * 14);
        ctx.stroke();
      }
      if (!reduced) {
        const cyc = (now / 3600 + (sh.ra || 0)) % 1;
        if (cyc < 0.22) {
          const t = cyc / 0.22;
          const ang = 2.4;
          const d0 = 16 + t * 34, d1 = d0 + 22 * (1 - Math.abs(t - 0.5) * 1.4);
          ctx.strokeStyle = `rgba(220,242,255,${(1 - t) * 0.78})`; ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(p.x + Math.cos(ang) * d0, p.y + Math.sin(ang) * d0);
          ctx.lineTo(p.x + Math.cos(ang) * d1, p.y + Math.sin(ang) * d1);
          ctx.stroke();
        }
      }
      ctx.fillStyle = col; ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
      ctx.font = `700 11px ${FF}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(`✦ ${sh.name.toUpperCase()}${sh.status === 'peak' ? ' PEAK' : ''}`, p.x + 16, p.y);
      ctx.restore();
    }

    // 4. Bright planets
    for (const pl of astro.planets) {
      if (pl.el < 1 || !pl.clearOfSun) continue;
      const p = project(pl.az, pl.el);
      if (!p || p.x < -20 || p.x > W + 20 || p.y < 46 || p.y > H + 20) continue;
      const pr = pl.id === 'venus' || pl.id === 'jupiter' ? 4.4 : 3.4;
      ctx.save(); ctx.globalAlpha = Math.max(0.5, vis);
      const gl = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, pr * 3.8);
      gl.addColorStop(0, pl.color); gl.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(p.x, p.y, pr * 3.8, 0, 6.2832); ctx.fill();
      ctx.fillStyle = pl.color; ctx.beginPath(); ctx.arc(p.x, p.y, pr, 0, 6.2832); ctx.fill();
      if (pl.id === 'saturn') {
        ctx.strokeStyle = pl.color; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.ellipse(p.x, p.y, pr * 2.3, pr * 0.7, -0.35, 0, 6.2832); ctx.stroke();
      }
      ctx.fillStyle = pl.color; ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
      ctx.font = `600 11px ${FF}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(pl.name, p.x + pr + 6, p.y);
      ctx.restore();
    }

    // 5. Moon
    if (astro.moon.el >= 0) {
      const mp = project(astro.moon.az, astro.moon.el);
      if (mp && mp.x > -30 && mp.x < W + 30 && mp.y > 46 && mp.y < H + 30) {
        const mr = 9.5;
        drawMoonDisc(mp.x, mp.y, mr, astro.moon);
        ctx.fillStyle = '#e4eeff'; ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
        ctx.font = `600 11.5px ${FF}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(`Moon · ${astro.moon.phaseName} (${astro.moon.illumPct}%)`, mp.x + mr + 8, mp.y);
        ctx.shadowBlur = 0;
      }
    }

    // 6. Sun
    if (astro.sun.el >= -1.5) {
      const sp = project(astro.sun.az, Math.max(0.5, astro.sun.el));
      if (sp && sp.x > -50 && sp.x < W + 50 && sp.y > 40 && sp.y < H + 50) {
        const sr = 11;
        const sg = ctx.createRadialGradient(sp.x, sp.y, sr * 0.4, sp.x, sp.y, sr * 5);
        sg.addColorStop(0, 'rgba(255,226,145,.9)'); sg.addColorStop(0.35, 'rgba(255,184,76,.35)'); sg.addColorStop(1, 'rgba(255,184,76,0)');
        ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(sp.x, sp.y, sr * 5, 0, 6.2832); ctx.fill();
        ctx.fillStyle = '#fff3c4'; ctx.beginPath(); ctx.arc(sp.x, sp.y, sr, 0, 6.2832); ctx.fill();
        ctx.fillStyle = '#ffe599'; ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
        ctx.font = `700 11.5px ${FF}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText('Sun', sp.x + sr + 7, sp.y);
        ctx.shadowBlur = 0;
      }
    }

    // 7. Highlight target reticle when user clicks an item in "Sky Tonight"
    if (highlight && now < highlight.until) {
      const hp = project(highlight.az, Math.max(1, highlight.el));
      if (hp && hp.x > -30 && hp.x < W + 30 && hp.y > 40 && hp.y < H + 30) {
        const frac = Math.max(0, (highlight.until - now) / 4000);
        const pulse = reduced ? 20 : 17 + Math.sin(now / 160) * 4;
        ctx.strokeStyle = `rgba(126, 232, 255, ${(0.92 * frac).toFixed(2)})`;
        ctx.lineWidth = 2; ctx.setLineDash([5, 4]);
        ctx.beginPath(); ctx.arc(hp.x, hp.y, pulse, 0, 6.2832); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    ctx.restore();
  }

  function drawSatellites() {
    if (!showStars || typeof SkySats === 'undefined' || !satList.length || !st || !st.home) return;
    const nowMs = skyNowDate().getTime();
    const o = obs();
    const obsE = SkySats.observerECEF(o.lat, o.lon, o.h);
    const metric = units === 'metric';
    ctx.save();
    for (const sat of satList) {
      const p = SkySats.propagateAt(sat, nowMs, obsE);
      if (!p || !p.aboveHorizon) continue;
      let c = satArcCache.get(sat.id);
      if (!c || Math.abs(nowMs - c.ms) > 30000) {
        c = { ms: nowMs, pts: SkySats.skyArc(sat, nowMs, o.lat, o.lon, o.h, 10) };
        satArcCache.set(sat.id, c);
      }
      if (c.pts.length >= 2) {
        ctx.save();
        ctx.strokeStyle = p.sunlit ? p.color : 'rgba(160,195,240,.45)';
        ctx.globalAlpha = p.sunlit ? 0.55 : 0.3;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 7]);
        ctx.beginPath();
        let started = false;
        for (const pt of c.pts) {
          const sp = project(pt.az, pt.el);
          if (!sp || sp.x < -300 || sp.x > W + 300 || sp.y < -300 || sp.y > H + 300) { started = false; continue; }
          if (started) ctx.lineTo(sp.x, sp.y); else { ctx.moveTo(sp.x, sp.y); started = true; }
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      const sp = project(p.az, p.el);
      if (!sp || sp.x < -40 || sp.x > W + 40 || sp.y < 36 || sp.y > H + 40) continue;
      const sz = 8;
      ctx.save();
      ctx.translate(sp.x, sp.y);
      const gl = ctx.createRadialGradient(0, 0, 0, 0, 0, sz * 3);
      gl.addColorStop(0, p.sunlit ? p.color : 'rgba(160,190,230,.55)');
      gl.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(0, 0, sz * 3, 0, 6.2832); ctx.fill();
      ctx.rotate(-0.42);
      ctx.strokeStyle = p.sunlit ? p.color : '#b8d0f0';
      ctx.fillStyle = p.sunlit ? p.color : '#b8d0f0';
      ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.moveTo(-sz * 1.35, 0); ctx.lineTo(sz * 1.35, 0); ctx.stroke();
      ctx.fillRect(-sz * 1.28, -sz * 0.55, sz * 0.42, sz * 1.1);
      ctx.fillRect(sz * 0.86, -sz * 0.55, sz * 0.42, sz * 1.1);
      ctx.beginPath(); ctx.arc(0, 0, sz * 0.35, 0, 6.2832); ctx.fill();
      ctx.restore();
      const altTxt = metric ? `${Math.round(p.altKm)} km` : `${Math.round(p.altKm / 1.609344)} mi`;
      const tag = p.visible ? ' · VISIBLE' : (p.sunlit ? '' : ' · SHADOW');
      ctx.fillStyle = p.sunlit ? p.color : '#cde0ff';
      ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
      ctx.font = `700 12px ${FF}`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(`${p.name} · ${altTxt} · ${Math.round(p.el)}°${tag}`, sp.x + 16, sp.y);
      ctx.shadowBlur = 0;
    }
    ctx.restore();
  }

  // subtle sky elevation rings (15°, 30°, 60°) + zenith crosshair for spatial orientation
  function drawSkyGrid() {
    ctx.save();
    ctx.strokeStyle = 'rgba(135,170,225,.12)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 8]);
    for (const el of [15, 30, 60]) {
      ctx.beginPath();
      let started = false;
      for (let az = 0; az <= 360; az += 4) {
        const p = project(az, el);
        if (!p || p.x < -200 || p.x > W + 200 || p.y < -200 || p.y > H + 200) { started = false; continue; }
        if (started) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); started = true; }
      }
      ctx.stroke();
      const lp = project(yaw, el);
      if (lp && lp.y > 55 && lp.y < H - 55) {
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(150,185,235,.32)';
        ctx.font = `500 10px ${FF}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(`${el}°`, lp.x, lp.y - 4);
        ctx.setLineDash([4, 8]);
      }
    }
    ctx.setLineDash([]);
    // crisp fighter-HUD pitch ladder brackets flanking center
    ctx.strokeStyle = 'rgba(140,180,235,.22)'; ctx.lineWidth = 1;
    ctx.fillStyle = 'rgba(140,180,235,.32)'; ctx.font = `500 9.5px ${FF}`;
    for (const el of [15, 30, 45, 60]) {
      const lp = project(yaw, el);
      if (!lp || lp.y < 70 || lp.y > H - 70) continue;
      const gap = 58, arm = 18;
      ctx.beginPath();
      ctx.moveTo(cx - gap - arm, lp.y); ctx.lineTo(cx - gap, lp.y); ctx.lineTo(cx - gap, lp.y + 4);
      ctx.moveTo(cx + gap + arm, lp.y); ctx.lineTo(cx + gap, lp.y); ctx.lineTo(cx + gap, lp.y + 4);
      ctx.stroke();
    }
    // zenith crosshair
    const z = project(yaw, 90);
    if (z && z.x > -20 && z.x < W + 20 && z.y > -20 && z.y < H + 20) {
      ctx.strokeStyle = 'rgba(77,255,176,.42)'; ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(z.x - 10, z.y); ctx.lineTo(z.x + 10, z.y);
      ctx.moveTo(z.x, z.y - 10); ctx.lineTo(z.x, z.y + 10);
      ctx.stroke();
      ctx.fillStyle = 'rgba(77,255,176,.55)'; ctx.font = `600 10px ${FF}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillText('ZENITH', z.x, z.y + 13);
    }
    ctx.restore();
  }

  // horizon curve + ground fill + subtle perspective distance grid
  function drawGround() {
    const pts = [];
    for (let az = 0; az < 360; az += 2) {
      const azr = angDelta(yaw, az);
      if (Math.abs(azr) > 88) continue;
      const p = project(az, 0); if (p) pts.push({ azr, x: p.x, y: p.y });
    }
    if (pts.length < 2) return null;
    pts.sort((a, b) => a.azr - b.azr);
    const horizonY = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.lineTo(pts[pts.length - 1].x, H + 4); ctx.lineTo(pts[0].x, H + 4); ctx.closePath();
    const g = ctx.createLinearGradient(0, Math.min(horizonY, H), 0, H);
    g.addColorStop(0, '#0d1726'); g.addColorStop(0.35, '#070d17'); g.addColorStop(1, '#020409');
    ctx.fillStyle = g; ctx.fill();
    // subtle ground perspective grid (depressed azimuth rays & rings below horizon)
    ctx.save();
    ctx.strokeStyle = 'rgba(110, 150, 210, .08)'; ctx.lineWidth = 1;
    for (const dep of [-2.5, -7, -15]) {
      ctx.beginPath();
      let stp = false;
      for (let az = 0; az < 360; az += 4) {
        if (Math.abs(angDelta(yaw, az)) > 86) { stp = false; continue; }
        const p = project(az, dep);
        if (!p || p.y > H + 40) { stp = false; continue; }
        if (stp) ctx.lineTo(p.x, p.y); else { ctx.moveTo(p.x, p.y); stp = true; }
      }
      ctx.stroke();
    }
    for (let az = 0; az < 360; az += 30) {
      if (Math.abs(angDelta(yaw, az)) > 82) continue;
      const p0 = project(az, 0), p1 = project(az, -22);
      if (p0 && p1) { ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke(); }
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(155,190,242,.38)'; ctx.lineWidth = 1.25;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    // faint atmospheric horizon glow
    ctx.strokeStyle = 'rgba(120,170,240,.14)'; ctx.lineWidth = 7;
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
    for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    // compass letters standing on the horizon
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    for (const [t, az, sz, col] of [['N', 0, 24, '#ff7b7b'], ['E', 90, 17, '#c9d6ee'], ['S', 180, 17, '#c9d6ee'], ['W', 270, 17, '#c9d6ee'], ['NE', 45, 11, 'rgba(180,200,235,.5)'], ['SE', 135, 11, 'rgba(180,200,235,.5)'], ['SW', 225, 11, 'rgba(180,200,235,.5)'], ['NW', 315, 11, 'rgba(180,200,235,.5)']]) {
      const p = project(az, 1.2); if (!p) continue;
      if (p.x < -20 || p.x > W + 20 || p.y < 52 || p.y > H + 20) continue;
      ctx.fillStyle = col; ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
      ctx.font = `${az === 0 ? 700 : 600} ${sz}px ${FF}`; ctx.fillText(t, p.x, p.y - 6);
    }
    ctx.shadowBlur = 0;
    return horizonY;
  }

  function drawAirports() {
    if (!st) return;
    const hubCodes = new Set((Array.isArray(st.hubs) && st.hubs.length ? st.hubs : (st.hub ? [st.hub] : [])).map((h) => h && h.code).filter(Boolean));
    const list = [];
    for (const [code, a] of Object.entries(st.airports || {})) list.push({ code, name: a.name, lat: a.lat, lon: a.lon, elev_ft: 600 });
    for (const a of (st.nearby || [])) list.push(a);
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    for (const a of list) {
      const ae = M.azel(obs(), { lat: a.lat, lon: a.lon, h: (a.elev_ft || 0) * M.FT });
      const mi = a.d_home != null ? a.d_home : ae.range / 1609.344;
      if (mi > Math.max(radiusMi, 60)) continue;
      const p = project(ae.az, Math.max(ae.el, 0.15)); if (!p) continue;
      if (p.x < -30 || p.x > W + 30 || p.y < 52 || p.y > H + 20) continue;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(Math.PI / 4);
      const col = hubCodes.has(a.code) ? '#ffb347' : '#cfd8e6';
      ctx.fillStyle = col; ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
      ctx.fillRect(-4, -4, 8, 8); ctx.strokeRect(-4, -4, 8, 8); ctx.restore();
      ctx.fillStyle = col; ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
      ctx.font = `700 12.5px ${FF}`; ctx.fillText(a.code, p.x, p.y - 10);
      ctx.shadowBlur = 0;
    }
  }

  // Aviation HUD heading tape (top-center on desktop, compact top-right on tablet)
  function drawHeadingTape(dfw, offscreenWatched) {
    const compact = W <= 1024;
    const tapeW = compact ? Math.min(270, Math.max(190, W * 0.36)) : Math.min(340, Math.max(240, W * 0.28));
    const tapeCx = compact ? W - 16 - tapeW / 2 : cx;
    const left = tapeCx - tapeW / 2, right = tapeCx + tapeW / 2;
    let topY = 12;
    // <= 720px wide: the HUD spans the full width and #fpv-bar sits below it, so move the
    // compact heading tape (and its EL / FOV readout) below both instead of drawing it
    // over the HUD stat pills (e.g. "25 MI") at the top right.
    if (W <= 720) {
      let floor = 0;
      for (const id of ['hud', 'fpv-bar']) {
        const el = document.getElementById(id);
        if (!el || el.hidden) continue;
        const r = el.getBoundingClientRect();
        if (r.height > 0 && getComputedStyle(el).display !== 'none') floor = Math.max(floor, r.bottom);
      }
      if (floor > 0) topY = Math.max(topY, Math.round(floor + 10));
    }
    const baseY = topY + 26;
    const spanDeg = compact ? 75 : 90;
    const pxPerDeg = tapeW / spanDeg;

    ctx.save();
    // subtle glass backing
    const bg = ctx.createLinearGradient(left, 0, right, 0);
    bg.addColorStop(0, 'rgba(7,11,18,0)');
    bg.addColorStop(0.12, 'rgba(7,11,18,.78)');
    bg.addColorStop(0.88, 'rgba(7,11,18,.78)');
    bg.addColorStop(1, 'rgba(7,11,18,0)');
    ctx.fillStyle = bg;
    ctx.fillRect(left, topY - 4, tapeW, 38);

    ctx.strokeStyle = 'rgba(148,163,199,.32)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(left + 12, baseY); ctx.lineTo(right - 12, baseY); ctx.stroke();

    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    const startAz = Math.floor((yaw - spanDeg / 2) / 5) * 5;
    for (let a = startAz; a <= yaw + spanDeg / 2 + 5; a += 5) {
      const az = normDeg(a);
      const d = angDelta(yaw, az);
      const x = tapeCx + d * pxPerDeg;
      if (x < left + 16 || x > right - 16) continue;
      const major = az % 45 === 0, mid = az % 15 === 0;
      const fade = 1 - Math.max(0, (Math.abs(x - tapeCx) / (tapeW / 2) - 0.68) / 0.32);
      ctx.globalAlpha = Math.max(0, Math.min(1, fade));
      ctx.strokeStyle = major ? 'rgba(215,230,255,.78)' : 'rgba(160,190,240,.35)';
      ctx.beginPath(); ctx.moveTo(x, baseY); ctx.lineTo(x, baseY - (major ? 9 : mid ? 6 : 4)); ctx.stroke();
      if (major && Math.abs(x - tapeCx) > 52) {
        const lbl = az === 0 ? 'N' : az === 90 ? 'E' : az === 180 ? 'S' : az === 270 ? 'W' : `${az}°`;
        ctx.fillStyle = az === 0 ? '#ff8484' : 'rgba(195,215,248,.75)';
        ctx.font = `700 10.5px ${FF}`;
        ctx.fillText(lbl, x, baseY - 11);
      }
    }
    ctx.globalAlpha = 1;

    // center heading readout pill
    const hdgText = `${String(Math.round(normDeg(yaw)) % 360).padStart(3, '0')}° ${compassCard(yaw)}`;
    ctx.fillStyle = 'rgba(11, 18, 30, .94)';
    ctx.strokeStyle = compassOn ? 'rgba(77, 255, 176, .75)' : 'rgba(127, 178, 255, .55)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(tapeCx - 42, topY - 2, 84, 21, 5); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.font = `700 11.5px ${FF}`; ctx.textBaseline = 'middle';
    ctx.fillText(hdgText, tapeCx, topY + 8.5);
    // downward lubber triangle
    ctx.fillStyle = compassOn ? '#4dffb0' : '#7fb2ff';
    ctx.beginPath(); ctx.moveTo(tapeCx, baseY + 1); ctx.lineTo(tapeCx - 4, baseY - 5); ctx.lineTo(tapeCx + 4, baseY - 5); ctx.closePath(); ctx.fill();

    // compact pitch & FOV readout cleanly below the tape line (never overlaps ticks)
    ctx.fillStyle = compassOn ? 'rgba(77,255,176,.85)' : 'rgba(165,190,228,.65)'; ctx.font = `500 9.5px ${FF}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText(`${compassOn ? 'COMPASS  ·  ' : ''}EL ${pitch >= 0 ? '+' : ''}${Math.round(pitch)}°  ·  FOV ${Math.round(fov)}°`, tapeCx, baseY + 5);

    // Home hub airport marker on tape
    const hfovHalf = Math.atan(Math.tan((fov / 2) * D2R) * (W / H)) / D2R;
    if (dfw) {
      const hubCode = (st && st.hub && st.hub.code) || 'HUB';
      const dz = angDelta(yaw, dfw.az);
      if (Math.abs(dz) <= spanDeg / 2) {
        const dx = tapeCx + dz * pxPerDeg;
        ctx.fillStyle = '#ffb347';
        ctx.beginPath(); ctx.moveTo(dx, baseY + 1); ctx.lineTo(dx - 4.5, baseY + 7.5); ctx.lineTo(dx + 4.5, baseY + 7.5); ctx.closePath(); ctx.fill();
      } else if (Math.abs(dz) > hfovHalf * 0.92 && !compact) {
        const side = dz < 0 ? -1 : 1;
        const ex = side < 0 ? left + 4 : right - 4;
        ctx.fillStyle = '#ffb347'; ctx.font = `700 10.5px ${FF}`;
        ctx.textAlign = side < 0 ? 'right' : 'left'; ctx.textBaseline = 'middle';
        const hubDist = M.fmtDistCompact(dfw.range / 1609.344, units);
        ctx.fillText(side < 0 ? `◀ ${hubCode} ${hubDist}` : `${hubCode} ${hubDist} ▶`, ex, topY + 12);
      }
    }

    // off-screen or below-horizon watched plane pointers (left/right edges of viewport)
    let leftSlot = 0, rightSlot = 0;
    for (const ow of offscreenWatched) {
      const side = ow.azr < 0 ? -1 : 1;
      const slot = side < 0 ? leftSlot++ : rightSlot++;
      const py = Math.min(H - 130, Math.max(120, cy - 20 + slot * 34));
      const pad = 16;
      const label = `${ow.name}${ow.sub ? ' · ' + ow.sub : ''}`;
      ctx.font = `700 11.5px ${FF}`;
      const tw = ctx.measureText(label).width + 28;
      const bx = side < 0 ? pad : W - pad - tw;
      ctx.fillStyle = 'rgba(26, 8, 24, .88)';
      ctx.strokeStyle = 'rgba(255, 79, 216, .75)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.roundRect(bx, py - 13, tw, 26, 999); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#ff6de0';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(side < 0 ? `◀ ${label}` : `${label} ▶`, bx + 10, py);
    }

    ctx.restore();
  }

  function vArrow(a) {
    if (a.vrate != null && a.vrate >= 250) return '▲ ';
    if (a.vrate != null && a.vrate <= -250) return '▼ ';
    return a.landing_dfw ? '▼ ' : '';
  }

  function draw(now) {
    stepAnim(now);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!st) return;
    const dfw = st.hub && st.hub.lat != null && st.hub.lon != null ? M.azel(obs(), { lat: st.hub.lat, lon: st.hub.lon, h: 190 }) : null;
    const astro = getAstro(now);
    drawSky(dfw, astro);
    drawStars(astro);
    drawCelestial(now, astro);
    drawSatellites();
    drawSkyGrid();
    drawGround();
    drawAirports();

    const watchedHex = new Map(st.watched.filter((w) => w.hex).map((w) => [w.hex, w]));
    const items = [];
    const offscreenWatched = [];

    for (const a of st.aircraft) {
      if (a.ground || a.alt == null) continue;
      const w = watchedHex.get(a.hex);
      const isSel = Boolean(selectedHex && a.hex === selectedHex);
      if (filterFn && !w && !isSel && !a.emergency && !filterFn(a)) continue;
      const p = place(a, now); if (!p) continue;
      const mi = p.range / 1609.344;
      const onScreen = Boolean(p.s && p.el >= -0.5 && p.s.x >= 10 && p.s.x <= W - 10 && p.s.y >= 46 && p.s.y <= H - 10);
      if (w && (!onScreen || p.el < 0)) {
        const distCmp = M.fmtDistCompact(mi, units);
        const eta = a.eta_min != null ? `~${Math.max(0, Math.round(a.eta_min - elapsedFor(a, now) / 60))}m` : distCmp;
        offscreenWatched.push({
          azr: angDelta(yaw, p.az),
          name: w.label || w.query,
          sub: p.el < 0 ? `${distCmp} (horizon)` : eta,
        });
      }
      if (!p.s || p.el < -0.5) continue;
      if (mi > 160 && !w) continue;
      items.push({ a, p, w });
    }
    items.sort((x, y) => (x.a.emergency ? 1 : 0) - (y.a.emergency ? 1 : 0) || (x.w ? 1 : 0) - (y.w ? 1 : 0) || (x.a.landing_dfw ? 1 : 0) - (y.a.landing_dfw ? 1 : 0));

    // altitude-colored trails (full recorded track for selected plane, recent 30 pts for others)
    ctx.lineCap = 'round';
    for (const { a, p, w } of items) {
      const isSel = Boolean(selectedHex && a.hex === selectedHex);
      const pts = (isSel && fullTrack && fullTrack.hex === a.hex && fullTrack.trail && fullTrack.trail.length >= 2) ? fullTrack.trail : a.trail;
      if (!pts || pts.length < 2) continue;
      const baseAlpha = isSel ? 0.92 : (a.emergency ? 0.75 : w ? 0.68 : 0.56);
      ctx.lineWidth = isSel ? 3.2 : (w || a.emergency ? 2.8 : 1.9);
      let prev = null;
      for (const t of pts) {
        const altFt = t[2] ?? a.alt;
        const q = M.azel(obs(), { lat: t[0], lon: t[1], h: altFt * M.FT });
        if (q.el < 0) { prev = null; continue; }
        const s = project(q.az, q.el);
        if (!s) { prev = null; continue; }
        const pt = { x: s.x, y: s.y, alt: altFt };
        if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < Math.max(W, H) * 0.65) {
          ctx.strokeStyle = a.emergency ? `rgba(255,92,92,${baseAlpha})` : w ? `rgba(255,79,216,${baseAlpha})` : M.altColor((prev.alt + pt.alt) * 0.5, baseAlpha);
          ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(pt.x, pt.y); ctx.stroke();
        }
        prev = pt;
      }
      if (prev && Math.hypot(p.s.x - prev.x, p.s.y - prev.y) < Math.max(W, H) * 0.6) {
        ctx.strokeStyle = a.emergency ? `rgba(255,92,92,${baseAlpha})` : w ? `rgba(255,79,216,${baseAlpha})` : M.altColor(a.alt, baseAlpha);
        ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(p.s.x, p.s.y); ctx.stroke();
      }
    }

    // predicted forward flight path vector: 60s in default view, extended 5-min path when selected
    for (const { a, p, w } of items) {
      if (!a.gs || a.gs < 40 || a.track == null) continue;
      const isSel = Boolean(selectedHex && a.hex === selectedHex);
      const mi = p.range / 1609.344;
      if (!isSel && !w && !a.landing_dfw && mi > 35) continue;
      const maxSec = isSel ? 300 : 60;
      const stepSec = isSel ? 30 : 20;
      const vecAlpha = isSel ? 0.85 : (w ? 0.72 : a.landing_dfw ? 0.55 : 0.36);
      const col = a.emergency ? `rgba(255,92,92,${vecAlpha})` : w ? `rgba(255,79,216,${vecAlpha})` : M.altColor(a.alt, vecAlpha);
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = isSel ? 2.1 : (w ? 1.8 : 1.3);
      ctx.setLineDash(isSel ? [6, 5] : [4, 5]);
      ctx.beginPath();
      ctx.moveTo(p.s.x, p.s.y);
      let prevX = p.s.x, prevY = p.s.y, lastPt = null;
      const ticks = [];
      for (let sec = stepSec; sec <= maxSec; sec += stepSec) {
        const pf = place(a, now, sec);
        if (!pf || !pf.s || pf.el < -0.5) break;
        if (Math.hypot(pf.s.x - prevX, pf.s.y - prevY) > Math.max(W, H) * 0.65) break;
        ctx.lineTo(pf.s.x, pf.s.y);
        prevX = pf.s.x; prevY = pf.s.y;
        lastPt = { x: pf.s.x, y: pf.s.y };
        if (isSel && sec % 60 === 0) ticks.push(lastPt);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      if (isSel) {
        for (const tp of ticks) { ctx.beginPath(); ctx.arc(tp.x, tp.y, 2.6, 0, 6.2832); ctx.fill(); }
      } else if (lastPt && (w || a.landing_dfw)) {
        ctx.beginPath(); ctx.arc(lastPt.x, lastPt.y, 2.2, 0, 6.2832); ctx.fill();
      }
      ctx.restore();
    }

    hits = [];
    const labelQueue = [];
    for (const { a, p, w } of items) {
      const mi = p.range / 1609.344;
      const isSel = Boolean(selectedHex && a.hex === selectedHex);
      const alpha = Math.min(1, Math.max(0.22, 1.18 - mi / 62)) * (w || a.emergency || isSel ? 1 : 0.94);
      const color = a.emergency ? '#ff5c5c' : w ? '#ff4fd8' : a.landing_dfw ? '#ffb347' : '#8bbcff';
      const scaleMul = a.kind === 'heavy' ? 1.18 : a.kind === 'ga' ? 0.86 : 1;
      const size = Math.max(w ? 20 : 12, Math.min(54, (26000 / Math.max(p.range, 300)) * scaleMul));
      const p2 = place(a, now, 10);
      const ang = p2 && p2.s ? Math.atan2(p2.s.x - p.s.x, -(p2.s.y - p.s.y)) : 0;
      const x = p.s.x, y = p.s.y;
      ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x, y);
      // subtle nav-light glow halo
      if (w || a.landing_dfw || a.emergency || isSel) {
        const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 1.15);
        gr.addColorStop(0, a.emergency ? 'rgba(255,92,92,.38)' : w ? 'rgba(255,79,216,.36)' : 'rgba(255,179,71,.26)');
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(0, 0, size * 1.15, 0, 6.2832); ctx.fill();
      }
      if (w || a.emergency) {
        const ph = reduced ? 0.5 : (now / 1800) % 1;
        ctx.strokeStyle = a.emergency ? '#ff5c5c' : '#ff4fd8'; ctx.lineWidth = 2; ctx.globalAlpha = alpha * (1 - ph);
        ctx.beginPath(); ctx.arc(0, 0, size * (0.6 + ph * 1.2), 0, 6.2832); ctx.stroke();
        ctx.globalAlpha = alpha;
      }
      if (isSel) {
        ctx.strokeStyle = '#5ec8ff'; ctx.lineWidth = 1.6; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.arc(0, 0, size * 0.88, 0, 6.2832); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.rotate(ang); ctx.scale(size / 24, size / 24); ctx.translate(-12, -12);
      ctx.fillStyle = color; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.2; ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
      const shape = AircraftIcons.path2d(a);
      ctx.fill(shape); ctx.stroke(shape); ctx.restore();
      hits.push({ x, y, a, r: Math.max(18, size * 0.75) });
      if (mi > 28 && !w && !a.emergency && !isSel) continue;
      if (x < -40 || x > W + 40 || y < 44 || y > H + 20) continue;
      labelQueue.push({ a, p, w, isSel, mi, alpha, color, x, y, size });
    }

    // Greedy ATC data-block placement (highest priority first) with leader lines
    labelQueue.sort((A, B) => (B.a.emergency ? 1 : 0) - (A.a.emergency ? 1 : 0)
      || (B.w ? 1 : 0) - (A.w ? 1 : 0)
      || (B.isSel ? 1 : 0) - (A.isSel ? 1 : 0)
      || (B.a.landing_dfw ? 1 : 0) - (A.a.landing_dfw ? 1 : 0)
      || A.mi - B.mi);
    const placed = [];
    const overlapArea = (a, b) => Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));

    for (const it of labelQueue) {
      const { a, w, isSel, alpha, color, x, y, size } = it;
      const nameBase = w ? `${w.label || w.query} · ${a.callsign || a.hex}` : (a.callsign || a.reg || a.hex);
      const name = a.emergency ? `${nameBase} [${a.squawk || 'EMERG'}]` : nameBase;
      const rte = a.route && a.route.short && !a.route.uncertain ? a.route.short : '';
      const own = (!rte || a.biz) && a.owner && (a.owner.short || a.owner.name) ? (a.owner.short || a.owner.name) : '';
      const ga = !own && a.ga ? [a.reg, a.type].filter(Boolean).join(' · ') : '';
      const hint = a.hint && a.hint.hint ? `${a.hint.hint} (guess)` : '';
      const mid = [rte, own, ga, hint].filter(Boolean).join(' · ');
      const alt = Math.round((a.alt + ((a.vrate || 0) * elapsedFor(a, now)) / 60) / 100) * 100;
      const sub = `${vArrow(a)}${M.fmtAlt(alt, units)} · ${M.fmtSpeed(a.gs, units)}${w && a.eta_min != null ? ` · ~${Math.max(0, Math.round(a.eta_min - elapsedFor(a, now) / 60))}m` : ''}`;

      const f1 = `700 ${w ? 15 : 12.5}px ${FF}`;
      const f2 = `600 ${w ? 12 : 10.5}px ${FF}`;
      const f3 = `500 11px ${FF}`;
      ctx.font = f1; let bw = ctx.measureText(name).width;
      if (mid) { ctx.font = f2; bw = Math.max(bw, ctx.measureText(mid).width); }
      ctx.font = f3; bw = Math.max(bw, ctx.measureText(sub).width);
      const padX = 7, padY = 5;
      const lh1 = w ? 18 : 15, lh2 = mid ? (w ? 15 : 13) : 0, lh3 = 14;
      const bh = padY * 2 + lh1 + lh2 + lh3;
      const boxW = bw + padX * 2;
      const d0 = size * 0.65 + 8;
      const slots = [
        [-boxW / 2, -d0 - bh],
        [d0, -bh / 2],
        [-d0 - boxW, -bh / 2],
        [-boxW / 2, d0],
        [d0 + 14, -d0 - bh],
        [-d0 - boxW - 14, -d0 - bh],
        [d0 + 14, d0 + 4],
        [-d0 - boxW - 14, d0 + 4],
      ];

      let best = null;
      for (let si = 0; si < slots.length; si++) {
        const bx = Math.max(10, Math.min(W - boxW - 10, x + slots[si][0]));
        const by = Math.max(54, Math.min(H - bh - 36, y + slots[si][1]));
        const cand = { x1: bx - 3, y1: by - 3, x2: bx + boxW + 3, y2: by + bh + 3, bx, by, si };
        let pen = 0;
        for (const pb of placed) pen += overlapArea(cand, pb);
        if (pen === 0) { best = cand; break; }
        if (!best || pen < best.pen) best = { ...cand, pen };
      }
      placed.push(best);

      ctx.save(); ctx.globalAlpha = alpha;
      const edgeX = Math.max(best.bx, Math.min(best.bx + boxW, x));
      const edgeY = Math.max(best.by, Math.min(best.by + bh, y));
      if (best.si > 0 || w || isSel) {
        ctx.strokeStyle = w ? 'rgba(255,79,216,.55)' : isSel ? 'rgba(94,200,255,.65)' : 'rgba(160,195,245,.34)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(edgeX, edgeY); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(5, 10, 20, .74)';
      ctx.strokeStyle = a.emergency ? 'rgba(255,92,92,.58)' : w ? 'rgba(255,79,216,.52)' : isSel ? 'rgba(94,200,255,.55)' : 'rgba(148,175,220,.18)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect(best.bx, best.by, boxW, bh, 5); ctx.fill(); ctx.stroke();

      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
      let ty = best.by + padY;
      ctx.fillStyle = color; ctx.font = f1; ctx.fillText(name, best.bx + padX, ty); ty += lh1;
      if (mid) {
        ctx.fillStyle = a.route && a.route.uncertain ? '#ffb347' : (w ? '#fff' : 'rgba(225,235,250,.92)');
        ctx.font = f2; ctx.fillText(mid, best.bx + padX, ty); ty += lh2;
      }
      ctx.fillStyle = w ? '#eef4ff' : 'rgba(210,224,245,.82)'; ctx.font = f3;
      ctx.fillText(sub, best.bx + padX, ty);
      ctx.restore();
    }

    drawHeadingTape(dfw, offscreenWatched);

    if (W > 1060) {
      ctx.fillStyle = 'rgba(170,195,240,.46)'; ctx.font = `500 11.5px ${FF}`;
      ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
      ctx.fillText('Drag to look · Scroll or pinch to zoom', W - 18, H - 12);
    }
  }

  // ── look controls: drag to turn, pinch/wheel to zoom, click to pick a plane ──
  function eventXY(ev) {
    const box = cv.getBoundingClientRect();
    let x = ev.clientX - box.left, y = ev.clientY - box.top;
    if (document.body.classList.contains('flip-x')) x = box.width - x;
    if (document.body.classList.contains('flip-y')) y = box.height - y;
    return { x, y };
  }
  function twoPtrDist() {
    const arr = [...ptrs.values()];
    if (arr.length < 2) return 0;
    return Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
  }
  cv.addEventListener('pointerdown', (ev) => {
    anim = null;
    ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    cv.setPointerCapture(ev.pointerId);
    if (ptrs.size === 1) {
      dragging = true; movedPx = 0; px = ev.clientX; py = ev.clientY;
      cv.style.cursor = 'grabbing';
    } else if (ptrs.size === 2) {
      dragging = false;
      pinchDist = twoPtrDist();
      pinchFov = fov;
      movedPx = 99;
    }
  });
  cv.addEventListener('pointermove', (ev) => {
    if (ptrs.has(ev.pointerId)) ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (ptrs.size >= 2 && pinchDist > 0) {
      const d = twoPtrDist();
      if (d > 10) {
        fov = Math.max(35, Math.min(100, pinchFov * (pinchDist / d)));
        focal = (H / 2) / Math.tan((fov / 2) * D2R);
        if (active) draw(performance.now());
      }
      return;
    }
    if (!dragging) { cv.style.cursor = hitAt(ev) ? 'pointer' : 'grab'; return; }
    const dx = ev.clientX - px, dy = ev.clientY - py;
    px = ev.clientX; py = ev.clientY;
    movedPx += Math.abs(dx) + Math.abs(dy);
    if (compassOn && movedPx > 8) stopCompass();
    const degPerPx = fov / H;
    if (document.body.classList.contains('flip-x')) yaw += dx * degPerPx; else yaw -= dx * degPerPx;
    pitch = Math.max(-5, Math.min(88, pitch + dy * degPerPx));
    yaw = normDeg(yaw);
    aimed = true;
    if (active) draw(performance.now());
  });
  function endPtr(ev) {
    const wasSingle = ptrs.size === 1;
    ptrs.delete(ev.pointerId);
    if (ptrs.size < 2) pinchDist = 0;
    if (ptrs.size === 0) {
      dragging = false;
      cv.style.cursor = hitAt(ev) ? 'pointer' : 'grab';
      if (wasSingle && movedPx < 6) { const a = hitAt(ev); if (a && onPick) onPick(a); }
    } else if (ptrs.size === 1) {
      const rem = [...ptrs.values()][0];
      dragging = true; px = rem.x; py = rem.y;
    }
  }
  cv.addEventListener('pointerup', endPtr);
  cv.addEventListener('pointercancel', endPtr);
  cv.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    anim = null;
    fov = Math.max(35, Math.min(100, fov + (ev.deltaY > 0 ? 5 : -5)));
    focal = (H / 2) / Math.tan((fov / 2) * D2R);
    if (active) draw(performance.now());
  }, { passive: false });

  function hitAt(ev) {
    const { x, y } = eventXY(ev);
    let best = null, bestD = 30;
    for (const h of hits) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d < Math.max(bestD, h.r) && (best == null || d < best.d)) best = { d, a: h.a };
    }
    return best && best.a;
  }

  function aimAtDFW() {
    if (!st || !st.hub || st.hub.lat == null || st.hub.lon == null) {
      aimAt(180, 20, 75);
      return;
    }
    const ae = M.azel(obs(), { lat: st.hub.lat, lon: st.hub.lon, h: 190 });
    aimAt(ae.az, 18, 75);
  }

  function aimAtAircraft(a) {
    if (!st || !a || a.lat == null || a.lon == null) return;
    const p = place(a, performance.now());
    if (!p) return;
    aimAt(p.az, Math.max(4, Math.min(85, p.el)), fov);
  }

  // ── phone compass / AR look mode (iOS webkitCompassHeading + Android deviceorientationabsolute) ──
  function handleOrientation(ev, isAbs) {
    if (!compassOn || !active) return;
    if (isAbs && ev.alpha != null) compassAbs = true;
    else if (!isAbs && compassAbs) return;
    if (ev.beta == null || ev.gamma == null) return;
    const wk = typeof ev.webkitCompassHeading === 'number' && Number.isFinite(ev.webkitCompassHeading) ? ev.webkitCompassHeading : null;
    if (ev.alpha == null && wk == null) return;
    const lk = M.orientationToLook(ev.alpha, ev.beta, ev.gamma, wk, compassOffset);
    if (!lk) return;
    if (lk.offset != null) compassOffset = lk.offset;
    const targetPitch = Math.max(-5, Math.min(88, lk.pitch));
    const smooth = compassGot ? 0.24 : 1;
    if (lk.yaw != null) yaw = normDeg(yaw + angDelta(yaw, lk.yaw) * smooth);
    pitch = Math.max(-5, Math.min(88, pitch + (targetPitch - pitch) * smooth));
    compassGot = true;
    aimed = true;
    if (compassTimer) { clearTimeout(compassTimer); compassTimer = 0; }
    draw(performance.now());
  }
  const onOrientAbs = (ev) => handleOrientation(ev, true);
  const onOrientRel = (ev) => handleOrientation(ev, false);

  function canCompass() {
    if (typeof window === 'undefined' || typeof window.DeviceOrientationEvent === 'undefined') return false;
    return qs.get('compass') === '1' || 'ontouchstart' in window || (navigator.maxTouchPoints || 0) > 0;
  }

  async function startCompass() {
    if (typeof window.DeviceOrientationEvent === 'undefined') {
      if (onCompassChange) onCompassChange(false, 'No compass sensor');
      return false;
    }
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') {
          if (onCompassChange) onCompassChange(false, 'Compass permission denied');
          return false;
        }
      } catch (_) {
        if (onCompassChange) onCompassChange(false, 'Compass permission denied');
        return false;
      }
    }
    anim = null;
    compassOn = true;
    compassOffset = null;
    compassAbs = false;
    compassGot = false;
    addEventListener('deviceorientationabsolute', onOrientAbs, true);
    addEventListener('deviceorientation', onOrientRel, true);
    clearTimeout(compassTimer);
    compassTimer = setTimeout(() => {
      if (compassOn && !compassGot) stopCompass('No orientation sensor');
    }, 2500);
    if (onCompassChange) onCompassChange(true, '');
    if (active) draw(performance.now());
    return true;
  }

  function stopCompass(note) {
    if (!compassOn && !note) return;
    compassOn = false;
    clearTimeout(compassTimer); compassTimer = 0;
    removeEventListener('deviceorientationabsolute', onOrientAbs, true);
    removeEventListener('deviceorientation', onOrientRel, true);
    if (onCompassChange) onCompassChange(false, note || '');
    if (active) draw(performance.now());
  }

  function toggleCompass() {
    if (compassOn) { stopCompass(); return Promise.resolve(false); }
    return startCompass();
  }

  return {
    update(state, recv) {
      st = state; recvAt = recv;
      if (!aimed && st) {
        if (st.hub && st.hub.lat != null && st.hub.lon != null) {
          const ae = M.azel(obs(), { lat: st.hub.lat, lon: st.hub.lon, h: 190 });
          yaw = ae.az; aimed = true;
        } else {
          yaw = 180; aimed = true;
        }
      }
      if (active) draw(performance.now());
    },
    setActive(on) { active = on; if (!on && compassOn) stopCompass(); if (on) { resize(); draw(performance.now()); } },
    setRadius(mi) { radiusMi = Number(mi) || 25; if (active) draw(performance.now()); },
    setUnits(u) { units = M.normUnits(u); if (active) draw(performance.now()); },
    setSatellites(list) { satList = Array.isArray(list) ? list : []; satArcCache.clear(); if (active) draw(performance.now()); },
    setSelected(hx) { selectedHex = hx || null; if (!selectedHex) fullTrack = null; if (active) draw(performance.now()); },
    setFullTrack(tr) { fullTrack = tr || null; if (active) draw(performance.now()); },
    setFilter(fn) { filterFn = fn || null; if (active) draw(performance.now()); },
    setHighlight(az, el, label) { highlight = az != null ? { az, el, label, until: performance.now() + 4000 } : null; if (active) draw(performance.now()); },
    setOnPick(fn) { onPick = fn; },
    setOnCompassChange(fn) { onCompassChange = fn; },
    canCompass,
    isCompassOn() { return compassOn; },
    toggleCompass,
    stopCompass,
    aimAt,
    aimAtDFW,
    aimAtAircraft,
    aimAtZenith() { aimAt(yaw, 86, 75); },
    resetView() { aimAtDFW(); },
    draw(now) { if (active) draw(now); },
  };
})();
