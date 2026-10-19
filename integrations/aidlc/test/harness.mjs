/**
 * A small stand-in for the Cortex host context, enough to mount the AIDLC host plugin in
 * tests: projections folded per session, prompt sections, a subprocess service over
 * node:child_process, HTTP routes, the command registry, events and agent-scoped tools.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const FAKE_KIT = fileURLToPath(new URL('./fixtures/fake-kit', import.meta.url));
export const PYTHON = process.env.AIDLC_TEST_PYTHON ?? 'python';

const volatile = value => ({ value, get() { return this.value; } });

export function makeConfig(values = {}) {
  return {
    enabled: volatile(values.enabled ?? true),
    kitPath: volatile(values.kitPath ?? FAKE_KIT),
    python: volatile(values.python ?? PYTHON),
    profile: volatile(values.profile ?? 'minimal'),
    mode: volatile(values.mode ?? 'governance'),
  };
}

function subprocess(spawned) {
  return {
    async resolveExecutable(command) { return command; },
    spawn(spec) {
      spawned.push(spec);
      const child = spawn(spec.argv[0], spec.argv.slice(1), { cwd: spec.cwd, env: { ...process.env, ...spec.env }, stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '', err = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { err += d; });
      const stdin = spec.stdio.stdin;
      if (stdin !== 'ignore' && stdin?.data !== undefined) child.stdin.end(stdin.data); else child.stdin.end();
      const done = new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (exitCode, signal) => resolve({ exitCode, signal }));
      });
      spec.signal?.addEventListener('abort', () => child.kill(), { once: true });
      return {
        done,
        collected: { stdout: { readFrom: () => ({ text: out }) }, stderr: { readFrom: () => ({ text: err }) } },
        terminate() { if (child.exitCode === null) child.kill(); },
        async waitForExit() { return true; },
      };
    },
  };
}

export function makeHost({ workspace }) {
  const listeners = new Map();
  const projections = [];
  const sections = [];
  const contexts = [];
  const routes = new Map();
  const commands = new Map();
  const spawned = [];
  const warnings = [];
  const events = new Map();
  const agents = new Map();
  const effects = [];
  // Per-session current directories, as the `working_directory` tool changes them.
  const cwds = new Map();

  const ctx = {
    logger: { warn: m => warnings.push(m), info() {} },
    fiber: {},
    effect(fn) { const dispose = fn(); effects.push(dispose); return dispose; },
    on(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); return () => {}; },
    inject(names, fn) {
      if (names.includes('commands')) fn({ commands: { register: def => commands.set(def.name, def) } });
      if (names.includes('settings')) fn({ effect: f => f(), settings: { configure: () => () => {} } });
    },
    get(name) { return name === 'agents' ? { get: id => agents.get(id) } : undefined; },
    sessionProjections: {
      register: def => projections.push(def),
      stateOf(session, key) {
        if (key === 'turnBoundary') {
          const log = events.get(session.id) ?? [];
          const starts = log.filter(e => e.type === 'turn/start').length;
          return { openTurnStartSeq: null, lastTurn: starts };
        }
        const def = projections.find(p => p.key === key);
        return def === undefined ? undefined : (events.get(session.id) ?? []).reduce(def.apply, def.init());
      },
    },
    systemPrompt: { section: s => sections.push(s), context: c => contexts.push(c) },
    subprocess: subprocess(spawned),
    workingDirectory: { get: session => cwds.get(session.id) ?? workspace },
    connection: { fetch: { register: route => { routes.set(route.path, route); return () => {}; } } },
  };

  function makeAgent(id, header = {}) {
    const session = { id, header: { id, ...header } };
    const tools = [];
    const agent = {
      id, session, injected: [], steered: [], tools,
      ctx: { tools: { register: def => { tools.push(def); return () => { tools.splice(tools.indexOf(def), 1); }; } }, effect: fn => fn() },
      inject(message) { this.injected.push(message); },
      steer(message) { this.steered.push(message); },
    };
    agents.set(id, agent);
    events.set(id, []);
    return agent;
  }

  /** Appends a session event and feeds the plugin's `session/event` listeners. */
  function append(agent, type, data) {
    const event = { type, data, seq: events.get(agent.id).length };
    events.get(agent.id).push(event);
    for (const fn of listeners.get('session/event') ?? []) fn(agent.session, event);
    return event;
  }

  let commandSeq = 0;
  /** Runs `/aidlc <args>` the way the command registry does, logging its run/done pair. */
  async function command(agent, args) {
    const commandId = `cmd-${++commandSeq}`;
    append(agent, 'command/run', { commandId, name: 'aidlc', args, source: { kind: 'user' } });
    const result = await commands.get('aidlc').handler({ agent, rawInput: args, attachments: [], signal: new AbortController().signal, commandId });
    append(agent, 'command/done', { commandId, kind: result.kind, text: result.text });
    return result;
  }

  async function preExecute(agent, name, args) {
    let nextCalled = false;
    const [listener] = listeners.get('tools/pre-execute');
    const decision = await listener({ name, arguments: args, agent, callId: 'call', signal: new AbortController().signal }, async () => { nextCalled = true; return { kind: 'allow' }; });
    return { decision, nextCalled };
  }

  async function route(path, init = {}) {
    const response = await routes.get(path).fetch(new Request(`http://cortex.test${path}${init.query ?? ''}`, init));
    return { status: response.status, body: await response.json() };
  }

  async function emit(name, payload) {
    for (const fn of listeners.get(name) ?? []) await fn(payload);
  }

  /** Moves one session's current directory, as the `working_directory` tool does. */
  function cd(agent, dir) { cwds.set(agent.id, dir); }

  return { ctx, makeAgent, cd, append, command, preExecute, route, emit, sections, contexts, routes, commands, spawned, warnings, listeners, join };
}

/** Waits until `check` returns truthy, polling briefly. */
export async function until(check, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export { join };
