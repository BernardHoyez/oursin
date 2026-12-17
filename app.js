/* app.js — PWA « oursin » */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
  const O = window.Oursin, MAXW = 1000;
  const deg = (r) => r * 180 / Math.PI, rad = (d) => d * Math.PI / 180;
  const f = (x, d = 2) => Number(x).toFixed(d).replace('.', ',');
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  const S = {
    step: 1, img: null, W: 0, H: 0, blur: null, otsu: 128,
    calib: { pts: [], mm: 50 },
    seg: { thr: 128, invert: false, openR: 3, closeR: 35, polR: 20, snap: true, seed: null },
    mask: null, polar: null, contour: null, axisDirty: true,
    samples: null, cands: [], candIdx: 0, axis: null, prof: null, sym: 0,
    manual: { active: false, pts: [] },
    rows: [], validated: false, needFit: true
  };
  const v = { s: 1, tx: 0, ty: 0 };
  const viewer = $('#viewer'), wrap = $('#wrap'), cv = $('#cv'), ctx = cv.getContext('2d');
  const STEPS = ['Photo', 'Échelle', 'Contour', 'Axe', 'Résultat'];

  /* ---------- utilitaires ---------- */
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2600); }
  const calibOK = () => S.calib.pts.length === 2 && S.calib.mm > 0 && pxDist() > 5;
  const pxDist = () => S.calib.pts.length === 2 ? Math.hypot(S.calib.pts[0].x - S.calib.pts[1].x, S.calib.pts[0].y - S.calib.pts[1].y) : 0;
  const ppm = () => pxDist() / S.calib.mm;
  const axisPoint = (a) => [a.bx + a.off * Math.cos(a.psi), a.by + a.off * Math.sin(a.psi)];

  /* ---------- navigation ---------- */
  function canGo(n) {
    if (n === 1) return true;
    if (n === 2) return !!S.img;
    if (n === 3) return !!S.img && calibOK();
    if (n === 4) return !!S.contour && calibOK();
    if (n === 5) return !!S.prof && calibOK();
    return false;
  }
  function renderNav() {
    const nav = $('#steps'); if (!nav.children.length) {
      STEPS.forEach((t, i) => { const b = document.createElement('button'); b.textContent = (i + 1) + ' ' + t; b.onclick = () => go(i + 1); nav.appendChild(b); });
    }
    [...nav.children].forEach((b, i) => {
      b.classList.toggle('active', S.step === i + 1);
      b.classList.toggle('done', S.step > i + 1);
      b.disabled = !canGo(i + 1);
    });
    $('#prev').style.visibility = S.step > 1 ? 'visible' : 'hidden';
    $('#next').style.display = S.step >= 5 ? 'none' : '';
    $('#next').disabled = !canGo(S.step + 1);
  }
  function hintText() {
    return ({
      2: 'Touchez 2 graduations de la règle (ex. 0 et 5 cm)',
      3: 'Touchez le fossile · tirez les poignées jaunes pour retoucher',
      4: S.manual.active ? 'Touchez l\u2019origine puis le pôle opposé de l\u2019axe' : 'Axe rouge = axe y · vert = origine'
    })[S.step] || '';
  }
  function go(n) {
    if (!canGo(n)) return;
    S.step = n;
    $$('.step').forEach((e) => { e.hidden = +e.dataset.step !== n; });
    viewer.hidden = !(n >= 2 && n <= 4);
    $('#hint').textContent = hintText();
    if (n === 3 && !S.contour) runSeg();
    if (n === 4) enterAxis();
    if (n === 5) enterResult();
    renderNav();
    if (!viewer.hidden) requestAnimationFrame(() => { if (S.needFit) fitView(); draw(); });
  }
  $('#prev').onclick = () => go(S.step - 1);
  $('#next').onclick = () => go(S.step + 1);

  /* ---------- chargement photo ---------- */
  function loadImg(file) { return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = URL.createObjectURL(file); }); }
  $('#file').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try {
      let bmp; try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) { bmp = await loadImg(file); }
      const sw = bmp.width || bmp.naturalWidth, sh = bmp.height || bmp.naturalHeight, k = Math.min(1, MAXW / Math.max(sw, sh));
      const W = Math.round(sw * k), H = Math.round(sh * k);
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, W, H);
      const gray = O.toGray(g.getImageData(0, 0, W, H).data, W * H);
      S.img = c; S.W = W; S.H = H; S.blur = O.boxBlur(gray, W, H, 2); S.blur1 = O.boxBlur(gray, W, H, 1); S.otsu = O.otsu(S.blur, W * H);
      S.calib.pts = []; S.seg.seed = null; S.seg.thr = Math.max(20, S.otsu - 10);
      S.mask = S.polar = S.contour = S.axis = S.prof = null; S.axisDirty = true; S.manual = { active: false, pts: [] };
      S.needFit = true; S.validated = false;
      $('#fileInfo').textContent = `Photo chargée : ${sw}×${sh} px (traitée en ${W}×${H}).`;
      syncSegUI(); updateCalibUI(); go(2);
    } catch (err) { toast('Image illisible.'); }
  });

  /* ---------- vue : zoom / déplacement ---------- */
  function fitView() {
    const cw = wrap.clientWidth, ch = wrap.clientHeight; if (!cw || !ch || !S.W) return;
    v.s = Math.min(cw / S.W, ch / S.H) * 0.98; v.tx = (cw - S.W * v.s) / 2; v.ty = (ch - S.H * v.s) / 2; S.needFit = false;
  }
  let raf = 0; const requestDraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };
  new ResizeObserver(() => { if (viewer.hidden) return; if (S.needFit) fitView(); requestDraw(); }).observe(wrap);
  const zoomAt = (cx, cy, k) => { const ns = clamp(v.s * k, 0.1, 12), wx = (cx - v.tx) / v.s, wy = (cy - v.ty) / v.s; v.s = ns; v.tx = cx - wx * ns; v.ty = cy - wy * ns; requestDraw(); };
  $('#zin').onclick = () => zoomAt(wrap.clientWidth / 2, wrap.clientHeight / 2, 1.4);
  $('#zout').onclick = () => zoomAt(wrap.clientWidth / 2, wrap.clientHeight / 2, 1 / 1.4);
  $('#zfit').onclick = () => { fitView(); requestDraw(); };
  cv.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });

  /* poignées déplaçables selon l'étape */
  function getHandles() {
    if (S.step === 2) return S.calib.pts.map((p) => ({ x: p.x, y: p.y, set(x, y) { p.x = x; p.y = y; } }));
    if (S.step === 3 && S.polar) {
      const P = S.polar, hs = [];
      for (let a = 0; a < P.NA; a += 20) {
        const th = a * 2 * Math.PI / P.NA;
        hs.push({ x: P.cx + P.r[a] * Math.cos(th), y: P.cy + P.r[a] * Math.sin(th), a, set(x, y) { dragPolar(a, x, y); } });
      }
      return hs;
    }
    if (S.step === 4 && S.manual.active) return S.manual.pts.map((p) => ({ x: p.x, y: p.y, set(x, y) { p.x = x; p.y = y; } }));
    return [];
  }
  const toWork = (p) => ({ x: (p.x - v.tx) / v.s, y: (p.y - v.ty) / v.s });
  const ptrs = new Map(); let gesture = null;
  const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  cv.addEventListener('pointerdown', (e) => {
    cv.setPointerCapture(e.pointerId); const p = pos(e); ptrs.set(e.pointerId, { x: p.x, y: p.y });
    if (ptrs.size === 1) {
      let hit = null, bd = 24;
      for (const h of getHandles()) { const d = Math.hypot(h.x * v.s + v.tx - p.x, h.y * v.s + v.ty - p.y); if (d < bd) { bd = d; hit = h; } }
      gesture = hit ? { type: 'drag', h: hit } : { type: 'pan', moved: false, tx0: v.tx, ty0: v.ty, sx: p.x, sy: p.y };
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      gesture = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: v.s, wx: (cx - v.tx) / v.s, wy: (cy - v.ty) / v.s };
    }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return; const p = pos(e), rec = ptrs.get(e.pointerId); rec.x = p.x; rec.y = p.y;
    if (!gesture) return;
    if (gesture.type === 'drag') { const w = toWork(p); gesture.h.set(w.x, w.y); onHandleMoved(); requestDraw(); }
    else if (gesture.type === 'pan') {
      const dx = p.x - gesture.sx, dy = p.y - gesture.sy; if (Math.hypot(dx, dy) > 6) gesture.moved = true;
      if (gesture.moved) { v.tx = gesture.tx0 + dx; v.ty = gesture.ty0 + dy; requestDraw(); }
    } else if (gesture.type === 'pinch' && ptrs.size >= 2) {
      const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      v.s = clamp(gesture.s0 * d / gesture.d0, 0.1, 12); v.tx = cx - gesture.wx * v.s; v.ty = cy - gesture.wy * v.s; requestDraw();
    }
  });
  function endPtr(e) {
    if (!ptrs.has(e.pointerId)) return; const was = gesture, p = pos(e); ptrs.delete(e.pointerId);
    if (ptrs.size === 0) {
      if (was && was.type === 'pan' && !was.moved && e.type === 'pointerup') onTap(toWork(p));
      if (was && was.type === 'drag') onHandleDone();
      gesture = null;
    } else if (ptrs.size === 1) gesture = { type: 'none' };
  }
  cv.addEventListener('pointerup', endPtr); cv.addEventListener('pointercancel', endPtr);

  function onTap(w) {
    if (S.step === 2) {
      const P = S.calib.pts;
      if (P.length < 2) P.push({ x: w.x, y: w.y });
      else { const i = Math.hypot(P[0].x - w.x, P[0].y - w.y) < Math.hypot(P[1].x - w.x, P[1].y - w.y) ? 0 : 1; P[i] = { x: w.x, y: w.y }; }
      updateCalibUI();
    } else if (S.step === 3) { S.seg.seed = { x: w.x, y: w.y }; runSeg(); }
    else if (S.step === 4 && S.manual.active) {
      const P = S.manual.pts;
      if (P.length < 2) P.push({ x: w.x, y: w.y });
      else { const i = Math.hypot(P[0].x - w.x, P[0].y - w.y) < Math.hypot(P[1].x - w.x, P[1].y - w.y) ? 0 : 1; P[i] = { x: w.x, y: w.y }; }
      if (P.length === 2) applyManual();
    }
    requestDraw();
  }
  function onHandleMoved() {
    if (S.step === 2) updateCalibUI();
    else if (S.step === 3) refreshContourFromPolar();
    else if (S.step === 4 && S.manual.pts.length === 2) applyManual();
  }
  function onHandleDone() { if (S.step === 3) { S.axisDirty = true; renderNav(); } }

  /* ---------- étape 2 : échelle ---------- */
  function updateCalibUI() {
    const el = $('#calInfo');
    if (S.calib.pts.length < 2) el.textContent = S.calib.pts.length ? 'Un point placé — touchez la 2e graduation.' : 'Aucun point placé.';
    else if (!(S.calib.mm > 0)) el.textContent = 'Indiquez une distance réelle > 0.';
    else el.innerHTML = `Distance image : <b>${f(pxDist(), 1)} px</b> → échelle <b>${f(ppm(), 3)} px/mm</b> (${f(1 / ppm(), 4)} mm/px)`;
    renderNav(); requestDraw();
  }
  $('#calMm').addEventListener('input', (e) => { S.calib.mm = parseFloat(String(e.target.value).replace(',', '.')) || 0; updateCalibUI(); });
  $('#calReset').onclick = () => { S.calib.pts = []; updateCalibUI(); };

  /* ---------- étape 3 : segmentation ---------- */
  const segIds = { thr: 'thr', openR: 'openR', closeR: 'closeR', polR: 'polR' };
  function syncSegUI() {
    $('#thr').value = S.seg.thr; $('#thrV').textContent = S.seg.thr; $('#inv').checked = S.seg.invert; $('#snap').checked = S.seg.snap;
    $('#openR').value = S.seg.openR; $('#openV').textContent = S.seg.openR;
    $('#closeR').value = S.seg.closeR; $('#closeV').textContent = S.seg.closeR;
    $('#polR').value = S.seg.polR; $('#polV').textContent = S.seg.polR + '°';
  }
  let segT;
  const scheduleSeg = () => { clearTimeout(segT); segT = setTimeout(runSeg, 100); };
  Object.entries(segIds).forEach(([k, id]) => $('#' + id).addEventListener('input', (e) => {
    S.seg[k] = +e.target.value; syncSegUI(); scheduleSeg();
  }));
  $('#snap').addEventListener('change', (e) => { S.seg.snap = e.target.checked; runSeg(); });
  $('#inv').addEventListener('change', (e) => { S.seg.invert = e.target.checked; runSeg(); });
  $('#otsu').onclick = () => { S.seg.thr = Math.max(20, S.otsu - 10); syncSegUI(); runSeg(); };

  function runSeg() {
    if (!S.img) return;
    const o = S.seg;
    const mask = O.segment(S.blur, S.W, S.H, { thr: o.thr, invert: o.invert, openR: o.openR, closeR: o.closeR, seed: o.seed });
    let P = mask && O.polarClean(mask, S.W, S.H, o.polR);
    if (P && o.snap) P = O.snapEdges(P, S.blur1, S.W, S.H, 70, Math.max(8, Math.round(o.polR * 0.6)), o.invert);
    if (!P) { S.polar = S.contour = null; $('#segInfo').textContent = 'Aucun objet détecté — ajustez le seuil.'; renderNav(); requestDraw(); return; }
    S.polar = P; S.contour = P.pts; S.axisDirty = true; S.axis = S.prof = null; S.cands = []; S.manual = { active: false, pts: [] };
    S.validated = false; updateSegInfo(); renderNav(); requestDraw();
  }
  function dragPolar(a, x, y) {
    const P = S.polar, NA = P.NA, th = a * 2 * Math.PI / NA;
    const rn = Math.max(5, (x - P.cx) * Math.cos(th) + (y - P.cy) * Math.sin(th)), dr = rn - P.r[a], K = 30;
    if (!S.polarBase || S.polarBase.a !== a) S.polarBase = { a, r: Float32Array.from(P.r) };
    for (let j = -K; j <= K; j++) { const i = (a + j + NA) % NA; P.r[i] = S.polarBase.r[i] + dr * (0.5 + 0.5 * Math.cos(Math.PI * j / K)); }
  }
  function refreshContourFromPolar() { S.contour = S.polar.pts = O.polarToPts(S.polar.r, S.polar.cx, S.polar.cy); updateSegInfo(); }
  cv.addEventListener('pointerup', () => { S.polarBase = null; });
  function updateSegInfo() {
    const pts = S.contour; if (!pts) return;
    let A = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; A += p[0] * q[1] - q[0] * p[1]; }
    A = Math.abs(A) / 2; const k = calibOK() ? ppm() : 0;
    $('#segInfo').innerHTML = k ? `Surface du contour : <b>${f(A / (k * k), 0)} mm²</b> · ${pts.length} points` : `Surface : ${f(A, 0)} px²`;
  }

  /* ---------- étape 4 : axe ---------- */
  function enterAxis() {
    if (S.axisDirty || !S.axis) {
      S.mask = O.fillPolygon(S.contour, S.W, S.H);
      const r = O.findAxes(S.mask, S.W, S.H); S.samples = r.S; S.cands = r.axes; S.manual = { active: false, pts: [] };
      if (S.cands.length) selectCand(0); else { S.axis = S.prof = null; toast('Aucun axe automatique : pointez-le à la main.'); }
      S.axisDirty = false;
    }
    buildCandUI(); updateManualBtn(); $('#hint').textContent = hintText(); refreshAxis();
  }
  function buildCandUI() {
    const el = $('#cands'); el.innerHTML = '';
    S.cands.forEach((c, i) => {
      const b = document.createElement('button'); b.textContent = `Axe auto ${i + 1} (${f(c.score * 100, 1)} %)`; b.classList.toggle('on', i === S.candIdx && !S.manual.active);
      b.onclick = () => { S.manual = { active: false, pts: [] }; updateManualBtn(); selectCand(i); buildCandUI(); };
      el.appendChild(b);
    });
  }
  function selectCand(i) { S.candIdx = i; const c = S.cands[i]; setAxisBase({ bx: c.bx, by: c.by, psi: c.psi, off: c.off }); }
  function setAxisBase(a) {
    S.axis = { ...a }; const k = calibOK() ? ppm() : 1;
    const rot = $('#rot'); rot.min = deg(a.psi) - 10; rot.max = deg(a.psi) + 10; rot.value = deg(a.psi);
    const off = $('#off'), om = a.off / k, lim = Math.max(15, Math.abs(om) + 5); off.min = -lim; off.max = lim; off.value = om;
    refreshAxis();
  }
  function refreshAxis() {
    const a = S.axis; if (!a) { S.prof = null; $('#axInfo').textContent = 'Pas d\u2019axe.'; renderNav(); requestDraw(); return; }
    const A = axisPoint(a), k = ppm();
    $('#rotV').textContent = f(deg(a.psi), 2) + '°'; $('#offV').textContent = f(a.off / k, 2) + ' mm';
    S.sym = S.samples ? O.scoreAxis(S.samples, S.mask, S.W, S.H, A[0], A[1], a.psi) : 0;
    S.prof = O.buildProfile(S.contour, A, a.psi); S.validated = false;
    if (!S.prof) $('#axInfo').textContent = 'L\u2019axe ne coupe pas le contour deux fois : déplacez-le.';
    else {
      const L = Math.hypot(S.prof.H[0] - S.prof.O[0], S.prof.H[1] - S.prof.O[1]) / k;
      $('#axInfo').innerHTML = `Indice de symétrie : <b>${f(S.sym * 100, 1)} %</b> · longueur selon y : <b>${f(L, 2)} mm</b>` + (S.prof.crossings > 2 ? ` · <span style="color:var(--warn)">${S.prof.crossings} intersections (extrêmes retenues)</span>` : '');
    }
    renderNav(); requestDraw();
  }
  function applyManual() {
    const [p, q] = S.manual.pts, dx = q.x - p.x, dy = q.y - p.y, L = Math.hypot(dx, dy); if (L < 5) return;
    const ux = dx / L, uy = dy / L;
    setAxisBase({ bx: p.x, by: p.y, psi: Math.atan2(ux, -uy), off: 0 });
  }
  function updateManualBtn() { $('#manualBtn').classList.toggle('on', S.manual.active); }
  $('#manualBtn').onclick = () => { S.manual.active = !S.manual.active; S.manual.pts = []; updateManualBtn(); buildCandUI(); $('#hint').textContent = hintText(); requestDraw(); };
  $('#rot').addEventListener('input', (e) => { if (!S.axis) return; S.axis.psi = rad(+e.target.value); refreshAxis(); });
  $('#off').addEventListener('input', (e) => { if (!S.axis) return; S.axis.off = +e.target.value * ppm(); refreshAxis(); });
  $$('[data-nudge]').forEach((b) => b.onclick = () => {
    if (!S.axis) return; const [w, d] = b.dataset.nudge.split(':'), dv = parseFloat(d);
    if (w === 'rot') { S.axis.psi += rad(dv); $('#rot').value = deg(S.axis.psi); } else { S.axis.off += dv * ppm(); $('#off').value = S.axis.off / ppm(); }
    refreshAxis();
  });
  $('#flip').onclick = () => {
    if (!S.axis) return; const a = S.axis; a.psi = a.psi > 0 ? a.psi - Math.PI : a.psi + Math.PI; a.off = -a.off;
    S.manual = { active: false, pts: [] }; updateManualBtn(); buildCandUI(); setAxisBase(a);
  };

  /* ---------- étape 5 : résultat ---------- */
  const ui5 = { n: $('#nHalf'), half: $('#halfOnly'), loop: $('#closeLoop'), dec: $('#decSel'), name: $('#spName') };
  [ui5.n, ui5.half, ui5.loop].forEach((e) => e.addEventListener('input', () => { S.validated = false; $('#extra').hidden = true; updateResult(); }));
  function enterResult() { S.validated = false; $('#extra').hidden = true; requestAnimationFrame(updateResult); }
  function updateResult() {
    if (!S.prof || !S.axis) return;
    const k = ppm(), psi = S.axis.psi, ux = Math.sin(psi), uy = -Math.cos(psi), xx = Math.cos(psi), xy = Math.sin(psi), Op = S.prof.O;
    const conv = (p) => ({ x: ((p[0] - Op[0]) * xx + (p[1] - Op[1]) * xy) / k, y: ((p[0] - Op[0]) * ux + (p[1] - Op[1]) * uy) / k });
    const m = clamp(parseInt(ui5.n.value) || 50, 5, 400);
    const a = O.resample(S.prof.A, m), b = O.resample(S.prof.B, m);
    let pts = a.slice();
    if (!ui5.half.checked) { for (let i = 1; i < m; i++) pts.push(b[i]); if (ui5.loop.checked) pts.push(b[m]); }
    S.rows = pts.map(conv); S.rows[0] = { x: 0, y: 0 };
    let xmin = 1e9, xmax = -1e9;
    for (const p of S.contour) { const x = conv(p).x; xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); }
    S.metrics = { L: Math.hypot(S.prof.H[0] - Op[0], S.prof.H[1] - Op[1]) / k, W: xmax - xmin, xmin, xmax };
    $('#resInfo').innerHTML = `<b>${S.rows.length}</b> points · longueur y : <b>${f(S.metrics.L, 2)} mm</b> · largeur : <b>${f(S.metrics.W, 2)} mm</b> · symétrie : <b>${f(S.sym * 100, 1)} %</b>`;
    $('#tbody').innerHTML = S.rows.map((r, i) => `<tr><td>${i}</td><td>${f(r.x)}</td><td>${f(r.y)}</td></tr>`).join('');
    drawPlot();
  }
  function drawPlot() {
    const c = $('#plot'), rows = S.rows; if (!rows.length) return;
    const cssW = c.parentElement.clientWidth - 28 || 320, dpr = window.devicePixelRatio || 1, M = 38;
    let xmin = Math.min(0, ...rows.map((r) => r.x), S.metrics.xmin), xmax = Math.max(0, ...rows.map((r) => r.x), S.metrics.xmax);
    let ymin = Math.min(0, ...rows.map((r) => r.y)), ymax = Math.max(0, ...rows.map((r) => r.y));
    const pad = Math.max(xmax - xmin, ymax - ymin) * 0.04; xmin -= pad; xmax += pad; ymin -= pad; ymax += pad;
    let sc = (cssW - 2 * M) / (xmax - xmin); if ((ymax - ymin) * sc > 460) sc = 460 / (ymax - ymin);
    const cssH = (ymax - ymin) * sc + 2 * M, ox = (cssW - (xmax - xmin) * sc) / 2;
    c.style.height = cssH + 'px'; c.width = cssW * dpr; c.height = cssH * dpr;
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#fff'; g.fillRect(0, 0, cssW, cssH);
    const X = (x) => ox + (x - xmin) * sc, Y = (y) => cssH - M - (y - ymin) * sc;
    const range = Math.max(xmax - xmin, ymax - ymin), step = [1, 2, 5, 10, 20, 50, 100].find((s) => range / s <= 14) || 100;
    g.font = '11px system-ui'; g.lineWidth = 1;
    for (let x = Math.ceil(xmin / step) * step; x <= xmax; x += step) { g.strokeStyle = '#e3e8ea'; g.beginPath(); g.moveTo(X(x), Y(ymin)); g.lineTo(X(x), Y(ymax)); g.stroke(); g.fillStyle = '#556'; g.textAlign = 'center'; g.fillText(String(Math.round(x * 100) / 100), X(x), cssH - M + 14); }
    for (let y = Math.ceil(ymin / step) * step; y <= ymax; y += step) { g.strokeStyle = '#e3e8ea'; g.beginPath(); g.moveTo(X(xmin), Y(y)); g.lineTo(X(xmax), Y(y)); g.stroke(); g.fillStyle = '#556'; g.textAlign = 'right'; g.fillText(String(Math.round(y * 100) / 100), X(xmin) - 5, Y(y) + 4); }
    g.strokeStyle = '#334'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(X(xmin), Y(0)); g.lineTo(X(xmax), Y(0)); g.moveTo(X(0), Y(ymin)); g.lineTo(X(0), Y(ymax)); g.stroke();
    g.fillStyle = '#334'; g.textAlign = 'left'; g.fillText('x (mm)', X(xmax) - 36, Y(0) - 6); g.fillText('y (mm)', X(0) + 6, Y(ymax) + 10);
    g.strokeStyle = '#0a7d74'; g.lineWidth = 2; g.beginPath(); rows.forEach((r, i) => i ? g.lineTo(X(r.x), Y(r.y)) : g.moveTo(X(r.x), Y(r.y))); if (!ui5.half.checked) g.closePath(); g.stroke();
    g.fillStyle = '#0a7d74'; rows.forEach((r) => { g.beginPath(); g.arc(X(r.x), Y(r.y), 2.4, 0, 7); g.fill(); });
    g.fillStyle = '#2aa84a'; g.beginPath(); g.arc(X(0), Y(0), 5.5, 0, 7); g.fill();
    g.fillStyle = '#d9822b'; g.beginPath(); g.arc(X(0), Y(S.metrics.L), 4.5, 0, 7); g.fill();
    g.fillStyle = '#2aa84a'; g.textAlign = 'left'; g.fillText('O (0 ; 0)', X(0) + 8, Y(0) - 8);
  }
  window.addEventListener('resize', () => { if (S.step === 5) drawPlot(); });

  /* ---------- enregistrement ---------- */
  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const slug = (s) => (s || '').trim().replace(/[^\w\-]+/g, '_').slice(0, 40);
  const baseName = () => 'oursin_' + (slug(ui5.name.value) ? slug(ui5.name.value) + '_' : '') + (S.stamp || (S.stamp = stamp()));
  function csv() {
    const d = ui5.dec.value, fm = (x) => x.toFixed(2).replace('.', d);
    return '\ufeffn;x_mm;y_mm\r\n' + S.rows.map((r, i) => `${i};${fm(r.x)};${fm(r.y)}`).join('\r\n') + '\r\n';
  }
  function download(name, blob) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  const dlCsv = () => download(baseName() + '.csv', new Blob([csv()], { type: 'text/csv;charset=utf-8' }));
  $('#validate').onclick = () => { S.validated = true; S.stamp = stamp(); dlCsv(); $('#extra').hidden = false; toast('Contour validé — CSV enregistré (dossier Téléchargements).'); };
  $('#refuse').onclick = () => { S.validated = false; S.stamp = null; $('#extra').hidden = true; go(3); toast('Contour refusé — ajustez-le puis recommencez.'); };
  $('#dlCsv').onclick = dlCsv;
  $('#dlPng').onclick = () => $('#plot').toBlob((b) => b && download(baseName() + '.png', b), 'image/png');
  $('#dlJson').onclick = () => {
    const a = S.axis, k = ppm();
    const obj = { app: 'oursin', date: new Date().toISOString(), echantillon: ui5.name.value.trim(), echelle_px_par_mm: k, axe_y_inclinaison_deg: deg(a.psi), indice_symetrie: S.sym,
      longueur_y_mm: S.metrics.L, largeur_x_mm: S.metrics.W, origine: 'intersection contour / axe y', points: S.rows.map((r, i) => ({ n: i, x_mm: +r.x.toFixed(3), y_mm: +r.y.toFixed(3) })) };
    download(baseName() + '.json', new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' }));
  };

  /* ---------- dessin sur la photo ---------- */
  function draw() {
    const cw = wrap.clientWidth, ch = wrap.clientHeight; if (!cw || !ch) return;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height);
    if (!S.img) return;
    ctx.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * v.tx, dpr * v.ty); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(S.img, 0, 0);
    const px = 1 / v.s; ctx.lineJoin = 'round';
    const dot = (x, y, r, fill, stroke) => { ctx.beginPath(); ctx.arc(x, y, r * px, 0, 7); ctx.fillStyle = fill; ctx.fill(); if (stroke) { ctx.lineWidth = 1.5 * px; ctx.strokeStyle = stroke; ctx.stroke(); } };
    // échelle
    const cp = S.calib.pts;
    if (cp.length) {
      if (cp.length === 2) { ctx.beginPath(); ctx.moveTo(cp[0].x, cp[0].y); ctx.lineTo(cp[1].x, cp[1].y); ctx.lineWidth = 2 * px; ctx.strokeStyle = '#ffb020'; ctx.stroke();
        if (calibOK()) { ctx.font = `${14 * px}px system-ui`; ctx.fillStyle = '#ffb020'; ctx.fillText(f(S.calib.mm, 1) + ' mm', (cp[0].x + cp[1].x) / 2 + 8 * px, (cp[0].y + cp[1].y) / 2); } }
      cp.forEach((p) => dot(p.x, p.y, S.step === 2 ? 8 : 4, '#ffb020', '#000'));
    }
    // contour
    if (S.step >= 3 && S.contour) {
      ctx.beginPath(); S.contour.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath();
      ctx.lineWidth = 2.2 * px; ctx.strokeStyle = '#19e6ff'; ctx.stroke();
    }
    if (S.step === 3) {
      if (S.seg.seed) { const s = S.seg.seed; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * px; ctx.beginPath(); ctx.moveTo(s.x - 9 * px, s.y); ctx.lineTo(s.x + 9 * px, s.y); ctx.moveTo(s.x, s.y - 9 * px); ctx.lineTo(s.x, s.y + 9 * px); ctx.stroke(); }
      getHandles().forEach((h) => dot(h.x, h.y, 6, '#ffe14d', '#000'));
    }
    // axe
    if (S.step === 4 && S.axis) {
      const a = S.axis, A = axisPoint(a), ux = Math.sin(a.psi), uy = -Math.cos(a.psi), xx = Math.cos(a.psi), xy = Math.sin(a.psi);
      if (S.prof) {
        const O0 = S.prof.O, H0 = S.prof.H, ext = 40 * px;
        ctx.beginPath(); ctx.moveTo(O0[0] - ux * ext, O0[1] - uy * ext); ctx.lineTo(H0[0] + ux * ext, H0[1] + uy * ext);
        ctx.lineWidth = 2 * px; ctx.strokeStyle = '#ff3b3b'; ctx.setLineDash([8 * px, 5 * px]); ctx.stroke(); ctx.setLineDash([]);
        const L = Math.min(110 * px, Math.hypot(H0[0] - O0[0], H0[1] - O0[1]) * 0.35);
        const arrow = (dx, dy, col, lab) => { const x1 = O0[0] + dx * L, y1 = O0[1] + dy * L; ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 3 * px; ctx.beginPath(); ctx.moveTo(O0[0], O0[1]); ctx.lineTo(x1, y1); ctx.stroke();
          const hx = -dy, hy = dx, s = 9 * px; ctx.beginPath(); ctx.moveTo(x1 + dx * s, y1 + dy * s); ctx.lineTo(x1 - dx * s + hx * s * 0.6, y1 - dy * s + hy * s * 0.6); ctx.lineTo(x1 - dx * s - hx * s * 0.6, y1 - dy * s - hy * s * 0.6); ctx.fill();
          ctx.font = `bold ${16 * px}px system-ui`; ctx.fillText(lab, x1 + dx * 14 * px + hx * 4 * px, y1 + dy * 14 * px + hy * 4 * px); };
        arrow(ux, uy, '#ffcc33', 'y'); arrow(xx, xy, '#33ddff', 'x');
        dot(O0[0], O0[1], 8, '#2fe06a', '#000'); dot(H0[0], H0[1], 5, '#ff9a2e', '#000');
      } else { dot(A[0], A[1], 5, '#ff3b3b', '#000'); }
    }
    if (S.step === 4 && S.manual.active) S.manual.pts.forEach((p, i) => dot(p.x, p.y, 9, i ? '#ff9a2e' : '#2fe06a', '#000'));
  }

  /* ---------- démarrage ---------- */
  syncSegUI(); renderNav(); go(1);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
