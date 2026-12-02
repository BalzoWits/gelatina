// Pagina: scena 3D, gelatina che trema, comandi, caricamento modelli e download.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadModel } from './loaders.js';
import { toSTL, to3MF } from './export.js';
import { DEFAULTS, SHAPES } from './sdf.js';

const ICONS = { blob: '🫧', tazza: '☕', casetta: '🏠', stella: '⭐', cuore: '❤️', macchinina: '🚗', sedia: '🪑', papera: '🦆', fungo: '🍄' };
const STORE = 'gelatina-params';
const COLORS = { skin: '#dc9ed2', ink: '#6c2a3e' };

// ---------------------------------------------------------------- parametri
let params = { ...DEFAULTS };
try { Object.assign(params, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch {}
if (!SHAPES[params.shape]) params.shape = 'blob';
const colors = { skin: params.skin || COLORS.skin, ink: params.ink || COLORS.ink };
const save = () => { try { localStorage.setItem(STORE, JSON.stringify({ ...params, shape: SHAPES[params.shape] ? params.shape : 'blob', ...colors })); } catch {} };

// ---------------------------------------------------------------- scena
const canvas = document.getElementById('c');
const viewer = document.getElementById('viewer');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.75;

const camera = new THREE.PerspectiveCamera(32, 1, 1, 5000);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.53;

const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.radius = 6;
sun.shadow.bias = -0.0005;
scene.add(sun, sun.target);
scene.add(new THREE.HemisphereLight(0xfff4fb, 0xd9b3c9, 0.6));

const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.ShadowMaterial({ opacity: 0.16 }));
ground.receiveShadow = true;
scene.add(ground);

// ---------------------------------------------------------------- materiale che trema
const U = {
  uTime: { value: 0 }, uH: { value: 30 },
  uPoke: { value: new THREE.Vector3() }, uPokeAge: { value: 99 }, uPokeAmp: { value: 0 },
  uSqAge: { value: 99 }, uSqAmp: { value: 0 },
  uLean: { value: new THREE.Vector2() }, uBusy: { value: 0 },
};
const JELLY = /* glsl */ `
uniform float uTime, uH, uPokeAge, uPokeAmp, uSqAge, uSqAmp, uBusy;
uniform vec3 uPoke;
uniform vec2 uLean;
vec3 jelly(vec3 p, vec3 n) {
  float hz = clamp(p.z / uH, 0.0, 1.4);
  float breath = 0.012 * sin(uTime * 1.7);
  float sq = uSqAmp * exp(-uSqAge * 3.0) * sin(uSqAge * 13.0);
  float s = breath + sq;
  vec3 q = p;
  q.z *= 1.0 + s;
  q.xy *= mix(1.0, 1.0 - 0.5 * s, hz);
  float r = distance(p, uPoke);
  float poke = uPokeAmp * exp(-uPokeAge * 2.6) * sin(uPokeAge * 17.0 - r / uH * 9.0) * exp(-r / (0.7 * uH));
  q += n * poke * uH * 0.05;
  q.xy += uLean * hz * hz * uH * 0.06;
  q += n * uBusy * uH * 0.014 * sin(p.x * 0.35 + uTime * 6.0) * sin(p.z * 0.3 - uTime * 5.0);
  return q;
}
`;
// faccina colorata per pixel: disegno 2D (distanza codificata) + superficie davanti, proiettati lungo Y
const blankTex = () => { const t = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat); t.needsUpdate = true; return t; };
const F = {
  uFaceOn: { value: 0 }, uInk: { value: new THREE.Color() },
  uDrawTex: { value: blankTex() }, uDrawMin: { value: new THREE.Vector2() }, uDrawSize: { value: new THREE.Vector2(1, 1) }, uDrawScale: { value: 1 },
  uFrontTex: { value: blankTex() }, uFrontMin: { value: new THREE.Vector2() }, uFrontSize: { value: new THREE.Vector2(1, 1) },
  uFrontY0: { value: 0 }, uFrontRange: { value: 1 }, uFaceDepth: { value: 1 },
};
const FACE_FRAG = /* glsl */ `
uniform float uFaceOn, uDrawScale, uFrontY0, uFrontRange, uFaceDepth;
uniform vec3 uInk;
uniform sampler2D uDrawTex, uFrontTex;
uniform vec2 uDrawMin, uDrawSize, uFrontMin, uFrontSize;
varying vec3 vObj;
`;
const FACE_APPLY = /* glsl */ `
if (uFaceOn > 0.5) {
  vec2 ud = (vObj.xz - uDrawMin) / uDrawSize;
  vec2 uf = (vObj.xz - uFrontMin) / uFrontSize;
  if (ud.x > 0.0 && ud.y > 0.0 && ud.x < 1.0 && ud.y < 1.0) {
    float d = (0.5 - texture2D(uDrawTex, ud).r) * uDrawScale;
    float f = texture2D(uFrontTex, uf).r;
    if (f < 0.995 && abs(vObj.y - (uFrontY0 + f * uFrontRange)) < uFaceDepth) {
      float w = max(fwidth(d), 1e-4);
      diffuseColor.rgb = mix(diffuseColor.rgb, uInk, 1.0 - smoothstep(-w, w, d));
    }
  }
}
`;
function jellify(mat, face) {
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U, face ? F : {});
    s.vertexShader = JELLY + (face ? 'varying vec3 vObj;\n' : '') + s.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n' + (face ? 'vObj = position;\n' : '') + 'transformed = jelly(transformed, normal);');
    if (face) s.fragmentShader = FACE_FRAG + s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n' + FACE_APPLY);
  };
  return mat;
}
const material = jellify(new THREE.MeshPhysicalMaterial({
  vertexColors: true, roughness: 0.34, clearcoat: 0.7, clearcoatRoughness: 0.2,
  sheen: 0.2, sheenRoughness: 0.6, sheenColor: new THREE.Color('#ffe3f4'),
}), true);
function setFace(face) {
  F.uInk.value.set(colors.ink);
  F.uFaceOn.value = face ? 1 : 0;
  if (!face) return;
  const tex = (o) => {
    const t = new THREE.DataTexture(o.data, o.nx, o.ny, THREE.RedFormat, THREE.UnsignedByteType);
    t.unpackAlignment = 1; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
    return t;
  };
  F.uDrawTex.value.dispose(); F.uFrontTex.value.dispose();
  F.uDrawTex.value = tex(face.draw); F.uDrawMin.value.fromArray(face.draw.min); F.uDrawSize.value.fromArray(face.draw.size); F.uDrawScale.value = face.draw.scale;
  F.uFrontTex.value = tex(face.front); F.uFrontMin.value.fromArray(face.front.min); F.uFrontSize.value.fromArray(face.front.size);
  F.uFrontY0.value = face.front.y0; F.uFrontRange.value = face.front.range; F.uFaceDepth.value = face.depth;
}
const depthMat = jellify(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));

