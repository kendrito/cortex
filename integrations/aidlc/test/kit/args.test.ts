// Kit argv (MASTER-PLAN A.6): `--agent generic` pinned on every init and no kit call omits it;
// only the allowed commands run; free text cannot turn into a flag.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GATE_KEYS } from '../../src/contract/index.js'
import {
  ADOPTION_MODES, KIT_AGENT, KIT_PROFILES, KitArgsError, PYTHON_FLAGS, assertKitArgs, buildKitCall, initArgs, kitArgv,
} from '../../src/kit/index.js'
import type { KitCall } from '../../src/kit/index.js'
import { packageRoot, walkFiles } from './helpers.js'

const agentValues = (args: readonly string[]) => args.flatMap((arg, index) => arg === '--agent' ? [args[index + 1]] : [])

test('every init (all modes, profiles, preview or not) passes --agent generic exactly once', () => {
  assert.equal(KIT_AGENT, 'generic')
  for (const mode of ADOPTION_MODES) {
    for (const profile of KIT_PROFILES) {
      for (const dryRun of [true, false]) {
        const command = buildKitCall({ kind: 'init', target: '/w', mode, profile, dryRun, name: '--agent codex' })
        assert.deepEqual(agentValues(command.args), ['generic'], `${mode} ${profile} ${String(dryRun)}`)
        assert.ok(command.args.includes('--non-interactive'))
        assert.equal(command.args.includes('--dry-run'), dryRun)
        assert.ok(command.args.includes('--name=--agent codex'), 'the project name travels as --name=value')
      }
    }
  }
  assert.deepEqual(initArgs({ kind: 'init', target: '/w', mode: 'governance', profile: 'minimal' }).slice(0, 5), ['init', '--target', '/w', '--agent', 'generic'])
})

test("the runner's second check refuses an init without the pinned adapter and --agent anywhere else", () => {
  const refused: string[][] = [
    ['init', '--target', '/w', '--non-interactive'],
    ['init', '--target', '/w', '--agent', 'codex'],
    ['init', '--target', '/w', '--agent', 'generic', '--agent', 'generic'],
    ['init', '--target', '/w', '--agent=generic'],
    ['status', '--format', 'json', '--agent', 'generic'],
    ['init', '--target', '/w', '--agent', 'generic', '--force'],
  ]
  for (const args of refused) assert.throws(() => assertKitArgs(args), KitArgsError, args.join(' '))
  assert.doesNotThrow(() => assertKitArgs(['init', '--target', '/w', '--agent', 'generic', '--mode', 'governance']))
})

test('commands outside the allowlist are refused (network, vendor, destructive)', () => {
  for (const args of [['doctor', '--json'], ['install', 'graphify'], ['hooks', 'install'], ['workflows', 'render'],
    ['uninstall', '--apply'], ['resolve'], ['resolve', '--check', '--force'], ['resolve', '--write'], ['migrate'], ['migrate', '--to'],
    ['migrate', '--to', 'everything'], ['migrate', '--to', 'full', '--force'], ['migrate', '--to=full'], ['migrate', 'full'], ['run', 'start', 'wf'], ['run', 'resume', 'r1'], ['review', 'run', '--task', '1', '--gate', 'design'],
    ['review', 'finalize', '--task', '1'], ['agents', 'apply'], ['hook', 'Stop'], ['adapter', 'certify'], [], ['manifest', 'init']]) {
    assert.throws(() => assertKitArgs(args), KitArgsError, args.join(' ') || '(empty)')
  }
})

