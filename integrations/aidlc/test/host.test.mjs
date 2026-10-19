import { test, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, PROJECTION_KEY } from '../lib/host.js';
import { FAKE_KIT, makeConfig, makeHost, until } from './harness.mjs';

let dir, workspace, record;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aidlc-host-'));
  workspace = join(dir, 'repo');
  mkdirSync(workspace);
  record = join(dir, 'calls.jsonl');
  process.env.FAKE_AIDLC_RECORD = record;
});
afterEach(() => {
  for (const key of ['FAKE_AIDLC_RECORD', 'FAKE_AIDLC_STOP_BLOCK', 'FAKE_AIDLC_BLOCK_PUSH']) delete process.env[key];
  leftovers.push(dir);
});
// Background kit runs (the brief refresh) can still hold a workspace open on Windows; clean up at the end.
const leftovers = [];
after(async () => {
  await new Promise(resolve => setTimeout(resolve, 1500));
  for (const path of leftovers) { try { rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* best effort */ } }
});

const calls = () => existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
const installed = () => existsSync(join(workspace, 'aidlc', 'aidlc.config.toml'));

function mount(values) {
  const host = makeHost({ workspace });
  const config = makeConfig(values);
  apply(host.ctx, config);
  return { host, config };
}

/** Installs AIDLC in the workspace and switches a blank session on, as the composer does. */
async function activeSession(host, id = 's1') {
  const agent = host.makeAgent(id);
  writeFileSync(join(workspace, 'marker'), '');
  mkdirSync(join(workspace, 'aidlc'), { recursive: true });
  writeFileSync(join(workspace, 'aidlc', 'aidlc.config.toml'), '');
  const result = await host.command(agent, ' on');
  assert.equal(result.kind, 'success', result.text);
  return agent;
}

test('the plugin registers its projection, prompt, routes and command', () => {
  const { host } = mount();
  assert.ok(host.commands.has('aidlc'));
  assert.deepEqual([...host.routes.keys()].sort(), ['/api/aidlc/init', '/api/aidlc/kit', '/api/aidlc/plan', '/api/aidlc/state']);
  assert.equal(host.sections[0].name, 'aidlc:lifecycle');
  assert.equal(host.contexts[0].name, 'aidlc:resume');
});

test('nothing switches on while the plugin is off on the Plugins page', async () => {
  const { host } = mount({ enabled: false });
  const agent = host.makeAgent('s1');
  const result = await host.command(agent, 'on');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /Plugins page/);
  assert.equal(host.ctx.sessionProjections.stateOf(agent.session, PROJECTION_KEY).active, false);
  assert.equal((await host.route('/api/aidlc/plan', { query: '?session=s1' })).status, 409);
});

test('first activation needs consent: the plan writes nothing, init needs confirm, then on succeeds', async () => {
  const { host } = mount();
  const agent = host.makeAgent('s1');

  const refused = await host.command(agent, 'on');
  assert.equal(refused.kind, 'error');
  assert.match(refused.text, /not installed/);

  const plan = await host.route('/api/aidlc/plan', { query: '?session=s1' });
  assert.equal(plan.status, 200);
  assert.equal(plan.body.installed, false);
  assert.deepEqual(plan.body.plan.files.map(f => f.path), ['aidlc/README.md', 'aidlc/core/gates.yml', 'aidlc/cli/__main__.py']);
  assert.ok(plan.body.extras.length > 0);
  assert.equal(installed(), false, 'a dry run writes nothing');

  const unconfirmed = await host.route('/api/aidlc/init', { method: 'POST', body: JSON.stringify({ session: 's1' }) });
  assert.equal(unconfirmed.status, 400);
  assert.equal(installed(), false);

  const applied = await host.route('/api/aidlc/init', { method: 'POST', body: JSON.stringify({ session: 's1', confirm: 'install' }) });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(installed(), true);
  const init = calls().find(c => c.argv[0] === 'init' && !c.argv.includes('--dry-run'));
  assert.deepEqual(init.argv.slice(1), ['--target', workspace, '--agent', 'generic', '--mode', 'governance', '--profile', 'minimal', '--non-interactive']);

  const on = await host.command(agent, 'on');
  assert.equal(on.kind, 'success');
  assert.equal(host.ctx.sessionProjections.stateOf(agent.session, PROJECTION_KEY).active, true);
  assert.deepEqual(agent.tools.map(t => t.name).sort(), ['aidlc_check', 'aidlc_resume', 'aidlc_status']);
  assert.equal(host.sections[0].text({ agent }).startsWith('# AIDLC lifecycle'), true);
  assert.ok(host.sections[0].text({ agent }).split('\n').length <= 40);
});

