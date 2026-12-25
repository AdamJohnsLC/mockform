// The still pictures behind the parts of the landing page: node films/still.mjs
// Drawn by public/world.js once, so visitors download a picture and their graphics card has nothing to do.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { spawn, spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public'), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const JOBS = [['listening', 1, 1920, 1080, 1], ['reading', 2, 1920, 1080, 1], ['writing', 3, 1920, 1080, 1], ['speaking', 4, 1920, 1080, 1], ['results', 5, 1920, 1080, 1], ['book', 6, 1920, 1080, 1], ['start-phone', 0, 430, 760, 2]];
const srv = http.createServer((q, r) => { const f = path.join(PUB, q.url); if (q.url === '/world.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end(fs.readFileSync(f)); } r.writeHead(200, { 'content-type': 'text/html' }); r.end('<body style="margin:0"><canvas id="w" style="width:100vw;height:100vh;display:block"></canvas><script src="/world.js"></script>'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stills-')), exe = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((x) => x && fs.existsSync(x));
spawn(exe, ['--headless=new', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + path.join(dir, 'chrome'), 'about:blank'], { stdio: 'ignore' });
let port; while (!port) { await wait(200); try { port = fs.readFileSync(path.join(dir, 'chrome/DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {} }
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'), ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { pend.get(d.id)(d.result || d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
for (const [name, k, w, h, x] of JOBS) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: x, mobile: false }); await send('Page.navigate', { url: `http://127.0.0.1:${srv.address().port}/` }); await wait(700);
  await send('Runtime.evaluate', { expression: `var W = World.start(document.getElementById("w")); new Promise(function (r) { requestAnimationFrame(function () { W.draw(${k}, 6, [0, 0]); r(); }); })`, awaitPromise: true });
  const png = path.join(dir, name + '.png'); fs.writeFileSync(png, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', png, '-c:v', 'libwebp', '-quality', '62', path.join(PUB, 'films', 'back-' + name + '.webp')], { stdio: 'inherit' }); console.log(name, Math.round(fs.statSync(path.join(PUB, 'films', 'back-' + name + '.webp')).size / 1024) + ' KB');
}
await send('Browser.close').catch(() => {}); srv.close(); await wait(500); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); process.exit(0);
