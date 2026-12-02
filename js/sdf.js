// Motore della gelatina: tutto passa da un campo di distanza con segno (negativo dentro, in mm).
// 1) la forma di partenza (libreria o modello caricato) diventa una griglia di distanze;
// 2) la griglia si sfoca (spigoli tondi, parti sottili che si sciolgono) e si gonfia un po';
// 3) la gelatina "si siede": si allarga in basso e si abbassa;
// 4) taglio piatto sotto, poi la faccina in rilievo o incisa sul davanti (davanti = -Y);
// 5) manifold.levelSet trasforma il campo in una mesh chiusa, pronta da stampare.
// Niente DOM e niente three: gira nel worker e in node per i test.

export const QUALITY = { anteprima: 34, bozza: 80, normale: 115, fine: 150 };
const FRAMES = 8;            // fotogrammi della trasformazione
const COARSE_RES = 36;       // risoluzione dei fotogrammi

// ---------------------------------------------------------------- utilità
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const len2 = (x, y) => Math.sqrt(x * x + y * y);
const len3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
export function smin(a, b, k) {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b + (a - b) * h - k * h * (1 - h);
}
const sdSphere = (x, y, z, r) => len3(x, y, z) - r;
function sdEllipsoid(x, y, z, a, b, c) {
  const k0 = len3(x / a, y / b, z / c), k1 = len3(x / (a * a), y / (b * b), z / (c * c));
  return k1 === 0 ? -Math.min(a, b, c) : (k0 * (k0 - 1)) / k1;
}
function sdBox(x, y, z, bx, by, bz, r = 0) {
  const qx = Math.abs(x) - bx + r, qy = Math.abs(y) - by + r, qz = Math.abs(z) - bz + r;
  return len3(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
}
// cilindro con asse lungo a (raggio r, mezza altezza h): passare (radiale1, radiale2, assiale)
function sdCyl(p, q, a, r, h) {
  const dx = len2(p, q) - r, dz = Math.abs(a) - h;
  return Math.min(Math.max(dx, dz), 0) + len2(Math.max(dx, 0), Math.max(dz, 0));
}
// estrusione di una forma 2D di spessore 2h
function extrude(d2, y, h) {
  const wy = Math.abs(y) - h;
  return Math.min(Math.max(d2, wy), 0) + len2(Math.max(d2, 0), Math.max(wy, 0));
}
function sdStar5(px, py, r, rf) {
  const k1x = 0.809016994375, k1y = -0.587785252292, k2x = -k1x, k2y = k1y;
  px = Math.abs(px);
  let d = 2 * Math.max(k1x * px + k1y * py, 0); px -= d * k1x; py -= d * k1y;
  d = 2 * Math.max(k2x * px + k2y * py, 0); px -= d * k2x; py -= d * k2y;
  px = Math.abs(px); py -= r;
  const bax = rf * -k1y, bay = rf * k1x - 1;
  const h = clamp((px * bax + py * bay) / (bax * bax + bay * bay), 0, r);
  return len2(px - bax * h, py - bay * h) * Math.sign(py * bax - px * bay);
}
function sdHeart(px, py) {
  px = Math.abs(px);
  if (py + px > 1) return len2(px - 0.25, py - 0.75) - Math.SQRT2 / 4;
  const a = px * px + (py - 1) * (py - 1);
  const m = 0.5 * Math.max(px + py, 0);
  const b = (px - m) * (px - m) + (py - m) * (py - m);
  return Math.sqrt(Math.min(a, b)) * Math.sign(px - py);
}

// ---------------------------------------------------------------- libreria di forme
// Unità arbitrarie, Z in alto, base a z=0, davanti verso -Y. Poi si scalano alla misura scelta.
// ---- Lui: corpo fatto di pezzi morbidi fusi insieme. Una posa = un elenco di pezzi.
//   { t: 'e', c, r: [a, b, c], k }      ellissoide (pancia, lobi, bozzi)
//   { t: 'c', a, b, r, r2, k }           capsula da a (spalla) a b (mano), raggio da r a r2 (braccine)
// k = morbidezza dell'attacco al resto. Misure in unità: la posa "base" è larga 1,32.
function sdCapsule(x, y, z, a, b, ra, rb) {
  const px = x - a[0], py = y - a[1], pz = z - a[2], bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2];
  const h = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz || 1), 0, 1);
  return len3(px - bx * h, py - by * h, pz - bz * h) - (ra + (rb - ra) * h);
}
const E = (c, r, k = 0.12) => ({ t: 'e', c, r, k });
const C = (a, b, r = 0.09, r2 = 0.08, k = 0.08) => ({ t: 'c', a, b, r, r2, k });
const pair = (f) => [f(-1), f(1)];
const lobes = (dx = 0.18, z = 0.5, r = 0.16, y = -0.02) => pair((s) => E([s * dx, y, z], [r, r, r]));
const arms = (a, b, r, r2) => pair((s) => C([s * a[0], a[1], a[2]], [s * b[0], b[1], b[2]], r, r2));
const BODY = E([0, 0, 0.27], [0.5, 0.4, 0.3], 0);
export const POSES = {
  base: { name: 'Base', parts: [BODY, ...lobes(), ...arms([0.34, -0.03, 0.2], [0.56, -0.05, 0.15])] },
  saluto: { name: 'Saluto', parts: [BODY, ...lobes(), C([-0.34, -0.03, 0.2], [-0.56, -0.05, 0.15]), C([0.33, -0.03, 0.3], [0.5, -0.08, 0.62], 0.085, 0.095)] },
  evviva: { name: 'Evviva', parts: [BODY, ...lobes(), ...arms([0.32, -0.03, 0.32], [0.52, -0.06, 0.66], 0.085, 0.095)] },
  abbraccio: { name: 'Abbraccio', parts: [BODY, ...lobes(), ...arms([0.3, -0.12, 0.22], [0.15, -0.44, 0.2], 0.09, 0.085)] },
  seduto: { name: 'Seduto', parts: [E([0, 0, 0.22], [0.56, 0.45, 0.24], 0), ...lobes(0.2, 0.42, 0.15), ...arms([0.38, -0.05, 0.14], [0.56, -0.12, 0.06], 0.085, 0.075)] },
  torre: { name: 'Allungato', parts: [E([0, 0, 0.45], [0.34, 0.32, 0.45], 0), ...lobes(0.13, 0.88, 0.13), ...arms([0.27, -0.03, 0.45], [0.47, -0.05, 0.38], 0.08, 0.07)] },
  pozza: { name: 'Sciolto', parts: [E([0, 0, 0.1], [0.72, 0.56, 0.14], 0), ...lobes(0.2, 0.2, 0.11), ...arms([0.5, 0, 0.08], [0.8, -0.06, 0.05], 0.075, 0.065)] },
  inclinato: { name: 'Inclinato', parts: [E([0.06, 0, 0.27], [0.5, 0.4, 0.3], 0), E([-0.03, -0.02, 0.5], [0.16, 0.16, 0.16]), E([0.33, -0.02, 0.48], [0.16, 0.16, 0.16]), C([-0.3, -0.03, 0.2], [-0.52, -0.05, 0.22]), C([0.4, -0.03, 0.18], [0.6, -0.05, 0.08])] },
  giu: { name: 'Giù di morale', parts: [E([0, 0, 0.25], [0.52, 0.42, 0.27], 0), ...lobes(0.24, 0.4, 0.14), ...arms([0.4, -0.03, 0.18], [0.5, -0.1, 0.04], 0.08, 0.075)] },
};
const LUI_REF = 1.32;

