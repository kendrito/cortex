import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { COMPANY_NAMES, NEUTRAL_WORDS, PRODUCT_NAMES, ADAPTER_IDS, contractFinding, cutHumanCommands, gateChecks, HUMAN_STEP_TAIL, isPathToken, kitMessage, namesOutsidePaths, neutralize, parseKitJson, readCheck, readResume } from '../../src/snapshot/index.js'
import { fixtures } from './helpers.js'

/** Every string value in a JSON value, with the key it sits under. */
function strings(value: unknown, key = ''): { key: string; text: string }[] {
  if (typeof value === 'string') return [{ key, text: value }]
  if (Array.isArray(value)) return value.flatMap(item => strings(item, key))
  if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([k, v]) => strings(v, k))
  return []
}

const RECORDED = ['proj-status.json', 'proj-resume.json', 'proj-check.json', 'kit-status.json', 'kit-resume.json']

test('recorded real kit JSON: every string is unchanged (no names there) and is returned as the same string', () => {
  for (const file of RECORDED) {
    const json = JSON.parse(readFileSync(fixtures('recorded', 'kit', file), 'utf8').replace(/^\ufeff/u, '')) as unknown
    for (const { key, text } of strings(json)) {
      assert.equal(neutralize(text), text, `${file} ${key}`)
      assert.deepEqual(namesOutsidePaths(text), [], `${file} ${key}`)
    }
  }
})

test('recorded kit JSON with names spliced in: prose is neutralised, locations and paths are untouched', () => {
  const json = JSON.parse(readFileSync(fixtures('recorded', 'kit', 'proj-check.json'), 'utf8').replace(/^\ufeff/u, '')) as {
    gates: { findings: { message: string; location: string | null }[] }[]
  }
  for (const gate of json.gates) {
    for (const finding of gate.findings) {
      const spliced = `${finding.message} (seen by Claude Code; see aidlc/adapters/claude-code/CLAUDE.md)`
      const out = neutralize(spliced)
      assert.deepEqual(namesOutsidePaths(out), [], out)
      assert.equal(out.includes('aidlc/adapters/claude-code/CLAUDE.md)'), true, out)
      assert.equal(out.startsWith(finding.message), true, 'the kit text before the splice is unchanged')
      if (finding.location !== null) assert.equal(neutralize(finding.location), finding.location)
    }
  }
})

test('names become neutral words; articles, possessives and sentence starts read well', () => {
  const cases: [string, string][] = [
    ['Run it in Claude Code.', 'Run it in the agent.'],
    ['Claude Code writes the hooks.', 'The agent writes the hooks.'],
    ['a Codex session ended', 'the agent session ended'],
    ["Claude's settings file", "The agent's settings file"],
    ['the hooks of claude’s runner', 'the hooks of the agent’s runner'],
    ['the Claude Code agent stopped', 'the agent stopped'],
    ['Codex agents ran', 'The agents ran'],
    ['Anthropic API keys are redacted', 'Provider API keys are redacted'],
    ['keys from OpenAI and DeepSeek', 'keys from provider and provider'],
    ['an OpenAI-style key', 'the provider-style key'],
    ['adapter claude-code is not in the list', 'adapter agent adapter is not in the list'],
    ['--agent codex was given', '--agent agent adapter was given'],
    ['runner = "claude"', 'runner = "agent adapter"'],
    ['executor codex-headless refused', 'executor agent adapter refused'],
    ['CLAUDE CODE ran', 'The agent ran'],
  ]
  for (const [input, expected] of cases) assert.equal(neutralize(input), expected, input)
})

test('paths and file names keep their bytes, even when they hold a name', () => {
  const kept = [
    'aidlc/adapters/claude-code/CLAUDE.md',
    'C:\\Users\\x\\.codex\\config.toml',
    'AGENTS.md',
    'CLAUDE.md,',
    '(adapters/codex/instructions.md)',
    'https://example.org/claude/docs',
  ]
  for (const path of kept) {
    const out = neutralize(`Claude reads ${path} at start`)
    assert.equal(out, `The agent reads ${path} at start`)
  }
  assert.equal(neutralize('see `adapters/claude-code/README.md` for Codex'), 'see `adapters/claude-code/README.md` for the agent')
})