test('every kit run is isolated, uses the configured kit, and points at the session workspace', async () => {
  const { host } = mount();
  await host.route('/api/aidlc/plan', { query: '?session=' + host.makeAgent('s1').id });
  const spec = host.spawned.at(-1);
  assert.deepEqual(spec.argv.slice(1, 6), ['-I', '-S', '-B', '-X', 'utf8']);
  assert.equal(spec.argv[6], join(FAKE_KIT, 'aidlc', 'cli'));
  assert.deepEqual(spec.argv.slice(7, 9), ['--root', workspace]);
  assert.equal(spec.env.CLAUDE_PROJECT_DIR, workspace);
  assert.equal(calls().at(-1).isolated, true);
  assert.equal(calls().at(-1).project_dir, workspace);
});

test('on and off are refused once the first turn has started', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  host.append(agent, 'turn/start', { turn: 1 });
  const off = await host.command(agent, 'off');
  assert.equal(off.kind, 'error');
  assert.match(off.text, /before the first message/);
  assert.equal(host.ctx.sessionProjections.stateOf(agent.session, PROJECTION_KEY).active, true);
  assert.equal((await host.command(agent, 'status')).kind, 'success');
});

test('a blank session can be switched back off, which removes the tools and the prompt', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  assert.equal((await host.command(agent, 'off')).kind, 'success');
  assert.equal(host.ctx.sessionProjections.stateOf(agent.session, PROJECTION_KEY).active, false);
  assert.equal(agent.tools.length, 0);
  assert.equal(host.sections[0].text({ agent }), '');
});

test('the approval guard denies with the kit reason and allows the rest', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  const approve = await host.preExecute(agent, 'bash', { command: 'python aidlc/cli review approve --task 1 --gate design' });
  assert.equal(approve.decision.kind, 'deny');
  assert.match(approve.decision.reason, /fake approval rule/);
  assert.equal(approve.nextCalled, false);

  const record = await host.preExecute(agent, 'write', { file_path: 'aidlc/reviews/T1.md', content: 'x' });
  assert.equal(record.decision.kind, 'deny');

  const edit = await host.preExecute(agent, 'str_replace_editor', { command: 'str_replace', path: join(workspace, 'aidlc', 'reviews', 'a.md') });
  assert.equal(edit.decision.kind, 'deny');

  const ls = await host.preExecute(agent, 'bash', { command: 'ls' });
  assert.equal(ls.nextCalled, true);
  const guards = calls().filter(c => c.argv[0] === 'review');
  assert.deepEqual(guards.at(-1).argv, ['review', 'guard']);
});

test('a push runs the push guard too, and its exit 2 denies', async () => {
  process.env.FAKE_AIDLC_BLOCK_PUSH = '1';
  const { host } = mount();
  const agent = await activeSession(host);
  const push = await host.preExecute(agent, 'pwsh', { command: 'git push origin main' });
  assert.equal(push.decision.kind, 'deny');
  assert.match(push.decision.reason, /blocking push/);
  assert.deepEqual(calls().filter(c => c.argv[0] === 'review').map(c => c.argv[1]), ['guard', 'push-guard']);
});

test('tools no guard judges, and sessions not under AIDLC, never reach the kit', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  const before = host.spawned.length;
  assert.equal((await host.preExecute(agent, 'read', { file_path: 'aidlc/reviews/x.md' })).nextCalled, true);
  const other = host.makeAgent('s2');
  assert.equal((await host.preExecute(other, 'bash', { command: 'python aidlc/cli review approve' })).nextCalled, true);
  assert.equal(host.spawned.length, before);
});

test('a subagent of an AIDLC session is guarded by its parent', async () => {
  const { host } = mount();
  await activeSession(host);
  const child = host.makeAgent('child', { parentSession: 's1' });
  const result = await host.preExecute(child, 'bash', { command: 'python aidlc/cli review approve' });
  assert.equal(result.decision.kind, 'deny');
});

test('from a subfolder, a relative review-record path is still judged against the project', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  host.cd(agent, join(workspace, 'aidlc'));
  const record = await host.preExecute(agent, 'write', { file_path: 'reviews/T1.md', content: 'x' });
  assert.equal(record.decision.kind, 'deny');
  const guard = calls().filter(c => c.argv[0] === 'review').at(-1);
  assert.equal(guard.root, workspace, 'the kit judges the AIDLC project, not the subfolder');
  const child = host.makeAgent('child', { parentSession: 's1' });
  host.cd(child, join(workspace, 'aidlc', 'reviews'));
  assert.equal((await host.preExecute(child, 'edit', { file_path: 'T1.md', old_string: 'a', new_string: 'b' })).decision.kind, 'deny');
});

