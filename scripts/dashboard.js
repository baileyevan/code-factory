#!/usr/bin/env node
// Code Factory dashboard: a local, read-only web page that shows which step each
// factory run in this project is at, and flags runs that look stuck.
// Zero dependencies. Listens on 127.0.0.1 only.
//
//   dashboard.js [--dir <project>] [--port 4477] [--open] [--force-open] [--detach] [--idle-minutes 60] [--stop]
//
//   --detach      start in the background and print the URL (reuses a dashboard already running for this project)
//   --open        open the browser when a new dashboard starts
//   --force-open  open the browser even if the dashboard was already running
//   --stop        stop this project's dashboard
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const APP_ID = 'code-factory-dashboard';
const DEFAULT_PORT = 4477;
const PORT_ATTEMPTS = 20;
const HTML_FILE = path.join(__dirname, '..', 'dashboard', 'index.html');
const ID_RE = /^[A-Za-z0-9._-]{1,160}$/;
const FILE_RE = /^[A-Za-z0-9._-]{1,160}\.(md|txt|log|json)$/;
const HIDDEN_FILES = new Set(['status.json', 'heartbeat.json']);
const MAX_FILE_BYTES = 1024 * 1024;

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) options[key] = true;
    else { options[key] = next; i++; }
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));

function projectRoot() {
  if (typeof options.dir === 'string') return path.resolve(options.dir);
  try {
    return path.resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    return process.cwd();
  }
}

const ROOT = projectRoot();
const FACTORY_DIR = path.join(ROOT, '.factory');
const RUNS_DIR = path.join(FACTORY_DIR, 'runs');
const INFO_FILE = path.join(FACTORY_DIR, 'dashboard.json');

function samePath(a, b) {
  const norm = (p) => path.resolve(p);
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function probe(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 800 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

// Returns the running dashboard for this project, if there is one.
async function existingDashboard() {
  const info = readJson(INFO_FILE);
  if (!info || !Number.isInteger(info.port)) return null;
  const health = await probe(info.port);
  if (health && health.app === APP_ID && samePath(health.root, ROOT)) return { ...info, pid: health.pid };
  return null;
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* no browser available: the URL is printed anyway */ }
}

// ---------- data ----------

function lastActivity(status, beat) {
  const times = [status.updated_at, beat && beat.at].filter(Boolean).sort();
  return times[times.length - 1] || null;
}

function listRuns() {
  if (!fs.existsSync(RUNS_DIR)) return [];
  return fs.readdirSync(RUNS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && ID_RE.test(d.name))
    .map((d) => {
      const dir = path.join(RUNS_DIR, d.name);
      const status = readJson(path.join(dir, 'status.json'));
      if (!status) return null;
      const beat = readJson(path.join(dir, 'heartbeat.json'));
      return {
        run_id: d.name,
        request: status.request || '',
        state: status.state,
        current_stage: status.current_stage,
        round: status.round,
        max_rounds: status.max_rounds,
        started_at: status.started_at,
        finished_at: status.finished_at,
        last_activity: lastActivity(status, beat),
        pr_url: status.pr_url,
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
}

function runDir(id) {
  if (!ID_RE.test(id)) return null;
  const dir = path.join(RUNS_DIR, id);
  return fs.existsSync(path.join(dir, 'status.json')) ? dir : null;
}

function getRun(id) {
  const dir = runDir(id);
  if (!dir) return null;
  const status = readJson(path.join(dir, 'status.json'));
  if (!status) return null;
  const beat = readJson(path.join(dir, 'heartbeat.json'));
  status.heartbeat = beat;
  status.last_activity = lastActivity(status, beat);
  status.files = fs.readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && FILE_RE.test(f.name) && !HIDDEN_FILES.has(f.name))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f.name));
      return { name: f.name, size: st.size, modified: st.mtime.toISOString() };
    })
    .sort((a, b) => a.modified.localeCompare(b.modified));
  return status;
}

function getFile(id, name) {
  const dir = runDir(id);
  if (!dir || !FILE_RE.test(name) || HIDDEN_FILES.has(name)) return null;
  const file = path.join(dir, name);
  if (path.dirname(file) !== dir || !fs.existsSync(file)) return null;
  const st = fs.statSync(file);
  if (!st.isFile()) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const length = Math.min(st.size, MAX_FILE_BYTES);
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, 0);
    return buf.toString('utf8') + (st.size > MAX_FILE_BYTES ? '\n\n… (truncated: file is larger than 1 MB)' : '');
  } finally {
    fs.closeSync(fd);
  }
}

// ---------- server ----------

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};
const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function send(res, code, type, body, extra = {}) {
  res.writeHead(code, { ...BASE_HEADERS, 'Content-Type': type, ...extra });
  res.end(body);
}
const sendJson = (res, code, data) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(data));

let lastRequestAt = Date.now();
let allowedHosts = new Set();

