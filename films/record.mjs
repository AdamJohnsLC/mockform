// Records the films of the landing page: node films/record.mjs [scene,scene] [pc,phone]
// Needs Chrome and ffmpeg. Each film is taken picture by picture, so a slow computer gives the same result.
// Writes public/films/<scene>-<size>.mp4 and .webp (its first picture). Browsers keep them for a week (public/_headers):
// after a change give the new files a new name or a ?2 in index.html and home.js.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), PUB = path.join(HERE, '../public'), OUT = path.join(PUB, 'films'), FPS = 30;
const LONG = { listening: 16, reading: 16, writing: 12, speaking: 13, results: 8 }, HOLD = 1.6, FADE = 0.5; // seconds; the end rests, then melts into the first picture
const SIZE = { pc: [800, 560, 1.6], phone: [350, 430, 2.24] };
const scenes = (process.argv[2] || Object.keys(LONG).join()).split(','), sizes = (process.argv[3] || 'pc,phone').split(','), at = process.env.AT; // AT=0.7: only that moment, as a png in the temp folder
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const srv = http.createServer((q, r) => { const u = new URL(q.url, 'http://x').pathname, f = [path.join(HERE, u), path.join(PUB, u)].find((x) => fs.existsSync(x) && fs.statSync(x).isFile()); if (!f) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': TYPE[path.extname(f)] || '' }); r.end(fs.readFileSync(f)); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'films-')), exe = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find((x) => x && fs.existsSync(x));
const chrome = spawn(exe, ['--headless=new', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--hide-scrollbars', '--no-first-run', '--remote-debugging-port=0', '--user-data-dir=' + path.join(dir, 'chrome'), 'about:blank'], { stdio: 'ignore' });
let port; while (!port) { await wait(200); try { port = fs.readFileSync(path.join(dir, 'chrome/DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {} }
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'), ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
let id = 0; const pend = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { pend.get(d.id)(d.result || d); pend.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const run = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); };
fs.mkdirSync(OUT, { recursive: true });
for (const size of sizes) for (const scene of scenes) {
  const [w, h, x] = SIZE[size], T = LONG[scene], n = T * FPS, play = T - HOLD - FADE, name = `${scene}-${size}`, t0 = Date.now();
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: x, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${srv.address().port}/stage.html?scene=${scene}&size=${size}` }); await wait(700); await run('document.fonts.ready');
  const snap = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
  const first = await (async () => { await run('Stage.at(0,0,1000)'); return snap(); })();
  if (at) { for (let i = 0; i <= at * 100; i++) await run(`Stage.at(${i / 100},${i * play / 100},100)`); fs.writeFileSync(path.join(process.env.TO || dir, name + '.png'), await snap()); continue; }
  const png = path.join(dir, name + '.png'); fs.writeFileSync(png, first);
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', FPS, '-c:v', 'png', '-i', '-', '-loop', '1', '-framerate', FPS, '-t', FADE + 0.2, '-i', png,
    '-filter_complex', `[0][1]xfade=transition=fade:duration=${FADE}:offset=${T - FADE},scale=trunc(iw/2)*2:trunc(ih/2)*2:out_color_matrix=bt709,format=yuv420p`, '-t', T,
    '-c:v', 'libx264', '-preset', 'veryslow', '-profile:v', 'high', '-refs', '4', '-level', '4.0', /* what a cheap phone can play */ '-tune', 'animation', '-crf', process.env.CRF || '25', '-g', FPS * 4, '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', path.join(OUT, name + '.mp4')], { stdio: ['pipe', 'inherit', 'inherit'] });
  for (let i = 0; i < n; i++) { const t = i / FPS; await run(`Stage.at(${Math.min(1, t / play)},${t},${1000 / FPS})`); if (!ff.stdin.write(await snap())) await new Promise((r) => ff.stdin.once('drain', r)); }
  ff.stdin.end(); await new Promise((r) => ff.on('close', r));
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(OUT, name + '.mp4'), '-frames:v', '1', '-c:v', 'libwebp', '-quality', '62', path.join(OUT, name + '.webp')], { stdio: 'inherit' });
  console.log(name, Math.round(fs.statSync(path.join(OUT, name + '.mp4')).size / 1024) + ' KB', Math.round((Date.now() - t0) / 1000) + ' s');
}
await send('Browser.close').catch(() => {}); srv.close(); await wait(500); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); process.exit(0);
