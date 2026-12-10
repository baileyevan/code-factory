#!/usr/bin/env node
// Code Factory status CLI.
// The /build orchestrator calls this at every step to record a run's progress in
// .factory/runs/<run-id>/status.json, which the dashboard reads. Zero dependencies.
//
//   status.js init --run-dir <dir> --request-file <file> --branch <b> --base <b> [--max-rounds N]
//   status.js stage <plan|approval|build|checks|review|ship> <pending|running|waiting|done|failed|skipped> [--note T]
//   status.js reviewer <qa|security|ux|ui> <pending|running|pass|fail|skipped> [--blocking N] [--nonblocking N] [--report FILE] [--note T]
//   status.js round <n>
//   status.js state <running|awaiting_approval|escalated|done|failed|cancelled> [--note T]
//   status.js pr <url>
//   status.js log <message...> [--level info|warn|error|success]
//   status.js show
//
// Every command except init acts on the active run (.factory/active-run) unless --run-dir is given.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const STAGES = ['plan', 'approval', 'build', 'checks', 'review', 'ship'];
const STAGE_STATUSES = ['pending', 'running', 'waiting', 'done', 'failed', 'skipped'];
const REVIEWERS = ['qa', 'security', 'ux', 'ui'];
const REVIEWER_STATUSES = ['pending', 'running', 'pass', 'fail', 'skipped'];
const RUN_STATES = ['running', 'awaiting_approval', 'escalated', 'done', 'failed', 'cancelled'];
const TERMINAL_STATES = new Set(['escalated', 'done', 'failed', 'cancelled']);
const LEVELS = ['info', 'warn', 'error', 'success'];
const MAX_EVENTS = 300;
const MAX_TEXT = 2000;

const STAGE_LABELS = {
  plan: 'Plan', approval: 'Approval', build: 'Build', checks: 'Checks', review: 'Review', ship: 'Pull request',
};
const REVIEWER_LABELS = { qa: 'QA', security: 'Security', ux: 'UX', ui: 'UI' };

function fail(message) {
  process.stderr.write(`code-factory status: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        options[key] = true;
      } else {
        options[key] = next;
        i++;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, options };
}

function oneOf(value, allowed, what) {
  if (!allowed.includes(value)) fail(`${what} must be one of: ${allowed.join(', ')} (got "${value}")`);
  return value;
}

function text(value) {
  if (value === undefined || value === true) return undefined;
  return String(value).slice(0, MAX_TEXT);
}

function count(value, what) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) fail(`${what} must be a whole number`);
  return n;
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function projectRoot() {
  try {
    return path.resolve(git(['rev-parse', '--show-toplevel'], process.cwd()));
  } catch {
    return process.cwd();
  }
}

const now = () => new Date().toISOString();

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Write to a temp file then rename, so the dashboard never reads a half-written file.
function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      // Windows can briefly lock a file another process is reading.
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
        try { fs.unlinkSync(tmp); } catch { /* already gone */ }
        throw err;
      }
      sleepMs(25);
    }
  }
}

function ensureGitExcluded(root) {
  try {
    const file = path.resolve(root, git(['rev-parse', '--git-path', 'info/exclude'], root));
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const already = current.split(/\r?\n/).some((line) => ['.factory', '.factory/', '/.factory', '/.factory/'].includes(line.trim()));
    if (!already) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${current && !current.endsWith('\n') ? '\n' : ''}.factory/\n`);
    }
  } catch {
    // Not a git repository: there is nothing to keep .factory/ out of.
  }
}

const pointerFile = (root) => path.join(root, '.factory', 'active-run');

function resolveRunDir(root, options) {
  if (typeof options['run-dir'] === 'string') return path.resolve(root, options['run-dir']);
  const pointer = pointerFile(root);
  if (!fs.existsSync(pointer)) fail('no active run (.factory/active-run is missing); pass --run-dir');
  const rel = fs.readFileSync(pointer, 'utf8').trim();
  if (!rel) fail('.factory/active-run is empty; pass --run-dir');
  return path.resolve(root, rel);
}

