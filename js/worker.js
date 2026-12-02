// Worker: costruisce la gelatina senza bloccare la pagina.
// Messaggi in entrata:  { type: 'source', key, pos }  modello caricato dall'utente (triangoli in mm)
//                       { type: 'build', job, params, morph }
// Messaggi in uscita:   { type: 'frames', job, frames: [mesh] }   trasformazione a bassa risoluzione
//                       { type: 'final', job, parts: [{ name, ink, mesh }], info, face }
//                       { type: 'error', job, error }
import Module from '../lib/manifold.js';
import { SHAPES, prepare, parts, coarse, frameTimes, morphSdf, gridBounds } from './sdf.js';

const ready = Module().then((w) => { w.setup(); return w; });
const sources = new Map();
const cache = {}, cacheC = {};
let lastCoarse = null;

function toMesh(m, transfer) {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  let v = mesh.vertProperties;
  if (np !== 3) {
    const o = new Float32Array((v.length / np) * 3);
    for (let i = 0, j = 0; i < v.length; i += np, j += 3) { o[j] = v[i]; o[j + 1] = v[i + 1]; o[j + 2] = v[i + 2]; }
    v = o;
  } else v = v.slice();
  const t = mesh.triVerts.slice();
  transfer.push(v.buffer, t.buffer);
  return { pos: v, idx: t };
}

function level(wasm, sdf, min, max, edge, tol = -1) {
  return wasm.Manifold.levelSet((p) => -sdf(p[0], p[1], p[2]), { min, max }, edge, 0, tol);
}

self.onmessage = async ({ data }) => {
  if (data.type === 'source') { sources.set(data.key, { kind: 'mesh', pos: data.pos }); return; }
  if (data.type === 'forget') { lastCoarse = null; return; }
  if (data.type !== 'build') return;
  const { job, params } = data;
  try {
    const wasm = await ready;
    const t0 = performance.now();
    const key = params.shape;
    const src = SHAPES[key] ? { kind: 'shape', shape: SHAPES[key] } : sources.get(key);
    if (!src) throw new Error('Modello non trovato: ricaricalo.');
    // prima l'anteprima rada (veloce) per i fotogrammi, poi il modello vero
    const target = coarse(prepare({ ...params, qualita: 'anteprima', faccia: 'nessuna' }, src, cacheC, key));

    // fotogrammi: dalla forma di prima a quella nuova
    if (data.morph && lastCoarse) {
      const transfer = [];
      const b = gridBounds(lastCoarse, target);
      const frames = [];
      for (const t of frameTimes()) {
        const m = level(wasm, morphSdf(lastCoarse, target, t), b.min, b.max, b.cell);
        if (!m.isEmpty()) frames.push(toMesh(m, transfer));
        m.delete();
      }
      self.postMessage({ type: 'frames', job, frames }, transfer);
    }
    lastCoarse = target;
    const M = prepare(params, src, cache, key);

    // mesh finali
    const transfer = [];
    const out = [];
    let volume = 0;
    for (const p of parts(M)) {
      const m = level(wasm, p.sdf, M.bmin, M.bmax, M.cell, 0.05 * M.cell);
      if (m.isEmpty()) { m.delete(); continue; }
      volume += typeof m.volume === 'function' ? m.volume() : 0;
      const mesh = toMesh(m, transfer);
      m.delete();
      out.push({ name: p.name, ink: !!p.ink, mesh });
    }
    if (!out.length) throw new Error('Non è rimasto niente da stampare: prova ad abbassare "Quanto è molle".');
    const info = { ms: Math.round(performance.now() - t0), volume, height: M.height };
    const face = M.face ? M.face.view : null;
    self.postMessage({ type: 'final', job, parts: out, info, face }, transfer);
  } catch (e) {
    self.postMessage({ type: 'error', job, error: String(e && e.message ? e.message : e) });
  }
};