const group = new THREE.Group();
scene.add(group);

function makeGeometry(m, ink) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
  g.setIndex(new THREE.BufferAttribute(m.idx, 1));
  g.computeVertexNormals();
  g.userData = { ink };
  paint(g);
  return g;
}
function paint(g) {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(g.userData.ink ? colors.ink : colors.skin);
  for (let i = 0; i < n; i++) { col[3 * i] = c.r; col[3 * i + 1] = c.g; col[3 * i + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}
function show(geos) {
  for (const o of [...group.children]) { group.remove(o); o.geometry.dispose(); }
  for (const g of geos) {
    const m = new THREE.Mesh(g, material);
    m.customDepthMaterial = depthMat;
    m.castShadow = true;
    group.add(m);
  }
  const box = new THREE.Box3().setFromObject(group);
  if (!box.isEmpty()) U.uH.value = Math.max(5, box.max.z);
  return box;
}

// ---------------------------------------------------------------- inquadratura
let framedSize = 0;
function frame(box, force) {
  const size = box.getSize(new THREE.Vector3());
  const r = Math.max(size.x, size.y, size.z);
  if (!force && Math.abs(r - framedSize) < framedSize * 0.35) return;
  framedSize = r;
  const target = new THREE.Vector3(0, 0, size.z * 0.42);
  const dir = new THREE.Vector3(0.45, -1, 0.5).normalize();
  controls.target.copy(target);
  camera.position.copy(target).addScaledVector(dir, r * 2.6);
  sun.position.set(r * 1.2, -r * 1.5, r * 3);
  sun.target.position.set(0, 0, 0);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -r * 1.5; sc.right = sc.top = r * 1.5; sc.near = r * 0.5; sc.far = r * 8;
  sc.updateProjectionMatrix();
}

function resize() {
  const w = viewer.clientWidth, h = viewer.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewer);
resize();

// ---------------------------------------------------------------- tocchi e mouse
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let down = null, leanTarget = new THREE.Vector2(), hovering = false;
function toNdc(e) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
}
canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
canvas.addEventListener('pointerup', (e) => {
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }
  down = null;
  toNdc(e);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(group.children)[0];
  if (hit) { U.uPoke.value.copy(hit.point); U.uPokeAge.value = 0; U.uPokeAmp.value = 1; }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return;
  toNdc(e);
  hovering = true;
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  right.z = 0; right.normalize();
  leanTarget.set(right.x, right.y).multiplyScalar(ndc.x * 0.9);
});
canvas.addEventListener('pointerleave', () => { hovering = false; leanTarget.set(0, 0); });

