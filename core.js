/* core.js — oursin : algorithmes purs (segmentation, contour, symétrie, profil). Aucune dépendance DOM. */
(function (root) {
  'use strict';
  const O = {};

  /* ---------- Image ---------- */
  O.toGray = function (rgba, n) {
    const g = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
    return g;
  };

  O.boxBlur = function (src, w, h, r) {
    if (r <= 0) return src;
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    const pre = new Float64Array(Math.max(w, h) + 1);
    for (let y = 0; y < h; y++) {
      const o = y * w; pre[0] = 0;
      for (let x = 0; x < w; x++) pre[x + 1] = pre[x] + src[o + x];
      for (let x = 0; x < w; x++) {
        const lo = Math.max(0, x - r), hi = Math.min(w - 1, x + r);
        tmp[o + x] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
      }
    }
    for (let x = 0; x < w; x++) {
      pre[0] = 0;
      for (let y = 0; y < h; y++) pre[y + 1] = pre[y] + tmp[y * w + x];
      for (let y = 0; y < h; y++) {
        const lo = Math.max(0, y - r), hi = Math.min(h - 1, y + r);
        out[y * w + x] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
      }
    }
    return out;
  };

  O.otsu = function (g, n) {
    const hist = new Float64Array(256);
    for (let i = 0; i < n; i++) { let v = g[i] | 0; if (v < 0) v = 0; if (v > 255) v = 255; hist[v]++; }
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let wB = 0, sumB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue;
      const wF = n - wB; if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    return thr;
  };

  /* ---------- Morphologie binaire (carré, O(n) via sommes préfixes) ---------- */
  function morphPass(src, w, h, r, horiz, dil) {
    const out = new Uint8Array(w * h);
    const L = horiz ? w : h, M = horiz ? h : w;
    const pre = new Int32Array(L + 1);
    for (let m = 0; m < M; m++) {
      pre[0] = 0;
      for (let i = 0; i < L; i++) pre[i + 1] = pre[i] + src[horiz ? m * w + i : i * w + m];
      for (let i = 0; i < L; i++) {
        const lo = Math.max(0, i - r), hi = Math.min(L - 1, i + r);
        const cnt = pre[hi + 1] - pre[lo];
        const v = dil ? cnt > 0 : cnt === hi - lo + 1;
        out[horiz ? m * w + i : i * w + m] = v ? 1 : 0;
      }
    }
    return out;
  }
  const dilate = (m, w, h, r) => r <= 0 ? m : morphPass(morphPass(m, w, h, r, true, true), w, h, r, false, true);
  const erode = (m, w, h, r) => r <= 0 ? m : morphPass(morphPass(m, w, h, r, true, false), w, h, r, false, false);
  O.open = (m, w, h, r) => dilate(erode(m, w, h, r), w, h, r);
  O.close = (m, w, h, r) => erode(dilate(m, w, h, r), w, h, r);

  /* ---------- Composantes connexes ---------- */
  function labelComponents(mask, w, h) {
    const lab = new Int32Array(w * h), stack = new Int32Array(w * h), comps = [];
    let id = 0;
    for (let i = 0; i < w * h; i++) {
      if (!mask[i] || lab[i]) continue;
      id++; let sp = 0; stack[sp++] = i; lab[i] = id;
      let area = 0, touches = false;
      while (sp) {
        const p = stack[--sp], x = p % w, y = (p / w) | 0; area++;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = id; stack[sp++] = p - w; }
        if (y < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = id; stack[sp++] = p + w; }
      }
      comps.push({ id, area, touches });
    }
    return { lab, comps };
  }

  function fillHoles(mask, w, h) {
    const vis = new Uint8Array(w * h), stack = new Int32Array(w * h); let sp = 0;
    const push = (i) => { if (!mask[i] && !vis[i]) { vis[i] = 1; stack[sp++] = i; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p / w) | 0;
      if (x > 0) push(p - 1); if (x < w - 1) push(p + 1);
      if (y > 0) push(p - w); if (y < h - 1) push(p + w);
    }
    const out = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = (mask[i] || !vis[i]) ? 1 : 0;
    return out;
  }

  /* opts : thr, invert, openR, closeR, seed {x,y} | null. gray = image déjà floutée. */
  O.segment = function (gray, w, h, opts) {
    const n = w * h, raw = new Uint8Array(n);
    for (let i = 0; i < n; i++) raw[i] = opts.invert ? (gray[i] > opts.thr ? 1 : 0) : (gray[i] <= opts.thr ? 1 : 0);
    const m = O.open(raw, w, h, opts.openR);
    const { lab, comps } = labelComponents(m, w, h);
    if (!comps.length) return null;
    let id = 0;
    if (opts.seed) {
      const sx = Math.round(opts.seed.x), sy = Math.round(opts.seed.y);
      if (sx >= 0 && sy >= 0 && sx < w && sy < h) id = lab[sy * w + sx];
      if (!id) { // plus proche pixel de premier plan (R=90)
        let bd = 1e9; const R = 90;
        for (let y = Math.max(0, sy - R); y <= Math.min(h - 1, sy + R); y++)
          for (let x = Math.max(0, sx - R); x <= Math.min(w - 1, sx + R); x++) {
            const l = lab[y * w + x]; if (!l) continue;
            const d = (x - sx) * (x - sx) + (y - sy) * (y - sy);
            if (d < bd) { bd = d; id = l; }
          }
      }
    }
    if (!id) {
      let best = null;
      for (const c of comps) if (!c.touches && (!best || c.area > best.area)) best = c;
      if (!best) for (const c of comps) if (!best || c.area > best.area) best = c;
      id = best.id;
    }
    let sel = new Uint8Array(n);
    for (let i = 0; i < n; i++) sel[i] = lab[i] === id ? 1 : 0;
    sel = O.close(sel, w, h, opts.closeR);
    return fillHoles(sel, w, h);
  };

  /* ---------- Contour (Moore) ---------- */
  O.traceContour = function (mask, w, h) {
    let sx = -1, sy = -1;
    outer: for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { sx = x; sy = y; break outer; }
    if (sx < 0) return [];
    const dx = [1, 1, 0, -1, -1, -1, 0, 1], dy = [0, 1, 1, 1, 0, -1, -1, -1];
    const get = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
    const pts = [[sx, sy]];
    let cx = sx, cy = sy, bdir = 4, first = null, guard = 0;
    while (guard++ < w * h * 2) {
      let d = -1;
      for (let k = 1; k <= 8; k++) { const dd = (bdir + k) % 8; if (get(cx + dx[dd], cy + dy[dd])) { d = dd; break; } }
      if (d < 0) break;
      const nx = cx + dx[d], ny = cy + dy[d];
      if (!first) first = [nx, ny];
      else if (cx === sx && cy === sy && nx === first[0] && ny === first[1]) break;
      const pd = (d + 7) % 8, px = cx + dx[pd], py = cy + dy[pd];
      cx = nx; cy = ny;
      for (let e = 0; e < 8; e++) if (cx + dx[e] === px && cy + dy[e] === py) { bdir = e; break; }
      pts.push([cx, cy]);
    }
    if (pts.length > 1 && pts[pts.length - 1][0] === sx && pts[pts.length - 1][1] === sy) pts.pop();
    return pts;
  };

  O.smoothClosed = function (pts, k) {
    const n = pts.length; if (n < 2 * k + 2 || k <= 0) return pts;
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      let sx = 0, sy = 0;
      for (let j = -k; j <= k; j++) { const p = pts[(i + j + n) % n]; sx += p[0]; sy += p[1]; }
      out[i] = [sx / (2 * k + 1), sy / (2 * k + 1)];
    }
    return out;
  };

  O.convexHull = function (pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = []; for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    const up = []; for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    lo.pop(); up.pop(); return lo.concat(up);
  };

  O.fillPolygon = function (poly, w, h) {
    const mask = new Uint8Array(w * h), n = poly.length;
    for (let y = 0; y < h; y++) {
      const yc = y + 0.5, xs = [];
      for (let i = 0; i < n; i++) {
        const a = poly[i], b = poly[(i + 1) % n];
        if ((a[1] <= yc && b[1] > yc) || (b[1] <= yc && a[1] > yc)) xs.push(a[0] + (yc - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
      }
      xs.sort((u, v) => u - v);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, Math.ceil(xs[k] - 0.5)), x1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
        for (let x = x0; x <= x1; x++) mask[y * w + x] = 1;
      }
    }
    return mask;
  };


  /* Nettoyage polaire : rayon r(theta) depuis le centre, filtre médian circulaire (±halfDeg).
     Supprime les excroissances étroites (règle, ombre) et comble les encoches (bandes blanches au bord). */
  O.polarClean = function (mask, w, h, halfDeg) {
    const NA = 720, rmax = Math.hypot(w, h);
    const radii = (cx, cy) => {
      const r = new Float32Array(NA);
      for (let a = 0; a < NA; a++) {
        const th = a * 2 * Math.PI / NA, c = Math.cos(th), s = Math.sin(th);
        let found = 0;
        for (let d = rmax; d > 0; d -= 0.5) {
          const x = Math.round(cx + d * c), y = Math.round(cy + d * s);
          if (x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x]) { found = d; break; }
        }
        r[a] = found;
      }
      return r;
    };
    const smooth = (r, k) => {
      if (k <= 0) return r;
      const out = new Float32Array(NA), win = new Float32Array(2 * k + 1);
      for (let a = 0; a < NA; a++) {
        for (let j = -k; j <= k; j++) win[j + k] = r[(a + j + NA) % NA];
        out[a] = Float32Array.from(win).sort()[k];
      }
      return out;
    };
    const toPts = O.polarToPts;
    const centroid = (pts) => { let A = 0, sx = 0, sy = 0; const n = pts.length;
      for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n], cr = p[0] * q[1] - q[0] * p[1]; A += cr; sx += (p[0] + q[0]) * cr; sy += (p[1] + q[1]) * cr; }
      return A ? [sx / (3 * A), sy / (3 * A)] : [pts[0][0], pts[0][1]]; };
    const S = O.sampleMask(mask, w, h, 4000); if (!S) return null;
    let cx = S.cx, cy = S.cy, pts = null;
    const k = Math.round(halfDeg * NA / 360);
    for (let it = 0; it < 2; it++) { pts = toPts(smooth(radii(cx, cy), k), cx, cy); const c = centroid(pts); cx = c[0]; cy = c[1]; }
    return { pts, r: smooth(radii(cx, cy), k), cx, cy, NA };
  };


  /* Anti-ombre : recale chaque rayon sur le bord le plus net (plus fort gradient) dans une bande
     [r-band ; r+margin] autour du contour courant. L'ombre est diffuse, le bord du fossile est net. */
  O.snapEdges = function (P, gray, w, h, band, halfDeg, invert) {
    const NA = P.NA, r2 = new Float32Array(NA), at = (x, y) => {
      const xi = Math.min(w - 1, Math.max(0, Math.round(x))), yi = Math.min(h - 1, Math.max(0, Math.round(y)));
      return gray[yi * w + xi];
    };
    for (let a = 0; a < NA; a++) {
      const th = a * 2 * Math.PI / NA, c = Math.cos(th), s = Math.sin(th), r0 = P.r[a];
      let best = -1e9, br = r0;
      for (let r = Math.max(6, r0 - band); r <= r0 + 6; r += 1) {
        const out = (at(P.cx + (r + 3) * c, P.cy + (r + 3) * s) + at(P.cx + (r + 5) * c, P.cy + (r + 5) * s)) / 2;
        const inn = (at(P.cx + (r - 3) * c, P.cy + (r - 3) * s) + at(P.cx + (r - 5) * c, P.cy + (r - 5) * s)) / 2;
        const g = invert ? inn - out : out - inn;
        if (g > best) { best = g; br = r; }
      }
      r2[a] = best > 8 ? br : r0;
    }
    const k = Math.round(halfDeg * NA / 360), out = new Float32Array(NA), win = new Float32Array(2 * k + 1);
    for (let a = 0; a < NA; a++) {
      if (k <= 0) { out[a] = r2[a]; continue; }
      for (let j = -k; j <= k; j++) win[j + k] = r2[(a + j + NA) % NA];
      out[a] = Float32Array.from(win).sort()[k];
    }
    return { pts: O.polarToPts(out, P.cx, P.cy), r: out, cx: P.cx, cy: P.cy, NA };
  };

  O.polarToPts = function (r, cx, cy) {
    const NA = r.length;
    return Array.from(r, (v, a) => [cx + v * Math.cos(a * 2 * Math.PI / NA), cy + v * Math.sin(a * 2 * Math.PI / NA)]);
  };

  /* ---------- Symétrie ----------
     Convention : psi = 0 → axe y vertical, orienté vers le haut de l'image.
     u = (sin psi, -cos psi)  (direction de +y)   ;   xhat = (cos psi, sin psi) (direction de +x). */
  O.sampleMask = function (mask, w, h, maxN) {
    let n = 0, sx = 0, sy = 0;
    for (let y = 0; y < h; y++) { const o = y * w; for (let x = 0; x < w; x++) if (mask[o + x]) { n++; sx += x; sy += y; } }
    if (!n) return null;
    const stride = Math.max(1, Math.floor(Math.sqrt(n / maxN))), xs = [], ys = [];
    for (let y = 0; y < h; y += stride) for (let x = 0; x < w; x += stride) if (mask[y * w + x]) { xs.push(x); ys.push(y); }
    return { xs: Float32Array.from(xs), ys: Float32Array.from(ys), n: xs.length, cx: sx / n, cy: sy / n, area: n };
  };

  O.scoreAxis = function (S, mask, w, h, ax, ay, psi) {
    const nx = Math.cos(psi), ny = Math.sin(psi); let ins = 0;
    for (let k = 0; k < S.n; k++) {
      const px = S.xs[k], py = S.ys[k], d = (px - ax) * nx + (py - ay) * ny;
      const qx = Math.round(px - 2 * d * nx), qy = Math.round(py - 2 * d * ny);
      if (qx >= 0 && qy >= 0 && qx < w && qy < h && mask[qy * w + qx]) ins++;
    }
    return ins / S.n;
  };

  O.findAxes = function (mask, w, h) {
    const S = O.sampleMask(mask, w, h, 9000); if (!S) return { S: null, axes: [] };
    const cx = S.cx, cy = S.cy, R = Math.PI / 180, sc = new Float32Array(180);
    for (let i = 0; i < 180; i++) sc[i] = O.scoreAxis(S, mask, w, h, cx, cy, (i - 90) * R);
    const peaks = [];
    for (let i = 0; i < 180; i++) {
      let ok = true;
      for (let k = -6; k <= 6 && ok; k++) { if (!k) continue; const j = (i + k + 180) % 180; if (sc[j] > sc[i] || (sc[j] === sc[i] && k < 0)) ok = false; }
      if (ok && sc[i] > 0.6) peaks.push(i);
    }
    peaks.sort((a, b) => sc[b] - sc[a]);
    const axes = [];
    for (const i of peaks.slice(0, 3)) {
      const base = i - 90; let best = { s: -1, deg: base, off: 0 };
      const ev = (deg, off) => {
        const psi = deg * R, ax = cx + off * Math.cos(psi), ay = cy + off * Math.sin(psi);
        const s = O.scoreAxis(S, mask, w, h, ax, ay, psi);
        if (s > best.s) best = { s, deg, off };
      };
      for (let dd = -1.5; dd <= 1.5001; dd += 0.25) for (let off = -6; off <= 6; off += 1) ev(base + dd, off);
      const b1 = { deg: best.deg, off: best.off };
      for (let dd = -0.25; dd <= 0.2501; dd += 0.05) for (let off = -1; off <= 1.001; off += 0.25) ev(b1.deg + dd, b1.off + off);
      let psi = best.deg * R; if (psi > Math.PI / 2) psi -= Math.PI;
      axes.push({ bx: cx, by: cy, psi, off: best.off, score: best.s });
    }
    axes.sort((a, b) => b.score - a.score);
    return { S, axes };
  };

  /* Intersections du contour fermé avec l'axe (point A, angle psi). */
  O.axisCrossings = function (contour, A, psi) {
    const ux = Math.sin(psi), uy = -Math.cos(psi), nx = Math.cos(psi), ny = Math.sin(psi), n = contour.length, res = [];
    for (let i = 0; i < n; i++) {
      const p = contour[i], q = contour[(i + 1) % n];
      const sp = (p[0] - A[0]) * nx + (p[1] - A[1]) * ny, sq = (q[0] - A[0]) * nx + (q[1] - A[1]) * ny;
      if ((sp <= 0 && sq > 0) || (sp > 0 && sq <= 0)) {
        const f = sp / (sp - sq), X = p[0] + f * (q[0] - p[0]), Y = p[1] + f * (q[1] - p[1]);
        res.push({ i, f, x: X, y: Y, t: (X - A[0]) * ux + (Y - A[1]) * uy });
      }
    }
    return res;
  };

  /* Profil : origine O = intersection contour/axe du côté -y ; H = côté +y.
     A = demi-contour O→H par le côté x>0 ; B = H→O par le côté x<0. */
  O.buildProfile = function (contour, A, psi) {
    const cr = O.axisCrossings(contour, A, psi);
    if (cr.length < 2) return null;
    let lo = cr[0], hi = cr[0];
    for (const c of cr) { if (c.t < lo.t) lo = c; if (c.t > hi.t) hi = c; }
    if (lo === hi) return null;
    const ins = [{ c: lo, tag: 'O' }, { c: hi, tag: 'H' }].sort((a, b) => a.c.i - b.c.i || a.c.f - b.c.f);
    const pts = []; let iO = -1, iH = -1, k = 0;
    for (let i = 0; i < contour.length; i++) {
      pts.push(contour[i]);
      while (k < 2 && ins[k].c.i === i) {
        pts.push([ins[k].c.x, ins[k].c.y]);
        if (ins[k].tag === 'O') iO = pts.length - 1; else iH = pts.length - 1;
        k++;
      }
    }
    const len = pts.length;
    let arr = pts.slice(iO).concat(pts.slice(0, iO)), h = (iH - iO + len) % len;
    const xh = [Math.cos(psi), Math.sin(psi)], Op = arr[0], mid = arr[Math.floor(h / 2)];
    if ((mid[0] - Op[0]) * xh[0] + (mid[1] - Op[1]) * xh[1] < 0) {
      arr = [arr[0]].concat(arr.slice(1).reverse()); h = len - h;
    }
    return { O: arr[0], H: arr[h], A: arr.slice(0, h + 1), B: arr.slice(h).concat([arr[0]]), crossings: cr.length };
  };

  /* m intervalles → m+1 points équidistants en abscisse curviligne. */
  O.resample = function (poly, m) {
    const n = poly.length, cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]));
    const total = cum[n - 1], out = []; let s = 1;
    for (let j = 0; j <= m; j++) {
      const t = total * j / m;
      while (s < n - 1 && cum[s] < t) s++;
      const seg = cum[s] - cum[s - 1], f = seg > 0 ? (t - cum[s - 1]) / seg : 0;
      out.push([poly[s - 1][0] + f * (poly[s][0] - poly[s - 1][0]), poly[s - 1][1] + f * (poly[s][1] - poly[s - 1][1])]);
    }
    out[0] = poly[0].slice(); out[m] = poly[n - 1].slice();
    return out;
  };

  root.Oursin = O;
  if (typeof module !== 'undefined' && module.exports) module.exports = O;
})(typeof window !== 'undefined' ? window : globalThis);
