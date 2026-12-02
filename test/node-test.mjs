// Prova del motore senza browser: ogni forma della libreria + un giro da mesh (STL simulato).
// Uso: node test/node-test.mjs
import Module from '../lib/manifold.js';
import { SHAPES, prepare, parts, coarse, morphSdf, gridBounds, frameTimes } from '../js/sdf.js';

const wasm = await Module();
wasm.setup();
const { Manifold } = wasm;
const level = (sdf, min, max, e) => Manifold.levelSet((p) => -sdf(p[0], p[1], p[2]), { min, max }, e);
let fail = 0;
const check = (ok, msg) => { if (!ok) { fail++; console.log('  ERRORE:', msg); } };

function run(label, params, src, key) {
  const t0 = performance.now();
  const M = prepare(params, src, {}, key);
  const out = [];
  for (const p of parts(M)) {
    const m = level(p.sdf, M.bmin, M.bmax, M.cell);
    const bb = m.boundingBox();
    out.push({ name: p.name, tri: m.numTri(), vol: m.volume(), genus: m.genus(), bb, status: m.status() });
    m.delete();
  }
  const ms = Math.round(performance.now() - t0);
  for (const o of out) {
    const dim = [0, 1, 2].map((i) => (o.bb.max[i] - o.bb.min[i]).toFixed(1)).join('x');
    console.log(`${label.padEnd(28)} ${o.name.padEnd(7)} ${String(o.tri).padStart(7)} tri  ${dim} mm  ${(o.vol / 1000).toFixed(1)} cm3  zmin ${o.bb.min[2].toFixed(2)}  ${ms} ms`);
    check(o.tri > 100, label + ' mesh vuota');
    check(o.name !== 'corpo' || Math.abs(o.bb.min[2]) < 0.6, label + ' base non a z=0');
    check(o.bb.min[0] > M.bmin[0] + 0.01 && o.bb.max[0] < M.bmax[0] - 0.01 && o.bb.max[2] < M.bmax[2] - 0.01 && o.bb.min[1] > M.bmin[1] + 0.01, label + ' tocca i limiti della griglia');
  }
  return M;
}

for (const k of Object.keys(SHAPES)) run(k, { shape: k }, { kind: 'shape', shape: SHAPES[k] }, k);
run('blob incisa 2 colori', { shape: 'blob', faccia: 'incisa', dueColori: true }, { kind: 'shape', shape: SHAPES.blob }, 'blob');
run('blob rilievo 2 colori', { shape: 'blob', faccia: 'rilievo', dueColori: true, espressione: 'sorpreso' }, { kind: 'shape', shape: SHAPES.blob }, 'blob');
run('sedia molle 100 colata 100', { shape: 'sedia', molle: 100, colata: 100 }, { kind: 'shape', shape: SHAPES.sedia }, 'sedia');
run('tazza molle 0', { shape: 'tazza', molle: 0, colata: 0 }, { kind: 'shape', shape: SHAPES.tazza }, 'tazza');
run('tazza fine', { shape: 'tazza', qualita: 'fine' }, { kind: 'shape', shape: SHAPES.tazza }, 'tazza');

// da mesh: la tazza ricostruita a triangoli, poi rifatta gelatina partendo dai triangoli
{
  const m = level(SHAPES.tazza.f, [-0.4, -0.4, -0.05], [0.7, 0.4, 0.7], 0.01);
  const mesh = m.getMesh();
  const V = mesh.vertProperties, T = mesh.triVerts, np = mesh.numProp;
  const pos = new Float32Array(T.length * 3);
  for (let i = 0; i < T.length; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = V[T[i] * np + k] * 100; // in "mm"
  m.delete();
  run('tazza da mesh', { shape: 'file' }, { kind: 'mesh', pos }, 'file');
}

// trasformazione
{
  const A = coarse(prepare({ shape: 'blob' }, { kind: 'shape', shape: SHAPES.blob }, {}, 'blob'));
  const B = coarse(prepare({ shape: 'tazza' }, { kind: 'shape', shape: SHAPES.tazza }, {}, 'tazza'));
  const b = gridBounds(A, B);
  const t0 = performance.now();
  for (const t of frameTimes()) { const m = level(morphSdf(A, B, t), b.min, b.max, b.cell); check(m.numTri() > 50, 'fotogramma vuoto ' + t); m.delete(); }
  console.log('fotogrammi', Math.round(performance.now() - t0), 'ms');
}

console.log(fail ? `${fail} ERRORI` : 'tutto ok');
process.exit(fail ? 1 : 0);
