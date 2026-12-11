'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SCRIPTS = path.join(__dirname, '..', 'scripts');

// A fresh git repository in the OS temp folder, removed by the returned cleanup().
function tempRepo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'code-factory-test-')));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function runScript(name, args, { cwd, input } = {}) {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, name), ...args], {
    cwd, input, encoding: 'utf8', timeout: 15000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

module.exports = { tempRepo, runScript, readJson, SCRIPTS };