export function blobF(parts) {
  return (x, y, z) => {
    let d = Infinity;
    for (const p of parts) {
      const e = p.t === 'c'
        ? sdCapsule(x, y, z, p.a, p.b, p.r, p.r2)
        : sdEllipsoid(x - p.c[0], y - p.c[1], z - p.c[2], p.r[0], p.r[1], p.r[2]);
      d = d === Infinity ? e : p.k > 0 ? smin(d, e, p.k) : Math.min(d, e);
    }
    return Math.max(d, 0.02 - z);
  };
}
export function blobShape(parts) {
  const b = [Infinity, Infinity, 0, -Infinity, -Infinity, -Infinity];
  const grow = (q, r) => { for (let i = 0; i < 3; i++) { b[i] = Math.min(b[i], q[i] - r[i]); b[i + 3] = Math.max(b[i + 3], q[i] + r[i]); } };
  for (const p of parts) {
    if (p.t === 'c') { const r = Math.max(p.r, p.r2); grow(p.a, [r, r, r]); grow(p.b, [r, r, r]); } else grow(p.c, p.r);
  }
  for (let i = 0; i < 6; i++) b[i] += i < 3 ? -0.06 : 0.06;
  b[2] = 0;
  return { name: 'Lui', bounds: b, ref: LUI_REF, f: blobF(parts) };
}

