'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempRepo, runScript, readJson } = require('./helpers');

let repo;
let runDir;
const beatFile = () => path.join(runDir, 'heartbeat.json');
const hook = (input) => runScript('heartbeat.js', [], { cwd: repo.dir, input });

beforeEach(() => {
  repo = tempRepo();
  runDir = path.join(repo.dir, '.factory', 'runs', 'r1');
});
afterEach(() => repo.cleanup());

function startRun() {
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'status.json'), '{}');
  fs.writeFileSync(path.join(repo.dir, '.factory', 'active-run'), '.factory/runs/r1');
}

test('does nothing when no run is active', () => {
  const r = hook(JSON.stringify({ cwd: repo.dir, tool_name: 'Bash' }));
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  assert.equal(fs.existsSync(path.join(repo.dir, '.factory')), false);
});

test('stamps the tool and agent of the active run, found from a subfolder', () => {
  startRun();
  const sub = path.join(repo.dir, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  const r = hook(JSON.stringify({ cwd: sub, tool_name: 'Edit', agent_type: 'code-factory:developer' }));
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
  const beat = readJson(beatFile());
  assert.equal(beat.tool, 'Edit');
  assert.equal(beat.agent, 'code-factory:developer');
  assert.ok(!Number.isNaN(Date.parse(beat.at)));
});

test('records which subagent an Agent call is launching', () => {
  startRun();
  hook(JSON.stringify({ cwd: repo.dir, tool_name: 'Agent', tool_input: { subagent_type: 'code-factory:qa-bug-hunter' } }));
  assert.equal(readJson(beatFile()).launching, 'code-factory:qa-bug-hunter');
});

test('never fails the tool call on bad input', () => {
  startRun();
  for (const input of ['not json', '', '{"cwd": 42}']) {
    const r = hook(input);
    assert.equal(r.code, 0, `input: ${JSON.stringify(input)}`);
    assert.equal(r.stdout, '');
  }
});

test('skips a pointer to a run with no status.json', () => {
  fs.mkdirSync(path.join(repo.dir, '.factory'), { recursive: true });
  fs.writeFileSync(path.join(repo.dir, '.factory', 'active-run'), '.factory/runs/missing');
  assert.equal(hook(JSON.stringify({ cwd: repo.dir, tool_name: 'Bash' })).code, 0);
  assert.equal(fs.existsSync(path.join(repo.dir, '.factory', 'runs')), false);
});