test('a missing kit fails open with one visible warning', async () => {
  const { host, config } = mount();
  const agent = await activeSession(host);
  config.kitPath.value = join(dir, 'no-kit');
  const first = await host.preExecute(agent, 'bash', { command: 'python aidlc/cli review approve' });
  assert.equal(first.nextCalled, true, 'the call goes ahead');
  await host.preExecute(agent, 'bash', { command: 'ls' });
  assert.equal(agent.injected.length, 1, 'warned once');
  assert.match(agent.injected[0].content[0].text, /AIDLC warning: .*No AIDLC kit/);
  const state = await host.route('/api/aidlc/state', { query: '?session=s1' });
  assert.match(state.body.warning, /No AIDLC kit/);
});

test('a crashing guard fails open with a warning', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  const crash = await host.preExecute(agent, 'bash', { command: 'echo CRASH' });
  assert.equal(crash.nextCalled, true);
  assert.match(agent.injected[0].content[0].text, /failed \(exit 1/);
});

test('prompts and replies of an AIDLC session go to the kit prompt log', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  host.append(agent, 'turn/start', { turn: 1 });
  host.append(agent, 'user/message', { role: 'user', content: [{ type: 'text', text: 'Build the login page' }], source: { kind: 'user' } });
  host.append(agent, 'assistant/message', { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'Done: login page.' }] } });
  host.append(agent, 'turn/end', { turn: 1, reason: { kind: 'completed' } });
  const log = join(workspace, 'aidlc', 'prompt', 'fake-log.jsonl');
  const lines = await until(() => existsSync(log) && readFileSync(log, 'utf8').trim().split('\n').length >= 2 && readFileSync(log, 'utf8').trim().split('\n'));
  const entries = lines.map(line => JSON.parse(line));
  assert.equal(entries[0].action, 'prompt');
  assert.equal(entries[0].event.prompt, 'Build the login page');
  assert.equal(entries[0].event.session_id, 's1');
  assert.equal(entries[1].action, 'response');
  assert.equal(entries[1].event.last_assistant_message, 'Done: login page.');
});

test('the live brief is read into the prompt context', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  const text = await until(() => host.contexts[0].text({ agent }));
  assert.match(text, /AIDLC resume \(brief\) - fake/);
  assert.equal(host.contexts[0].text({ agent: host.makeAgent('s9') }), '');
});

test('agent tools return the kit JSON', async () => {
  const { host } = mount();
  const agent = await activeSession(host);
  const tool = name => agent.tools.find(t => t.name === name);
  const exec = { signal: new AbortController().signal, agent };
  assert.equal(JSON.parse(await tool('aidlc_status').execute({}, exec)).profile, 'minimal');
  assert.deepEqual(JSON.parse(await tool('aidlc_resume').execute({}, exec)).tasks, []);
  assert.equal(JSON.parse(await tool('aidlc_check').execute({ gate: 'design' }, exec)).gates[0].gate, 'design');
  await assert.rejects(tool('aidlc_check').execute({ gate: 'x; rm -rf /' }, exec), /Not a gate name/);
  assert.deepEqual(calls().filter(c => c.argv[0] === 'check').at(-1).argv, ['check', '--format', 'json', '--gate', 'design']);
});

test('a blocking stop guard holds the turn open once', async () => {
  process.env.FAKE_AIDLC_STOP_BLOCK = '1';
  const { host } = mount();
  const agent = await activeSession(host);
  const signal = new AbortController().signal;
  await host.emit('agent/turn-stopping', { agent, turn: 1, signal });
  assert.equal(agent.steered.length, 1);
  assert.equal(agent.steered[0].content[0].text, 'fake: review missing');
  await host.emit('agent/turn-stopping', { agent, turn: 1, signal });
  assert.equal(agent.steered.length, 1, 'the second stop passes stop_hook_active and is not blocked again');
});

test('the kit route reports the configured kit version', async () => {
  const { host } = mount();
  const kit = await host.route('/api/aidlc/kit');
  assert.equal(kit.body.ok, true);
  assert.equal(kit.body.version, 'aidlc 9.9.9-fake');
  const { host: missing } = mount({ kitPath: join(dir, 'none') });
  assert.equal((await missing.route('/api/aidlc/kit')).body.ok, false);
});
