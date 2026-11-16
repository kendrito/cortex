import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IDLE, MAX_ACTIVITY, boardsToLoad, buildBoard, collectAgents, describeTool, estimate, foldEvent, readBoard, squeeze } from '../lib/board.js';
import { GUIDANCE, PROJECTION_KEY, apply } from '../lib/host.js';

const at = (type, time, data = {}) => ({ type, time, data });
const fold = events => events.reduce(foldEvent, IDLE);
const todos = (...statuses) => statuses.map((status, i) => ({ content: `Task ${i + 1}`, status }));

test('a turn folds into a working board that climbs with tool calls', () => {
  const start = fold([at('turn/start', 1_000, { turn: 1 })]);
  const later = fold([
    at('turn/start', 1_000, { turn: 1 }),
    at('tool/call', 2_000, { name: 'read', arguments: JSON.stringify({ file_path: 'C:\\src\\app.ts' }) }),
    at('tool/call', 3_000, { name: 'bash', arguments: JSON.stringify({ command: 'pnpm test', description: 'Run the tests' }) }),
  ]);

  assert.equal(start.phase, 'working');
  assert.equal(later.tools, 2);
  assert.equal(later.activity, 'Run the tests');
  assert.ok(estimate(later, [], 3_000) > estimate(start, [], 1_000));
  assert.ok(estimate(later, [], 3_600_000) < 1);
});

test('unrelated events keep the same state object', () => {
  const state = fold([at('turn/start', 1_000)]);
  assert.equal(foldEvent(state, at('assistant/message', 2_000)), state);
});

test('a todo list splits the bar and names the current step', () => {
  const state = fold([
    at('turn/start', 1_000),
    at('todo/write', 2_000, { todos: todos('completed', 'in_progress', 'pending') }),
  ]);
  const board = buildBoard(state, [], 2_000);

  assert.equal(board.caption, 'Step 2/3 · Task 2');
  assert.deepEqual(board.rows.map(r => r.mark), ['done', 'active', 'pending']);
  assert.ok(board.p > 0.33 && board.p < 0.67);
});

test('a finished turn with every task done fills the bar', () => {
  const state = fold([
    at('turn/start', 1_000),
    at('tool/call', 2_000, { name: 'edit', arguments: '{}' }),
    at('tool/call', 3_000, { name: 'todo_write', arguments: '{}' }),
    at('todo/write', 3_000, { todos: todos('completed', 'completed') }),
    at('turn/end', 9_000, { turn: 1, reason: { kind: 'completed' } }),
  ]);
  const board = buildBoard(state, [], 60_000);

  assert.equal(board.p, 1);
  assert.equal(board.tone, 'success');
  assert.equal(board.caption, 'Done · 2 tool calls');
  assert.equal(board.elapsed, '0:08');
});

test('a turn that ends with tasks open shows how far it got, not done', () => {
  const state = fold([
    at('turn/start', 1_000),
    at('todo/write', 2_000, { todos: todos('completed', 'in_progress', 'pending') }),
    at('turn/end', 5_000, { reason: { kind: 'completed' } }),
  ]);
  const board = buildBoard(state, [], 10_000);

  assert.equal(board.p, 1 / 3);
  assert.equal(board.tone, 'warning');
  assert.equal(board.caption, 'Turn ended · 1/3 tasks done');
  assert.deepEqual(board.rows.map(r => r.mark), ['done', 'paused', 'pending']);
});

test('an interrupted turn reads as stopped and an unfinished list carries over', () => {
  const stopped = fold([
    at('turn/start', 1_000),
    at('todo/write', 2_000, { todos: todos('in_progress', 'pending') }),
    at('turn/end', 3_000, { reason: { kind: 'aborted', reason: { kind: 'user' } } }),
  ]);
  const next = foldEvent(stopped, at('turn/start', 4_000));

  assert.equal(stopped.phase, 'stopped');
  assert.equal(next.todos.length, 2);
  assert.equal(next.taskBase, 0);
});

