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

  await page.click('#shapes button:has-text("Tazza")');
  for (const ms of [500, 350, 350, 350]) { await page.waitForTimeout(ms); await shot('2-morph-' + Date.now() % 100000); }
  await done(); log('tazza: ' + await page.textContent('#info')); await shot('3-tazza');

  await page.click('#faccia button[data-v=incisa]');
  await page.click('#espressione button[data-v=sorpreso]');
  await done(); await shot('4-incisa');

  await page.click('#shapes button:has-text("Sedia")');
  await page.$eval('#molle', (e) => { e.value = 90; e.dispatchEvent(new Event('input')); });
  await done(); log('sedia: ' + await page.textContent('#info')); await shot('5-sedia');

  await page.click('#shapes button:has-text("Papera")');
  await page.click('#faccia button[data-v=rilievo]');
  await page.click('#dueColori');
  await page.$eval('#molle', (e) => { e.value = 40; e.dispatchEvent(new Event('input')); });
  await done(); await shot('6-papera');

  // colpetto
  await page.mouse.click(400, 430); await page.waitForTimeout(250); await shot('7-colpetto');

  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#dl3mf')]);
  log('download ' + d.suggestedFilename());
  await d.saveAs('out/' + d.suggestedFilename());
} catch (e) {
  console.log('FALLITO', e.message); await shot('fail');
}
console.log(errors.length ? 'ERRORI:\n' + errors.join('\n') : 'nessun errore in console');
await browser.close(); server.close();
