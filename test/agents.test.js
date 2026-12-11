'use strict';
// Guards the agent definitions: valid frontmatter, a deliberate model choice for
// every agent, and read-only reviewers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const AGENTS_DIR = path.join(ROOT, 'agents');
const MODELS = ['opus', 'sonnet', 'haiku', 'inherit'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const WRITE_TOOLS = ['Write', 'Edit', 'NotebookEdit'];

function frontmatter(file) {
  const m = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, `${file} has no frontmatter`);
  return Object.fromEntries(m[1].split('\n').map((line) => {
    const i = line.indexOf(':');
    return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
  }));
}

const agents = fs.readdirSync(AGENTS_DIR).filter((f) => f.endsWith('.md'))
  .map((f) => ({ file: f, fm: frontmatter(path.join(AGENTS_DIR, f)) }));

test('every agent has a name matching its file, a description and tools', () => {
  assert.ok(agents.length >= 6);
  for (const { file, fm } of agents) {
    assert.equal(fm.name, path.basename(file, '.md'), file);
    assert.ok(fm.description && fm.description.length > 20, `${file} description`);
    assert.ok(fm.tools, `${file} tools`);
  }
});

test('every agent pins a model and effort, so nothing silently inherits Opus', () => {
  for (const { file, fm } of agents) {
    assert.ok(MODELS.includes(fm.model), `${file}: model "${fm.model}" not in ${MODELS}`);
    assert.notEqual(fm.model, 'inherit', `${file}: pick a model on purpose`);
    assert.ok(EFFORTS.includes(fm.effort), `${file}: effort "${fm.effort}" not in ${EFFORTS}`);
  }
});

test('only the developer can edit files', () => {
  for (const { file, fm } of agents) {
    const tools = fm.tools.split(',').map((t) => t.trim());
    const writes = tools.filter((t) => WRITE_TOOLS.includes(t));
    if (fm.name === 'developer') assert.ok(writes.length > 0, 'developer needs write tools');
    else assert.deepEqual(writes, [], `${file} must stay read-only`);
  }
});

test('/build launches exactly the agents that exist', () => {
  const build = fs.readFileSync(path.join(ROOT, 'commands', 'build.md'), 'utf8');
  const used = new Set([...build.matchAll(/`code-factory:([a-z-]+)`/g)].map((m) => m[1]));
  assert.deepEqual([...used].sort(), agents.map((a) => a.fm.name).sort());
});

test('the README model table matches the agent frontmatter', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  for (const { fm } of agents) {
    const row = readme.split('\n').find((l) => l.startsWith(`| \`${fm.name}\``));
    assert.ok(row, `README has no row for ${fm.name}`);
    const model = fm.model[0].toUpperCase() + fm.model.slice(1);
    assert.match(row, new RegExp(`\\| ${model}, ${fm.effort} effort \\|$`), `README row for ${fm.name}`);
  }
});

test('plugin manifest and hooks are valid JSON', () => {
  for (const f of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'hooks/hooks.json']) {
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')), f);
  }
});