// ---------------------------------------------------------------- worker
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const statusEl = document.getElementById('status');
const infoEl = document.getElementById('info');
let job = 0, busy = false, pending = null, firstBuild = true;
let frames = null, frameStart = 0, finalWaiting = null, current = null;
const FRAME_MS = 110;

function setStatus(text, err) {
  statusEl.hidden = !text;
  statusEl.textContent = text || '';
  statusEl.classList.toggle('err', !!err);
}
function requestBuild(morph = true) {
  pending = { morph: pending ? pending.morph || morph : morph };
  if (!busy) kick();
}
function kick() {
  if (!pending) return;
  const { morph } = pending;
  pending = null;
  busy = true;
  job++;
  setStatus('Si sta trasformando…');
  worker.postMessage({ type: 'build', job, params: { ...params }, morph });
}
worker.onmessage = ({ data }) => {
  if (data.type === 'frames') {
    if (data.job !== job || !data.frames.length) return;
    frames = data.frames.map((m) => makeGeometry(m, false));
    F.uFaceOn.value = 0;
    frameStart = performance.now();
    lastFrameIdx = -1;
    return;
  }
  busy = false;
  if (data.type === 'error') {
    setStatus(data.error, true);
    U.uBusy.value = 0;
  } else if (data.job === job) {
    const res = {
      geos: data.parts.map((p) => makeGeometry(p.mesh, p.ink)), face: data.face,
      parts: data.parts, info: data.info,
    };
    if (frames) finalWaiting = res; else showFinal(res);
  }
  if (pending) kick();
};

function showFinal(res) {
  for (const f of frames || []) f.dispose();
  frames = null; finalWaiting = null;
  current = res;
  const box = show(res.geos);
  setFace(res.face);
  frame(box, firstBuild);
  firstBuild = false;
  U.uSqAge.value = 0; U.uSqAmp.value = 0.1;
  U.uBusy.value = 0;
  if (!busy) setStatus('');
  const s = box.getSize(new THREE.Vector3());
  const cm3 = res.info.volume / 1000;
  infoEl.textContent = `${s.x.toFixed(0)} × ${s.y.toFixed(0)} × ${s.z.toFixed(0)} mm · ${cm3.toFixed(1).replace('.', ',')} cm³ · ~${Math.round(cm3 * 1.24)} g di PLA pieno`;
  updateDownloads();
}

