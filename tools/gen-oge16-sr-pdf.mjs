#!/usr/bin/env node
// Генерация 20 PDF-вариантов самостоятельной работы по заданию 16.
//
//   node tools/gen-oge16-sr-pdf.mjs
//
// Скрипт открывает настоящий oge16.html в headless Chrome, берёт из него
// готовые блоки условий (#taskCard .task-text) для всех 80 задач и печатает
// 20 вариантов по 4 задачи в files/oge16-sr/variant-NN.pdf.
// Нужен Chrome/Chromium (CHROME=путь) и Node 22+ (глобальный WebSocket).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'files/oge16-sr');
const planFile = path.join(root, 'tools/oge16-sr-variants.json');
const trainerFile = path.join(root, 'oge16.html');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHROME = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean).find((p) => fs.existsSync(p));
if (!CHROME) {
  console.error('Chrome/Chromium не найден (задайте CHROME=путь)');
  process.exit(1);
}
if (typeof WebSocket === 'undefined') {
  console.error('Нужен Node 22+ (глобальный WebSocket для CDP)');
  process.exit(1);
}

const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
if (!Array.isArray(plan.variants) || plan.variants.length !== 20) {
  console.error('tools/oge16-sr-variants.json: ожидалось 20 вариантов');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/oge.html';
    const file = path.resolve(root, '.' + rel);
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const data = fs.readFileSync(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const site = `http://127.0.0.1:${server.address().port}`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oge-sr-pdf-'));
const chromeArgs = [
  '--headless=new',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--no-default-browser-check',
  '--hide-scrollbars',
  '--remote-debugging-port=0',
  `--user-data-dir=${profile}`,
  'about:blank',
];
if (process.env.CI || (typeof process.getuid === 'function' && process.getuid() === 0)) {
  chromeArgs.unshift('--no-sandbox', '--disable-setuid-sandbox');
}
const chrome = spawn(CHROME, chromeArgs, { stdio: 'ignore', detached: process.platform !== 'win32' });

let cdpPort = 0;
let cdp = null;
let targetId = null;

function killChrome() {
  if (!chrome || !chrome.pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-chrome.pid, 'SIGKILL');
    }
  } catch (e) {
    try { chrome.kill('SIGKILL'); } catch (e2) { /* ignore */ }
  }
}

function cleanup() {
  try { cdp?.close(); } catch (e) { /* ignore */ }
  killChrome();
  try { server.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

const portFile = path.join(profile, 'DevToolsActivePort');
for (let i = 0; i < 200; i++) {
  try {
    const raw = fs.readFileSync(portFile, 'utf8').split('\n');
    const p = Number(raw[0]);
    if (p > 0) { cdpPort = p; break; }
  } catch (e) { /* ещё не создан */ }
  await sleep(100);
}
if (!cdpPort) throw new Error('Chrome не сообщил порт DevTools');

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', () => res());
      this.ws.addEventListener('error', () => rej(new Error('WebSocket error')));
    });
    this.ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
      }
    });
  }
  send(method, params = {}, timeoutMs = 60000) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP timeout: ' + method));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
  }
  async evalJs(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    }
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) { /* ignore */ } }
}