export const SHAPES = {
  blob: blobShape(POSES.base.parts),
  tazza: {
    name: 'Tazza', bounds: [-0.32, -0.32, 0, 0.6, 0.32, 0.66],
    f(x, y, z) {
      const outer = sdCyl(x, y, z - 0.32, 0.3, 0.32);
      const inner = sdCyl(x, y, z - 0.42, 0.245, 0.36);
      let d = Math.max(outer, -inner);
      const handle = Math.max(len2(len2(x - 0.33, z - 0.33) - 0.16, y) - 0.045, 0.27 - x);
      return Math.min(d, handle);
    },
  },
  casetta: {
    name: 'Casetta', bounds: [-0.38, -0.32, 0, 0.38, 0.32, 0.8],
    f(x, y, z) {
      let d = sdBox(x, y, z - 0.21, 0.3, 0.25, 0.21);
      const roof = Math.max(0.664 * Math.abs(x) + 0.747 * (z - 0.74), 0.38 - z, Math.abs(y) - 0.3);
      d = Math.min(d, roof);
      d = Math.min(d, sdBox(x - 0.17, y - 0.08, z - 0.63, 0.05, 0.05, 0.13));
      d = Math.max(d, -sdBox(x, y + 0.27, z - 0.12, 0.075, 0.05, 0.12));
      d = Math.max(d, -sdBox(Math.abs(x) - 0.19, y + 0.27, z - 0.27, 0.05, 0.04, 0.05));
      return d;
    },
  },
  stella: {
    name: 'Stella', bounds: [-0.5, -0.14, 0, 0.5, 0.14, 0.95],
    f(x, y, z) { return extrude(sdStar5(x, z - 0.5, 0.5, 0.45), y, 0.11) - 0.03; },
  },
  cuore: {
    name: 'Cuore', bounds: [-0.42, -0.16, 0, 0.42, 0.16, 0.72],
    f(x, y, z) { const s = 0.66; return extrude(sdHeart(x / s, z / s) * s, y, 0.12) - 0.03; },
  },
  macchinina: {
    name: 'Macchinina', bounds: [-0.5, -0.27, 0, 0.5, 0.27, 0.48],
    f(x, y, z) {
      let d = sdBox(x, y, z - 0.21, 0.46, 0.2, 0.1, 0.06);
      d = Math.min(d, sdBox(x + 0.05, y, z - 0.35, 0.22, 0.17, 0.1, 0.07));
      d = Math.min(d, sdCyl(Math.abs(x) - 0.27, z - 0.11, Math.abs(y) - 0.2, 0.11, 0.05));
      return d;
    },
  },
  sedia: {
    name: 'Sedia', bounds: [-0.27, -0.27, 0, 0.27, 0.27, 1.05],
    f(x, y, z) {
      let d = sdBox(x, y, z - 0.42, 0.25, 0.25, 0.035);
      d = Math.min(d, sdBox(Math.abs(x) - 0.2, Math.abs(y) - 0.2, z - 0.21, 0.035, 0.035, 0.21));
      d = Math.min(d, sdBox(x, y - 0.215, z - 0.74, 0.25, 0.035, 0.3));
      return d;
    },
  },
  papera: {
    name: 'Papera', bounds: [-0.36, -0.55, 0, 0.36, 0.55, 0.8], faceAlt: 0.8, faceDim: 0.6,
    f(x, y, z) {
      let d = sdEllipsoid(x, y - 0.08, z - 0.24, 0.33, 0.42, 0.24);
      d = smin(d, sdSphere(x, y + 0.2, z - 0.57, 0.2), 0.1);
      d = smin(d, sdEllipsoid(x, y + 0.42, z - 0.54, 0.1, 0.12, 0.045), 0.03);
      d = smin(d, sdEllipsoid(x, y - 0.46, z - 0.38, 0.09, 0.1, 0.13), 0.08);
      return Math.max(d, 0.02 - z);
    },
  },
  fungo: {
    name: 'Fungo', bounds: [-0.46, -0.46, 0, 0.46, 0.46, 0.76],
    f(x, y, z) {
      const stem = sdCyl(x, y, z - 0.23, 0.15, 0.23) - 0.02;
      const cap = Math.max(sdEllipsoid(x, y, z - 0.42, 0.45, 0.45, 0.32), 0.42 - z);
      return Math.max(smin(stem, cap, 0.05), -z);
    },
  },
};

// ---------------------------------------------------------------- griglie
export function makeGrid(min, max, cell) {
  const nx = Math.ceil((max[0] - min[0]) / cell) + 1;
  const ny = Math.ceil((max[1] - min[1]) / cell) + 1;
  const nz = Math.ceil((max[2] - min[2]) / cell) + 1;
  return { nx, ny, nz, ox: min[0], oy: min[1], oz: min[2], cell, data: new Float32Array(nx * ny * nz) };
}

export function fillGrid(g, f) {
  const { nx, ny, nz, ox, oy, oz, cell, data } = g;
  let n = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    data[n++] = f(ox + i * cell, oy + j * cell, oz + k * cell);
  return g;
}

// lettura trilineare; fuori dalla griglia si aggiunge la distanza dal bordo
export function sample(g, x, y, z) {
  const { nx, ny, nz, cell, data } = g;
  let fx = (x - g.ox) / cell, fy = (y - g.oy) / cell, fz = (z - g.oz) / cell;
  let ex = 0, ey = 0, ez = 0;
  if (fx < 0) { ex = -fx; fx = 0; } else if (fx > nx - 1) { ex = fx - nx + 1; fx = nx - 1; }
  if (fy < 0) { ey = -fy; fy = 0; } else if (fy > ny - 1) { ey = fy - ny + 1; fy = ny - 1; }
  if (fz < 0) { ez = -fz; fz = 0; } else if (fz > nz - 1) { ez = fz - nz + 1; fz = nz - 1; }
  let i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
  if (i > nx - 2) i = nx - 2; if (j > ny - 2) j = ny - 2; if (k > nz - 2) k = nz - 2;
  const tx = fx - i, ty = fy - j, tz = fz - k;
  const sx = 1, sy = nx, sz = nx * ny;
  const b = i + nx * (j + ny * k);
  const c00 = data[b] + (data[b + sx] - data[b]) * tx;
  const c10 = data[b + sy] + (data[b + sy + sx] - data[b + sy]) * tx;
  const c01 = data[b + sz] + (data[b + sz + sx] - data[b + sz]) * tx;
  const c11 = data[b + sz + sy] + (data[b + sz + sy + sx] - data[b + sz + sy]) * tx;
  const c0 = c00 + (c10 - c00) * ty, c1 = c01 + (c11 - c01) * ty;
  const v = c0 + (c1 - c0) * tz;
  return ex || ey || ez ? v + len3(ex, ey, ez) * cell : v;
}

