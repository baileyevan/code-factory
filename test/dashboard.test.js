'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const { tempRepo, SCRIPTS } = require('./helpers');

let repo;
let server;
let port;

// Raw request, so tests control the Host header and method.
function request(pathname, { method = 'GET', host } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method,
      headers: { Host: host || `127.0.0.1:${port}` },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  repo = tempRepo();
  const runDir = path.join(repo.dir, '.factory', 'runs', 'r1');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'status.json'), JSON.stringify({
    request: 'Add login', state: 'running', current_stage: 'build', round: 0, max_rounds: 3,
    started_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:01:00.000Z',
  }));
  fs.writeFileSync(path.join(runDir, 'heartbeat.json'), JSON.stringify({ at: '2026-01-01T00:02:00.000Z', tool: 'Edit' }));
  fs.writeFileSync(path.join(runDir, 'spec.md'), '# Spec');
  fs.writeFileSync(path.join(repo.dir, '.factory', 'secret.md'), 'outside the run');

  // A random high port keeps parallel test runs from colliding with a real dashboard.
  const startPort = 20000 + Math.floor(Math.random() * 20000);
  server = spawn(process.execPath, [path.join(SCRIPTS, 'dashboard.js'), '--dir', repo.dir, '--port', String(startPort), '--idle-minutes', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  port = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`dashboard did not start: ${out}`)), 10000);
    server.stdout.on('data', (c) => {
      out += c;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    server.on('exit', (code) => { clearTimeout(timer); reject(new Error(`dashboard exited (${code}): ${out}`)); });
  });
});

after(() => {
  if (server) server.kill();
  repo.cleanup();
});

test('serves the page with security headers', async () => {
  const r = await request('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('rejects other Host names (DNS rebinding) and non-GET methods', async () => {
  assert.equal((await request('/api/runs', { host: 'evil.example:80' })).status, 403);
  assert.equal((await request('/api/runs', { method: 'POST' })).status, 405);
  assert.equal((await request('/api/runs', { host: `localhost:${port}` })).status, 200);
});

test('lists runs with last activity taken from the heartbeat', async () => {
  const r = await request('/api/runs');
  const data = JSON.parse(r.body);
  assert.equal(data.runs.length, 1);
  assert.equal(data.runs[0].run_id, 'r1');
  assert.equal(data.runs[0].last_activity, '2026-01-01T00:02:00.000Z');
});

test('run detail lists readable files but hides status and heartbeat', async () => {
  const data = JSON.parse((await request('/api/runs/r1')).body);
  assert.deepEqual(data.files.map((f) => f.name), ['spec.md']);
  assert.equal((await request('/api/runs/nope')).status, 404);
});

test('serves run files and refuses anything outside the run folder', async () => {
  assert.equal((await request('/api/runs/r1/files/spec.md')).body, '# Spec');
  for (const p of [
    '/api/runs/r1/files/status.json',
    '/api/runs/r1/files/..%2Fsecret.md',
    '/api/runs/..%2F..%2F.factory/files/secret.md',
    '/api/runs/r1/files/spec.exe',
  ]) {
    assert.equal((await request(p)).status, 404, p);
  }
});
