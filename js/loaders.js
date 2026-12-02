// Lettura dei modelli: STL, OBJ e 3MF (anche di Bambu Studio / PrusaSlicer, con i colori dei filamenti).
// Il risultato e' un elenco di "colori" (slot): ognuno ha un nome, una tinta e i suoi triangoli in mm, Z in alto.
// STL e OBJ: uno slot per pezzo staccato. 3MF: uno slot per filamento (o per colore, o per oggetto).
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { unzipSync, strFromU8 } from 'three/addons/libs/fflate.module.js';

export const DEFAULT_COLOR = '#d9d6d0';
const MAX_PARTS = 64;

/**
 * Legge un file. opts.plate: piatto da caricare (3MF con piu' piatti).
 * Restituisce { slots: [{ name, color, pos: Float32Array }], plates: [{ id, name }], plate, kind }.
 */
export async function loadModel(name, buffer, opts = {}) {
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'stl') return { kind: 'stl', plates: [], plate: null, slots: fromSTL(buffer) };
  if (ext === 'obj') return { kind: 'obj', plates: [], plate: null, slots: fromOBJ(buffer) };
  if (ext === '3mf') return { kind: '3mf', ...from3MF(buffer, opts.plate) };
  throw new Error('Formato non supportato: servono file STL, 3MF oppure OBJ.');
}

// ---------- STL ----------
function fromSTL(buffer) {
  const geo = new STLLoader().parse(buffer);
  const pos = geo.attributes.position.array;
  geo.dispose();
  return splitParts(pos, 'Parte');
}

// ---------- OBJ ----------
function fromOBJ(buffer) {
  const text = new TextDecoder().decode(buffer);
  const root = new OBJLoader().parse(text);
  root.updateMatrixWorld(true);
  const slots = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    let g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    // OBJ in genere ha Y in alto: lo si porta a Z in alto come STL e 3MF
    g.rotateX(Math.PI / 2);
    slots.push({ name: o.name || 'Parte ' + (slots.length + 1), color: DEFAULT_COLOR, pos: new Float32Array(g.attributes.position.array) });
    g.dispose();
  });
  if (!slots.length) throw new Error('Il file OBJ non contiene superfici.');
  if (slots.length === 1) return splitParts(slots[0].pos, 'Parte');
  return slots;
}

/**
 * Divide una lista di triangoli nei pezzi staccati (vertici saldati per posizione, poi unione-ricerca).
 * Pezzi ordinati dal piu' grande; oltre MAX_PARTS i piu' piccoli finiscono insieme nell'ultimo.
 */
export function splitParts(pos, label, color = DEFAULT_COLOR) {
  const nTri = pos.length / 9;
  const vid = weld(pos);
  const parent = new Int32Array(vid.max);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  for (let t = 0; t < nTri; t++) { union(vid.ids[t * 3], vid.ids[t * 3 + 1]); union(vid.ids[t * 3], vid.ids[t * 3 + 2]); }
  const compOf = new Int32Array(nTri);
  const count = new Map();
  for (let t = 0; t < nTri; t++) { const r = find(vid.ids[t * 3]); compOf[t] = r; count.set(r, (count.get(r) || 0) + 1); }
  const order = [...count.entries()].sort((a, b) => b[1] - a[1]);
  const slotOf = new Map();
  order.forEach(([r], i) => slotOf.set(r, Math.min(i, MAX_PARTS - 1)));
  const nSlots = Math.min(order.length, MAX_PARTS);
  const sizes = new Int32Array(nSlots);
  for (const [r, c] of order) sizes[slotOf.get(r)] += c;
  const out = [];
  for (let s = 0; s < nSlots; s++) out.push({ name: '', color, pos: new Float32Array(sizes[s] * 9), n: 0 });
  for (let t = 0; t < nTri; t++) {
    const o = out[slotOf.get(compOf[t])];
    o.pos.set(pos.subarray(t * 9, t * 9 + 9), o.n); o.n += 9;
  }
  out.forEach((o, i) => { delete o.n; o.name = nSlots === 1 ? 'Modello' : (i === MAX_PARTS - 1 && order.length > MAX_PARTS ? 'Altri pezzi piccoli' : label + ' ' + (i + 1)); });
  return out;
}

