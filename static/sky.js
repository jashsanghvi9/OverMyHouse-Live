'use strict';
/* Sky view: lie on your back and look up. House = zenith (centre), rim = horizon.
   North at the top, EAST on the LEFT, west on the right (like a star chart held overhead). */
const Sky = (() => {
  const M = SkyMath;
  const cv = document.getElementById('sky');
  const ctx = cv.getContext('2d');
  const qs = new URLSearchParams(location.search);
  const FF = '"IBM Plex Mono", ui-monospace, monospace';
  const showStars = qs.get('stars') !== '0';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let st = null, recvAt = 0, rot = 0, active = false, W = 0, H = 0, cx = 0, cy = 0, R = 0, u = 1, dpr = 1, starCv = null;
  let radiusMi = 25, units = 'imperial', onPick = null, hits = [], selectedHex = null, fullTrack = null, filterFn = null;
  let astroSnap = null, astroAt = 0, highlight = null, satList = [], satArcCache = new Map();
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

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    cx = W / 2; cy = H / 2; R = Math.min(W, H) * 0.41; u = R / 420;
    starCv = null;
  }
  addEventListener('resize', () => { resize(); if (active) draw(performance.now()); });
  resize();

  function stars() {
    const s = document.createElement('canvas'); s.width = s.height = Math.ceil(2 * R * dpr);
    const g = s.getContext('2d'); g.scale(dpr, dpr);
    let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 280; i++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * R, sz = 0.4 + rnd() * rnd() * 1.4;
      g.fillStyle = `rgba(200,220,255,${0.12 + rnd() * 0.4})`;
      g.beginPath(); g.arc(R + Math.cos(a) * r, R + Math.sin(a) * r, sz, 0, 6.2832); g.fill();
    }
    return s;
  }

  // polar helper: compass azimuth + radius (px) -> screen offset, with east on the left and room rotation applied
  const pol = (az, r) => M.project(az, 90 - (r / R) * 90, R, rot);

  function elapsedFor(a, now) {
    return Math.min(25, (a.seen_pos || 0) + (st.age_s || 0) + (now - recvAt) / 1000);
  }

  function place(a, now, extra) {
    const e = M.extrapolate(a, elapsedFor(a, now) + (extra || 0));
    if (e.alt == null) return null;
    const ae = M.azel(obs(), { lat: e.lat, lon: e.lon, h: e.alt * M.FT });
    return { az: ae.az, el: ae.el, range: ae.range, s: M.project(ae.az, ae.el, R, rot) };
  }
  const obs = () => ({ lat: st.home.lat, lon: st.home.lon, h: st.home.elev_m ?? 200 });

  function drawDome(now, astro) {
    const ph = astro && astro.sun && astro.sun.phase ? astro.sun.phase.id : 'night';
    // subtle atmospheric outer halo around the horizon rim (tints warmly during twilight / golden hour)
    const halo = ctx.createRadialGradient(cx, cy, R * 0.94, cx, cy, R * 1.14);
    if (ph === 'golden' || ph === 'civil') {
      halo.addColorStop(0, 'rgba(235,145,82,.16)'); halo.addColorStop(0.6, 'rgba(92,70,150,.07)'); halo.addColorStop(1, 'rgba(2,4,10,0)');
    } else if (ph === 'day') {
      halo.addColorStop(0, 'rgba(90,155,235,.18)'); halo.addColorStop(0.6, 'rgba(42,88,165,.06)'); halo.addColorStop(1, 'rgba(2,4,10,0)');
    } else {
      halo.addColorStop(0, 'rgba(65,120,210,.13)'); halo.addColorStop(0.6, 'rgba(30,65,135,.05)'); halo.addColorStop(1, 'rgba(2,4,10,0)');
    }
    ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(cx, cy, R * 1.14, 0, 6.2832); ctx.fill();

    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    if (ph === 'day') {
      g.addColorStop(0, '#122b52'); g.addColorStop(0.55, '#0b1c38'); g.addColorStop(0.88, '#071226'); g.addColorStop(1, '#040a15');
    } else if (ph === 'golden' || ph === 'civil') {
      g.addColorStop(0, '#121f42'); g.addColorStop(0.55, '#0d1630'); g.addColorStop(0.86, '#14172b'); g.addColorStop(1, '#0b0c18');
    } else {
      g.addColorStop(0, '#0f2140'); g.addColorStop(0.55, '#071124'); g.addColorStop(0.88, '#040a15'); g.addColorStop(1, '#02050b');
    }
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R, 0, 6.2832); ctx.fill();
    if (showStars) {
      if (!starCv) starCv = stars();
      const sAlpha = astro ? Math.max(0.18, astro.sun.phase.starsAlpha) : 1;
      ctx.save(); ctx.globalAlpha = sAlpha;
      ctx.drawImage(starCv, cx - R, cy - R, 2 * R, 2 * R);
      ctx.restore();
    }

    // whisper-soft rotating radar sweep beam (respects prefers-reduced-motion)
    if (!reduced) {
      const sweepAz = ((now / 50) % 360);
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R - 1, 0, 6.2832); ctx.clip();
      const head = pol(sweepAz, R);
      const headAng = Math.atan2(head.y, head.x);
      const slices = 14;
      for (let i = 0; i < slices; i++) {
        const t0 = i / slices, t1 = (i + 1) / slices;
        const a0 = headAng + t0 * 0.55, a1 = headAng + t1 * 0.55;
        ctx.fillStyle = `rgba(77, 255, 176, ${(1 - t0) * 0.036})`;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath(); ctx.fill();
      }
      ctx.strokeStyle = 'rgba(77, 255, 176, .22)'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + head.x, cy + head.y); ctx.stroke();
      ctx.restore();
    }

    // subtle cardinal crosshairs
    ctx.strokeStyle = 'rgba(140,175,230,.10)'; ctx.lineWidth = 1;
    for (const az of [0, 90]) {
      const a = pol(az, R), b = pol(az + 180, R);
      ctx.beginPath(); ctx.moveTo(cx + a.x, cy + a.y); ctx.lineTo(cx + b.x, cy + b.y); ctx.stroke();
    }
    // elevation rings (15°, 30°, 60°)
    ctx.lineWidth = 1; ctx.setLineDash([4 * u, 8 * u]);
    for (const [el, al] of [[15, .11], [30, .22], [60, .22]]) {
      ctx.strokeStyle = `rgba(150,185,235,${al})`;
      ctx.beginPath(); ctx.arc(cx, cy, ((90 - el) / 90) * R, 0, 6.2832); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(170,195,240,.42)'; ctx.font = `${Math.max(10.5, 12.5 * u)}px ${FF}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const el of [30, 60]) { const p = pol(22, ((90 - el) / 90) * R); ctx.fillText(`${el}°`, cx + p.x, cy + p.y); }
    // outer rim bezel
    ctx.strokeStyle = 'rgba(165,198,248,.62)'; ctx.lineWidth = 2 * Math.max(1, u); ctx.beginPath(); ctx.arc(cx, cy, R, 0, 6.2832); ctx.stroke();
    // HSI ticks every 5 degrees
    for (let az = 0; az < 360; az += 5) {
      const major = az % 90 === 0, mid = az % 30 === 0, ten = az % 10 === 0;
      const len = (major ? 22 : mid ? 14 : ten ? 9 : 5) * u, a = pol(az, R), b = pol(az, R - len);
      ctx.strokeStyle = major ? 'rgba(220,235,255,.86)' : mid ? 'rgba(175,205,250,.48)' : 'rgba(150,180,230,.24)';
      ctx.lineWidth = major ? 2.8 * Math.max(1, u) : mid ? 1.5 : 1;
      ctx.beginPath(); ctx.moveTo(cx + a.x, cy + a.y); ctx.lineTo(cx + b.x, cy + b.y); ctx.stroke();
    }
    // compass labels outside the rim
    const cards = [['N', 0, '#ff7b7b'], ['E', 90, '#e4eeff'], ['S', 180, '#e4eeff'], ['W', 270, '#e4eeff']];
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.max(24, 50 * u)}px ${FF}`;
    for (const [t, az, col] of cards) { const p = pol(az, R * 1.12); ctx.fillStyle = col; ctx.shadowColor = '#000'; ctx.shadowBlur = 10; ctx.fillText(t, cx + p.x, cy + p.y); }
    ctx.shadowBlur = 0;
    ctx.font = `600 ${Math.max(12, 20 * u)}px ${FF}`; ctx.fillStyle = 'rgba(180,205,245,.45)';
    for (const az of [30, 60, 120, 150, 210, 240, 300, 330]) {
      const p = pol(az, R * 1.075);
      ctx.fillText(String(az).padStart(3, '0'), cx + p.x, cy + p.y);
    }
    // zenith / house
    ctx.fillStyle = '#4dffb0'; ctx.beginPath(); ctx.arc(cx, cy, 4.5 * Math.max(1, u), 0, 6.2832); ctx.fill();
    ctx.strokeStyle = 'rgba(77,255,176,.48)'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(cx, cy, 12 * Math.max(1, u), 0, 6.2832); ctx.stroke();
    ctx.fillStyle = 'rgba(77,255,176,.62)'; ctx.font = `${Math.max(10, 11.5 * u)}px ${FF}`; ctx.fillText('HOME · zenith', cx, cy + 24 * Math.max(1, u));
  }

  function drawMoonDisc(x, y, rad, moon) {
    ctx.save();
    ctx.translate(x, y);
    const glow = ctx.createRadialGradient(0, 0, rad * 0.5, 0, 0, rad * 3.2);
    glow.addColorStop(0, 'rgba(228,238,255,.32)'); glow.addColorStop(1, 'rgba(228,238,255,0)');
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(0, 0, rad * 3.2, 0, 6.2832); ctx.fill();
    // dark lunar limb
    ctx.fillStyle = '#182236'; ctx.strokeStyle = 'rgba(215,228,250,.48)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(0, 0, rad, 0, 6.2832); ctx.fill(); ctx.stroke();
    // lit lunar phase
    ctx.save();
    ctx.beginPath(); ctx.arc(0, 0, rad, 0, 6.2832); ctx.clip();
    const k = Math.cos(moon.phaseFrac * 2 * Math.PI); // 1=new, 0=quarter, -1=full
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
    ctx.restore();
    ctx.restore();
  }

  function drawCelestial(now, astro) {
    if (!showStars || !astro) return;
    const vis = Math.max(0.24, astro.sun.phase.starsAlpha);
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R - 1, 0, 6.2832); ctx.clip();

    // 1. Constellation stick lines & names
    ctx.strokeStyle = `rgba(128,176,242,${(0.22 * vis).toFixed(3)})`;
    ctx.lineWidth = 1;
    for (const c of astro.constellations) {
      if (c.visibleCount < 2) continue;
      ctx.beginPath();
      for (const [a, b] of c.segs) {
        if (a.el < 2 || b.el < 2) continue;
        const pa = M.project(a.az, a.el, R, rot);
        const pb = M.project(b.az, b.el, R, rot);
        ctx.moveTo(cx + pa.x, cy + pa.y);
        ctx.lineTo(cx + pb.x, cy + pb.y);
      }
      ctx.stroke();
      if (c.el >= 12 && c.visibleCount >= 3) {
        const pc = M.project(c.az, c.el, R, rot);
        ctx.fillStyle = `rgba(148,192,250,${(0.42 * vis).toFixed(3)})`;
        ctx.font = `600 ${Math.max(8.5, 10 * u)}px ${FF}`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(c.name.toUpperCase(), cx + pc.x, cy + pc.y);
      }
    }

    // 2. Real bright catalog stars
    for (const stStar of Object.values(astro.stars)) {
      if (stStar.el < 2) continue;
      const p = M.project(stStar.az, stStar.el, R, rot);
      const sx = cx + p.x, sy = cy + p.y;
      const rStar = Math.max(1.1, (3.2 - stStar.mag * 0.55) * Math.max(0.75, u * 0.9));
      ctx.fillStyle = stStar.col || '#dceaff';
      ctx.globalAlpha = Math.min(0.92, (0.35 + (3.6 - Math.min(3.5, stStar.mag)) * 0.18) * vis);
      if (stStar.cluster) {
        for (const [dx, dy] of [[-2.5, -1.5], [2, -2], [0, 0], [-1.5, 2], [2.5, 1.5]]) {
          ctx.beginPath(); ctx.arc(sx + dx, sy + dy, 1.15, 0, 6.2832); ctx.fill();
        }
      } else {
        ctx.beginPath(); ctx.arc(sx, sy, rStar, 0, 6.2832); ctx.fill();
      }
      if (stStar.beacon && stStar.el >= 10) {
        ctx.globalAlpha = 0.52 * vis;
        ctx.font = `500 ${Math.max(8.5, 10 * u)}px ${FF}`;
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(stStar.name, sx + rStar + 4, sy);
      }
    }
    ctx.globalAlpha = 1;

    // 3. Active / peak meteor shower radiants
    for (const sh of astro.showers) {
      if (sh.status === 'upcoming' || sh.el < 2) continue;
      const p = M.project(sh.az, sh.el, R, rot);
      const rx = cx + p.x, ry = cy + p.y;
      const col = sh.status === 'peak' ? '#c8a6ff' : '#7ae8ff';
      const aSh = Math.max(0.42, vis);
      ctx.save(); ctx.globalAlpha = aSh;
      ctx.strokeStyle = col; ctx.lineWidth = 1.2;
      for (let i = 0; i < 6; i++) {
        const ang = (i * Math.PI) / 3 + 0.25;
        ctx.beginPath();
        ctx.moveTo(rx + Math.cos(ang) * 5, ry + Math.sin(ang) * 5);
        ctx.lineTo(rx + Math.cos(ang) * 12, ry + Math.sin(ang) * 12);
        ctx.stroke();
      }
      // occasional subtle shooting-star streak radiating outward
      if (!reduced) {
        const cyc = (now / 3600 + (sh.ra || 0)) % 1;
        if (cyc < 0.22) {
          const t = cyc / 0.22;
          const ang = 2.35;
          const d0 = 14 + t * 28, d1 = d0 + 18 * (1 - Math.abs(t - 0.5) * 1.4);
          ctx.strokeStyle = `rgba(220,242,255,${(1 - t) * 0.72})`; ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(rx + Math.cos(ang) * d0, ry + Math.sin(ang) * d0);
          ctx.lineTo(rx + Math.cos(ang) * d1, ry + Math.sin(ang) * d1);
          ctx.stroke();
        }
      }
      ctx.fillStyle = col;
      ctx.font = `700 ${Math.max(9.5, 11 * u)}px ${FF}`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
      ctx.fillText(`✦ ${sh.name.toUpperCase()}${sh.status === 'peak' ? ' PEAK' : ''}`, rx + 14, ry);
      ctx.restore();
    }

    // 4. Bright naked-eye planets
    for (const pl of astro.planets) {
      if (pl.el < 2 || !pl.clearOfSun) continue;
      const p = M.project(pl.az, pl.el, R, rot);
      const px = cx + p.x, py = cy + p.y;
      const pr = (pl.id === 'venus' || pl.id === 'jupiter' ? 3.8 : 3.0) * Math.max(0.85, u);
      const pAlpha = Math.max(0.45, vis);
      ctx.save(); ctx.globalAlpha = pAlpha;
      const gl = ctx.createRadialGradient(px, py, 0, px, py, pr * 3.4);
      gl.addColorStop(0, pl.color); gl.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(px, py, pr * 3.4, 0, 6.2832); ctx.fill();
      ctx.fillStyle = pl.color; ctx.beginPath(); ctx.arc(px, py, pr, 0, 6.2832); ctx.fill();
      if (pl.id === 'saturn') {
        ctx.strokeStyle = pl.color; ctx.lineWidth = 1.1;
        ctx.beginPath(); ctx.ellipse(px, py, pr * 2.2, pr * 0.65, -0.35, 0, 6.2832); ctx.stroke();
      }
      ctx.fillStyle = pl.color; ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
      ctx.font = `600 ${Math.max(9.5, 11 * u)}px ${FF}`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(pl.name, px + pr + 5, py);
      ctx.restore();
    }

    // 5. Moon (accurate phase disc)
    if (astro.moon.el >= 0) {
      const mp = M.project(astro.moon.az, astro.moon.el, R, rot);
      const mx = cx + mp.x, my = cy + mp.y;
      const mr = 7.2 * Math.max(0.85, u);
      drawMoonDisc(mx, my, mr, astro.moon);
      ctx.fillStyle = '#e4eeff'; ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
      ctx.font = `600 ${Math.max(10, 11.5 * u)}px ${FF}`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(`Moon ${astro.moon.illumPct}%`, mx + mr + 6, my);
      ctx.shadowBlur = 0;
    }

    // 6. Sun (when above horizon)
    if (astro.sun.el >= -1.5) {
      const sp = M.project(astro.sun.az, Math.max(0.5, astro.sun.el), R, rot);
      const sx = cx + sp.x, sy = cy + sp.y;
      const sr = 8.5 * Math.max(0.85, u);
      const sg = ctx.createRadialGradient(sx, sy, sr * 0.4, sx, sy, sr * 4.4);
      sg.addColorStop(0, 'rgba(255,226,145,.88)'); sg.addColorStop(0.35, 'rgba(255,184,76,.32)'); sg.addColorStop(1, 'rgba(255,184,76,0)');
      ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(sx, sy, sr * 4.4, 0, 6.2832); ctx.fill();
      ctx.fillStyle = '#fff3c4'; ctx.beginPath(); ctx.arc(sx, sy, sr, 0, 6.2832); ctx.fill();
      ctx.fillStyle = '#ffe599'; ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
      ctx.font = `700 ${Math.max(10, 11.5 * u)}px ${FF}`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText('Sun', sx + sr + 6, sy);
      ctx.shadowBlur = 0;
    }

    // 7. Highlight pulse reticle (when user clicks an item in "Sky Tonight")
    if (highlight && now < highlight.until && highlight.el >= 0) {
      const hp = M.project(highlight.az, Math.max(1, highlight.el), R, rot);
      const hx = cx + hp.x, hy = cy + hp.y;
      const frac = Math.max(0, (highlight.until - now) / 4000);
      const pulse = reduced ? 16 : 13 + Math.sin(now / 160) * 4;
      ctx.strokeStyle = `rgba(126, 232, 255, ${(0.9 * frac).toFixed(2)})`;
      ctx.lineWidth = 1.8; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.arc(hx, hy, pulse, 0, 6.2832); ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.restore();
  }

  function drawSatGlyph(x, y, col, sz, sunlit) {
    ctx.save();
    ctx.translate(x, y);
    const gl = ctx.createRadialGradient(0, 0, 0, 0, 0, sz * 2.8);
    gl.addColorStop(0, sunlit ? col : 'rgba(160,190,230,.55)');
    gl.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(0, 0, sz * 2.8, 0, 6.2832); ctx.fill();
    ctx.rotate(-0.42);
    ctx.strokeStyle = sunlit ? col : 'rgba(180,205,240,.8)';
    ctx.fillStyle = sunlit ? col : 'rgba(180,205,240,.75)';
    ctx.lineWidth = Math.max(1.2, sz * 0.22);
    // Twin solar array wings + central station truss
    ctx.beginPath(); ctx.moveTo(-sz * 1.35, 0); ctx.lineTo(sz * 1.35, 0); ctx.stroke();
    ctx.fillRect(-sz * 1.28, -sz * 0.55, sz * 0.42, sz * 1.1);
    ctx.fillRect(sz * 0.86, -sz * 0.55, sz * 0.42, sz * 1.1);
    ctx.beginPath(); ctx.arc(0, 0, sz * 0.34, 0, 6.2832); ctx.fill();
    ctx.restore();
  }

  function drawSatellites(now) {
    if (!showStars || typeof SkySats === 'undefined' || !satList.length || !st || !st.home) return;
    const dNow = skyNowDate();
    const nowMs = dNow.getTime();
    const o = obs();
    const obsE = SkySats.observerECEF(o.lat, o.lon, o.h);
    const metric = units === 'metric';
    ctx.save();
    for (const sat of satList) {
      const p = SkySats.propagateAt(sat, nowMs, obsE);
      if (!p || !p.aboveHorizon) continue;
      // Glowing horizon-to-horizon orbital trajectory arc (recomputed at most every 30s per sat)
      let c = satArcCache.get(sat.id);
      if (!c || Math.abs(nowMs - c.ms) > 30000) {
        c = { ms: nowMs, pts: SkySats.skyArc(sat, nowMs, o.lat, o.lon, o.h, 10) };
        satArcCache.set(sat.id, c);
      }
      if (c.pts.length >= 2) {
        ctx.save();
        ctx.strokeStyle = p.sunlit ? p.color : 'rgba(160,195,240,.45)';
        ctx.globalAlpha = p.sunlit ? 0.52 : 0.3;
        ctx.lineWidth = Math.max(1.3, 1.8 * u);
        ctx.setLineDash([5, 6]);
        ctx.beginPath();
        for (let i = 0; i < c.pts.length; i++) {
          const sp = M.project(c.pts[i].az, c.pts[i].el, R, rot);
          if (i === 0) ctx.moveTo(cx + sp.x, cy + sp.y); else ctx.lineTo(cx + sp.x, cy + sp.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      const sp = M.project(p.az, p.el, R, rot);
      const sx = cx + sp.x, sy = cy + sp.y;
      const sz = Math.max(6, 7.5 * u);
      drawSatGlyph(sx, sy, p.color, sz, p.sunlit);
      const altTxt = metric ? `${Math.round(p.altKm)} km` : `${Math.round(p.altKm / 1.609344)} mi`;
      const tag = p.visible ? ' · VISIBLE' : (p.sunlit ? '' : ' · SHADOW');
      ctx.fillStyle = p.sunlit ? p.color : '#cde0ff';
      ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
      ctx.font = `700 ${Math.max(10.5, 12.5 * u)}px ${FF}`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(`${p.name} · ${altTxt} · ${Math.round(p.el)}°${tag}`, sx + sz * 1.7 + 4, sy);
      ctx.shadowBlur = 0;
    }
    ctx.restore();
  }

  function edgeMarker(az, color, lines, big) {
    const a = pol(az, R), tip = pol(az, R + 16 * u);
    const ang = Math.atan2(tip.y - a.y, tip.x - a.x), w = 11 * Math.max(1, u);
    ctx.save(); ctx.translate(cx + a.x, cy + a.y); ctx.rotate(ang);
    ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(18 * u + 6, 0); ctx.lineTo(-4, -w); ctx.lineTo(-4, w); ctx.closePath(); ctx.fill(); ctx.restore();
    // glow on the rim
    const t = Math.atan2(a.y, a.x); ctx.strokeStyle = color; ctx.globalAlpha = 0.55; ctx.lineWidth = 6 * Math.max(1, u);
    ctx.beginPath(); ctx.arc(cx, cy, R, t - 0.07, t + 0.07); ctx.stroke(); ctx.globalAlpha = 1;
    const p = pol(az, R - (big ? 58 : 40) * u);
    ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
    lines.forEach((ln, i) => {
      ctx.font = `${i ? 500 : 700} ${Math.max(11, (big ? 22 : 16) * u) * (i ? 0.8 : 1)}px ${FF}`;
      ctx.fillText(ln, cx + p.x, cy + p.y + (i - (lines.length - 1) / 2) * Math.max(13, (big ? 26 : 19) * u));
    });
    ctx.shadowBlur = 0;
  }

  function drawAirports() {
    if (!st) return;
    const hubCode = st.hub && st.hub.code ? st.hub.code : '';
    const hubCodes = new Set((Array.isArray(st.hubs) ? st.hubs : []).map((h) => h && h.code).filter(Boolean));
    const list = [];
    for (const [code, a] of Object.entries(st.airports || {})) if (code !== hubCode) list.push({ code, name: a.name, lat: a.lat, lon: a.lon, elev_ft: 600, weather: null, isHub: hubCodes.has(code) });
    for (const a of (st.nearby || [])) list.push(a);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const a of list) {
      const ae = M.azel(obs(), { lat: a.lat, lon: a.lon, h: (a.elev_ft || 0) * M.FT });
      const dmi = a.d_home != null ? a.d_home : (ae.range / 1609.344);
      if (dmi > Math.max(radiusMi, 40) && ae.el < 2) continue;
      if (ae.el < -1.5 && dmi > 50) continue;
      const s = M.project(ae.az, Math.max(ae.el, 0), R, rot);
      const x = cx + s.x, y = cy + s.y;
      const dist = Math.hypot(s.x, s.y) || 1;
      // nudge horizon airport labels slightly inward so they stay clear of compass letters
      const lx = x - (s.x / dist) * 20 * Math.max(0.85, u);
      const ly = y - (s.y / dist) * 20 * Math.max(0.85, u);
      const col = a.isHub ? '#ffb347' : '#cfd8e6';
      ctx.save();
      ctx.fillStyle = col; ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
      ctx.translate(x, y); ctx.rotate(Math.PI / 4);
      ctx.fillRect(-5 * u, -5 * u, 10 * u, 10 * u); ctx.strokeRect(-5 * u, -5 * u, 10 * u, 10 * u);
      ctx.restore();
      ctx.fillStyle = col; ctx.shadowColor = '#000'; ctx.shadowBlur = 6;
      ctx.font = `700 ${Math.max(12, 16 * u)}px ${FF}`;
      ctx.fillText(a.code, lx, ly);
      if (a.weather && a.weather.flt) {
        ctx.font = `500 ${Math.max(9.5, 11.5 * u)}px ${FF}`;
        ctx.fillStyle = 'rgba(207,227,255,.78)';
        ctx.fillText(a.weather.flt, lx, ly + 13 * Math.max(0.9, u));
      }
      ctx.shadowBlur = 0;
    }
  }

  function vArrow(a) {
    if (a.vrate != null && a.vrate >= 250) return '▲ ';
    if (a.vrate != null && a.vrate <= -250) return '▼ ';
    return a.landing_dfw ? '▼ ' : '';
  }

  function draw(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!st) return;
    const astro = getAstro(now);
    drawDome(now, astro);
    drawCelestial(now, astro);
    drawSatellites(now);
    drawAirports();
    const fs = Math.max(12, 15.5 * u);
    hits = [];
    // primary home airport direction along the rim
    if (st.hub && st.hub.lat != null && st.hub.lon != null) {
      const h = st.hub, hubAe = M.azel(obs(), { lat: h.lat, lon: h.lon, h: 190 });
      edgeMarker(hubAe.az, '#ffb347', [h.code || 'HUB', M.fmtDist(hubAe.range / 1609.344, units, { round: true })], false);
    }

    const watchedHex = new Map(st.watched.filter((w) => w.hex).map((w) => [w.hex, w]));
    const items = [];
    for (const a of st.aircraft) {
      if (a.ground || a.alt == null) continue;
      const w = watchedHex.get(a.hex);
      const isSel = Boolean(selectedHex && a.hex === selectedHex);
      if (filterFn && !w && !isSel && !a.emergency && !filterFn(a)) continue;
      const p = place(a, now); if (!p) continue;
      items.push({ a, p, w });
    }
    items.sort((x, y) => (x.a.emergency ? 1 : 0) - (y.a.emergency ? 1 : 0) || (x.w ? 1 : 0) - (y.w ? 1 : 0) || (x.a.landing_dfw ? 1 : 0) - (y.a.landing_dfw ? 1 : 0));

    // altitude-colored trails (full recorded track for selected plane, recent 30 pts for others)
    ctx.lineCap = 'round';
    for (const { a, p, w } of items) {
      if (p.el < 0) continue;
      const isSel = Boolean(selectedHex && a.hex === selectedHex);
      const pts = (isSel && fullTrack && fullTrack.hex === a.hex && fullTrack.trail && fullTrack.trail.length >= 2) ? fullTrack.trail : a.trail;
      if (!pts || pts.length < 2) continue;
      const baseAlpha = isSel ? 0.92 : (a.emergency ? 0.75 : w ? 0.68 : 0.56);
      ctx.lineWidth = (isSel ? 3.2 : (w || a.emergency ? 2.8 : 1.9)) * Math.max(1, u * 0.9);
      let prev = null;
      for (const t of pts) {
        const altFt = t[2] ?? a.alt;
        const q = M.azel(obs(), { lat: t[0], lon: t[1], h: altFt * M.FT });
        if (q.el < 0) { prev = null; continue; }
        const s = M.project(q.az, q.el, R, rot);
        const pt = { x: cx + s.x, y: cy + s.y, alt: altFt };
        if (prev) {
          ctx.strokeStyle = a.emergency ? `rgba(255,92,92,${baseAlpha})` : w ? `rgba(255,79,216,${baseAlpha})` : M.altColor((prev.alt + pt.alt) * 0.5, baseAlpha);
          ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(pt.x, pt.y); ctx.stroke();
        }
        prev = pt;
      }
      if (prev) {
        ctx.strokeStyle = a.emergency ? `rgba(255,92,92,${baseAlpha})` : w ? `rgba(255,79,216,${baseAlpha})` : M.altColor(a.alt, baseAlpha);
        ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(cx + p.s.x, cy + p.s.y); ctx.stroke();
      }
    }

    // predicted forward flight path vector: 60s in default view, extended 5-min path when selected
    for (const { a, p, w } of items) {
      if (p.el < 0 || !a.gs || a.gs < 40 || a.track == null) continue;
      const isSel = Boolean(selectedHex && a.hex === selectedHex);
      if (!isSel && !w && !a.landing_dfw && p.el < 6) continue;
      const maxSec = isSel ? 300 : 60;
      const stepSec = isSel ? 30 : 20;
      const vecAlpha = isSel ? 0.85 : (w ? 0.72 : a.landing_dfw ? 0.55 : 0.34);
      const col = a.emergency ? `rgba(255,92,92,${vecAlpha})` : w ? `rgba(255,79,216,${vecAlpha})` : M.altColor(a.alt, vecAlpha);
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = (isSel ? 2.1 : w ? 1.8 : 1.3) * Math.max(0.9, u * 0.85);
      ctx.setLineDash(isSel ? [6 * u, 5 * u] : [4 * u, 5 * u]);
      ctx.beginPath();
      ctx.moveTo(cx + p.s.x, cy + p.s.y);
      let lastPt = null;
      const ticks = [];
      for (let sec = stepSec; sec <= maxSec; sec += stepSec) {
        const pf = place(a, now, sec);
        if (!pf || pf.el < 0) break;
        const fx = cx + pf.s.x, fy = cy + pf.s.y;
        ctx.lineTo(fx, fy);
        lastPt = { x: fx, y: fy };
        if (isSel && sec % 60 === 0) ticks.push(lastPt);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      if (isSel) {
        for (const tp of ticks) { ctx.beginPath(); ctx.arc(tp.x, tp.y, 2.6 * Math.max(0.85, u), 0, 6.2832); ctx.fill(); }
      } else if (lastPt && (w || a.landing_dfw)) {
        ctx.beginPath(); ctx.arc(lastPt.x, lastPt.y, 2.2 * Math.max(0.85, u), 0, 6.2832); ctx.fill();
      }
      ctx.restore();
    }

    const labelQueue = [];
    for (const { a, p, w } of items) {
      if (p.el < 0) continue;
      const isSel = Boolean(selectedHex && a.hex === selectedHex);
      const alpha = (w || a.emergency || isSel ? 0.65 : 0.24) + (w || a.emergency || isSel ? 0.35 : 0.76) * Math.min(1, Math.max(0, p.el / 4));
      const color = a.emergency ? '#ff5c5c' : w ? '#ff4fd8' : a.landing_dfw ? '#ffb347' : '#8bbcff';
      const p2 = place(a, now, 10);
      const ang = p2 ? Math.atan2(p2.s.x - p.s.x, -(p2.s.y - p.s.y)) : 0; // mirrored heading derived from path on dome
      const x = cx + p.s.x, y = cy + p.s.y;
      const baseSz = w ? 46 : (a.kind === 'heavy' ? 31 : a.kind === 'ga' ? 23 : 27);
      const size = baseSz * Math.max(0.8, u);
      ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x, y);
      // subtle nav-light glow halo for high-interest planes
      if (w || a.landing_dfw || a.emergency || isSel) {
        const gr = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 1.05);
        gr.addColorStop(0, a.emergency ? 'rgba(255,92,92,.36)' : w ? 'rgba(255,79,216,.34)' : 'rgba(255,179,71,.24)');
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(0, 0, size * 1.05, 0, 6.2832); ctx.fill();
      }
      if (w || a.emergency) {
        const ph = reduced ? 0.5 : (now / 1800) % 1;
        ctx.strokeStyle = a.emergency ? '#ff5c5c' : '#ff4fd8'; ctx.lineWidth = 2; ctx.globalAlpha = alpha * (1 - ph);
        ctx.beginPath(); ctx.arc(0, 0, size * (0.6 + ph * 1.2), 0, 6.2832); ctx.stroke(); ctx.globalAlpha = alpha;
      }
      if (isSel) {
        ctx.strokeStyle = '#5ec8ff'; ctx.lineWidth = 1.6; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.arc(0, 0, size * 0.82, 0, 6.2832); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.rotate(ang); ctx.scale(size / 24, size / 24); ctx.translate(-12, -12);
      ctx.fillStyle = color; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.2; ctx.shadowColor = '#000'; ctx.shadowBlur = 4;
      const shape = AircraftIcons.path2d(a);
      ctx.fill(shape); ctx.stroke(shape); ctx.restore();
      hits.push({ x, y, a, r: (w ? 28 : 18) * Math.max(1, u) });
      if (p.el < 4 && !w && !a.emergency && !isSel) continue;
      labelQueue.push({ a, p, w, isSel, alpha, color, x, y, size });
    }

    // Greedy ATC data-block placement (highest priority first) with leader lines to eliminate overlapping labels
    labelQueue.sort((A, B) => (B.a.emergency ? 1 : 0) - (A.a.emergency ? 1 : 0)
      || (B.w ? 1 : 0) - (A.w ? 1 : 0)
      || (B.isSel ? 1 : 0) - (A.isSel ? 1 : 0)
      || (B.a.landing_dfw ? 1 : 0) - (A.a.landing_dfw ? 1 : 0)
      || B.p.el - A.p.el);
    const placed = [];
    const overlapArea = (a, b) => Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));

    for (const it of labelQueue) {
      const { a, p, w, isSel, alpha, color, x, y, size } = it;
      const nameBase = w ? `${w.label || w.query} · ${a.callsign || a.hex}` : (a.callsign || a.reg || a.hex);
      const name = a.emergency ? `${nameBase} [${a.squawk || 'EMERG'}]` : nameBase;
      const rte = a.route && a.route.short && !a.route.uncertain ? a.route.short : '';
      const own = (!rte || a.biz) && a.owner && (a.owner.short || a.owner.name) ? (a.owner.short || a.owner.name) : '';
      const ga = !own && a.ga ? [a.reg, a.type].filter(Boolean).join(' · ') : '';
      const hint = a.hint && a.hint.hint ? `${a.hint.hint} (guess)` : '';
      const mid = [rte, own, ga, hint].filter(Boolean).join(' · ');
      const alt = Math.round((a.alt + ((a.vrate || 0) * elapsedFor(a, now)) / 60) / 100) * 100;
      const sub = `${vArrow(a)}${M.fmtAlt(alt, units)} · ${M.fmtSpeed(a.gs, units)}${w && a.eta_min != null ? ` · ~${Math.max(0, Math.round(a.eta_min - elapsedFor(a, now) / 60))}m` : ''}`;

      const f1 = `700 ${w ? fs * 1.32 : fs}px ${FF}`;
      const f2 = `600 ${w ? fs * 0.98 : fs * 0.82}px ${FF}`;
      const f3 = `500 ${w ? fs * 1.02 : fs * 0.82}px ${FF}`;
      ctx.font = f1; let bw = ctx.measureText(name).width;
      if (mid) { ctx.font = f2; bw = Math.max(bw, ctx.measureText(mid).width); }
      ctx.font = f3; bw = Math.max(bw, ctx.measureText(sub).width);
      const padX = 7, padY = 5;
      const lh1 = fs * (w ? 1.35 : 1.08), lh2 = mid ? fs * (w ? 1.1 : 0.95) : 0, lh3 = fs * (w ? 1.1 : 0.95);
      const bh = padY * 2 + lh1 + lh2 + lh3;
      const boxW = bw + padX * 2;
      const d0 = size * 0.72 + 4;
      const prefLeft = p.s.x > R * 0.45;
      const slots = prefLeft
        ? [[-d0 - boxW, -bh / 2], [d0, -bh / 2], [-boxW / 2, -d0 - bh], [-boxW / 2, d0], [-d0 - boxW - 14, -bh - 6], [-d0 - boxW - 14, 8], [d0 + 14, -bh - 6], [d0 + 14, 8]]
        : [[d0, -bh / 2], [-d0 - boxW, -bh / 2], [-boxW / 2, -d0 - bh], [-boxW / 2, d0], [d0 + 14, -bh - 6], [d0 + 14, 8], [-d0 - boxW - 14, -bh - 6], [-d0 - boxW - 14, 8]];

      let best = null;
      for (let si = 0; si < slots.length; si++) {
        const bx = Math.max(10, Math.min(W - boxW - 10, x + slots[si][0]));
        const by = Math.max(10, Math.min(H - bh - 10, y + slots[si][1]));
        const cand = { x1: bx - 3, y1: by - 3, x2: bx + boxW + 3, y2: by + bh + 3, bx, by, si };
        let pen = 0;
        for (const pb of placed) pen += overlapArea(cand, pb);
        if (pen === 0) { best = cand; break; }
        if (!best || pen < best.pen) best = { ...cand, pen };
      }
      placed.push(best);

      ctx.save(); ctx.globalAlpha = alpha;
      // crisp ATC leader line if nudged beyond primary slot or selected/watched
      const cxB = best.bx + boxW / 2, cyB = best.by + bh / 2;
      const edgeX = Math.max(best.bx, Math.min(best.bx + boxW, x));
      const edgeY = Math.max(best.by, Math.min(best.by + bh, y));
      if (best.si > 0 || w || isSel) {
        ctx.strokeStyle = w ? 'rgba(255,79,216,.55)' : isSel ? 'rgba(94,200,255,.65)' : 'rgba(160,195,245,.32)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(edgeX, edgeY); ctx.stroke();
      }
      // subtle dark translucent backing pill on watched / selected / emergency / nudged labels
      if (w || isSel || a.emergency || best.si > 0) {
        ctx.fillStyle = 'rgba(5, 10, 20, .78)';
        ctx.strokeStyle = a.emergency ? 'rgba(255,92,92,.55)' : w ? 'rgba(255,79,216,.48)' : isSel ? 'rgba(94,200,255,.55)' : 'rgba(148,175,220,.2)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.roundRect(best.bx, best.by, boxW, bh, 5); ctx.fill(); ctx.stroke();
      }
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.shadowColor = '#000'; ctx.shadowBlur = 5;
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

    // watched planes that are below ~1 degree (or below the horizon): arrow on the rim at their azimuth
    for (const { a, p, w } of items) {
      if (!w || p.el >= 1) continue;
      const distAway = `${M.fmtDist(a.d_home, units, { round: true })} away`;
      const hubCode = st.hub && st.hub.code ? st.hub.code : 'airport';
      const eta = a.eta_min != null ? `~${Math.max(0, Math.round(a.eta_min - elapsedFor(a, now) / 60))} min to ${hubCode}` : '';
      edgeMarker(p.az, '#ff4fd8', [`${w.label || w.query}`, distAway, eta].filter(Boolean), true);
    }

    // caption in bottom-right corner (never collides with left-aligned dock or legend)
    if (W > 1060) {
      ctx.fillStyle = 'rgba(170,195,240,.46)'; ctx.font = `${Math.max(11, 13 * u)}px ${FF}`;
      ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(`Looking up · east is left${rot ? ` · rotated ${Math.round(rot)}°` : ''}`, W - 18, H - 12);
    }
  }

  function eventXY(ev) {
    const box = cv.getBoundingClientRect();
    let x = ev.clientX - box.left, y = ev.clientY - box.top;
    if (document.body.classList.contains('flip-x')) x = box.width - x;
    if (document.body.classList.contains('flip-y')) y = box.height - y;
    return { x, y };
  }
  function hitAt(ev) {
    const { x, y } = eventXY(ev);
    let best = null, bestD = 28;
    for (const h of hits) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d < Math.max(bestD, h.r) && (best == null || d < best.d)) best = { d, a: h.a };
    }
    return best && best.a;
  }
  cv.addEventListener('click', (ev) => { const a = hitAt(ev); if (a && onPick) onPick(a); });
  cv.addEventListener('mousemove', (ev) => { cv.style.cursor = hitAt(ev) ? 'pointer' : 'default'; });

  return {
    update(state, recv) { st = state; recvAt = recv; if (active) draw(performance.now()); },
    setRot(r) { rot = ((Number(r) || 0) % 360 + 360) % 360; if (active) draw(performance.now()); },
    setActive(on) { active = on; if (on) { resize(); draw(performance.now()); } },
    setRadius(mi) { radiusMi = Number(mi) || 25; if (active) draw(performance.now()); },
    setUnits(u) { units = M.normUnits(u); if (active) draw(performance.now()); },
    setSatellites(list) { satList = Array.isArray(list) ? list : []; satArcCache.clear(); if (active) draw(performance.now()); },
    setSelected(hx) { selectedHex = hx || null; if (!selectedHex) fullTrack = null; if (active) draw(performance.now()); },
    setFullTrack(tr) { fullTrack = tr || null; if (active) draw(performance.now()); },
    setFilter(fn) { filterFn = fn || null; if (active) draw(performance.now()); },
    setHighlight(az, el, label) { highlight = az != null ? { az, el, label, until: performance.now() + 4000 } : null; if (active) draw(performance.now()); },
    setOnPick(fn) { onPick = fn; },
    draw(now) { if (active) draw(now); },
  };
})();