try {
  const target = await (await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })).json();
  targetId = target.id;
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  // Внешние запросы (Метрика, портал) генерации не нужны; локальные — нужны.
  await cdp.send('Network.setBlockedURLs', { urls: ['https://*'] }).catch(() => {});
  await cdp.send('Page.navigate', { url: `${site}/oge16.html` });

  let ready = false;
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    try {
      ready = await cdp.evalJs('typeof tasks !== "undefined" && tasks.length === 80 && typeof renderTask === "function"');
    } catch (e) { /* страница ещё грузится */ }
    if (ready) break;
  }
  if (!ready) throw new Error('oge16.html: не дождались массива из 80 задач');

  const statements = {};
  for (let i = 0; i < 80; i++) {
    const got = await cdp.evalJs(`(() => {
      cur = ${i};
      task = tasks[${i}];
      renderTask(task);
      const el = document.querySelector('#taskCard .task-text');
      return el ? { id: tasks[${i}].id, html: el.innerHTML } : null;
    })()`);
    if (!got || !got.html) throw new Error(`oge16.html: пустое условие задачи #${i + 1}`);
    if (!got.html.includes('Напишите программу')) throw new Error(`oge16.html: условие ${got.id} не похоже на задание`);
    if (!got.html.includes('input-table')) throw new Error(`oge16.html: у ${got.id} нет таблицы примера`);
    statements[got.id] = got.html;
  }
  console.log(`oge16.html: получено условий задач — ${Object.keys(statements).length}`);

  // Освобождаем вкладку тренера: дальше печатаем самостоятельные варианты.
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(200);

  const esc = (s) => String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const printCss = `
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body { font-family: "PT Serif", "Times New Roman", Georgia, serif; font-size: 10.5pt; line-height: 1.36; color: #000; }
    .sr-head { border-bottom: 1.4pt solid #000; padding-bottom: 3mm; margin-bottom: 4.5mm; }
    .sr-kicker { font-size: 8.5pt; letter-spacing: 0.08em; text-transform: uppercase; }
    .sr-title { font-size: 19pt; font-weight: 700; margin: 1.5mm 0 0.5mm; line-height: 1.1; }
    .sr-variant { font-size: 13.5pt; font-weight: 700; }
    .sr-fields { display: flex; gap: 7mm; margin-top: 3.5mm; font-size: 9.5pt; }
    .sr-fields span { flex: 1; border-bottom: 0.8pt solid #000; padding-bottom: 1mm; }
    .sr-note { margin: 2.5mm 0 0; font-size: 9.5pt; }
    .task { break-inside: avoid; page-break-inside: avoid; margin: 0 0 5mm; }
    .task h2 { font-size: 12pt; margin: 0 0 1.8mm; }
    .task-text p { margin: 0 0 1.8mm; text-align: justify; }
    .task-text .highlight { font-weight: 700; white-space: nowrap; }
    .task-text .highlight-digit { font-weight: 700; text-decoration: underline; text-underline-offset: 2px; }
    .task-text .code { font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; }
    .input-table { width: 100%; border-collapse: collapse; margin: 1.5mm 0 0; font-size: 9.5pt; }
    .input-table th, .input-table td { border: 0.75pt solid #000; padding: 1.3mm 2mm; text-align: left; vertical-align: top; }
    .input-table th { font-weight: 700; }
    .input-table td { font-family: Consolas, "Courier New", monospace; }
    .sr-foot { margin-top: 4mm; padding-top: 1.5mm; border-top: 0.5pt solid #777; font-size: 8pt; color: #333; }
  `;

  fs.mkdirSync(outDir, { recursive: true });
  const produced = [];
  for (const row of plan.variants) {
    const n = row.variant;
    const blocks = row.tasks.map((id, idx) => {
      const html = statements[id];
      if (!html) throw new Error(`в oge16.html не найдена задача ${id}`);
      return `<section class="task"><h2>Задача ${idx + 1}</h2><div class="task-text">${html}</div></section>`;
    }).join('\n');

    const doc = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>Самостоятельная работа, вариант ${n}</title>
<style>${printCss}</style>
</head>
<body>
<header class="sr-head">
  <div class="sr-kicker">ОГЭ по информатике · Задание 16 · Программирование</div>
  <div class="sr-title">Самостоятельная работа</div>
  <div class="sr-variant">Вариант ${n}</div>
  <div class="sr-fields"><span>Фамилия, имя</span><span>Класс</span><span>Дата</span></div>
  <p class="sr-note">Напишите программу на Python для каждой из четырёх задач. Для каждой задачи сохраните отдельный файл.</p>
</header>
${blocks}
</body>
</html>`;

    await cdp.evalJs(`(() => {
      document.open();
      document.write(${JSON.stringify(doc)});
      document.close();
    })()`);
    await sleep(120);

    const pdf = await cdp.send('Page.printToPDF', {
      printBackground: true,
      paperWidth: 8.27,
      paperHeight: 11.69,
      marginTop: 0.55,
      marginBottom: 0.55,
      marginLeft: 0.55,
      marginRight: 0.55,
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate: `<div style="width:100%;font-family:Arial,sans-serif;font-size:8px;color:#555;text-align:center;">Вариант ${n} · страница <span class="pageNumber"></span> из <span class="totalPages"></span></div>`,
    });
    const file = path.join(outDir, `variant-${String(n).padStart(2, '0')}.pdf`);
    const buf = Buffer.from(pdf.data, 'base64');
    fs.writeFileSync(file, buf);
    produced.push({ file, size: buf.length });
    console.log(`  вариант ${String(n).padStart(2, '0')}: ${(buf.length / 1024).toFixed(1)} КБ`);
  }

  const total = produced.reduce((s, p) => s + p.size, 0);
  console.log(`\nГотово: ${produced.length} PDF, ${(total / 1024 / 1024).toFixed(2)} МБ → files/oge16-sr/`);
} finally {
  cleanup();
}