function load(runDir) {
  const file = path.join(runDir, 'status.json');
  if (!fs.existsSync(file)) fail(`no status file at ${file}; run "status.js init" first`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail(`could not read ${file}: ${err.message}`);
  }
}

function save(runDir, status) {
  status.updated_at = now();
  writeJsonAtomic(path.join(runDir, 'status.json'), status);
}

function addEvent(status, level, msg) {
  status.events.push({ t: now(), level, msg: String(msg).slice(0, MAX_TEXT), stage: status.current_stage, round: status.round });
  if (status.events.length > MAX_EVENTS) status.events.splice(0, status.events.length - MAX_EVENTS);
}

function setNote(target, note) {
  if (note === undefined) delete target.note;
  else target.note = note;
}

function cmdInit(root, options) {
  if (typeof options['run-dir'] !== 'string') fail('init needs --run-dir');
  const runDir = path.resolve(root, options['run-dir']);
  fs.mkdirSync(runDir, { recursive: true });
  ensureGitExcluded(root);

  let request = text(options.request) || '';
  if (typeof options['request-file'] === 'string') {
    request = fs.readFileSync(path.resolve(root, options['request-file']), 'utf8').trim().slice(0, MAX_TEXT);
  }
  const maxRounds = options['max-rounds'] === undefined ? 3 : count(options['max-rounds'], '--max-rounds');

  const t = now();
  const status = {
    schema: 1,
    run_id: path.basename(runDir),
    request,
    branch: text(options.branch) || null,
    base: text(options.base) || null,
    started_at: t,
    updated_at: t,
    finished_at: null,
    state: 'running',
    current_stage: null,
    round: 0,
    max_rounds: maxRounds,
    pr_url: null,
    stages: Object.fromEntries(STAGES.map((s) => [s, { status: 'pending' }])),
    reviewers: Object.fromEntries(REVIEWERS.map((r) => [r, { status: 'pending' }])),
    events: [],
  };
  addEvent(status, 'info', 'Run started');
  save(runDir, status);
  fs.writeFileSync(pointerFile(root), path.relative(root, runDir).split(path.sep).join('/'));
  process.stdout.write(`${path.join(runDir, 'status.json')}\n`);
}

function cmdStage(status, positional, options) {
  const stage = oneOf(positional[0], STAGES, 'stage');
  const st = oneOf(positional[1], STAGE_STATUSES, 'stage status');
  const s = status.stages[stage];
  const note = text(options.note);

  if (st === 'running' || st === 'waiting') {
    if (s.status !== st || !s.started_at) s.started_at = now();
    delete s.ended_at;
    status.current_stage = stage;
  } else if (st === 'done' || st === 'failed' || st === 'skipped') {
    s.ended_at = now();
    if (st === 'skipped') delete s.started_at;
  } else {
    delete s.started_at;
    delete s.ended_at;
  }
  s.status = st;
  setNote(s, note);

  if (stage === 'approval') {
    if (st === 'waiting') status.state = 'awaiting_approval';
    else if (status.state === 'awaiting_approval') status.state = 'running';
  }

  const level = st === 'failed' ? 'error' : st === 'waiting' ? 'warn' : st === 'done' ? 'success' : 'info';
  const words = { pending: 'reset', running: 'started', waiting: 'waiting for you', done: 'done', failed: 'failed', skipped: 'skipped' };
  addEvent(status, level, `${STAGE_LABELS[stage]} ${words[st]}${note ? `: ${note}` : ''}`);
}

