#!/usr/bin/env node
// Code Factory heartbeat hook (PreToolUse).
// While a factory run is active in this project, stamps .factory/runs/<id>/heartbeat.json
// on every tool call, so the dashboard can tell a run that is working from one that is stuck.
// When no run is active it exits at once and does nothing. It never prints and never blocks a tool.
'use strict';

const fs = require('fs');
const path = require('path');

const MAX_INPUT = 256 * 1024;

function findActiveRun(start) {
  let dir = path.resolve(start);
  for (let depth = 0; depth < 40; depth++) {
    const pointer = path.join(dir, '.factory', 'active-run');
    if (fs.existsSync(pointer)) return { root: dir, pointer };
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function stamp(raw) {
  let input = {};
  try { input = JSON.parse(raw || '{}'); } catch { /* oversized or partial input: use defaults */ }

  const found = findActiveRun(typeof input.cwd === 'string' ? input.cwd : process.cwd());
  if (!found) return;
  const rel = fs.readFileSync(found.pointer, 'utf8').trim();
  if (!rel) return;
  const runDir = path.resolve(found.root, rel);
  if (!fs.existsSync(path.join(runDir, 'status.json'))) return;

  const beat = {
    at: new Date().toISOString(),
    tool: typeof input.tool_name === 'string' ? input.tool_name : null,
    agent: typeof input.agent_type === 'string' ? input.agent_type : null,
  };
  const toolInput = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  if ((beat.tool === 'Agent' || beat.tool === 'Task') && typeof toolInput.subagent_type === 'string') {
    beat.launching = toolInput.subagent_type;
  }

  const file = path.join(runDir, 'heartbeat.json');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(beat));
  try {
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
  }
}

let raw = '';
let finished = false;
function finish() {
  if (finished) return;
  finished = true;
  try { stamp(raw); } catch { /* a heartbeat must never break the user's session */ }
  process.exit(0);
}

setTimeout(finish, 1500).unref();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  // Only the first part of the input is needed (cwd and tool name come first); cap it.
  if (raw.length < MAX_INPUT) raw += chunk;
});
process.stdin.on('end', finish);
process.stdin.on('error', finish);
