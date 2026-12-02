// Worker: costruisce la gelatina senza bloccare la pagina.
// Messaggi in entrata:  { type: 'source', key, pos }  modello caricato dall'utente (triangoli in mm)
//                       { type: 'build', job, params, morph }
// Messaggi in uscita:   { type: 'frames', job, frames: [mesh] }   trasformazione a bassa risoluzione
//                       { type: 'final', job, parts: [{ name, mesh: { pos, idx, groups } }], info, face }
//                       { type: 'error', job, error }
import Module from '../lib/manifold.js';
import { SHAPES, POSES, blobShape, prepare, coarse, frameTimes, morphSdf, gridBounds } from './sdf.js';
import { buildParts, packPart } from './build.js';

const ready = Module().then((w) => { w.setup(); return w; });
const sources = new Map();
const cache = {}, cacheC = {};
let lastCoarse = null;

self.onmessage = async ({ data }) => {
  if (data.type === 'source') { sources.set(data.key, { kind: 'mesh', pos: data.pos }); return; }
  if (data.type !== 'build') return;
  const { job, params } = data;
  try {
    const wasm = await ready;
    const t0 = performance.now();
    let key = params.shape;
    let src = SHAPES[key] ? { kind: 'shape', shape: SHAPES[key] } : sources.get(key);
    if (key === 'blob') {
      // Lui in posa: la forma dipende dai pezzi, e la chiave della cache pure
      const parts = (params.pose && params.pose.parts) || POSES.base.parts;
      src = { kind: 'shape', shape: blobShape(parts) };
      key = 'blob:' + JSON.stringify(parts);
    }
    if (!src) throw new Error('Modello non trovato: ricaricalo.');
    // prima l'anteprima rada (veloce) per i fotogrammi, poi il modello vero
    const target = coarse(prepare({ ...params, qualita: 'anteprima', faccia: 'nessuna' }, src, cacheC, key));
    if (data.morph && lastCoarse) {
      const transfer = [];
      const b = gridBounds(lastCoarse, target);
      const frames = [];
      for (const t of frameTimes()) {
        const f = morphSdf(lastCoarse, target, t);
        const m = wasm.Manifold.levelSet((p) => -f(p[0], p[1], p[2]), { min: b.min, max: b.max }, b.cell);
        if (!m.isEmpty()) frames.push(packPart({ man: m }, transfer));
        m.delete();
      }
      self.postMessage({ type: 'frames', job, frames }, transfer);
    }
    lastCoarse = target;

    const M = prepare(params, src, cache, key);
    const transfer = [];
    const out = [];
    let volume = 0;
    for (const p of buildParts(wasm, M)) {
      if (!p.man.isEmpty()) {
        volume += p.man.volume();
        out.push({ name: p.name, mesh: packPart(p, transfer) });
      }
      p.man.delete();
    }
    if (!out.length) throw new Error('Non è rimasto niente da stampare: prova ad abbassare "Quanto è molle".');
    const F = M.face;
    const face = F ? { W: F.W, t: F.t, h: F.h, p: F.p, U: F.frame.U, V: F.frame.V, N: F.frame.N, size: M.size } : null;
    const info = { ms: Math.round(performance.now() - t0), volume, height: M.height, faceMissing: params.faccia !== 'nessuna' && !F, map: M.map };
    self.postMessage({ type: 'final', job, parts: out, info, face }, transfer);
  } catch (e) {
    self.postMessage({ type: 'error', job, error: String(e && e.message ? e.message : e) });
  }
};