test('subagents join from their own sessions, running ones first, nested one level', () => {
  const child = fold([
    at('turn/start', 2_000),
    at('tool/call', 3_000, { name: 'grep', arguments: '{}' }),
  ]);
  const done = fold([at('turn/start', 2_000), at('turn/end', 4_000, { reason: { kind: 'completed' } })]);
  const list = {
    byId: {},
    projectionsBySession: {
      c1: { values: { progressBoard: child, subagentCatalog: [{ id: 'g1', createdAt: 3_000, label: 'Check tokens' }] } },
      c2: { values: { progressBoard: done } },
      g1: { values: {} },
    },
  };
  const statuses = new Map([['c1', { running: true }], ['c2', { running: false }], ['g1', { running: true }]]);
  const catalog = [{ id: 'c2', createdAt: 2_000, label: 'Review' }, { id: 'c1', createdAt: 2_000, label: 'Explore auth' }];
  const agents = collectAgents(catalog, list, statuses, 1_000);
  const parent = fold([at('turn/start', 1_000)]);
  const board = buildBoard(parent, agents, 5_000);

  assert.deepEqual(agents.map(a => [a.label, a.depth, a.isRunning]), [['Review', 0, false], ['Explore auth', 0, true], ['Check tokens', 1, true]]);
  assert.deepEqual(board.rows.map(r => r.text), ['Explore auth · Searching the code', 'Check tokens · Starting', 'Review · 0 tool calls']);
});

test('agents from before this turn are left off unless still running', () => {
  const list = { byId: {}, projectionsBySession: {} };
  const statuses = new Map([['old', { running: false }]]);

  assert.equal(collectAgents([{ id: 'old', createdAt: 500, label: 'Old' }], list, statuses, 1_000).length, 0);
});

test('a tight board folds finished rows and counts the rest', () => {
  const row = (i, isFinished) => ({ key: `r${i}`, depth: 0, mark: isFinished ? 'done' : 'pending', text: `Task ${i}`, tail: '', tone: 'plain', isFinished, isAgent: false });
  const rows = [row(1, true), row(2, true), row(3, true), row(4, false), row(5, false)];

  assert.deepEqual(squeeze(rows, 3).map(r => r.text), ['3 done', 'Task 4', 'Task 5']);
  assert.deepEqual(squeeze(rows, 2).map(r => r.text), ['3 done', '2 more']);
});

test('a malformed stored board starts over idle', () => {
  assert.equal(readBoard({ v: 2 }), IDLE);
  assert.equal(readBoard(null), IDLE);
});

test('the host awaits its registration and keeps the board out of session summaries', async () => {
  const calls = { projections: [], sections: [] };
  let release;
  const registered = new Promise(resolve => { release = resolve; });
  // A plain promise: the legacy callable return value is gone, so calling it would throw.
  const pending = apply({
    sessionProjections: { register: definition => { calls.projections.push(definition); return registered; } },
    systemPrompt: { section: definition => { calls.sections.push(definition); return () => {}; } },
  });
  assert.ok(pending instanceof Promise);
  let settled = false;
  pending.then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'apply waits for the projection handle');
  release({ stateOf: () => IDLE, readerFor: () => () => IDLE, dispose: async () => {} });
  await pending;

  const [projection] = calls.projections;
  assert.equal(projection.key, PROJECTION_KEY);
  assert.equal(projection.wire.summary, false);
  assert.equal(projection.apply(projection.init(), at('turn/start', 1_000)).phase, 'working');
  assert.equal(projection.stateSchema.parse(projection.init()).v, 1);
  assert.equal(calls.sections[0].text, GUIDANCE);
});