test('names inside identifiers, config keys and slash-joined prose (real kit text) are neutralised', () => {
  const cases: [string, string][] = [
    // commands/run.py, executors/*/home.py, harness_profile.py
    ['set $AIDLC_CLAUDE_BIN to the binary', 'set $AIDLC_AGENT_BIN to the binary'],
    ['the binary is `$AIDLC_CODEX_BIN` or PATH', 'the binary is `$AIDLC_AGENT_BIN` or PATH'],
    ['run with the claude_code engine', 'run with the agent adapter engine'],
    ['use claude_code', 'use agent adapter'],
    // commands/doctor.py, commands/run.py, config.py
    ['[orchestration.codex] full_access grants two agents', '[orchestration.agent] full_access grants two agents'],
    ['orchestration.codex.full_access must be a list', 'orchestration.agent.full_access must be a list'],
    ['[orchestration.Codex] must be a table', '[orchestration.Agent] must be a table'],
    // prose joined by a slash
    ['Claude/Codex adapters are optional', 'The agent adapters are optional'],
    ['run it with Claude/Codex.', 'run it with the agent.'],
    ['keys for Anthropic/OpenAI', 'keys for provider'],
    // camel-case and flag joins
    ['CodexExecutor raised', 'AgentExecutor raised'],
    ['omitClaudeMd is set', 'omitAgentMd is set'],
    ['--codex was given', '--agent was given'],
    ['the claude-code runner', 'the agent adapter runner'],
    ['the codex adapter is missing', 'the agent adapter is missing'],
  ]
  for (const [input, expected] of cases) {
    const out = neutralize(input)
    assert.equal(out, expected, input)
    assert.deepEqual(namesOutsidePaths(out), [], out)
    assert.equal(neutralize(out), out, `idempotent: ${input}`)
  }
  // The probe is a case-insensitive substring test outside real paths, like the banned-words probes.
  assert.deepEqual(namesOutsidePaths('$AIDLC_CLAUDE_BIN'), ['Claude'])
  assert.deepEqual(namesOutsidePaths('[orchestration.codex]'), ['Codex'])
  assert.deepEqual(namesOutsidePaths('Claude/Codex'), ['Claude', 'Codex'])
  assert.deepEqual(namesOutsidePaths('claude_code'), ['Claude'])
  assert.deepEqual(namesOutsidePaths('see CLAUDE.md, .codex/config.toml and adapters/claude-code/README.md'), [])
})

test('real paths keep their bytes: dot entries, file names with an extension, paths with a non-name segment', () => {
  const kept = ['.claude', '.codex/config.toml', 'CLAUDE.md', 'codex.exe', 'claude.toml', '*.toml', 'tests/conformance/claude_code', 'claude-code/CLAUDE.md', '~/.codex']
  for (const path of kept) {
    assert.equal(isPathToken(path), true, path)
    assert.equal(neutralize(`Claude reads ${path} at start`), `The agent reads ${path} at start`, path)
  }
  for (const prose of ['Claude/Codex', 'orchestration.codex', '[orchestration.codex]', '$AIDLC_CLAUDE_BIN', 'Codex.', 'e.g.']) {
    assert.equal(isPathToken(prose), false, prose)
  }
})

test('text without names is returned as the same string; the word list covers products, makers and ids', () => {
  const text = 'task 2 is in_progress but its design is not approved'
  assert.equal(neutralize(text), text)
  assert.equal(neutralize('codexify the clauded anthropics'), 'codexify the clauded anthropics')
  assert.deepEqual(NEUTRAL_WORDS, [...PRODUCT_NAMES, ...COMPANY_NAMES, ...ADAPTER_IDS])
})

