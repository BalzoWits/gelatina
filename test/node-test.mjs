// Prova del motore senza browser: ogni forma della libreria, faccine, spostamento, un giro da mesh.
// Uso: node test/node-test.mjs
import Module from '../lib/manifold.js';
import { SHAPES, prepare, coarse, morphSdf, gridBounds, frameTimes } from '../js/sdf.js';
import { buildParts, packPart } from '../js/build.js';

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
  for (const p of buildParts(wasm, M)) {
    const m = p.man;
    const pk = packPart(p);
    const inkTri = pk.groups.filter((g) => g.ink).reduce((s, g) => s + g.count / 3, 0);
    out.push({ name: p.name, tri: m.numTri(), vol: m.volume(), bb: m.boundingBox(), status: m.status(), inkTri });
    m.delete();
  }
  const ms = Math.round(performance.now() - t0);
  for (const o of out) {
    const dim = [0, 1, 2].map((i) => (o.bb.max[i] - o.bb.min[i]).toFixed(1)).join('x');
    console.log(`${label.padEnd(30)} ${o.name.padEnd(7)} ${String(o.tri).padStart(7)} tri  ink ${String(o.inkTri).padStart(6)}  ${dim} mm  ${(o.vol / 1000).toFixed(2)} cm3  ${ms} ms`);
    check(o.status === 'NoError' || o.status === 0, label + ' stato ' + o.status);
    check(o.tri > 50, label + ' mesh vuota');
    check(o.name !== 'corpo' || Math.abs(o.bb.min[2]) < 0.6, label + ' base non a z=0');
    if (params.faccia !== 'nessuna' && !(params.dueColori && o.name === 'corpo')) check(o.inkTri > 50, label + ' faccina assente');
  }
  if (params.faccia !== 'nessuna') check(!!M.face, label + ' faccina non piazzata');
  return M;
}

const S = (k) => ({ kind: 'shape', shape: SHAPES[k] });
for (const k of Object.keys(SHAPES)) run(k, { shape: k }, S(k), k);
for (const e of ['sorpreso', 'assonnato', 'triste']) run('blob ' + e, { shape: 'blob', espressione: e }, S('blob'), 'blob');
run('blob incisa', { shape: 'blob', faccia: 'incisa' }, S('blob'), 'blob');
run('blob incisa 2 colori', { shape: 'blob', faccia: 'incisa', dueColori: true }, S('blob'), 'blob');
run('blob rilievo 2 colori', { shape: 'blob', dueColori: true, espressione: 'sorpreso' }, S('blob'), 'blob');
run('blob senza faccia', { shape: 'blob', faccia: 'nessuna' }, S('blob'), 'blob');
// faccina spostata sul fianco destro della tazza (punto approssimativo: va riportato sulla superficie)
const Mt = run('tazza faccina sul fianco', { shape: 'tazza', facePos: { p: [-0.5, 0.05, 0.35] }, facciaRot: 20 }, S('tazza'), 'tazza');
check(Mt.face && Mt.face.frame.N[0] < -0.8, 'normale del fianco sbagliata ' + (Mt.face && Mt.face.frame.N.map((x) => x.toFixed(2))));
run('fungo faccina in cima', { shape: 'fungo', facePos: { p: [0, 0, 0.9] } }, S('fungo'), 'fungo');
run('sedia molle 100 colata 100', { shape: 'sedia', molle: 100, colata: 100 }, S('sedia'), 'sedia');

// da mesh: la tazza ricostruita a triangoli, poi rifatta gelatina partendo dai triangoli
{
  const m = level(SHAPES.tazza.f, [-0.4, -0.4, -0.05], [0.7, 0.4, 0.7], 0.01);
  const mesh = m.getMesh();
  const V = mesh.vertProperties, T = mesh.triVerts, np = mesh.numProp;
  const pos = new Float32Array(T.length * 3);
  for (let i = 0; i < T.length; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = V[T[i] * np + k] * 100;
  m.delete();
  run('tazza da mesh', { shape: 'file' }, { kind: 'mesh', pos }, 'file');
}

// trasformazione
{
  const A = coarse(prepare({ shape: 'blob', qualita: 'anteprima', faccia: 'nessuna' }, S('blob'), {}, 'blob'));
  const B = coarse(prepare({ shape: 'tazza', qualita: 'anteprima', faccia: 'nessuna' }, S('tazza'), {}, 'tazza'));
  const b = gridBounds(A, B);
  const t0 = performance.now();
  for (const t of frameTimes()) { const m = level(morphSdf(A, B, t), b.min, b.max, b.cell); check(m.numTri() > 50, 'fotogramma vuoto ' + t); m.delete(); }
  console.log('fotogrammi', Math.round(performance.now() - t0), 'ms');
}

console.log(fail ? `${fail} ERRORI` : 'tutto ok');
process.exit(fail ? 1 : 0);