function cmdReviewer(status, positional, options) {
  const name = oneOf(positional[0], REVIEWERS, 'reviewer');
  const st = oneOf(positional[1], REVIEWER_STATUSES, 'reviewer status');
  const r = status.reviewers[name];
  const note = text(options.note);

  if (st === 'running') {
    r.started_at = now();
    delete r.ended_at;
  } else if (st === 'pass' || st === 'fail' || st === 'skipped') {
    r.ended_at = now();
  }
  r.status = st;
  const blocking = count(options.blocking, '--blocking');
  const nonblocking = count(options.nonblocking, '--nonblocking');
  if (blocking !== undefined) r.blocking = blocking;
  if (nonblocking !== undefined) r.nonblocking = nonblocking;
  if (typeof options.report === 'string') r.report = path.basename(options.report);
  setNote(r, note);

  const level = st === 'fail' ? 'error' : st === 'pass' ? 'success' : 'info';
  const words = { pending: 'reset', running: 'reviewing', pass: 'PASS', fail: 'FAIL', skipped: 'skipped' };
  let detail = '';
  if (st === 'fail' && r.blocking !== undefined) detail = ` (${r.blocking} blocking)`;
  addEvent(status, level, `${REVIEWER_LABELS[name]} reviewer: ${words[st]}${detail}${note ? `: ${note}` : ''}`);
}

function cmdRound(status, positional) {
  const n = count(positional[0], 'round');
  if (n === undefined) fail('round needs a number');
  status.round = n;
  // A new round re-runs checks and review from scratch; keep the last verdict as a hint.
  for (const stage of ['checks', 'review']) {
    status.stages[stage] = { status: 'pending' };
  }
  for (const name of REVIEWERS) {
    const r = status.reviewers[name];
    if (r.status === 'skipped') continue;
    status.reviewers[name] = { status: 'pending', ...(r.status === 'pass' || r.status === 'fail' ? { previous: r.status } : {}) };
  }
  addEvent(status, 'warn', `Fix round ${n} of ${status.max_rounds} started`);
}

function cmdState(root, runDir, status, positional, options) {
  const st = oneOf(positional[0], RUN_STATES, 'state');
  const note = text(options.note);
  status.state = st;
  if (note === undefined) delete status.state_note;
  else status.state_note = note;

  if (TERMINAL_STATES.has(st)) {
    status.finished_at = now();
    const pointer = pointerFile(root);
    try {
      if (path.resolve(root, fs.readFileSync(pointer, 'utf8').trim()) === runDir) fs.unlinkSync(pointer);
    } catch { /* no pointer to clear */ }
  } else {
    status.finished_at = null;
  }
  const level = st === 'done' ? 'success' : st === 'escalated' || st === 'failed' ? 'error' : st === 'awaiting_approval' ? 'warn' : 'info';
  const words = {
    running: 'Run resumed', awaiting_approval: 'Waiting for your approval', escalated: 'Escalated to you',
    done: 'Run finished', failed: 'Run failed', cancelled: 'Run cancelled',
  };
  addEvent(status, level, `${words[st]}${note ? `: ${note}` : ''}`);
}

function cmdPr(status, positional) {
  const url = positional[0];
  if (!url || !/^https:\/\/\S+$/.test(url)) fail('pr needs an https:// URL');
  status.pr_url = url;
  addEvent(status, 'success', `Pull request opened: ${url}`);
}

function cmdLog(status, positional, options) {
  if (!positional.length) fail('log needs a message');
  const level = options.level === undefined ? 'info' : oneOf(options.level, LEVELS, '--level');
  addEvent(status, level, positional.join(' '));
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help') {
    process.stdout.write(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 16).map((l) => l.replace(/^\/\/ ?/, '')).join('\n') + '\n');
    return;
  }
  const { positional, options } = parseArgs(rest);
  const root = projectRoot();

  if (command === 'init') {
    cmdInit(root, options);
    return;
  }

  const runDir = resolveRunDir(root, options);
  const status = load(runDir);
  switch (command) {
    case 'stage': cmdStage(status, positional, options); break;
    case 'reviewer': cmdReviewer(status, positional, options); break;
    case 'round': cmdRound(status, positional); break;
    case 'state': cmdState(root, runDir, status, positional, options); break;
    case 'pr': cmdPr(status, positional); break;
    case 'log': cmdLog(status, positional, options); break;
    case 'show': process.stdout.write(`${JSON.stringify(status, null, 2)}\n`); return;
    default: fail(`unknown command "${command}"`);
  }
  save(runDir, status);
}

main();