test('every call kind builds, passes the check and has a timeout', () => {
  const calls: KitCall[] = [
    { kind: 'version' }, { kind: 'status' }, { kind: 'resume' }, { kind: 'resume', brief: true }, { kind: 'check' }, { kind: 'check', gate: 'design' },
    { kind: 'init', target: '/w', mode: 'assisted', profile: 'standard', dryRun: true }, { kind: 'upgrade' }, { kind: 'upgrade', apply: true },
    { kind: 'guard', which: 'guard', payload: '{}' }, { kind: 'guard', which: 'push-guard', payload: '{}' }, { kind: 'guard', which: 'stop-guard', payload: '{}' },
    { kind: 'log', which: 'prompt', payload: '{}' }, { kind: 'review-status', task: 3 },
    { kind: 'review-approve', task: 3, gate: 'design' }, { kind: 'run-approve', run: 'run-1', node: 'design-gate' }, { kind: 'run-answer', run: 'run-1', choice: 'b' },
    { kind: 'resolve-check' }, { kind: 'migrate', to: 'standard' }, { kind: 'check', gate: 'validation', results: 'build/junit.xml' },
  ]
  for (const call of calls) {
    const command = buildKitCall(call)
    assert.doesNotThrow(() => assertKitArgs(command.args), call.kind)
    assert.ok(command.timeoutMs > 0)
  }
  assert.deepEqual(buildKitCall({ kind: 'status' }).args, ['status', '--format', 'json'])
  assert.deepEqual(buildKitCall({ kind: 'resume' }).args, ['resume', '--json'])
  assert.deepEqual(buildKitCall({ kind: 'check', gate: 'planning' }).args, ['check', '--gate', 'planning', '--format', 'json'])
  assert.equal(buildKitCall({ kind: 'check' }).timeoutMs, 180_000)
  assert.equal(buildKitCall({ kind: 'check', gate: 'intake' }).timeoutMs, 120_000)
  assert.equal(buildKitCall({ kind: 'status' }).timeoutMs, 30_000)
  assert.equal(buildKitCall({ kind: 'init', target: '/w', mode: 'governance', profile: 'minimal' }).timeoutMs, 180_000)
  for (const gate of GATE_KEYS) assert.doesNotThrow(() => buildKitCall({ kind: 'check', gate }))
  assert.throws(() => buildKitCall({ kind: 'check', gate: 'shipping' as never }), KitArgsError)
})

test('classes: writes and human commands never share; read calls do', () => {
  assert.equal(buildKitCall({ kind: 'status' }).shareable, true)
  assert.equal(buildKitCall({ kind: 'init', target: '/w', mode: 'governance', profile: 'minimal' }).shareable, false)
  assert.equal(buildKitCall({ kind: 'init', target: '/w', mode: 'governance', profile: 'minimal', dryRun: true }).shareable, true)
  assert.equal(buildKitCall({ kind: 'upgrade', apply: true }).writes, true)
  assert.equal(buildKitCall({ kind: 'upgrade' }).writes, false)
  const approve = buildKitCall({ kind: 'review-approve', task: 1, gate: 'design', note: '-rf everything' })
  assert.equal(approve.human, true)
  assert.equal(approve.shareable, false)
  assert.ok(approve.args.includes('--note=-rf everything'))
  assert.ok(approve.args.includes('--verdict=APPROVE'))
  assert.deepEqual(buildKitCall({ kind: 'guard', which: 'guard', payload: '{}' }).okCodes, [0, 2])
  assert.deepEqual(buildKitCall({ kind: 'check' }).okCodes, [0, 1])
})

test('settings calls (A.8b): resolve --check reads, migrate --to writes, exit codes and timeouts', () => {
  const resolve = buildKitCall({ kind: 'resolve-check' })
  assert.deepEqual(resolve.args, ['resolve', '--check'])
  assert.deepEqual(resolve.okCodes, [0, 1], 'exit 1 = an auto value would be expanded: an answer')
  assert.deepEqual(resolve.refusalCodes, [2], 'exit 2 = the kit refuses a config with problems')
  assert.equal(resolve.timeoutMs, 30_000)
  assert.equal(resolve.writes, false)
  assert.equal(resolve.shareable, true)
  assert.equal(resolve.json, false)
  for (const to of KIT_PROFILES) {
    const migrate = buildKitCall({ kind: 'migrate', to })
    assert.deepEqual(migrate.args, ['migrate', '--to', to])
    assert.deepEqual(migrate.okCodes, [0])
    assert.deepEqual(migrate.refusalCodes, [1, 2])
    assert.equal(migrate.timeoutMs, 60_000)
    assert.equal(migrate.writes, true)
    assert.equal(migrate.shareable, false)
    assert.equal(migrate.human, false)
  }
  assert.throws(() => buildKitCall({ kind: 'migrate', to: 'everything' as never }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'migrate', to: '--force' as never }), KitArgsError)
  assert.doesNotThrow(() => assertKitArgs(['resolve', '--check']))
  assert.doesNotThrow(() => assertKitArgs(['migrate', '--to', 'full']))
})