function handle(req, res) {
  lastRequestAt = Date.now();
  // Reject requests addressed to any other host name, so a malicious web page
  // cannot reach this server through DNS rebinding.
  if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) {
    return send(res, 403, 'text/plain; charset=utf-8', 'Forbidden');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed', { Allow: 'GET, HEAD' });
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  } catch {
    return send(res, 400, 'text/plain; charset=utf-8', 'Bad request');
  }

  if (pathname === '/' || pathname === '/index.html') {
    let html;
    try { html = fs.readFileSync(HTML_FILE, 'utf8'); } catch {
      return send(res, 500, 'text/plain; charset=utf-8', 'Dashboard page is missing from the plugin.');
    }
    return send(res, 200, 'text/html; charset=utf-8', html, { 'Content-Security-Policy': HTML_CSP });
  }
  if (pathname === '/api/health') return sendJson(res, 200, { app: APP_ID, root: ROOT, pid: process.pid });
  if (pathname === '/api/runs') return sendJson(res, 200, { root: ROOT, runs: listRuns() });

  let m = pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (m) {
    const run = getRun(m[1]);
    return run ? sendJson(res, 200, run) : sendJson(res, 404, { error: 'run not found' });
  }
  m = pathname.match(/^\/api\/runs\/([^/]+)\/files\/([^/]+)$/);
  if (m) {
    const body = getFile(m[1], m[2]);
    return body === null ? send(res, 404, 'text/plain; charset=utf-8', 'File not found') : send(res, 200, 'text/plain; charset=utf-8', body);
  }
  return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
}

function cleanupInfoFile() {
  const info = readJson(INFO_FILE);
  if (info && info.pid === process.pid) {
    try { fs.unlinkSync(INFO_FILE); } catch { /* already gone */ }
  }
}

function listen(port, attemptsLeft) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handle);
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && attemptsLeft > 1) resolve(listen(port + 1, attemptsLeft - 1));
      else reject(err);
    });
    server.listen(port, '127.0.0.1', () => resolve({ server, port }));
  });
}

async function serve() {
  const existing = await existingDashboard();
  if (existing) {
    process.stdout.write(`Code Factory dashboard (already running): ${existing.url}\n`);
    if (options['force-open']) openBrowser(existing.url);
    return;
  }

  const startPort = options.port === undefined ? DEFAULT_PORT : Number(options.port);
  if (!Number.isInteger(startPort) || startPort < 1024 || startPort > 65535) {
    throw new Error('--port must be a number between 1024 and 65535');
  }
  const { server, port } = await listen(startPort, options.port === undefined ? PORT_ATTEMPTS : 1);
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const url = `http://127.0.0.1:${port}`;

  fs.mkdirSync(FACTORY_DIR, { recursive: true });
  fs.writeFileSync(INFO_FILE, JSON.stringify({ port, pid: process.pid, url, root: ROOT, started_at: new Date().toISOString() }, null, 2));
  process.stdout.write(`Code Factory dashboard: ${url}\n`);
  if (options.open || options['force-open']) openBrowser(url);

  // Shut down after a long stretch with no visitors (an open tab polls every few seconds).
  const idleMinutes = options['idle-minutes'] === undefined ? 60 : Number(options['idle-minutes']);
  if (idleMinutes > 0) {
    setInterval(() => {
      if (Date.now() - lastRequestAt > idleMinutes * 60 * 1000) shutdown(server);
    }, 30 * 1000).unref();
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown(server));
}

function shutdown(server) {
  cleanupInfoFile();
  server.close();
  process.exit(0);
}

async function detach() {
  const existing = await existingDashboard();
  if (existing) {
    process.stdout.write(`Code Factory dashboard (already running): ${existing.url}\n`);
    if (options['force-open']) openBrowser(existing.url);
    return;
  }
  const args = process.argv.slice(2).filter((a) => a !== '--detach');
  if (!args.includes('--dir')) args.push('--dir', ROOT);
  const child = spawn(process.execPath, [__filename, ...args], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const info = readJson(INFO_FILE);
    if (info && info.pid === child.pid) {
      process.stdout.write(`Code Factory dashboard: ${info.url}\n`);
      return;
    }
  }
  throw new Error('the dashboard did not start within 8 seconds');
}

async function stop() {
  const existing = await existingDashboard();
  if (!existing) {
    process.stdout.write('No Code Factory dashboard is running for this project.\n');
    return;
  }
  try {
    process.kill(existing.pid);
    process.stdout.write(`Stopped the Code Factory dashboard at ${existing.url}\n`);
  } catch (err) {
    throw new Error(`could not stop process ${existing.pid}: ${err.message}`);
  }
}

const action = options.stop ? stop : options.detach ? detach : serve;
action().catch((err) => {
  process.stderr.write(`code-factory dashboard: ${err.message}\n`);
  process.exit(1);
});