test('a name of two words that reaches into a path token: the path is kept and the name is still replaced', () => {
  // Fixed regressions (round 3), so they never depend on a fuzz seed.
  const first = neutralize('.claude CoDeX) run codex.exe')
  assert.equal(first.startsWith('.claude '), true, first)
  assert.equal(first.split(/\s+/u).includes('codex.exe'), true, first)
  assert.deepEqual(namesOutsidePaths(first), [], first)
  assert.equal(neutralize(first), first)

  const second = neutralize('Claude code.exe failed')
  assert.equal(second.startsWith('The agent code.exe'), true, second)
  assert.deepEqual(namesOutsidePaths(second), [], second)
  assert.equal(neutralize(second), second)

  const third = neutralize('see .claude Code review')
  assert.equal(third.split(/\s+/u).includes('.claude'), true, third)
  assert.equal(neutralize(third), third, 'idempotent')
  assert.deepEqual(namesOutsidePaths(third), [], third)

  const fourth = neutralize('CLAUDE.md Claude Code runs')
  assert.equal(fourth.startsWith('CLAUDE.md '), true, fourth)
  assert.deepEqual(namesOutsidePaths(fourth), [], fourth)
  assert.equal(neutralize(fourth), fourth)

  // A name of two words never ends on a camel-case join inside a longer word.
  assert.equal(neutralize('the claude CoDeX run'), 'the agent the agent run')
  assert.equal(neutralize('a Claude code.md note'), 'the agent code.md note')
})

/** Seeded generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('fuzz: 5,000 random sentences over the names list (alone, joined by _, . and /, and between two paths) are clean, idempotent and keep every path', () => {
  const random = rng(20261113)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!
  const caseOf = (word: string): string => {
    const r = random()
    return r < 0.25 ? word.toUpperCase() : r < 0.5 ? word.toLowerCase() : r < 0.75 ? word : [...word].map(ch => (random() < 0.5 ? ch.toUpperCase() : ch.toLowerCase())).join('')
  }
  const words = ['the', 'a', 'an', 'gate', 'failed', 'run', 'review', 'with', 'agent', 'task', '42', 'design', 'approved', 'by']
  const paths = [
    'aidlc/tasks/task-2-port.md', 'adapters/claude-code/CLAUDE.md', 'docs\\design\\codex.md', 'AGENTS.md', 'C:/x/anthropic/y.toml', 'claude.json',
    '.claude', 'CLAUDE.md', 'codex.exe', 'tests/conformance/claude_code', '~/.codex/config.toml', 'code.exe', 'code.md',
  ]
  const punct = ['', ',', '.', ';', ':', '!', '?', "'s", ')', '(']
  /** A random name with its spaces replaced by `joiner` (a name inside an identifier has no spaces). */
  const joinedName = (joiner: string): string => caseOf(pick(NEUTRAL_WORDS)).replace(/\s+/gu, joiner)
  const joinedTokens: (() => string)[] = [
    () => `$AIDLC_${joinedName('_')}_BIN`,
    () => `${joinedName('_')}_code`,
    () => `[orchestration.${joinedName('_')}]`,
    () => `orchestration.${joinedName('_')}.full_access`,
    () => `${joinedName('-')}/${joinedName('-')}`,
    () => `${joinedName('-')}/${joinedName('-')}/${joinedName('-')}`,
  ]
  for (let i = 0; i < 5000; i++) {
    const tokens: string[] = []
    const usedPaths: string[] = []
    const length = 1 + Math.floor(random() * 12)
    for (let j = 0; j < length; j++) {
      const r = random()
      if (r < 0.3) tokens.push(caseOf(pick(NEUTRAL_WORDS)) + pick(punct))
      else if (r < 0.4) tokens.push(pick(joinedTokens)() + (random() < 0.3 ? pick(punct) : ''))
      else if (r < 0.52) { const path = pick(paths); usedPaths.push(path); tokens.push(path) }
      else if (r < 0.6) {
        // A path directly before and directly after a random-case name (the straddle cases).
        const left = pick(paths)
        const right = pick(paths)
        usedPaths.push(left, right)
        tokens.push(`${left} ${caseOf(pick(NEUTRAL_WORDS))} ${right}`)
      }
      else tokens.push(pick(words) + (random() < 0.2 ? pick(punct) : ''))
    }
    const text = tokens.join(random() < 0.8 ? ' ' : '  ')
    const out = neutralize(text)
    assert.deepEqual(namesOutsidePaths(out), [], `${text} -> ${out}`)
    assert.equal(neutralize(out), out, `idempotent: ${text}`)
    const outTokens = out.split(/\s+/u)
    for (const path of usedPaths) assert.equal(outTokens.includes(path), true, `${path} kept in ${out}`)
  }
})

