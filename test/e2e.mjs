// Prova nel browser vero (Chrome headless con swiftshader). Screenshot in out/.
// Uso: node test/e2e.mjs   (usa playwright-core installato in Documents/officina)
import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { homedir } from 'node:os';

const { chromium } = await import(pathToFileURL(join(homedir(), 'Documents/officina/node_modules/playwright-core/index.mjs')).href);
const root = resolve('.');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  try { const data = await readFile(join(root, p)); res.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream' }); res.end(data); } catch { res.writeHead(404); res.end(); }
}).listen(8766);

await mkdir('out', { recursive: true });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));

const done = () => page.waitForFunction(() => document.getElementById('status').hidden && document.getElementById('info').textContent, null, { timeout: 120000 }).then(() => page.waitForTimeout(900));
const shot = (n) => page.screenshot({ path: `out/${n}.png` });
const t = Date.now();
const log = (s) => console.log(String(Date.now() - t).padStart(6), s);

try {
  await page.goto('http://localhost:8766/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await done(); log('blob: ' + await page.textContent('#info')); await shot('1-blob');
  // faccina nuova da vicino
  await page.evaluate(() => { const g = window.gelatina, f = g.current.face; g.controls.target.set(...f.p); g.camera.position.set(f.p[0] + 8, f.p[1] - f.W * 1.8, f.p[2] + 6); g.controls.update(); });
  await page.waitForTimeout(500); await shot('1b-faccia');
  await page.evaluate(() => { const g = window.gelatina; g.controls.target.set(0, 0, 14); g.camera.position.set(60, -150, 80); g.controls.update(); g.camera.updateMatrixWorld(); });
  for (const p of ['Saluto', 'Sciolto', 'Allungato', 'Abbraccio']) {
    await page.click(`#pose button:has-text("${p}")`);
    await done(); log(p + ': ' + await page.textContent('#info')); await shot('1c-posa-' + p);
  }
  await page.click('#pose button:has-text("Base")'); await done();
  await page.check('#modella'); await page.waitForTimeout(600); await shot('1d-maniglie');
  // trascino la mano destra (ultimo pezzo) verso l'alto
  const hp = await page.evaluate(() => {
    const g = window.gelatina, c = document.getElementById('c').getBoundingClientRect();
    g.camera.updateMatrixWorld();
    const h = g.handles.children[g.handles.children.length - 1].position.clone().project(g.camera);
    return [c.left + (h.x + 1) / 2 * c.width, c.top + (1 - h.y) / 2 * c.height];
  });
  await page.mouse.move(...hp); await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(hp[0] + i * 3, hp[1] - i * 14);
  await shot('1e-trascino-mano'); await page.mouse.up();
  await done(); await shot('1f-mano-alzata');
  log('posa ' + await page.evaluate(() => window.gelatina.params.pose.name + ' ' + JSON.stringify(window.gelatina.params.pose.parts.map((p) => (p.b || p.c).map((x) => +x.toFixed(2))))));
  await page.uncheck('#modella');
  await page.click('#pose button:has-text("Base")'); await done();
  await page.click('#shapes button:has-text("Tazza")');
  for (const ms of [500, 350, 350, 350]) { await page.waitForTimeout(ms); await shot('2-morph-' + Date.now() % 100000); }
  await done(); log('tazza: ' + await page.textContent('#info')); await shot('3-tazza');

  await page.click('#faccia button[data-v=incisa]');
  await page.click('#espressione button[data-v=sorpreso]');
  await done(); await shot('4-incisa');

  // primo piano della faccina (per giudicare i bordi)
  const closeup = async (name) => {
    await page.evaluate(() => {
      const g = window.gelatina, f = g.current.face;
      g.controls.target.set(...f.p);
      g.camera.position.set(f.p[0] + f.N[0] * f.W * 1.6 + f.U[0] * f.W * 0.4, f.p[1] + f.N[1] * f.W * 1.6 + f.U[1] * f.W * 0.4, f.p[2] + f.N[2] * f.W * 1.6 + 0.3 * f.W);
      g.controls.update();
    });
    await page.waitForTimeout(400); await shot(name);
  };
  await closeup('4b-incisa-vicino');
  await page.click('#faccia button[data-v=rilievo]');
  await page.click('#espressione button[data-v=felice]');
  await done(); await closeup('4c-rilievo-vicino');

  // trascinamento: dalla faccina verso il fianco della tazza (opposto al manico)
  await page.evaluate(() => { const g = window.gelatina; g.controls.target.set(0, 0, 18); g.camera.position.set(-110, -150, 90); g.controls.update(); });
  await page.waitForTimeout(400);
  const pts = await page.evaluate(() => {
    const g = window.gelatina, f = g.current.face, c = document.getElementById('c').getBoundingClientRect();
    g.camera.updateMatrixWorld();
    const proj = (x, y, z) => { const v = g.camera.position.clone().set(x, y, z).project(g.camera); return [c.left + (v.x + 1) / 2 * c.width, c.top + (1 - v.y) / 2 * c.height]; };
    return { a: proj(...f.p), b: proj(-27, 0, 20) };
  });
  log('pick ' + JSON.stringify(await page.evaluate(([x, y]) => { const h = window.gelatina.pick(x, y); return h ? { p: h.point.toArray().map((v) => +v.toFixed(1)), on: window.gelatina.onFace(h.point), busy: document.getElementById('status').hidden } : null; }, pts.a)) + ' a=' + pts.a.map(Math.round));
  await page.mouse.move(...pts.a);
  await page.mouse.down();
  log('drag ' + JSON.stringify(await page.evaluate(() => !!window.gelatina.drag)));
  for (let i = 1; i <= 12; i++) await page.mouse.move(pts.a[0] + (pts.b[0] - pts.a[0]) * i / 12, pts.a[1] + (pts.b[1] - pts.a[1]) * i / 12);
  await shot('4d-trascino');
  await page.mouse.up();
  await done(); await shot('4e-spostata');
  log('facePos ' + JSON.stringify(await page.evaluate(() => window.gelatina.params.facePos)));
  log('normale ' + JSON.stringify(await page.evaluate(() => window.gelatina.current.face.N.map((x) => +x.toFixed(2)))));
  await page.click('#facciaRot').catch(() => {});
  await page.$eval('#facciaRot', (e) => { e.value = 30; e.dispatchEvent(new Event('input')); });
  await done(); await closeup('4f-ruotata');

  await page.click('#shapes button:has-text("Sedia")');
  await page.$eval('#molle', (e) => { e.value = 90; e.dispatchEvent(new Event('input')); });
  await done(); log('sedia: ' + await page.textContent('#info')); await shot('5-sedia');

  await page.click('#shapes button:has-text("Papera")');
  await page.click('#dueColori');
  await page.$eval('#molle', (e) => { e.value = 40; e.dispatchEvent(new Event('input')); });
  await done(); await shot('6-papera');
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#dl3mf')]);
  log('download ' + d.suggestedFilename());
  await d.saveAs('out/' + d.suggestedFilename());
} catch (e) {
  console.log('FALLITO', e.message); await shot('fail');
}
console.log(errors.length ? 'ERRORI:\n' + errors.join('\n') : 'nessun errore in console');
await browser.close(); server.close();