// ---------------------------------------------------------------- animazione
const clock = new THREE.Clock();
let lastFrameIdx = -1;
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  U.uTime.value += dt;
  U.uPokeAge.value += dt;
  U.uSqAge.value += dt;
  U.uLean.value.lerp(hovering ? leanTarget : new THREE.Vector2(), 1 - Math.exp(-dt * 4));

  if (frames) {
    const i = Math.min(frames.length - 1, Math.floor((performance.now() - frameStart) / FRAME_MS));
    if (i !== lastFrameIdx) {
      lastFrameIdx = i;
      const keep = frames;
      // le geometrie dei fotogrammi si riusano: si tolgono dal gruppo senza liberarle
      for (const o of [...group.children]) { group.remove(o); if (!keep.includes(o.geometry)) o.geometry.dispose(); }
      const m = new THREE.Mesh(frames[i], material);
      m.customDepthMaterial = depthMat; m.castShadow = true;
      group.add(m);
      U.uH.value = Math.max(5, new THREE.Box3().setFromObject(group).max.z);
    }
    if (i === frames.length - 1) {
      if (finalWaiting) { group.clear(); showFinal(finalWaiting); lastFrameIdx = -1; }
      else U.uBusy.value = Math.min(1, U.uBusy.value + dt * 2);
    }
  } else if (busy && current) {
    U.uBusy.value = Math.min(0.6, U.uBusy.value + dt);
  }
  controls.update();
  renderer.render(scene, camera);
});

// ---------------------------------------------------------------- comandi
const shapesEl = document.getElementById('shapes');
let userModel = null; // { key, name }
function renderShapes() {
  shapesEl.innerHTML = '';
  const list = Object.entries(SHAPES).map(([k, s]) => ({ k, name: s.name, e: ICONS[k] || '•' }));
  if (userModel) list.push({ k: userModel.key, name: userModel.name, e: '📦' });
  for (const s of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = `<span class="e" aria-hidden="true">${s.e}</span><span></span>`;
    b.lastChild.textContent = s.name;
    b.title = s.name;
    b.classList.toggle('on', params.shape === s.k);
    b.onclick = () => { if (params.shape === s.k) return; params.shape = s.k; save(); renderShapes(); requestBuild(); };
    shapesEl.append(b);
  }
}
renderShapes();

const fmt = { molle: (v) => v + '%', colata: (v) => v + '%', gonfio: (v) => (v > 0 ? '+' : '') + v, facciaDim: (v) => v + '%', facciaAlt: (v) => v + '%', size: (v) => v + ' mm' };
let debounce = 0;
for (const id of Object.keys(fmt)) {
  const el = document.getElementById(id);
  const out = el.nextElementSibling;
  el.value = params[id];
  out.textContent = fmt[id](+el.value);
  el.addEventListener('input', () => {
    params[id] = +el.value;
    out.textContent = fmt[id](params[id]);
    save();
    clearTimeout(debounce);
    debounce = setTimeout(() => requestBuild(), 220);
  });
}
for (const id of ['espressione', 'faccia', 'qualita']) {
  const box = document.getElementById(id);
  const sync = () => box.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === params[id]));
  box.querySelectorAll('button').forEach((b) => {
    b.type = 'button';
    b.onclick = () => { if (params[id] === b.dataset.v) return; params[id] = b.dataset.v; sync(); save(); syncFaceControls(); requestBuild(id !== 'qualita'); };
  });
  sync();
}
const dueColori = document.getElementById('dueColori');
dueColori.checked = !!params.dueColori;
dueColori.onchange = () => { params.dueColori = dueColori.checked; save(); requestBuild(false); };
function syncFaceControls() {
  const none = params.faccia === 'nessuna';
  for (const id of ['facciaDim', 'facciaAlt', 'dueColori']) document.getElementById(id).disabled = none;
  document.querySelectorAll('#espressione button').forEach((b) => (b.disabled = none));
}
syncFaceControls();

