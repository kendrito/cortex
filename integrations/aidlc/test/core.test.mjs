import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_SETTINGS, INITIAL, assertAllowed, briefContext, fold, guardsFor, initArgs, kitArgv, locateKit, mapToolCall, projectRoot,
  parseDryRun, readSettings, readState, readView, stopBlockOf, verdictOf, view,
} from '../lib/core.js';

const volatile = value => ({ get: () => value });
const run = (commandId, args) => ({ type: 'command/run', data: { commandId, name: 'aidlc', args, source: { kind: 'user' } } });
const done = (commandId, kind = 'success') => ({ type: 'command/done', data: { commandId, kind } });
const replay = events => events.reduce(fold, INITIAL);

test('settings default to off, minimal profile and governance mode', () => {
  assert.deepEqual(readSettings(undefined), DEFAULT_SETTINGS);
  assert.equal(DEFAULT_SETTINGS.enabled, false);
  assert.equal(DEFAULT_SETTINGS.profile, 'minimal');
  assert.equal(DEFAULT_SETTINGS.mode, 'governance');
});

test('settings read volatile references and drop unknown values', () => {
  const s = readSettings({ enabled: volatile(true), kitPath: volatile(' C:/kit '), profile: volatile('full'), mode: volatile('nope'), python: volatile('') });
  assert.deepEqual(s, { enabled: true, kitPath: 'C:/kit', python: 'python', profile: 'full', mode: 'governance' });
});

test('a successful /aidlc on switches the session on; off switches it back', () => {
  assert.equal(replay([run('c1', ' on'), done('c1')]).active, true);
  assert.equal(replay([run('c1', 'on'), done('c1'), run('c2', 'off'), done('c2')]).active, false);
});

test('a failed or unpaired command changes nothing', () => {
  assert.equal(replay([run('c1', 'on'), done('c1', 'error')]).active, false);
  assert.equal(replay([run('c1', 'on'), done('other')]).active, false);
  assert.equal(replay([run('c1', 'on')]).running.wanted, true);
});

test('status, init and other commands never switch the session', () => {
  const state = replay([run('c1', 'status'), done('c1'), run('c2', 'init'), done('c2'),
    { type: 'command/run', data: { commandId: 'c3', name: 'plan', args: 'on' } }, done('c3')]);
  assert.equal(state.active, false);
  assert.equal(state.running, null);
});

test('the first turn marks the session started, and unrelated events keep the same state object', () => {
  const on = replay([run('c1', 'on'), done('c1')]);
  const started = fold(on, { type: 'turn/start', data: { turn: 1 } });
  assert.deepEqual(view(started), { active: true, started: true });
  assert.equal(fold(started, { type: 'assistant/message', data: {} }), started);
});

test('stored state and wire views are normalized', () => {
  assert.deepEqual(readState(null), INITIAL);
  assert.deepEqual(readState({ active: 1, started: true, running: { commandId: 'x', wanted: true } }), { v: 1, active: false, started: true, running: { commandId: 'x', wanted: true } });
  assert.deepEqual(readView(undefined), { active: false, started: false });
});