/** Saldatura dei vertici con la stessa posizione (griglia di 1 micron): tabella hash ad indirizzamento aperto. */
export function weld(pos) {
  const nV = pos.length / 3;
  let size = 1; while (size < nV * 2) size <<= 1;
  const mask = size - 1;
  const table = new Int32Array(size).fill(-1);
  const keys = new Int32Array(nV * 3);
  const ids = new Int32Array(nV);
  let next = 0;
  for (let v = 0; v < nV; v++) {
    const x = Math.round(pos[v * 3] * 1000), y = Math.round(pos[v * 3 + 1] * 1000), z = Math.round(pos[v * 3 + 2] * 1000);
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
    for (;;) {
      const e = table[h];
      if (e === -1) { table[h] = next; keys[next * 3] = x; keys[next * 3 + 1] = y; keys[next * 3 + 2] = z; ids[v] = next++; break; }
      if (keys[e * 3] === x && keys[e * 3 + 1] === y && keys[e * 3 + 2] === z) { ids[v] = e; break; }
      h = (h + 1) & mask;
    }
  }
  return { ids, max: next };
}

// ---------- 3MF ----------
const UNITS = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
const PAINT_ATTRS = ['paint_color', 'slic3rpe:mmu_segmentation'];

function from3MF(buffer, plateWanted) {
  const zip = unzipSync(new Uint8Array(buffer));
  const files = {};
  for (const k of Object.keys(zip)) files[k.replace(/^\//, '').toLowerCase()] = zip[k];
  const text = p => { const f = files[p.replace(/^\//, '').toLowerCase()]; return f ? strFromU8(f) : null; };
  const xml = s => new DOMParser().parseFromString(s, 'application/xml');

  // file principale dal manifesto
  let rootPath = '3D/3dmodel.model';
  const rels = text('_rels/.rels');
  if (rels) {
    for (const r of xml(rels).getElementsByTagNameNS('*', 'Relationship')) {
      if (/3dmodel$/.test(r.getAttribute('Type') || '')) { rootPath = r.getAttribute('Target'); break; }
    }
  }
  const settings = readSlicerSettings(text, xml);

  // modelli (principale e quelli dell'estensione "production" a cui rimandano i componenti)
  const models = new Map();
  const getModel = path => {
    const key = (path || rootPath).replace(/^\//, '').toLowerCase();
    if (models.has(key)) return models.get(key);
    const s = text(key);
    if (!s) throw new Error('Nel 3MF manca il file ' + key);
    const doc = xml(s);
    const modelEl = doc.documentElement;
    const scale = UNITS[modelEl.getAttribute('unit') || 'millimeter'] || 1;
    const m = { key, scale, objects: new Map(), colors: new Map() };
    for (const bm of doc.getElementsByTagNameNS('*', 'basematerials')) {
      m.colors.set(bm.getAttribute('id'), [...bm.getElementsByTagNameNS('*', 'base')].map(b => normColor(b.getAttribute('displaycolor'))));
    }
    for (const cg of doc.getElementsByTagNameNS('*', 'colorgroup')) {
      m.colors.set(cg.getAttribute('id'), [...cg.getElementsByTagNameNS('*', 'color')].map(c => normColor(c.getAttribute('color'))));
    }
    for (const o of doc.getElementsByTagNameNS('*', 'object')) m.objects.set(o.getAttribute('id'), o);
    models.set(key, m);
    return m;
  };
  const root = getModel(rootPath);
  const rootDoc = root.objects.size ? [...root.objects.values()][0].ownerDocument : null;
  const items = rootDoc ? [...rootDoc.getElementsByTagNameNS('*', 'item')] : [];
  if (!items.length) throw new Error('Il 3MF non contiene oggetti da stampare.');

  // piatti (Bambu): si carica un piatto solo, il primo se non indicato
  const plates = settings.plates;
  let plate = null;
  if (plates.length > 1) {
    plate = plates.find(p => p.id === plateWanted) || plates[0];
  }
  const onPlate = id => !plate || plate.objects.has(id);

  const byExtruder = settings.hasExtruders;
  const slotMap = new Map(); // chiave -> { name, color, chunks: [] }
  const slot = (key, name, color) => {
    if (!slotMap.has(key)) slotMap.set(key, { name, color, chunks: [], n: 0 });
    return slotMap.get(key);
  };
  const filamentSlot = ext => slot('f' + ext, 'Filamento ' + ext, settings.colors[ext - 1] || DEFAULT_COLOR);

  const mat = new THREE.Matrix4(), tmp = new THREE.Vector3();
  const walk = (model, id, matrix, ctx) => {
    const o = model.objects.get(id);
    if (!o) return;
    if ((o.getAttribute('type') || 'model') !== 'model' && ctx.depth === 0) return;
    const mesh = firstChild(o, 'mesh');
    if (mesh) { emitMesh(model, o, mesh, matrix, ctx); return; }
    const comps = firstChild(o, 'components');
    if (!comps) return;
    for (const c of children(comps, 'component')) {
      const sub = c.getAttributeNS('http://schemas.microsoft.com/3dmanufacturing/production/2015/06', 'path') || c.getAttribute('p:path');
      const m2 = sub ? getModel(sub) : model;
      const partId = c.getAttribute('objectid');
      // parti che non si stampano (modificatori, volumi negativi, blocchi dei supporti)
      const sett = settings.objects.get(ctx.objectId);
      const part = sett && sett.parts.get(partId);
      if (part && part.subtype && part.subtype !== 'normal_part') continue;
      const m = matrix.clone().multiply(parseTransform(c.getAttribute('transform')));
      walk(m2, partId, m, { ...ctx, depth: ctx.depth + 1, partId: ctx.depth === 0 ? partId : ctx.partId });
    }
  };

  const emitMesh = (model, obj, mesh, matrix, ctx) => {
    const vEl = firstChild(mesh, 'vertices'), tEl = firstChild(mesh, 'triangles');
    if (!vEl || !tEl) return;
    const vs = vEl.getElementsByTagNameNS('*', 'vertex');
    const verts = new Float32Array(vs.length * 3);
    const m = matrix.clone().multiply(mat.makeScale(model.scale, model.scale, model.scale));
    for (let i = 0; i < vs.length; i++) {
      tmp.set(+vs[i].getAttribute('x'), +vs[i].getAttribute('y'), +vs[i].getAttribute('z')).applyMatrix4(m);
      verts[i * 3] = tmp.x; verts[i * 3 + 1] = tmp.y; verts[i * 3 + 2] = tmp.z;
    }
    const flip = m.determinant() < 0;
    // estrusore di base: della parte, se no dell'oggetto
    const sett = settings.objects.get(ctx.objectId);
    const part = sett && sett.parts.get(ctx.partId);
    const baseExt = (part && part.extruder) || (sett && sett.extruder) || 1;
    const objName = (sett && sett.name) || obj.getAttribute('name') || 'Oggetto ' + ctx.objectId;
    const defPid = obj.getAttribute('pid'), defP = obj.getAttribute('pindex');
    const ts = tEl.getElementsByTagNameNS('*', 'triangle');
    for (const t of ts) {
      let s;
      if (byExtruder) {
        let ext = baseExt;
        for (const a of PAINT_ATTRS) { const pc = t.getAttribute(a); if (pc) { const st = paintState(pc); if (st > 0) ext = st; break; } }
        s = filamentSlot(ext);
      } else {
        const pid = t.getAttribute('pid') || defPid;
        const pi = t.getAttribute('p1') ?? defP;
        const cols = pid != null && model.colors.get(pid);
        const col = cols && cols[+pi || 0];
        s = col ? slot('c' + col, 'Colore ' + (slotMap.size + 1), col) : slot('o' + ctx.objectId, objName, DEFAULT_COLOR);
      }
      const a = +t.getAttribute('v1'), b = +t.getAttribute(flip ? 'v3' : 'v2'), c = +t.getAttribute(flip ? 'v2' : 'v3');
      s.chunks.push(verts[a * 3], verts[a * 3 + 1], verts[a * 3 + 2], verts[b * 3], verts[b * 3 + 1], verts[b * 3 + 2], verts[c * 3], verts[c * 3 + 1], verts[c * 3 + 2]);
    }
  };

  for (const it of items) {
    if (it.getAttribute('printable') === '0') continue;
    const id = it.getAttribute('objectid');
    if (!onPlate(id)) continue;
    const sub = it.getAttributeNS('http://schemas.microsoft.com/3dmanufacturing/production/2015/06', 'path') || it.getAttribute('p:path');
    walk(sub ? getModel(sub) : root, id, parseTransform(it.getAttribute('transform')), { depth: 0, objectId: id, partId: null });
  }

  let slots = [...slotMap.values()].filter(s => s.chunks.length).map(s => ({ name: s.name, color: s.color, pos: new Float32Array(s.chunks) }));
  if (!slots.length) throw new Error('Il 3MF non contiene triangoli da mostrare.');
  // filamenti in ordine di numero
  slots.sort((a, b) => a.name.localeCompare(b.name, 'it', { numeric: true }));
  // un colore solo: si divide nei pezzi staccati, come per gli STL (ognuno si potra' colorare a parte)
  if (slots.length === 1) slots = splitParts(slots[0].pos, 'Parte', slots[0].color);
  return { slots, plates: plates.map(p => ({ id: p.id, name: p.name })), plate: plate ? plate.id : null };
}

/** Impostazioni dello slicer: colori dei filamenti, estrusore di oggetti e parti, piatti. */
function readSlicerSettings(text, xml) {
  const out = { colors: [], objects: new Map(), plates: [], hasExtruders: false };
  // Bambu Studio / Orca: JSON
  const ps = text('Metadata/project_settings.config');
  if (ps) {
    try {
      const j = JSON.parse(ps);
      const c = j.filament_colour || j.extruder_colour;
      if (Array.isArray(c)) out.colors = c.map(normColor);
    } catch (e) { /* non e' JSON */ }
  }
  // PrusaSlicer: righe "; chiave = valore"
  const pr = text('Metadata/Slic3r_PE.config');
  if (pr && !out.colors.length) {
    const m = pr.match(/;\s*(?:extruder_colour|filament_colour)\s*=\s*(.+)/);
    if (m) out.colors = m[1].split(';').map(s => normColor(s.trim()));
  }
  const ms = text('Metadata/model_settings.config') || text('Metadata/Slic3r_PE_model.config');
  if (ms) {
    const doc = xml(ms);
    const meta = (el, key) => { for (const m of children(el, 'metadata')) if (m.getAttribute('key') === key) return m.getAttribute('value'); return null; };
    for (const o of doc.getElementsByTagName('object')) {
      const ext = +meta(o, 'extruder') || 0;
      const rec = { name: meta(o, 'name'), extruder: ext, parts: new Map() };
      // Bambu: <part id subtype>; PrusaSlicer: <volume> con "volume_type"
      for (const p of children(o, 'part')) rec.parts.set(p.getAttribute('id'), { subtype: p.getAttribute('subtype'), extruder: +meta(p, 'extruder') || 0 });
      out.objects.set(o.getAttribute('id'), rec);
      if (ext || [...rec.parts.values()].some(p => p.extruder)) out.hasExtruders = true;
    }
    for (const p of doc.getElementsByTagName('plate')) {
      const id = meta(p, 'plater_id') || String(out.plates.length + 1);
      const name = meta(p, 'plater_name');
      const objs = new Set();
      for (const mi of children(p, 'model_instance')) { const oid = meta(mi, 'object_id'); if (oid) objs.add(oid); }
      if (objs.size) out.plates.push({ id, name: name ? `Piatto ${id} – ${name}` : 'Piatto ' + id, objects: objs });
    }
  }
  // colori dei filamenti senza estrusori indicati (es. tutto col filamento 1 ma pittura multicolore)
  if (out.colors.length > 1) out.hasExtruders = true;
  return out;
}

/**
 * Pittura multicolore di PrusaSlicer/Bambu su un triangolo (stringa esadecimale letta dalla fine).
 * Ogni cifra: 2 bit = lati divisi (0 = foglia), 2 bit = stato; stato 3 = cifra seguente + 3.
 * I triangoli suddivisi prendono lo stato che copre piu' area. 0 = colore dell'oggetto.
 */
export function paintState(str) {
  let p = str.length - 1;
  const next = () => {
    if (p < 0) return 0;
    const c = str.charCodeAt(p--);
    return c <= 57 ? c - 48 : (c | 32) - 87;
  };
  const acc = new Map();
  const rec = (w, depth) => {
    const code = next();
    const split = code & 3;
    if (split === 0 || depth > 12) {
      const st = (code & 12) === 12 ? next() + 3 : code >> 2;
      acc.set(st, (acc.get(st) || 0) + w);
      return;
    }
    const n = split + 1;
    for (let i = 0; i < n; i++) rec(w / n, depth + 1);
  };
  rec(1, 0);
  let best = 0, bw = -1;
  for (const [s, w] of acc) if (w > bw) { bw = w; best = s; }
  return best;
}

function parseTransform(s) {
  const m = new THREE.Matrix4();
  if (!s) return m;
  const v = s.trim().split(/\s+/).map(Number);
  if (v.length < 12) return m;
  // 3MF: punto riga * matrice 4x3 (righe: m00 m01 m02 / m10 m11 m12 / m20 m21 m22 / m30 m31 m32)
  m.set(v[0], v[3], v[6], v[9], v[1], v[4], v[7], v[10], v[2], v[5], v[8], v[11], 0, 0, 0, 1);
  return m;
}
function normColor(c) {
  if (!c) return DEFAULT_COLOR;
  c = c.trim();
  if (/^#[0-9a-f]{8}$/i.test(c)) c = c.slice(0, 7);
  if (/^#[0-9a-f]{3}$/i.test(c)) c = '#' + c.slice(1).split('').map(x => x + x).join('');
  return /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : DEFAULT_COLOR;
}
function children(el, name) { return [...el.children].filter(c => c.localName === name); }
function firstChild(el, name) { return children(el, name)[0] || null; }