// sfocatura gaussiana separabile (bordi replicati)
export function blur(g, sigmaCells) {
  const out = { ...g, data: Float32Array.from(g.data) };
  if (sigmaCells < 0.35) return out;
  const R = Math.ceil(3 * sigmaCells);
  const w = new Float32Array(2 * R + 1);
  let s = 0;
  for (let t = -R; t <= R; t++) s += (w[t + R] = Math.exp(-(t * t) / (2 * sigmaCells * sigmaCells)));
  for (let t = 0; t < w.length; t++) w[t] /= s;
  const { nx, ny, nz } = g;
  let a = out.data, b = new Float32Array(a.length);
  const pass = (n, stride, outer) => {
    const line = new Float32Array(n + 2 * R);
    for (const base of outer) {
      for (let i = 0; i < n; i++) line[i + R] = a[base + i * stride];
      for (let i = 0; i < R; i++) { line[i] = line[R]; line[n + R + i] = line[n + R - 1]; }
      for (let i = 0; i < n; i++) {
        let acc = 0;
        for (let t = 0; t <= 2 * R; t++) acc += w[t] * line[i + t];
        b[base + i * stride] = acc;
      }
    }
    const tmp = a; a = b; b = tmp;
  };
  function* bases(axis) {
    if (axis === 0) { for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) yield nx * (j + ny * k); }
    else if (axis === 1) { for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) yield i + nx * ny * k; }
    else { for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) yield i + nx * j; }
  }
  pass(nx, 1, bases(0));
  pass(ny, nx, bases(1));
  pass(nz, nx * ny, bases(2));
  out.data = a;
  return out;
}

// ---------------------------------------------------------------- da mesh a distanze
// Dentro/fuori con il numero di avvolgimento lungo colonne verticali (regge anche pezzi sovrapposti),
// poi trasformata di distanza esatta (Felzenszwalb) in entrambi i versi.
export function meshToGrid(pos, g) {
  const { nx, ny, nz, ox, oy, oz, cell } = g;
  const hitsZ = new Array(nx * ny), hitsS = new Array(nx * ny);
  const jx = 1.37e-4 * cell, jy = 2.71e-4 * cell; // spostamento minimo: evita colonne esattamente su spigoli
  for (let t = 0; t < pos.length; t += 9) {
    const ax = pos[t], ay = pos[t + 1], az = pos[t + 2];
    const bx = pos[t + 3], by = pos[t + 4], bz = pos[t + 5];
    const cx = pos[t + 6], cy = pos[t + 7], cz = pos[t + 8];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); // = 2 * area con segno = nz
    if (Math.abs(area) < 1e-12) continue;
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - ox - jx) / cell));
    const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - ox - jx) / cell));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - oy - jy) / cell));
    const j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - oy - jy) / cell));
    const sgn = area > 0 ? -1 : 1; // normale verso l'alto = si esce
    for (let j = j0; j <= j1; j++) {
      const py = oy + j * cell + jy;
      for (let i = i0; i <= i1; i++) {
        const px = ox + i * cell + jx;
        const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * az + w1 * bz + w2 * cz;
        const c = i + nx * j;
        if (!hitsZ[c]) { hitsZ[c] = []; hitsS[c] = []; }
        hitsZ[c].push(z); hitsS[c].push(sgn);
      }
    }
  }
  const inside = new Uint8Array(nx * ny * nz);
  const layer = nx * ny;
  for (let c = 0; c < layer; c++) {
    const hz = hitsZ[c];
    if (!hz) continue;
    const order = hz.map((_, i) => i).sort((p, q) => hz[p] - hz[q]);
    let wind = 0, h = 0;
    for (let k = 0; k < nz; k++) {
      const z = oz + k * cell;
      while (h < order.length && hz[order[h]] < z) wind += hitsS[c][order[h++]];
      if (wind > 0) inside[c + layer * k] = 1;
    }
  }
  const dOut = edt(inside, g, 1), dIn = edt(inside, g, 0);
  const data = g.data;
  for (let n = 0; n < data.length; n++)
    data[n] = (inside[n] ? -(Math.sqrt(dIn[n]) - 0.5) : Math.sqrt(dOut[n]) - 0.5) * cell;
  return g;
}