test('check --results: workspace paths or globs for the validation gate, as one --results= argument', () => {
  assert.deepEqual(buildKitCall({ kind: 'check', gate: 'validation', results: '.cortex/aidlc/campaigns/c-1/junit/*.xml' }).args,
    ['check', '--gate', 'validation', '--results=.cortex/aidlc/campaigns/c-1/junit/*.xml', '--format', 'json'])
  assert.deepEqual(buildKitCall({ kind: 'check', results: 'build/junit.xml,-dash/x.xml' }).args,
    ['check', '--results=build/junit.xml,-dash/x.xml', '--format', 'json'], 'a full check runs G-VAL too; a leading dash stays a value')
  assert.deepEqual(buildKitCall({ kind: 'check', gate: 'validation' }).args, ['check', '--gate', 'validation', '--format', 'json'])
  assert.equal(buildKitCall({ kind: 'check', gate: 'validation', results: 'a.xml' }).timeoutMs, 120_000)
  assert.deepEqual(buildKitCall({ kind: 'check', gate: 'validation', results: 'a.xml' }).okCodes, [0, 1])
  const refused: string[] = [
    '', ' build/junit.xml', 'build/junit.xml ', 'a.xml,', ',a.xml', 'a.xml,,b.xml', '/abs/junit.xml', '\\\\server\\share\\j.xml', '\\root.xml',
    'C:/w/junit.xml', 'c:junit.xml', '~/junit.xml', '../junit.xml', 'build/../../junit.xml', 'build\\..\\x.xml', 'a\nb.xml', 'a\0b.xml', 'x'.repeat(2001),
  ]
  for (const results of refused) {
    assert.throws(() => buildKitCall({ kind: 'check', gate: 'validation', results }), KitArgsError, JSON.stringify(results))
  }
  for (const gate of GATE_KEYS.filter(key => key !== 'validation')) {
    assert.throws(() => buildKitCall({ kind: 'check', gate, results: 'build/junit.xml' }), KitArgsError, gate)
  }
  assert.doesNotThrow(() => buildKitCall({ kind: 'check', gate: 'validation', results: 'build/a..b/junit.xml' }), 'two dots inside a name are not a parent segment')
})

test('ids, gates and text are validated before a spawn', () => {
  assert.throws(() => buildKitCall({ kind: 'review-approve', task: 1, gate: 'planning' as never }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'review-approve', task: -1, gate: 'design' }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'review-approve', task: 1.5, gate: 'design' }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'run-approve', run: '--force', node: 'n' }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'run-answer', run: 'r', node: 'a b', choice: 'x' }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'run-answer', run: 'r', choice: 'x'.repeat(2001) }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'review-approve', task: 1, gate: 'design', note: 'a\0b' }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'init', target: ' ', mode: 'governance', profile: 'minimal' }), KitArgsError)
  // The kit runs in its own folder, so a relative target would install into the kit.
  for (const target of ['project', '.', 'sub/dir', '..']) {
    assert.throws(() => buildKitCall({ kind: 'init', target, mode: 'governance', profile: 'minimal' }), /absolute target/u)
  }
  assert.throws(() => buildKitCall({ kind: 'init', target: '/w', mode: 'everything' as never, profile: 'minimal' }), KitArgsError)
  assert.throws(() => buildKitCall({ kind: 'guard', which: 'guard', payload: 'x'.repeat((4 << 20) + 1) }), KitArgsError)
})