test('Cortex tools map onto the tool names the kit guards recognize', () => {
  assert.deepEqual(mapToolCall('bash', { command: 'git status', description: 'x' }), { tool_name: 'Bash', tool_input: { command: 'git status' } });
  assert.deepEqual(mapToolCall('pwsh', { command: 'Get-ChildItem' }), { tool_name: 'PowerShell', tool_input: { command: 'Get-ChildItem' } });
  assert.deepEqual(mapToolCall('terminal_send', { sessionId: 't', text: 'ls' }), { tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.deepEqual(mapToolCall('write', { file_path: 'a.md', content: '' }), { tool_name: 'Write', tool_input: { file_path: 'a.md' } });
  assert.deepEqual(mapToolCall('edit', { file_path: 'a.md' }), { tool_name: 'Edit', tool_input: { file_path: 'a.md' } });
  assert.deepEqual(mapToolCall('str_replace_editor', { command: 'create', path: '/r/a' }), { tool_name: 'Write', tool_input: { file_path: '/r/a' } });
  assert.deepEqual(mapToolCall('str_replace_editor', { command: 'insert', path: '/r/a' }), { tool_name: 'Edit', tool_input: { file_path: '/r/a' } });
  assert.equal(mapToolCall('str_replace_editor', { command: 'view', path: '/r/a' }), undefined);
  assert.equal(mapToolCall('read', { file_path: 'a.md' }), undefined);
  assert.equal(mapToolCall('bash', {}), undefined);
  assert.equal(mapToolCall('bash', null), undefined);
});

test('relative file paths are made absolute against the caller directory, as the tools resolve them', () => {
  const cwd = join(tmpdir(), 'repo', 'aidlc');
  assert.deepEqual(mapToolCall('write', { file_path: 'reviews/T1.md', content: '' }, cwd), { tool_name: 'Write', tool_input: { file_path: join(cwd, 'reviews', 'T1.md') } });
  assert.deepEqual(mapToolCall('edit', { file_path: '../x.md' }, cwd), { tool_name: 'Edit', tool_input: { file_path: join(tmpdir(), 'repo', 'x.md') } });
  const absolute = join(tmpdir(), 'elsewhere', 'a.md');
  assert.deepEqual(mapToolCall('write', { file_path: absolute }, cwd), { tool_name: 'Write', tool_input: { file_path: absolute } });
});

test('the project root is the nearest folder holding an AIDLC install', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aidlc-root-'));
  try {
    const sub = join(dir, 'aidlc', 'tasks');
    mkdirSync(sub, { recursive: true });
    assert.equal(projectRoot(sub), sub, 'no install anywhere: the folder itself');
    writeFileSync(join(dir, 'aidlc', 'aidlc.config.toml'), '');
    assert.equal(projectRoot(sub), dir);
    assert.equal(projectRoot(dir), dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the push guard joins the approval guard only for a push or merge', () => {
  assert.deepEqual(guardsFor({ tool_name: 'Bash', tool_input: { command: 'git push origin main' } }), ['guard', 'push-guard']);
  assert.deepEqual(guardsFor({ tool_name: 'PowerShell', tool_input: { command: 'gh pr merge 3' } }), ['guard', 'push-guard']);
  assert.deepEqual(guardsFor({ tool_name: 'Bash', tool_input: { command: 'git pushd' } }), ['guard']);
  assert.deepEqual(guardsFor({ tool_name: 'Write', tool_input: { file_path: 'git push' } }), ['guard']);
});

test('guard exit 2 denies with its reason, 0 allows, anything else fails open', () => {
  assert.deepEqual(verdictOf({ code: 2, stdout: '', stderr: 'AIDLC policy denied this tool call: no\n' }, 'guard'), { kind: 'deny', reason: 'AIDLC policy denied this tool call: no' });
  assert.deepEqual(verdictOf({ code: 0, stdout: '', stderr: '' }, 'guard'), { kind: 'allow' });
  assert.equal(verdictOf({ code: 1, stdout: '', stderr: 'Traceback\nRuntimeError: boom' }, 'guard').kind, 'unavailable');
  assert.match(verdictOf({ code: 1, stdout: '', stderr: 'Traceback\nRuntimeError: boom' }, 'guard').warning, /RuntimeError: boom/);
  assert.equal(verdictOf({ code: null, stdout: '', stderr: '', error: 'No AIDLC kit' }, 'guard').kind, 'unavailable');
  assert.equal(verdictOf({ code: 2, stdout: '', stderr: '' }, 'push guard').reason, 'Denied by AIDLC push guard.');
});

test('a stop guard blocks only with a block decision', () => {
  assert.equal(stopBlockOf({ code: 0, stdout: '{"decision":"block","reason":"review missing"}\n', stderr: '' }), 'review missing');
  assert.equal(stopBlockOf({ code: 0, stdout: '', stderr: '' }), undefined);
  assert.equal(stopBlockOf({ code: 0, stdout: 'not json', stderr: '' }), undefined);
  assert.equal(stopBlockOf({ code: 1, stdout: '{"decision":"block"}', stderr: '' }), undefined);
});

test('a dry run is read into files, counts and folders', () => {
  const plan = parseDryRun([
    'adoption plan: mode=governance',
    '  capabilities detected: analysis, integration, planning, review',
    '  create    aidlc/README.md  \u2014 governance mode',
    '  create    aidlc/cli/__init__.py  \u2014 governance mode',
    '  create    aidlc/cli/commands/check.py  \u2014 governance mode',
    '  overwrite aidlc/core/gates.yml  \u2014 governance mode',
    '  170 create',
    '',
    'Dry run \u2014 nothing was written.',
  ].join('\r\n'));
  assert.deepEqual(plan.files.map(f => f.path), ['aidlc/README.md', 'aidlc/cli/__init__.py', 'aidlc/cli/commands/check.py', 'aidlc/core/gates.yml']);
  assert.deepEqual(plan.counts, { create: 3, overwrite: 1 });
  assert.deepEqual(plan.groups, [{ dir: 'aidlc/', count: 1 }, { dir: 'aidlc/cli/', count: 2 }, { dir: 'aidlc/core/', count: 1 }]);
});

test('init always uses the generic adapter, non-interactive, with the configured profile and mode', () => {
  assert.deepEqual(initArgs({ ...DEFAULT_SETTINGS }, 'W', true), ['init', '--target', 'W', '--agent', 'generic', '--mode', 'governance', '--profile', 'minimal', '--non-interactive', '--dry-run']);
  assert.ok(!initArgs({ ...DEFAULT_SETTINGS }, 'W', false).includes('--dry-run'));
});

test('the kit runs isolated, from its own install, against the workspace root', () => {
  const argv = kitArgv('py', 'K/aidlc/cli', 'W', ['status']);
  assert.deepEqual(argv, ['py', '-I', '-S', '-B', '-X', 'utf8', 'K/aidlc/cli', '--root', 'W', 'status']);
});

test('network and approval commands are never built', () => {
  for (const args of [['doctor'], ['install', 'graphify'], ['review', 'run'], ['review', 'approve'], ['run', 'start'], ['uninstall']]) {
    assert.throws(() => assertAllowed(args), /not allowed/);
  }
  for (const args of [['status'], ['review', 'guard'], ['review', 'push-guard'], ['review', 'stop-guard'], ['log', 'prompt'], ['init'], ['--version']]) {
    assertAllowed(args);
  }
});

test('the kit is located from the setting, then AIDLC_KIT, and never inside the workspace', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aidlc-kit-'));
  try {
    const kit = join(dir, 'kit');
    mkdirSync(join(kit, 'aidlc', 'cli'), { recursive: true });
    writeFileSync(join(kit, 'aidlc', 'cli', '__main__.py'), '');
    const off = { ...DEFAULT_SETTINGS };
    assert.equal(locateKit(off, {}).ok, false);
    assert.match(locateKit({ ...off, kitPath: 'relative/kit' }, {}).reason, /absolute/);
    assert.match(locateKit({ ...off, kitPath: join(dir, 'missing') }, {}).reason, /No AIDLC kit/);
    assert.equal(locateKit(off, { AIDLC_KIT: kit }).ok, true);
    assert.equal(locateKit({ ...off, kitPath: kit }, { AIDLC_KIT: join(dir, 'missing') }).cli, join(kit, 'aidlc', 'cli'));
    // A repository's own copy is refused: the kit may not sit inside the session workspace.
    assert.match(locateKit({ ...off, kitPath: kit }, {}, dir).reason, /inside this workspace/);
    assert.equal(locateKit({ ...off, kitPath: kit }, {}, join(dir, 'other')).ok, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('with nothing configured the first well-known folder holding a kit is used', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aidlc-kit-'));
  try {
    const kit = join(dir, 'aidlc');
    mkdirSync(join(kit, 'aidlc', 'cli'), { recursive: true });
    writeFileSync(join(kit, 'aidlc', 'cli', '__main__.py'), '');
    const off = { ...DEFAULT_SETTINGS };
    const empty = join(dir, 'empty');
    mkdirSync(empty);
    // Folders without a kit and relative entries are skipped.
    assert.equal(locateKit(off, {}, undefined, ['relative/aidlc', empty, kit]).root, kit);
    assert.match(locateKit(off, {}, undefined, [empty]).reason, /No AIDLC kit was found/);
    // A candidate inside the session workspace is skipped, never run.
    assert.equal(locateKit(off, {}, dir, [kit]).ok, false);
    // An explicit setting or AIDLC_KIT still wins over discovery.
    const other = join(dir, 'other-kit');
    mkdirSync(join(other, 'aidlc', 'cli'), { recursive: true });
    writeFileSync(join(other, 'aidlc', 'cli', '__main__.py'), '');
    assert.equal(locateKit(off, { AIDLC_KIT: other }, undefined, [kit]).root, other);
    assert.equal(locateKit({ ...off, kitPath: other }, {}, undefined, [kit]).root, other);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the live brief becomes a short context block', () => {
  assert.equal(briefContext(''), '');
  assert.match(briefContext('AIDLC resume (brief)\nIn-flight tasks (0):'), /^# AIDLC: where the work is \(live\)\nAIDLC resume/);
  assert.equal(briefContext(Array.from({ length: 40 }, (_, i) => `l${i}`).join('\n')).split('\n').length, 21);
});