// distanza al quadrato (in celle) dalle celle con mask == feature
function edt(mask, g, feature) {
  const { nx, ny, nz } = g;
  const INF = 1e20;
  const d = new Float64Array(mask.length);
  for (let n = 0; n < d.length; n++) d[n] = mask[n] === feature ? 0 : INF;
  const maxN = Math.max(nx, ny, nz);
  const f = new Float64Array(maxN), out = new Float64Array(maxN), v = new Int32Array(maxN), zz = new Float64Array(maxN + 1);
  const line = (base, stride, n) => {
    for (let q = 0; q < n; q++) f[q] = d[base + q * stride];
    let k = 0; v[0] = 0; zz[0] = -INF; zz[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= zz[k]) { k--; s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; zz[k] = s; zz[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (zz[k + 1] < q) k++; out[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
    for (let q = 0; q < n; q++) d[base + q * stride] = out[q];
  };
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) line(nx * (j + ny * k), 1, nx);
  for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) line(i + nx * ny * k, nx, ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) line(i + nx * j, nx * ny, nz);
  return d;
}

// ---------------------------------------------------------------- faccina
// Primitive 2D in unità di larghezza della faccia (W): u a destra, v in alto, centro (0,0).
// Le stesse primitive diventano la sagoma esatta per manifold (build.js) e l'anteprima quando la trascini.
const strokeOf = (fn, a, b, n = 24) => Array.from({ length: n + 1 }, (_, i) => { const x = a + ((b - a) * i) / n; return [x, fn(x)]; });
const arcOf = (cx, cy, r, n = 16) => Array.from({ length: n + 1 }, (_, i) => { const a = (Math.PI * i) / n; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
export const EXPRESSIONS = ['felice', 'sorpreso', 'assonnato', 'triste'];
export const FACE_BOX = { u: 0.5, vLo: -0.3, vHi: 0.26 }; // ingombro della faccina in unità W

// Proporzioni prese dal buddy ESP32 (schermo 240 px): occhi a ±64 px, raggio 8, a quota 104; bocca larga ±80 px
// a quota 140 che scende di 15 px al centro e alza le punte (MOUTH_TIP 0,5). Qui 1 W = 235 px, centro a quota 130.
const PX = 1 / 235, CY = 130;
const mouthOf = (curve, drop = 0, half = 80) => strokeOf((x) => {
  const u = x / (half * PX), u2 = u * u, u8 = u2 * u2 * u2 * u2;
  return (CY - (140 + drop + 15 * curve * ((1 - u2) - 0.5 * u8))) * PX;
}, -half * PX, half * PX, 32);
export function facePrims(expr, t) {
  const ex = 64 * PX, ey = (CY - 104) * PX, er = 8 * PX;
  const eyes = (f) => [f(-ex), f(ex)];
  switch (expr) {
    case 'sorpreso': return [...eyes((x) => ({ type: 'ellipse', c: [x, ey], r: [er * 0.85, er * 2.1] })), { type: 'ring', c: [0, (CY - 150) * PX], r: 13 * PX, t }];
    case 'assonnato': return [...eyes((x) => ({ type: 'stroke', pts: strokeOf((u) => ey + 4 * PX * (1 - ((u - x) / (11 * PX)) ** 2), x - 11 * PX, x + 11 * PX, 12), t })), { type: 'stroke', pts: mouthOf(0.5, 0, 60), t }];
    case 'triste': return [...eyes((x) => ({ type: 'circle', c: [x, (CY - 112) * PX], r: er * 1.15 })), { type: 'stroke', pts: mouthOf(-0.95, 8), t }];
    default: return [...eyes((x) => ({ type: 'circle', c: [x, ey], r: er })), { type: 'stroke', pts: mouthOf(1), t }];
  }
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const h = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return len2(px - ax - dx * h, py - ay - dy * h);
}
// distanza 2D dalle primitive (negativa dentro), in unità W
export function primsDist(prims, u, v) {
  let d = Infinity;
  for (const p of prims) {
    let e;
    if (p.type === 'circle') e = len2(u - p.c[0], v - p.c[1]) - p.r;
    else if (p.type === 'ellipse') e = (len2((u - p.c[0]) / p.r[0], (v - p.c[1]) / p.r[1]) - 1) * Math.min(p.r[0], p.r[1]);
    else if (p.type === 'ring') e = Math.abs(len2(u - p.c[0], v - p.c[1]) - p.r) - p.t;
    else {
      e = Infinity;
      for (let i = 0; i + 1 < p.pts.length; i++) e = Math.min(e, segDist(u, v, p.pts[i][0], p.pts[i][1], p.pts[i + 1][0], p.pts[i + 1][1]));
      e -= p.t;
    }
    if (e < d) d = e;
  }
  return d;
}

// immagine a 8 bit della faccina (distanza codificata) per l'anteprima nello shader, coordinate in mm
export function faceTexture(prims, W, n = 192) {
  const u0 = -FACE_BOX.u * W, v0 = FACE_BOX.vLo * W;
  const su = 2 * FACE_BOX.u * W, sv = (FACE_BOX.vHi - FACE_BOX.vLo) * W;
  const ny = Math.max(8, Math.round((n * sv) / su));
  const scale = 0.12 * W;
  const data = new Uint8Array(n * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < n; i++) {
    const d = primsDist(prims, (u0 + ((i + 0.5) * su) / n) / W, (v0 + ((j + 0.5) * sv) / ny) / W) * W;
    data[i + n * j] = Math.round(clamp(0.5 - d / scale, 0, 1) * 255);
  }
  return { data, nx: n, ny, min: [u0, v0], size: [su, sv], scale };
}

const norm3 = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// assi della faccina: N verso fuori, V "su" (verso Z, o verso il retro se la faccina guarda in alto), U a destra
export function faceFrame(n, rotDeg = 0) {
  const N = norm3(n);
  const up = Math.abs(N[2]) > 0.92 ? [0, Math.sign(N[2]), 0] : [0, 0, 1];
  const k = dot(up, N);
  let V = norm3([up[0] - N[0] * k, up[1] - N[1] * k, up[2] - N[2] * k]);
  let U = cross(V, N);
  const a = (rotDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const U2 = [U[0] * c + V[0] * s, U[1] * c + V[1] * s, U[2] * c + V[2] * s];
  const V2 = [V[0] * c - U[0] * s, V[1] * c - U[1] * s, V[2] * c - U[2] * s];
  return { U: U2, V: V2, N };
}

// ---------------------------------------------------------------- costruzione
export const DEFAULTS = {
  shape: 'blob', size: 60, molle: 45, colata: 35, gonfio: 0,
  faccia: 'rilievo', espressione: 'felice', facciaDim: 55, facciaRot: 0, facePos: null, pose: null, dueColori: false, qualita: 'normale',
};

function sourceBounds(src) {
  if (src.kind === 'shape') return src.shape.bounds;
  const p = src.pos;
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < b[0]) b[0] = p[i]; if (p[i] > b[3]) b[3] = p[i];
    if (p[i + 1] < b[1]) b[1] = p[i + 1]; if (p[i + 1] > b[4]) b[4] = p[i + 1];
    if (p[i + 2] < b[2]) b[2] = p[i + 2]; if (p[i + 2] > b[5]) b[5] = p[i + 2];
  }
  return b;
}

/**
 * Prepara il modello: griglia, sfocatura, funzione di distanza finale e faccia.
 * src: { kind: 'shape', shape } | { kind: 'mesh', pos: Float32Array (triangoli, mm, Z in alto) }
 * cache: oggetto riusato fra una chiamata e l'altra (griglie già calcolate).
 */
export function prepare(params, src, cache = {}, srcKey = 'x') {
  const P = { ...DEFAULTS, ...params };
  const size = clamp(+P.size || 60, 10, 250);
  const res = QUALITY[P.qualita] || QUALITY.normale;
  const cell = size / res;
  const sigma = size * (0.004 + 0.1 * (P.molle / 100));
  const sag = 0.38 * (P.colata / 100);

  // forma di partenza scalata: lato maggiore = size, centrata in XY, base a z=0
  const b = sourceBounds(src);
  const dims = [b[3] - b[0], b[4] - b[1], b[5] - b[2]];
  // Lui si scala su una larghezza fissa: cambiando posa (braccio alzato) non cambia la sua grandezza
  const scale = size / ((src.kind === 'shape' && src.shape.ref) || Math.max(...dims));
  const cx = (b[0] + b[3]) / 2, cy = (b[1] + b[4]) / 2;
  const half = [dims[0] * scale / 2, dims[1] * scale / 2, dims[2] * scale];
  const padSteps = Math.ceil((2.2 * sigma) / (0.05 * size));
  const pad = padSteps * 0.05 * size + 3 * cell;

  const gKey = `${srcKey}|${size}|${res}|${padSteps}`;
  let base = cache.base && cache.base.key === gKey ? cache.base.grid : null;
  if (!base) {
    const g = makeGrid([-half[0] - pad, -half[1] - pad, -pad], [half[0] + pad, half[1] + pad, half[2] + pad], cell);
    if (src.kind === 'shape') {
      const f = src.shape.f;
      fillGrid(g, (x, y, z) => f(x / scale + cx, y / scale + cy, z / scale + b[2]) * scale);
    } else {
      const p = src.pos, q = new Float32Array(p.length);
      for (let i = 0; i < p.length; i += 3) {
        q[i] = (p[i] - cx) * scale; q[i + 1] = (p[i + 1] - cy) * scale; q[i + 2] = (p[i + 2] - b[2]) * scale;
      }
      meshToGrid(q, g);
    }
    base = g;
    cache.base = { key: gKey, grid: g };
    cache.soft = null;
  }
  const sKey = `${gKey}|${sigma.toFixed(4)}`;
  let soft = cache.soft && cache.soft.key === sKey ? cache.soft.grid : null;
  if (!soft) { soft = blur(base, sigma / cell); cache.soft = { key: sKey, grid: soft }; }

  // gonfio: compensa il restringimento della sfocatura + scelta dell'utente
  const offset = sigma * 0.45 + (P.gonfio / 100) * 0.06 * size;

  // ingombro della forma ammorbidita
  const { nx, ny, nz, data } = soft;
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0, n = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, n++) {
    if (data[n] - offset < 0) {
      if (i < lo[0]) lo[0] = i; if (i > hi[0]) hi[0] = i;
      if (j < lo[1]) lo[1] = j; if (j > hi[1]) hi[1] = j;
      if (k < lo[2]) lo[2] = k; if (k > hi[2]) hi[2] = k;
    }
  }
  if (lo[0] === Infinity) throw new Error('La forma si è sciolta del tutto: abbassa "Quanto è molle" o aumenta "Gonfio".');
  const toMM = (a, o) => o + a * cell;
  const zb = toMM(lo[2] - 1, soft.oz), zt = toMM(hi[2] + 1, soft.oz);
  const H = zt - zb;
  const squash = 1 - 0.25 * sag;
  const flat = Math.max(2 * cell, 0.04 * H);
  const zcut = zb + flat;

  // funzione del corpo nello spazio di uscita (base a z=0)
  const body = (x, y, z) => {
    const zw = z + zcut;
    const zs = zb + (zw - zb) / squash;
    const hr = clamp((zs - zb) / H, 0, 1);
    const k = 1 + sag * (1 - hr) * (1 - hr);
    const d = (sample(soft, x / k, y / k, zs) - offset) * k;
    return Math.max(d, -z);
  };
  const bmin = [toMM(lo[0] - 2, soft.ox) * (1 + sag), toMM(lo[1] - 2, soft.oy) * (1 + sag), -2 * cell];
  const bmax = [toMM(hi[0] + 2, soft.ox) * (1 + sag), toMM(hi[1] + 2, soft.oy) * (1 + sag), (zt - zcut) * squash + 3 * cell];
  const height = bmax[2] - 3 * cell;
  const widthX = (hi[0] - lo[0]) * cell;

  const face = P.faccia === 'nessuna' ? null : placeFace(P, body, bmin, bmax, height, widthX, cell, size, src.shape);
  const map = { scale, cx, cy, bz: b[2], zb, zcut, squash, H, sag };
  return { P, size, cell, body, face, bmin, bmax, height, sag, map };
}

// Dove va la faccina: punto sulla superficie + normale. Senza scelta dell'utente: davanti (-Y) al 58% dell'altezza.
const DEFAULT_ALT = 0.58;
function placeFace(P, body, bmin, bmax, height, widthX, cell, size, shape) {
  // alcune forme hanno la faccia altrove (papera: sulla testa, più piccola)
  const alt = (shape && shape.faceAlt) || DEFAULT_ALT;
  const W = (P.facciaDim / 100) * Math.min(widthX, 1.5 * height) * ((shape && shape.faceDim) || 1);
  const t = Math.max(0.012, 0.55 / W); // mezza larghezza del tratto: sottile come sul buddy, ma almeno 1,1 mm di linea
  const h = clamp(0.035 * W, 0.8, 3);
  const grad = (p) => {
    const e = cell * 0.5;
    return norm3([
      body(p[0] + e, p[1], p[2]) - body(p[0] - e, p[1], p[2]),
      body(p[0], p[1] + e, p[2]) - body(p[0], p[1] - e, p[2]),
      body(p[0], p[1], p[2] + e) - body(p[0], p[1], p[2] - e),
    ]);
  };
  let p = null, n = null;
  if (P.facePos && Array.isArray(P.facePos.p)) {
    // punto scelto col mouse (salvato in frazioni della misura): lo si riporta sulla superficie
    p = P.facePos.p.map((c) => c * size);
    for (let i = 0; i < 10; i++) {
      const d = body(p[0], p[1], p[2]);
      if (Math.abs(d) < cell * 0.02) break;
      const g = grad(p);
      p = [p[0] - g[0] * d, p[1] - g[1] * d, p[2] - g[2] * d];
    }
    if (Math.abs(body(p[0], p[1], p[2])) > cell * 2) p = null; else n = grad(p);
  }
  if (!p) {
    // davanti: raggio lungo +Y, provando altezze vicine se in quel punto non c'è niente
    for (const dz of [0, 0.1, -0.1, 0.2, -0.2, 0.3, -0.3]) {
      const z = (alt + dz) * height;
      const step = cell * 0.5;
      for (let y = bmin[1]; y <= bmax[1]; y += step) {
        if (body(0, y, z) < 0) {
          let a = y - step, b2 = y;
          for (let it = 0; it < 8; it++) { const m = (a + b2) / 2; if (body(0, m, z) < 0) b2 = m; else a = m; }
          p = [0, (a + b2) / 2, z];
          break;
        }
      }
      if (p) break;
    }
    if (!p) return null;
    n = [0, -1, 0];
  }
  const frame = faceFrame(n, P.facciaRot || 0);
  const { U, V, N } = frame;
  // prima superficie incontrata scendendo lungo -N, su una griglia che copre la faccina (un po' più larga)
  const RU = 36, RV = 26, MISS = -1e6;
  const u0 = -FACE_BOX.u * 1.15 * W, v0 = (FACE_BOX.vLo - 0.06) * W;
  const du = (2 * FACE_BOX.u * 1.15 * W) / RU, dv = ((FACE_BOX.vHi - FACE_BOX.vLo + 0.12) * W) / RV;
  const S = new Float64Array((RU + 1) * (RV + 1)).fill(MISS);
  let wMin = Infinity, wMax = -Infinity;
  const step = cell * 0.5;
  for (let j = 0; j <= RV; j++) for (let i = 0; i <= RU; i++) {
    const u = u0 + i * du, v = v0 + j * dv;
    const q = (w) => [p[0] + U[0] * u + V[0] * v + N[0] * w, p[1] + U[1] * u + V[1] * v + N[1] * w, p[2] + U[2] * u + V[2] * v + N[2] * w];
    for (let w = 0.6 * W; w >= -0.6 * W; w -= step) {
      let x = q(w);
      if (body(x[0], x[1], x[2]) < 0) {
        let a = w + step, b2 = w;
        for (let it = 0; it < 6; it++) { const m = (a + b2) / 2; x = q(m); if (body(x[0], x[1], x[2]) < 0) b2 = m; else a = m; }
        const s = (a + b2) / 2;
        S[i + (RU + 1) * j] = s; wMin = Math.min(wMin, s); wMax = Math.max(wMax, s);
        break;
      }
    }
  }
  if (wMin === Infinity) { wMin = 0; wMax = 0; }
  // strato che segue la prima superficie lungo N, fra s+lo e s+hi. Fa da cima (rilievo) o da fondo (incisa)
  // del timbro e lo limita: nelle pareti sottili (tazza) non passa da parte a parte. Misurato lungo N e non con
  // il campo di distanza, che dopo la sfocatura nelle pareti sottili non è più metrico.
  const slab = (lo, hi) => (x, y, z) => {
    const dx = x - p[0], dy = y - p[1], dz = z - p[2];
    const fu = (dx * U[0] + dy * U[1] + dz * U[2] - u0) / du, fv = (dx * V[0] + dy * V[1] + dz * V[2] - v0) / dv;
    const w = dx * N[0] + dy * N[1] + dz * N[2];
    if (fu < 0 || fv < 0 || fu > RU || fv > RV) return 1e3;
    const i = Math.min(Math.floor(fu), RU - 1), j = Math.min(Math.floor(fv), RV - 1), tu = fu - i, tv = fv - j;
    const n0 = i + (RU + 1) * j, a = S[n0], b = S[n0 + 1], c = S[n0 + RU + 1], d = S[n0 + RU + 2];
    if (a === MISS || b === MISS || c === MISS || d === MISS) return 1e3;
    const s = (a + (b - a) * tu) * (1 - tv) + (c + (d - c) * tu) * tv;
    return Math.max(w - (s + hi), s + lo - w);
  };
  return {
    W, t, h, p, frame, prims: facePrims(P.espressione, t), slab,
    wLo: wMin - 2.5 * h - cell, wHi: wMax + 3.5 * h + cell,
  };
}

// da coordinate della forma di partenza (unità della posa) a mm del modello finale, e ritorno.
// È lo stesso "sedersi" che fa body(): allargamento in basso e abbassamento; la sfocatura non sposta i centri.
export function toOut(m, p) {
  const xs = (p[0] - m.cx) * m.scale, ys = (p[1] - m.cy) * m.scale, zs = (p[2] - m.bz) * m.scale;
  const hr = clamp((zs - m.zb) / m.H, 0, 1), k = 1 + m.sag * (1 - hr) * (1 - hr);
  return [xs * k, ys * k, m.zb + (zs - m.zb) * m.squash - m.zcut];
}
export function toUnit(m, q) {
  const zs = m.zb + (q[2] + m.zcut - m.zb) / m.squash;
  const hr = clamp((zs - m.zb) / m.H, 0, 1), k = 1 + m.sag * (1 - hr) * (1 - hr);
  return [q[0] / k / m.scale + m.cx, q[1] / k / m.scale + m.cy, zs / m.scale + m.bz];
}

// griglia rada della forma, per i fotogrammi della trasformazione
export function coarse(M) {
  const c = M.size / COARSE_RES;
  const g = makeGrid([M.bmin[0] - c, M.bmin[1] - c, -c], [M.bmax[0] + c, M.bmax[1] + c, M.bmax[2] + c], c);
  return fillGrid(g, M.body);
}

export function frameTimes() {
  return Array.from({ length: FRAMES }, (_, i) => (i + 1) / FRAMES);
}

export function morphSdf(A, B, t) {
  const e = t * t * (3 - 2 * t);
  return (x, y, z) => {
    const a = sample(A, x, y, z), b = sample(B, x, y, z);
    return a + (b - a) * e;
  };
}

export function gridBounds(A, B) {
  const ext = (g) => [g.ox, g.oy, g.oz, g.ox + (g.nx - 1) * g.cell, g.oy + (g.ny - 1) * g.cell, g.oz + (g.nz - 1) * g.cell];
  const a = ext(A), b = B ? ext(B) : a;
  return { min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])], max: [Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5])], cell: Math.max(A.cell, B ? B.cell : 0) };
}