/** A human-only kit command (the kit's resume.HUMAN_ONLY_RE). */
const HUMAN_COMMAND = /\b(?:review\s+(?:approve|attest|init|finalize)|run\s+(?:approve|answer))\b/u

test('human-only kit commands are cut from kit messages, with the clause that introduces them', () => {
  const cases: [string, string][] = [
    [
      'task 2 is in_progress but its design is not approved (no sealed human design record) — a human approves it with: ! python aidlc/cli review init --human --task 2 --gate design, fill it in, then ! python aidlc/cli review finalize --task 2 --gate design',
      'task 2 is in_progress but its design is not approved (no sealed human design record) (a step for a person)',
    ],
    [
      'the human record is unattested (a typed identity); this profile requires a derived one — re-approve with `aidlc review approve`',
      'the human record is unattested (a typed identity); this profile requires a derived one (a step for a person)',
    ],
    ['node "ask" is a pause: no agent runs it; it completes only through `aidlc run answer`', 'node "ask" is a pause: no agent runs it (a step for a person)'],
    ['ask -> PAUSE (asks a human; no agent runs it, `aidlc run answer` completes it)', 'ask -> PAUSE (asks a human) (a step for a person)'],
    ['A task lacks a passing review. Run `aidlc review run` (or `aidlc review init --human` + finalize).', 'A task lacks a passing review (a step for a person)'],
    ['python aidlc/cli review approve --task 2 --gate design', 'python aidlc/cli (a step for a person)'],
    ['review approve', 'A step for a person'],
  ]
  for (const [input, expected] of cases) {
    const out = cutHumanCommands(input)
    assert.equal(out, expected)
    assert.equal(HUMAN_COMMAND.test(out), false, out)
    assert.equal(cutHumanCommands(out), out, 'idempotent')
  }
  for (const untouched of ['task 3 has no test for REQ-004', 'the review of task 2 is stale', 'run the tests again', '']) {
    assert.equal(cutHumanCommands(untouched), untouched)
  }
  assert.equal(kitMessage('Codex stopped — re-approve with `aidlc review approve`'), 'The agent stopped (a step for a person)')
})

test('recorded check and resume JSON: no finding or blocking message keeps a human-only command, the rest is unchanged', () => {
  const read = (file: string): unknown => parseKitJson(readFileSync(fixtures('recorded', 'kit', file), 'utf8'))
  const checks = gateChecks(readCheck(read('proj-check.json'))!, '2026-11-13T00:00:00.000Z', null)
  let cut = 0
  let seen = 0
  for (const check of Object.values(checks)) {
    for (const finding of check!.findings) {
      seen++
      const out = contractFinding(finding)
      assert.equal(HUMAN_COMMAND.test(out.message), false, out.message)
      assert.equal(out.message.includes('! python'), false, out.message)
      assert.equal(out.location, finding.location)
      if (HUMAN_COMMAND.test(finding.message)) {
        cut++
        assert.equal(out.message.endsWith(HUMAN_STEP_TAIL), true, out.message)
        assert.equal(out.message.includes('design is not approved'), true, out.message)
      }
      else assert.equal(out.message.endsWith(HUMAN_STEP_TAIL), false, out.message)
    }
  }
  assert.equal(seen > 0, true)
  assert.equal(cut > 0, true, 'the recorded check names a human-only command')
  const resume = readResume(read('proj-resume.json'))!
  let blocks = 0
  for (const task of resume.tasks) {
    if (task.blocking === null) continue
    blocks++
    const out = kitMessage(task.blocking.message)
    assert.equal(HUMAN_COMMAND.test(out), false, out)
    assert.equal(out.includes('! python'), false, out)
  }
  assert.equal(blocks > 0, true)
})