test('the host source uses no deprecated projection API', () => {
  const source = readFileSync(new URL('../src/host.ts', import.meta.url), 'utf8');
  assert.match(source, /await ctx\.sessionProjections\.register\(/);
  assert.doesNotMatch(source, /sessionProjections\.stateOf\(/);
});

test('a well-formed board reads back as the same object; damaged fields fall back', () => {
  const board = fold([at('turn/start', 1_000), at('todo/write', 2_000, { todos: todos('in_progress') })]);
  assert.equal(readBoard(board), board);

  const damaged = readBoard({
    ...board,
    phase: 'flying',
    tools: -3,
    todos: [{ content: '  Fix it  ', status: 'odd' }, { status: 'pending' }],
    history: [3, 'x', 5],
  });
  assert.notEqual(damaged, board);
  assert.equal(damaged.phase, 'idle');
  assert.equal(damaged.tools, 0);
  assert.deepEqual(damaged.todos, [{ content: 'Fix it', status: 'pending' }]);
  assert.deepEqual(damaged.history, [3, 5]);
  assert.equal(damaged.startedAt, 1_000);
});

test('apply_patch calls are phrased from the patch headers only', () => {
  const patch = lines => ({ input: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') });

  assert.equal(describeTool('apply_patch', patch(['*** Update File: src/app.ts', '@@', '-a', '+b'])), 'Editing app.ts');
  assert.equal(describeTool('apply_patch', patch(['*** Add File: docs/new.md', '+hello'])), 'Creating new.md');
  assert.equal(describeTool('apply_patch', patch(['*** Delete File: old.txt'])), 'Deleting old.txt');
  assert.equal(describeTool('apply_patch', patch(['*** Update File: a/b.ts', '*** Move to: a/c.ts', '@@', '-x', '+y'])), 'Moving b.ts');
  assert.equal(
    describeTool('apply_patch', patch(['*** Update File: a.ts', '+x', '*** Add File: b.ts', '+y', '*** Delete File: c.ts'])),
    'Patching 3 files',
  );
  assert.equal(describeTool('apply_patch', { input: '*** Begin Patch\r\n*** Update File: win.ts\r\n@@\r\n+x\r\n*** End Patch' }), 'Editing win.ts');
  assert.equal(describeTool('apply_patch', { input: 'not a patch' }), 'Patching files');
  assert.equal(describeTool('apply_patch', {}), 'Patching files');

  // Through the fold, from the event's JSON arguments, and while they still stream.
  const state = fold([
    at('turn/start', 1_000),
    at('tool/call', 2_000, { name: 'apply_patch', arguments: JSON.stringify(patch(['*** Update File: C:\\src\\main.ts', '+x'])) }),
  ]);
  assert.equal(state.activity, 'Editing main.ts');
  assert.equal(foldEvent(state, at('tool/call', 3_000, { name: 'apply_patch', arguments: '{"input":"*** Beg' })).activity, 'Patching files');
});

test('activity phrases are cut to a short line', () => {
  const phrase = describeTool('bash', { description: 'Run '.repeat(80) });

  assert.ok(phrase.length <= MAX_ACTIVITY);
  assert.ok(phrase.endsWith('…'));
  assert.equal(describeTool('bash', { description: 'Run the tests' }), 'Run the tests');
});

test('todos come from the opened session; a child seen only through its summary row is loaded once, not counted as zero', () => {
  // The opened session's own board carries its list (read with useProjection, never a list row).
  const parent = fold([at('turn/start', 1_000), at('todo/write', 1_500, { todos: todos('completed', 'in_progress') })]);
  // A finished child the host has not loaded: its list row has summary values only.
  const summaryOnly = { byId: { c1: { running: false } }, projectionsBySession: { c1: { values: { title: 'Review' } } } };
  const statuses = new Map([['c1', { running: undefined }], ['x1', { running: undefined }]]);
  const catalog = [
    { id: 'c1', createdAt: 2_000, label: 'Review', mode: 'one-shot' },
    { id: 'x1', createdAt: 2_000, label: 'Remote', mode: 'external' },
  ];
  const agents = collectAgents(catalog, summaryOnly, statuses, 1_000);
  const board = buildBoard(parent, agents, 5_000);

  assert.deepEqual(board.rows.map(r => r.text), ['Task 1', 'Task 2', 'Review', 'Remote']);
  assert.deepEqual(board.rows.slice(2).map(r => r.tail), ['', '']);
  assert.deepEqual(boardsToLoad(agents), ['c1']);
  // Only a child with a row on screen is loaded; one folded into a summary line is not.
  assert.deepEqual(boardsToLoad(agents, board.rows), ['c1']);
  assert.deepEqual(boardsToLoad(agents, board.rows.filter(r => r.key !== 'agent-c1')), []);

  // Once its board arrives, the counts show and nothing is left to load.
  const child = fold([
    at('turn/start', 2_000),
    at('tool/call', 2_500, { name: 'grep', arguments: '{}' }),
    at('turn/end', 4_000, { reason: { kind: 'completed' } }),
  ]);
  const loaded = { byId: summaryOnly.byId, projectionsBySession: { c1: { values: { progressBoard: child } } } };
  const after = collectAgents(catalog.slice(0, 1), loaded, statuses, 1_000);

  assert.deepEqual(buildBoard(parent, after, 5_000).rows.slice(2).map(r => [r.text, r.tail]), [['Review · 1 tool call', '0:02']]);
  assert.deepEqual(boardsToLoad(after), []);
});

test('a running child is never loaded on demand: its frames carry the board', () => {
  const list = { byId: {}, projectionsBySession: {} };
  const agents = collectAgents([{ id: 'c1', createdAt: 2_000, label: 'New' }], list, new Map([['c1', { running: true }]]), 1_000);

  assert.equal(agents[0].isRunning, true);
  assert.deepEqual(boardsToLoad(agents), []);
});
