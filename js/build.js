// Costruzione delle mesh finali con manifold.
// Il corpo viene da levelSet. La faccina è una sagoma 2D esatta (CrossSection) estrusa lungo la normale
// del punto scelto e limitata da uno strato che segue la superficie lungo la normale: pareti nette,
// cima (o fondo) a distanza costante h dalla superficie.
//   rilievo: corpo ∪ (timbro ∩ strato[-2,2h, +h])
//   incisa:  corpo − (timbro ∩ strato[-h, +3h])
// Ogni triangolo sa da quale pezzo viene (runOriginalID): quelli del timbro e dello strato sono "inchiostro".

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

export function faceSection(wasm, prims, W) {
  const CS = wasm.CrossSection;
  const SEG = 48;
  const trash = [];
  const keep = (x) => { trash.push(x); return x; };
  const pieces = [];
  for (const p of prims) {
    if (p.type === 'circle') pieces.push(keep(keep(CS.circle(p.r * W, SEG)).translate([p.c[0] * W, p.c[1] * W])));
    else if (p.type === 'ellipse') pieces.push(keep(keep(keep(CS.circle(1, SEG)).scale([p.r[0] * W, p.r[1] * W])).translate([p.c[0] * W, p.c[1] * W])));
    else if (p.type === 'ring') {
      const o = keep(CS.circle((p.r + p.t) * W, SEG)), i = keep(CS.circle((p.r - p.t) * W, SEG));
      pieces.push(keep(keep(o.subtract(i)).translate([p.c[0] * W, p.c[1] * W])));
    } else {
      // tratto = dischi timbrati lungo la curva, uniti a due a due con l'inviluppo: spessore costante
      const r = p.t * W;
      const disk = (q) => keep(keep(CS.circle(r, 24)).translate([q[0] * W, q[1] * W]));
      for (let i = 0; i + 1 < p.pts.length; i++) pieces.push(keep(CS.hull([disk(p.pts[i]), disk(p.pts[i + 1])])));
    }
  }
  const all = CS.union(pieces);
  for (const x of trash) x.delete();
  return all;
}

function level(wasm, sdf, min, max, edge, lvl = 0) {
  return wasm.Manifold.levelSet((p) => -sdf(p[0], p[1], p[2]), { min, max }, edge, lvl, 0.05 * edge);
}

// gruppi di triangoli consecutivi: [{ start, count, ink }] in indici di triVerts
function groups(mesh, inkIds, allInk) {
  const out = [];
  const ri = mesh.runIndex, ro = mesh.runOriginalID;
  const nRun = ro ? ro.length : 0;
  if (!nRun) return [{ start: 0, count: mesh.triVerts.length, ink: !!allInk }];
  for (let r = 0; r < nRun; r++) {
    const start = ri[r], end = r + 1 < ri.length ? ri[r + 1] : mesh.triVerts.length;
    if (end <= start) continue;
    const ink = allInk || inkIds.has(ro[r]);
    const last = out[out.length - 1];
    if (last && last.ink === ink && last.start + last.count === start) last.count += end - start;
    else out.push({ start, count: end - start, ink });
  }
  return out;
}

/** Restituisce [{ name, ink (pezzo tutto inchiostro), man: Manifold, groups }]. Chi chiama fa delete(). */
export function buildParts(wasm, M) {
  const body = level(wasm, M.body, M.bmin, M.bmax, M.cell);
  const F = M.face;
  if (!F) return [{ name: 'corpo', man: body, inkIds: new Set() }];
  const { U, V, N } = F.frame;
  const cs = faceSection(wasm, F.prims, F.W);
  const L = F.wHi - F.wLo;
  const T = add(F.p, N, F.wLo);
  const ext = cs.extrude(L);
  cs.delete();
  const prism = ext.transform([U[0], U[1], U[2], 0, V[0], V[1], V[2], 0, N[0], N[1], N[2], 0, T[0], T[1], T[2], 1]).asOriginal();
  ext.delete();
  // strato lungo N attorno al timbro: cima a +h (rilievo) o fondo a -h (incisa)
  const bb = prism.boundingBox();
  const m = 2 * M.cell + F.h;
  const lo = [bb.min[0] - m, bb.min[1] - m, bb.min[2] - m], hi = [bb.max[0] + m, bb.max[1] + m, bb.max[2] + m];
  const edge = Math.min(M.cell, F.h) * 0.6;
  const raised = M.P.faccia === 'rilievo';
  const slab = level(wasm, raised ? F.slab(-2.2 * F.h, F.h) : F.slab(-F.h, 3 * F.h), lo, hi, edge).asOriginal();
  const inkIds = new Set([prism.originalID(), slab.originalID()]);
  const stamp = prism.intersect(slab);
  prism.delete(); slab.delete();
  let out;
  if (raised) {
    if (M.P.dueColori) out = [{ name: 'corpo', man: body, inkIds: new Set() }, { name: 'faccia', man: stamp.subtract(body), ink: true }];
    else { out = [{ name: 'corpo', man: body.add(stamp), inkIds }]; body.delete(); }
  } else {
    if (M.P.dueColori) out = [{ name: 'corpo', man: body.subtract(stamp), inkIds: new Set() }, { name: 'faccia', man: body.intersect(stamp), ink: true }];
    else out = [{ name: 'corpo', man: body.subtract(stamp), inkIds }];
    body.delete();
  }
  stamp.delete();
  return out;
}

// mesh pronta da spedire: posizioni, indici e gruppi colore
export function packPart(part, transfer) {
  const mesh = part.man.getMesh();
  const np = mesh.numProp;
  let v = mesh.vertProperties;
  if (np !== 3) {
    const o = new Float32Array((v.length / np) * 3);
    for (let i = 0, j = 0; i < v.length; i += np, j += 3) { o[j] = v[i]; o[j + 1] = v[i + 1]; o[j + 2] = v[i + 2]; }
    v = o;
  } else v = v.slice();
  const t = mesh.triVerts.slice();
  const g = groups(mesh, part.inkIds || new Set(), part.ink);
  if (transfer) transfer.push(v.buffer, t.buffer);
  return { pos: v, idx: t, groups: g };
}
