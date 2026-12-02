// Pagina: scena 3D, gelatina che trema, comandi, caricamento modelli e download.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadModel } from './loaders.js';
import { toSTL, to3MF } from './export.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { DEFAULTS, SHAPES, POSES, facePrims, faceTexture, faceFrame, toOut, toUnit } from './sdf.js';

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
// anteprima della faccina mentre la trascini: disegno 2D proiettato lungo la normale del punto
const blankTex = () => { const t = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat); t.needsUpdate = true; return t; };
const F = {
  uFaceOn: { value: 0 }, uInk: { value: new THREE.Color(colors.ink) },
  uDrawTex: { value: blankTex() }, uDrawMin: { value: new THREE.Vector2() }, uDrawSize: { value: new THREE.Vector2(1, 1) }, uDrawScale: { value: 1 },
  uP: { value: new THREE.Vector3() }, uU: { value: new THREE.Vector3(1, 0, 0) }, uV: { value: new THREE.Vector3(0, 0, 1) }, uN: { value: new THREE.Vector3(0, -1, 0) },
  uFaceDepth: { value: 1 },
};
const FACE_FRAG = /* glsl */ `
uniform float uFaceOn, uDrawScale, uFaceDepth;
uniform vec3 uInk, uP, uU, uV, uN;
uniform sampler2D uDrawTex;
uniform vec2 uDrawMin, uDrawSize;
varying vec3 vObj;
`;
const FACE_APPLY = /* glsl */ `
if (uFaceOn > 0.5) {
  vec3 d3 = vObj - uP;
  vec2 ud = (vec2(dot(d3, uU), dot(d3, uV)) - uDrawMin) / uDrawSize;
  if (ud.x > 0.0 && ud.y > 0.0 && ud.x < 1.0 && ud.y < 1.0 && abs(dot(d3, uN)) < uFaceDepth) {
    float d = (0.5 - texture2D(uDrawTex, ud).r) * uDrawScale;
    float w = max(fwidth(d), 1e-4);
    diffuseColor.rgb = mix(diffuseColor.rgb, uInk, 1.0 - smoothstep(-w, w, d));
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
const skinMat = jellify(new THREE.MeshPhysicalMaterial({
  color: colors.skin, roughness: 0.34, clearcoat: 0.7, clearcoatRoughness: 0.2,
  sheen: 0.2, sheenRoughness: 0.6, sheenColor: new THREE.Color('#ffe3f4'),
}), true);
const inkMat = jellify(new THREE.MeshPhysicalMaterial({ color: colors.ink, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.3 }), false);
const mats = [skinMat, inkMat];
const depthMat = jellify(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));

let drawKey = '';
function prepareDrawTex(face) {
  const key = `${params.espressione}|${face.W}|${face.t}`;
  if (key === drawKey) return;
  drawKey = key;
  const o = faceTexture(facePrims(params.espressione, face.t), face.W);
  const t = new THREE.DataTexture(o.data, o.nx, o.ny, THREE.RedFormat, THREE.UnsignedByteType);
  t.unpackAlignment = 1; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  F.uDrawTex.value.dispose();
  F.uDrawTex.value = t;
  F.uDrawMin.value.fromArray(o.min); F.uDrawSize.value.fromArray(o.size); F.uDrawScale.value = o.scale;
  F.uFaceDepth.value = face.W * 0.35;
}
function setPreview(p, n) {
  if (!p) { F.uFaceOn.value = 0; inkMat.color.set(colors.ink); return; }
  const fr = faceFrame([n.x, n.y, n.z], params.facciaRot || 0);
  F.uP.value.copy(p); F.uU.value.fromArray(fr.U); F.uV.value.fromArray(fr.V); F.uN.value.fromArray(fr.N);
  F.uFaceOn.value = 1;
  inkMat.color.set(colors.skin); // la faccina vecchia si spegne mentre la sposti
}

const group = new THREE.Group();
scene.add(group);

// crease: spigoli vivi sulle pareti della faccina, superficie liscia altrove (normali calcolate in mm)
function makeGeometry(m, crisp) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
  g.setIndex(new THREE.BufferAttribute(m.idx, 1));
  if (!crisp) { g.computeVertexNormals(); return g; }
  for (const gr of m.groups || []) g.addGroup(gr.start, gr.count, gr.ink ? 1 : 0);
  const c = toCreasedNormals(g, (40 * Math.PI) / 180);
  g.dispose();
  return c;
}
function show(geos) {
  for (const o of [...group.children]) { group.remove(o); o.geometry.dispose(); }
  for (const g of geos) {
    const m = new THREE.Mesh(g, g.groups.length ? mats : skinMat);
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
// tocco breve = colpetto che fa tremare; trascinare la faccina = spostarla; trascinare altrove = girare
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let down = null, drag = null, leanTarget = new THREE.Vector2(), hovering = false, lastHover = 0;
function toNdc(e) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
}
function pick(e) {
  toNdc(e);
  ray.setFromCamera(ndc, camera);
  return ray.intersectObjects(group.children)[0];
}
function onFace(pt) {
  const f = current && current.face;
  if (!f || frames) return false;
  const d = [pt.x - f.p[0], pt.y - f.p[1], pt.z - f.p[2]];
  const dot = (a) => d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
  const u = dot(f.U) / f.W, v = dot(f.V) / f.W, w = dot(f.N) / f.W;
  return Math.abs(u) < 0.5 && v > -0.3 && v < 0.26 && Math.abs(w) < 0.4;
}
function poke(pt) { U.uPoke.value.copy(pt); U.uPokeAge.value = 0; U.uPokeAmp.value = 1; }

// in fase di cattura, prima di OrbitControls: se si prende la faccina la rotazione resta ferma
viewer.addEventListener('pointerdown', (e) => {
  if (e.target !== canvas) return;
  down = { x: e.clientX, y: e.clientY };
  if (startHandleDrag(e)) return;
  const hit = pick(e);
  if (hit && onFace(hit.point)) {
    drag = { moved: false, p: null, n: null, start: hit.point.clone() };
    controls.enabled = false;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  }
}, { capture: true });

canvas.addEventListener('pointermove', (e) => {
  if (hdrag) { moveHandle(e); return; }
  if (drag) {
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) drag.moved = true;
    if (!drag.moved) return;
    const hit = pick(e);
    if (hit) {
      drag.p = hit.point.clone();
      drag.n = (hit.normal || hit.face.normal).clone().normalize();
      setPreview(drag.p, drag.n);
    }
    return;
  }
  if (e.pointerType !== 'mouse') return;
  toNdc(e);
  hovering = true;
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  right.z = 0; right.normalize();
  leanTarget.set(right.x, right.y).multiplyScalar(ndc.x * 0.9);
  // manina sopra la faccina (raggio non a ogni movimento: la mesh è grande)
  const now = performance.now();
  if (!e.buttons && now - lastHover > 90) {
    lastHover = now;
    const hit = pick(e);
    canvas.style.cursor = pickHandle(e) != null || (hit && onFace(hit.point)) ? 'grab' : '';
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (hdrag) { endHandleDrag(); down = null; return; }
  if (drag) {
    const d = drag;
    drag = null;
    controls.enabled = true;
    canvas.style.cursor = '';
    if (d.moved && d.p) {
      const s = current.face.size;
      params.facePos = { p: d.p.toArray().map((c) => c / s) };
      save();
      syncFaceControls();
      requestBuild(false);
    } else {
      setPreview(null);
      poke(d.start);
    }
    down = null;
    return;
  }
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }
  down = null;
  const hit = pick(e);
  if (hit) poke(hit.point);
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
    frameStart = performance.now();
    lastFrameIdx = -1;
    updateHandles();
    return;
  }
  busy = false;
  if (data.type === 'error') {
    setStatus(data.error, true);
    U.uBusy.value = 0;
  } else if (data.job === job) {
    const res = {
      geos: data.parts.map((p) => makeGeometry(p.mesh, true)), face: data.face,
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
  setPreview(null);
  if (res.face) prepareDrawTex(res.face);
  frame(box, firstBuild);
  firstBuild = false;
  U.uSqAge.value = 0; U.uSqAmp.value = 0.1;
  U.uBusy.value = 0;
  if (!busy) setStatus('');
  const s = box.getSize(new THREE.Vector3());
  const cm3 = res.info.volume / 1000;
  infoEl.textContent = `${s.x.toFixed(0)} × ${s.y.toFixed(0)} × ${s.z.toFixed(0)} mm · ${cm3.toFixed(1).replace('.', ',')} cm³ · ~${Math.round(cm3 * 1.24)} g di PLA pieno`;
  if (res.info.faceMissing) infoEl.textContent += ' · la faccina qui non trova posto';
  updateDownloads();
  updateHandles();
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
      const m = new THREE.Mesh(frames[i], skinMat);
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
    b.onclick = () => { if (params.shape === s.k) return; params.shape = s.k; params.facePos = null; save(); renderShapes(); syncFaceControls(); syncPoses(); updateHandles(); requestBuild(); };
    shapesEl.append(b);
  }
}
renderShapes();

const fmt = { molle: (v) => v + '%', colata: (v) => v + '%', gonfio: (v) => (v > 0 ? '+' : '') + v, facciaDim: (v) => v + '%', facciaRot: (v) => v + '°', size: (v) => v + ' mm' };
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
const resetFace = document.getElementById('resetFace');
resetFace.onclick = () => { params.facePos = null; save(); syncFaceControls(); requestBuild(false); };
function syncFaceControls() {
  const none = params.faccia === 'nessuna';
  for (const id of ['facciaDim', 'facciaRot', 'dueColori']) document.getElementById(id).disabled = none;
  resetFace.disabled = none || !params.facePos;
  document.querySelectorAll('#espressione button').forEach((b) => (b.disabled = none));
}
syncFaceControls();

for (const id of ['skin', 'ink']) {
  const el = document.getElementById(id);
  el.value = colors[id];
  el.addEventListener('input', () => {
    colors[id] = el.value; save();
    F.uInk.value.set(colors.ink);
    skinMat.color.set(colors.skin);
    inkMat.color.set(colors.ink);
  });
}

// ---------------------------------------------------------------- pose e maniglie (solo per Lui)
// Ogni pezzo del corpo ha un pallino: pancia, lobi e bozzi al centro, braccine sulla mano.
const clonePose = (k) => ({ name: k, parts: JSON.parse(JSON.stringify(POSES[k].parts)) });
const pose = () => { if (!params.pose) params.pose = clonePose('base'); return params.pose; };
const handles = new THREE.Group();
handles.renderOrder = 10;
scene.add(handles);
const handleGeo = new THREE.SphereGeometry(1, 20, 14);
const handleMat = () => new THREE.MeshBasicMaterial({ color: 0xc9579f, depthTest: false, transparent: true, opacity: 0.9 });
let selected = -1, hdrag = null, modella = false;
const pointOf = (p) => (p.t === 'c' ? p.b : p.c);
const handlesOn = () => modella && params.shape === 'blob' && current && current.info.map && !frames;

function updateHandles() {
  handles.visible = !!handlesOn();
  if (!handles.visible) return;
  const parts = pose().parts, map = current.info.map;
  while (handles.children.length < parts.length) { const m = new THREE.Mesh(handleGeo, handleMat()); m.renderOrder = 10; handles.add(m); }
  while (handles.children.length > parts.length) { const m = handles.children.pop(); m.material.dispose(); }
  const r = params.size * 0.022;
  parts.forEach((p, i) => {
    const m = handles.children[i];
    m.position.fromArray(toOut(map, pointOf(p)));
    m.scale.setScalar(i === selected ? r * 1.35 : r);
    m.material.color.set(i === selected ? 0x6c2a3e : 0xc9579f);
    m.userData.idx = i;
  });
  syncPoseTools();
}
// il gemello dall'altra parte (stesso tipo, posizione specchiata in X)
function mirrorOf(i) {
  const parts = pose().parts, p = parts[i], q = pointOf(p);
  if (Math.abs(q[0]) < 0.02) return -1;
  let best = -1, bd = 0.05;
  parts.forEach((o, j) => {
    if (j === i || o.t !== p.t) return;
    const w = pointOf(o), d = Math.hypot(w[0] + q[0], w[1] - q[1], w[2] - q[2]);
    if (d < bd) { bd = d; best = j; }
  });
  return best;
}
function pickHandle(e) {
  if (!handlesOn()) return null;
  toNdc(e);
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(handles.children)[0];
  return hit ? hit.object.userData.idx : null;
}
function startHandleDrag(e) {
  const i = pickHandle(e);
  if (i == null) return false;
  selected = i;
  const parts = pose().parts, q = pointOf(parts[i]);
  const n = camera.getWorldDirection(new THREE.Vector3());
  const at = new THREE.Vector3().fromArray(toOut(current.info.map, q));
  hdrag = {
    i, mirror: document.getElementById('simm').checked ? mirrorOf(i) : -1,
    lockX: document.getElementById('simm').checked && Math.abs(q[0]) < 0.02,
    plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n, at), moved: false,
  };
  controls.enabled = false;
  canvas.setPointerCapture(e.pointerId);
  canvas.style.cursor = 'grabbing';
  updateHandles();
  return true;
}
function moveHandle(e) {
  toNdc(e);
  ray.setFromCamera(ndc, camera);
  const pt = ray.ray.intersectPlane(hdrag.plane, new THREE.Vector3());
  if (!pt) return;
  hdrag.moved = true;
  const parts = pose().parts, map = current.info.map;
  const u = toUnit(map, [pt.x, pt.y, Math.max(0, pt.z)]);
  if (hdrag.lockX) u[0] = 0;
  const set = (p, v) => { if (p.t === 'c') p.b = v; else p.c = v; };
  set(parts[hdrag.i], u);
  if (hdrag.mirror >= 0) set(parts[hdrag.mirror], [-u[0], u[1], u[2]]);
  pose().name = 'custom';
  updateHandles();
}
function endHandleDrag() {
  const moved = hdrag.moved;
  hdrag = null;
  controls.enabled = true;
  canvas.style.cursor = '';
  syncPoses();
  if (moved) { save(); requestBuild(true); }
}
function scalePart(i, f) {
  const parts = pose().parts;
  const one = (p) => { if (p.t === 'c') { p.r *= f; p.r2 *= f; } else p.r = p.r.map((x) => x * f); };
  one(parts[i]);
  const j = document.getElementById('simm').checked ? mirrorOf(i) : -1;
  if (j >= 0) one(parts[j]);
  pose().name = 'custom';
  syncPoses(); save();
  clearTimeout(debounce);
  debounce = setTimeout(() => requestBuild(true), 350);
}
// rotella sopra un pallino = più grande / più piccolo (e niente zoom della vista)
viewer.addEventListener('wheel', (e) => {
  const i = pickHandle(e);
  if (i == null) return;
  e.preventDefault(); e.stopPropagation();
  selected = i;
  scalePart(i, e.deltaY < 0 ? 1.08 : 1 / 1.08);
  updateHandles();
}, { capture: true, passive: false });

const poseSec = document.getElementById('poseSec'), poseBox = document.getElementById('pose');
for (const [k, p] of Object.entries(POSES)) {
  const b = document.createElement('button');
  b.type = 'button'; b.dataset.v = k; b.textContent = p.name;
  b.onclick = () => { params.pose = clonePose(k); params.facePos = null; selected = -1; save(); syncPoses(); syncFaceControls(); requestBuild(true); };
  poseBox.append(b);
}
function syncPoses() {
  poseSec.hidden = params.shape !== 'blob';
  const name = params.pose ? params.pose.name : 'base';
  poseBox.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === name));
}
function syncPoseTools() {
  document.getElementById('modTools').hidden = !modella;
  const parts = pose().parts;
  for (const id of ['piu', 'meno']) document.getElementById(id).disabled = selected < 0;
  document.getElementById('togli').disabled = selected < 0 || parts.length < 2;
}
document.getElementById('modella').onchange = (e) => { modella = e.target.checked; selected = -1; syncPoseTools(); updateHandles(); };
document.getElementById('piu').onclick = () => { if (selected >= 0) { scalePart(selected, 1.15); updateHandles(); } };
document.getElementById('meno').onclick = () => { if (selected >= 0) { scalePart(selected, 1 / 1.15); updateHandles(); } };
document.getElementById('togli').onclick = () => {
  const parts = pose().parts;
  if (selected < 0 || parts.length < 2) return;
  const j = document.getElementById('simm').checked ? mirrorOf(selected) : -1;
  pose().parts = parts.filter((_, k) => k !== selected && k !== j);
  pose().name = 'custom'; selected = -1;
  syncPoses(); save(); updateHandles(); requestBuild(true);
};
document.getElementById('aggiungi').onclick = () => {
  pose().parts.push({ t: 'e', c: [0, -0.3, 0.45], r: [0.12, 0.12, 0.12], k: 0.1 });
  pose().name = 'custom'; selected = pose().parts.length - 1;
  syncPoses(); save(); updateHandles(); requestBuild(true);
};

syncPoses();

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
    params.facePos = null;
    renderShapes();
    syncFaceControls();
    syncPoses();
    updateHandles();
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
window.gelatina = { params, requestBuild, U, camera, controls, get current() { return current; }, get drag() { return drag; }, handles, onFace, pick: (x, y) => pick({ clientX: x, clientY: y }) };