test('kitArgv: python prefix, isolation flags, the CLI folder, --root, then the command', () => {
  assert.deepEqual(kitArgv(['py', '-3'], '/k/aidlc/cli', '/w', ['status']), ['py', '-3', ...PYTHON_FLAGS, '/k/aidlc/cli', '--root', '/w', 'status'])
  assert.deepEqual([...PYTHON_FLAGS], ['-I', '-S', '-B', '-X', 'utf8'])
})

/**
 * Source text without comments, so prose such as "takes `--agent`" in a doc comment is not read as
 * an argv. Block comments and line comments are removed only where they start a line or follow
 * whitespace, so strings such as `'https://...'` or `'aidlc/**'` stay. Back-ticks are kept, so a
 * template-literal argv is still seen.
 */
function stripComments(text: string): string {
  return text
    .replace(/(^|\s)\/\*[\s\S]*?\*\//gu, '$1')
    .replace(/(^|\s)\/\/[^\n]*/gu, '$1')
}

/** The pinned-adapter scan for one source file (after comments are removed). */
function scanAgentPins(file: string, source: string): string[] {
  const text = stripComments(source)
  const problems: string[] = []
  for (const match of text.matchAll(/['"`]--agent['"`]/gu)) {
    const before = text.slice(Math.max(0, (match.index ?? 0) - 6), match.index ?? 0)
    if (/[!=]==\s*$/u.test(before)) continue   // a comparison in the check itself, not an argv
    const after = text.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 40)
    if (!/^\s*,\s*(?:KIT_AGENT\b|'generic'|"generic"|`generic`)/u.test(after)) problems.push(`${file}: --agent not followed by the pinned value`)
  }
  for (const match of text.matchAll(/['"`]init['"`]\s*,\s*['"`]--target['"`]/gu)) {
    const after = text.slice(match.index ?? 0, (match.index ?? 0) + 200)
    if (!/['"`]--agent['"`]\s*,\s*(?:KIT_AGENT\b|'generic'|"generic"|`generic`)/u.test(after)) problems.push(`${file}: an init argv without --agent generic`)
  }
  if (/--agent=/u.test(text) && file !== 'kit/args.ts') problems.push(`${file}: --agent= form`)
  return problems
}

test('the source scan bites: planted argv without the pinned adapter is reported, comments are not', () => {
  assert.deepEqual(scanAgentPins('fixture.ts', "const argv = ['init', '--target', x]\n"), ['fixture.ts: an init argv without --agent generic'])
  assert.deepEqual(scanAgentPins('fixture.ts', "run(['status', '--agent', 'other'])\n"), ['fixture.ts: --agent not followed by the pinned value'])
  assert.deepEqual(scanAgentPins('fixture.ts', 'run([`init`, `--target`, x, `--agent`, `other`])\n').sort(), ['fixture.ts: --agent not followed by the pinned value', 'fixture.ts: an init argv without --agent generic'])
  assert.deepEqual(scanAgentPins('fixture.ts', "run(['status', '--agent=other'])\n"), ['fixture.ts: --agent= form'])
  assert.deepEqual(scanAgentPins('fixture.ts', "const argv = ['init', '--target', x, '--agent', KIT_AGENT]\nif (arg === '--agent') skip()\n"), [])
  assert.deepEqual(scanAgentPins('fixture.ts', "/**\n * every call that takes `--agent` passes it; ['init', '--target', x]\n */\nconst url = 'https://x' // and `--agent` here, '--agent', 'other'\nconst glob = 'aidlc/**'\n"), [])
})

test('no kit call in the sources omits the pinned adapter (source scan of src/**)', () => {
  const src = join(packageRoot(), 'src')
  const problems: string[] = []
  for (const file of walkFiles(src).filter(path => /\.tsx?$/u.test(path))) {
    problems.push(...scanAgentPins(file, readFileSync(join(src, ...file.split('/')), 'utf8')))
  }
  assert.deepEqual(problems, [])
})
