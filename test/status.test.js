'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tempRepo, runScript, readJson } = require('./helpers');

let repo;
let runDir;
const status = (...args) => runScript('status.js', args, { cwd: repo.dir });
const load = () => readJson(path.join(runDir, 'status.json'));
const pointer = () => path.join(repo.dir, '.factory', 'active-run');

beforeEach(() => {
  repo = tempRepo();
  runDir = path.join(repo.dir, '.factory', 'runs', 'r1');
  fs.writeFileSync(path.join(repo.dir, 'req.txt'), 'Add a login page\n');
  const r = status('init', '--run-dir', '.factory/runs/r1', '--request-file', 'req.txt',
    '--branch', 'factory/login', '--base', 'main', '--max-rounds', '2');
  assert.equal(r.code, 0, r.stderr);
});
afterEach(() => repo.cleanup());

test('init writes a fresh status, the active-run pointer and a git exclude', () => {
  const s = load();
  assert.equal(s.run_id, 'r1');
  assert.equal(s.request, 'Add a login page');
  assert.equal(s.branch, 'factory/login');
  assert.equal(s.base, 'main');
  assert.equal(s.max_rounds, 2);
  assert.equal(s.state, 'running');
  assert.ok(Object.values(s.stages).every((x) => x.status === 'pending'));
  assert.ok(Object.values(s.reviewers).every((x) => x.status === 'pending'));
  assert.equal(fs.readFileSync(pointer(), 'utf8'), '.factory/runs/r1');

  const exclude = execFileSync('git', ['rev-parse', '--git-path', 'info/exclude'], { cwd: repo.dir, encoding: 'utf8' }).trim();
  assert.match(fs.readFileSync(path.resolve(repo.dir, exclude), 'utf8'), /^\.factory\/$/m);
  assert.equal(execFileSync('git', ['status', '--porcelain', '.factory'], { cwd: repo.dir, encoding: 'utf8' }), '');
});

test('stage running sets the current stage; done records an end time', () => {
  assert.equal(status('stage', 'build', 'running').code, 0);
  let s = load();
  assert.equal(s.current_stage, 'build');
  assert.ok(s.stages.build.started_at);

  assert.equal(status('stage', 'build', 'done', '--note', 'all good').code, 0);
  s = load();
  assert.equal(s.stages.build.status, 'done');
  assert.equal(s.stages.build.note, 'all good');
  assert.ok(s.stages.build.ended_at);
  assert.match(s.events.at(-1).msg, /Build done: all good/);
});

test('approval waiting moves the run to awaiting_approval and back', () => {
  status('stage', 'approval', 'waiting');
  assert.equal(load().state, 'awaiting_approval');
  status('stage', 'approval', 'done');
  assert.equal(load().state, 'running');
});

test('reviewer verdicts record counts and report file name only', () => {
  const r = status('reviewer', 'qa', 'fail', '--blocking', '3', '--nonblocking', '1', '--report', 'sub/round-1-qa.md');
  assert.equal(r.code, 0, r.stderr);
  const qa = load().reviewers.qa;
  assert.equal(qa.status, 'fail');
  assert.equal(qa.blocking, 3);
  assert.equal(qa.nonblocking, 1);
  assert.equal(qa.report, 'round-1-qa.md');
  assert.match(load().events.at(-1).msg, /QA reviewer: FAIL \(3 blocking\)/);
});

test('round resets checks, review and reviewers but keeps skipped ones and the last verdict', () => {
  status('stage', 'review', 'failed');
  status('reviewer', 'qa', 'fail', '--blocking', '1');
  status('reviewer', 'security', 'pass');
  status('reviewer', 'ui', 'skipped');
  assert.equal(status('round', '1').code, 0);
  const s = load();
  assert.equal(s.round, 1);
  assert.equal(s.stages.review.status, 'pending');
  assert.deepEqual(s.reviewers.qa, { status: 'pending', previous: 'fail' });
  assert.deepEqual(s.reviewers.security, { status: 'pending', previous: 'pass' });
  assert.equal(s.reviewers.ui.status, 'skipped');
});

test('a terminal state finishes the run and clears the active-run pointer', () => {
  assert.equal(status('state', 'done').code, 0);
  assert.ok(load().finished_at);
  assert.equal(fs.existsSync(pointer()), false);
  // Without a pointer, commands need --run-dir.
  const r = status('log', 'hello');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no active run/);
  assert.equal(status('log', 'hello', '--run-dir', '.factory/runs/r1').code, 0);
});

test('pr accepts only https URLs', () => {
  assert.equal(status('pr', 'http://example.com/pr/1').code, 1);
  assert.equal(status('pr', 'https://github.com/o/r/pull/1').code, 0);
  assert.equal(load().pr_url, 'https://github.com/o/r/pull/1');
});

test('invalid input fails with a message and leaves status.json unchanged', () => {
  const before = fs.readFileSync(path.join(runDir, 'status.json'), 'utf8');
  for (const args of [
    ['stage', 'deploy', 'running'],
    ['stage', 'build', 'finished'],
    ['reviewer', 'perf', 'pass'],
    ['reviewer', 'qa', 'fail', '--blocking', '-1'],
    ['round', 'two'],
    ['state', 'paused'],
    ['log', 'x', '--level', 'debug'],
    ['bogus'],
  ]) {
    const r = status(...args);
    assert.equal(r.code, 1, `expected failure for: ${args.join(' ')}`);
    assert.match(r.stderr, /code-factory status:/);
  }
  assert.equal(fs.readFileSync(path.join(runDir, 'status.json'), 'utf8'), before);
});

test('log joins its words and keeps only the newest 300 events', () => {
  const s = load();
  s.events = Array.from({ length: 300 }, (_, i) => ({ t: s.started_at, level: 'info', msg: `old ${i}` }));
  fs.writeFileSync(path.join(runDir, 'status.json'), JSON.stringify(s));

  assert.equal(status('log', 'checks', 'are', 'slow', '--level', 'warn').code, 0);
  const after = load();
  assert.equal(after.events.length, 300);
  assert.equal(after.events[0].msg, 'old 1');
  assert.deepEqual([after.events.at(-1).msg, after.events.at(-1).level], ['checks are slow', 'warn']);
});