for (const id of ['skin', 'ink']) {
  const el = document.getElementById(id);
  el.value = colors[id];
  el.addEventListener('input', () => {
    colors[id] = el.value; save();
    F.uInk.value.set(colors.ink);
    for (const o of group.children) paint(o.geometry);
    if (current) for (const g of current.geos) if (!group.children.some((o) => o.geometry === g)) paint(g);
  });
}

// ---------------------------------------------------------------- modelli dell'utente
const dropEl = document.getElementById('drop');
async function openFile(file) {
  try {
    setStatus('Leggo ' + file.name + '…');
    const r = await loadModel(file.name, await file.arrayBuffer());
    const total = r.slots.reduce((s, x) => s + x.pos.length, 0);
    const pos = new Float32Array(total);
    let o = 0;
    for (const s of r.slots) { pos.set(s.pos, o); o += s.pos.length; }
    const key = 'file:' + Date.now();
    worker.postMessage({ type: 'source', key, pos }, [pos.buffer]);
    userModel = { key, name: file.name.replace(/\.[^.]+$/, '').slice(0, 18) };
    params.shape = key;
    renderShapes();
    requestBuild();
  } catch (e) {
    setStatus(String(e.message || e), true);
  }
}
document.getElementById('file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) openFile(f); e.target.value = ''; });
viewer.addEventListener('dragover', (e) => { e.preventDefault(); dropEl.hidden = false; });
viewer.addEventListener('dragleave', (e) => { if (e.target === dropEl) dropEl.hidden = true; });
viewer.addEventListener('drop', (e) => { e.preventDefault(); dropEl.hidden = true; const f = e.dataTransfer.files[0]; if (f) openFile(f); });

// ---------------------------------------------------------------- download
const dl3 = document.getElementById('dl3mf'), dlS = document.getElementById('dlstl'), dlNote = document.getElementById('dlnote');
function baseName() {
  const s = SHAPES[params.shape] ? params.shape : (userModel ? userModel.name : 'modello');
  return `gelatina_${s.replace(/[^\w-]+/g, '_')}_${params.size}mm`;
}
function updateDownloads() {
  const two = current && current.parts.length > 1;
  dl3.disabled = dlS.disabled = !current;
  dlNote.textContent = two
    ? 'Il 3MF ha corpo e faccina come oggetti separati: in Bambu Studio rispondi "sì" quando chiede se unirli in un oggetto solo, poi dai un filamento a ciascuna parte.'
    : 'Il file non contiene impostazioni di stampa.';
}
function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const asMesh = (p) => ({ vertProperties: p.mesh.pos, triVerts: p.mesh.idx, numProp: 3 });
dl3.onclick = () => {
  if (!current) return;
  const objects = current.parts.map((p) => ({ name: p.name === 'corpo' ? 'Gelatina' : 'Faccina', mesh: asMesh(p) }));
  download(to3MF(objects, { title: baseName() }), baseName() + '.3mf', 'model/3mf');
};
dlS.onclick = () => {
  if (!current) return;
  const ms = current.parts.map(asMesh);
  let mesh = ms[0];
  if (ms.length > 1) {
    const nv = ms.reduce((s, m) => s + m.vertProperties.length, 0), nt = ms.reduce((s, m) => s + m.triVerts.length, 0);
    const V = new Float32Array(nv), T = new Uint32Array(nt);
    let ov = 0, ot = 0;
    for (const m of ms) {
      V.set(m.vertProperties, ov);
      for (let i = 0; i < m.triVerts.length; i++) T[ot + i] = m.triVerts[i] + ov / 3;
      ov += m.vertProperties.length; ot += m.triVerts.length;
    }
    mesh = { vertProperties: V, triVerts: T, numProp: 3 };
  }
  download(toSTL(mesh), baseName() + '.stl', 'model/stl');
};
updateDownloads();

// via
requestBuild(false);
window.gelatina = { params, requestBuild, U };
