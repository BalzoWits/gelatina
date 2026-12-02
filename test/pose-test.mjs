import Module from '../lib/manifold.js';
import { POSES, blobShape, prepare, toOut, toUnit } from '../js/sdf.js';
import { buildParts } from '../js/build.js';
const w = await Module(); w.setup();
for (const [k, p] of Object.entries(POSES)) {
  const t0 = performance.now();
  const M = prepare({ shape: 'blob' }, { kind: 'shape', shape: blobShape(p.parts) }, {}, k);
  const parts = buildParts(w, M); const m = parts[0].man; const bb = m.boundingBox();
  const hand = p.parts[p.parts.length - 1]; const q = hand.b || hand.c; const o = toOut(M.map, q); const back = toUnit(M.map, o);
  console.log(k.padEnd(10), [0,1,2].map(i => (bb.max[i]-bb.min[i]).toFixed(0)).join('x'), 'mm', m.genus(), 'genus', 'faccia', !!M.face, 'mano->mm', o.map(x=>x.toFixed(1)).join(','), 'andata/ritorno err', Math.hypot(...back.map((v,i)=>v-q[i])).toExponential(1), Math.round(performance.now()-t0), 'ms');
  parts.forEach(x => x.man.delete());
}
