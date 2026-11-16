/**
 * Per-repo AIDLC settings, client side (MASTER-PLAN A.8b, OWNER-repo-settings item 5): the RepoConfig
 * validators (the contract's, re-exported by src/client/config.ts), `loadConfig` (validated read),
 * `saveConfig` (single-use nonce and file digest of the read the person edited, whole values, then a full
 * snapshot re-read), and the setup preview and consent carrying the choice held on the setup card.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createPaneActions } from '../../src/client/actions.js'
import { validateRepoConfig, validateRepoConfigValues, type RepoConfig, type RepoConfigValues } from '../../src/client/config.js'
import { API_BASE } from '../../src/client/wire.js'
import * as clientConfig from '../../src/client/config.js'
import * as contract from '../../src/contract/index.js'
import { fullResponse, json, makeFeed, settle, snapshotAt, split } from './helpers.js'

const general = split(snapshotAt('scn=general&at=24'))

const LIGHT: RepoConfigValues = {
  profile: 'minimal', mode: 'assisted',
  gates: { intake: 'off', design: 'off', planning: 'soft', implementation: 'soft', validation: 'off', integration: 'off', deployment: 'off', audit: 'soft' },
  artifacts: { hld: 'optional', lld: 'optional', adr: 'optional', runbook: 'optional', agent_manifest: 'off', hotfix: 'off', rtm: 'off', review: 'off' },
  human_required_gates: [], design_precondition: 'off', test_results: 'build/junit.xml', prompt_log: { enabled: true, versioned: false }, audit_since: null,
}
const BALANCED: RepoConfigValues = {
  ...LIGHT, profile: 'standard',
  gates: { intake: 'hard', design: 'soft', planning: 'hard', implementation: 'hard', validation: 'soft', integration: 'hard', deployment: 'soft', audit: 'hard' },
  artifacts: { hld: 'required', lld: 'required', adr: 'required', runbook: 'optional', agent_manifest: 'optional', hotfix: 'optional', rtm: 'required', review: 'optional' },
  design_precondition: 'status',
}
const STRICT: RepoConfigValues = {
  ...LIGHT, profile: 'full',
  gates: { intake: 'hard', design: 'hard', planning: 'hard', implementation: 'hard', validation: 'hard', integration: 'hard', deployment: 'hard', audit: 'hard' },
  artifacts: { hld: 'required', lld: 'required', adr: 'required', runbook: 'required', agent_manifest: 'required', hotfix: 'required', rtm: 'required', review: 'required' },
  human_required_gates: ['design'], design_precondition: 'record',
}
const CUSTOM: RepoConfigValues = { ...LIGHT, gates: { ...LIGHT.gates, validation: 'hard' } }

const config = (over: Partial<RepoConfig> = {}): RepoConfig => ({
  v: 1, path: 'aidlc/aidlc.config.toml', exists: true, preset: 'custom', base: 'light', differs: ['gates.validation'],
  values: CUSTOM, presets: { light: LIGHT, balanced: BALANCED, strict: STRICT },
  fixed: [{ label: 'Requirements folder', value: 'docs/requirements/' }, { label: 'Task ID format', value: 'task-\\d+-[a-z0-9-]+' }],
  nonce: 'cfg-n1', hash: 'sha256:0f3a', as_of: '2026-11-14T08:00:00Z',
  ...over,
})

function setup(handler?: NonNullable<Parameters<typeof makeFeed>[0]>['handler']) {
  const f = makeFeed({ handler: handler ?? (() => json(fullResponse(general.body))) })
  const actions = createPaneActions({
    sessionId: 's1', fetch: f.fetch.fetch, feed: f.feed, execute: async () => null, openResource: () => undefined, cwd: () => undefined,
    isFullscreen: () => false, focusMiniChat: () => undefined, focusMainComposer: () => undefined, openSession: () => undefined,
  })
  return { f, actions }
}
const posts = (f: ReturnType<typeof makeFeed>) => f.fetch.requests.filter(r => r.method === 'POST')

describe('RepoConfig validators', () => {
  it('a full answer passes; every managed key is checked', () => {
    assert.equal(validateRepoConfig(config()).ok, true)
    assert.equal(validateRepoConfig(config({ preset: 'light', differs: [], values: LIGHT, nonce: null, hash: null, as_of: null })).ok, true)
    assert.equal(validateRepoConfig(config({ exists: false, preset: 'light', differs: [], values: LIGHT, nonce: null, hash: null })).ok, true, 'a repo not set up yet')
    const wrong: unknown[] = [
      { ...LIGHT, gates: { ...LIGHT.gates, audit: 'auto' } },
      { ...LIGHT, gates: { planning: 'soft' } },
      { ...LIGHT, artifacts: { ...LIGHT.artifacts, rtm: 'maybe' } },
      { ...LIGHT, human_required_gates: ['planning'] },
      { ...LIGHT, human_required_gates: ['design', 'design'] },
      { ...LIGHT, design_precondition: 'auto' },
      { ...LIGHT, profile: 'strict' },
      { ...LIGHT, mode: 'agents' },
      { ...LIGHT, test_results: null },
      { ...LIGHT, prompt_log: { enabled: true } },
      { ...LIGHT, audit_since: '14/11/2026' },
    ]
    for (const values of wrong) {
      assert.equal(validateRepoConfigValues(values).ok, false, JSON.stringify(values).slice(0, 120))
      assert.equal(validateRepoConfig(config({ values: values as RepoConfigValues })).ok, false)
    }
    assert.equal(validateRepoConfigValues({ ...LIGHT, audit_since: '2026-11-14' }).ok, true)
    assert.equal(validateRepoConfigValues({ ...LIGHT, mode: 'orchestrated' }).ok, true, 'a repo may already use orchestrated')
  })

  it('the envelope is checked too', () => {
    const bad: Partial<Record<keyof RepoConfig, unknown>>[] = [
      { v: 2 }, { path: '' }, { exists: 'yes' }, { preset: 'heavy' }, { base: 'custom' }, { differs: [1] },
      { presets: { light: LIGHT, balanced: BALANCED } }, { fixed: [{ label: 'x' }] }, { nonce: '' }, { hash: 3 }, { as_of: '2026-11-14' },
      { preset: 'custom', differs: [] },
    ]
    for (const over of bad) assert.equal(validateRepoConfig({ ...config(), ...over }).ok, false, JSON.stringify(over).slice(0, 80))
    assert.equal(validateRepoConfig(null).ok, false)
    assert.equal(validateRepoConfig([]).ok, false)
  })

  it("the host extras are optional, and checked when present", () => {
    const extras: Partial<RepoConfig> = {
      overridden: ['gates.validation'],
      readOnly: { 'gates.validation': 'Set by an [[overrides]] entry in aidlc/aidlc.config.toml; edit that entry to change it.', test_results: 'Several test results files are listed in aidlc/aidlc.config.toml; edit them there.' },
      unavailable: { strict: 'Strict needs a components list in aidlc/aidlc.config.toml.' },
      presetQuestions: { balanced: ['Change the test ID format to TEST-(UNIT|INT|E2E)-\\d{4}? Existing test tags will no longer match.'] },
    }
    const full = validateRepoConfig(config(extras))
    assert.equal(full.ok, true)
    if (full.ok) {
      assert.equal(full.value.readOnly?.test_results?.startsWith('Several'), true)
      assert.deepEqual(full.value.unavailable, extras.unavailable)
      assert.deepEqual(full.value.presetQuestions?.balanced?.length, 1)
    }
    assert.equal(validateRepoConfig(config({ overridden: [], readOnly: {}, unavailable: {}, presetQuestions: {} })).ok, true, 'empty extras')
    const answer = { ...config(), kit: { ok: true, message: null }, defaults: { label: 'Default for new repos', profile: 'minimal', mode: 'assisted', preset: 'light' } }
    assert.equal(validateRepoConfig(answer).ok, true, 'the extras the client ignores do not fail the answer')
    const bad: Record<string, unknown>[] = [
      { overridden: ['gates.review'] }, { overridden: 'gates.validation' },
      { readOnly: { 'gates.nope': 'why' } }, { readOnly: { mode: '' } }, { readOnly: { mode: 1 } }, { readOnly: [] },
      { unavailable: { custom: 'why' } }, { unavailable: { strict: '' } }, { unavailable: null },
      { presetQuestions: { strict: 'one question' } }, { presetQuestions: { strict: [''] } }, { presetQuestions: { heavy: ['q?'] } },
    ]
    for (const over of bad) assert.equal(validateRepoConfig({ ...config(), ...over }).ok, false, JSON.stringify(over).slice(0, 80))
  })
})

describe("one validator: the client re-exports the contract's", () => {
  it("the names are the contract's own, with its stricter rules", () => {
    assert.equal(validateRepoConfig, contract.validateRepoConfig)
    assert.equal(validateRepoConfigValues, contract.validateRepoConfigValues)
    assert.equal(clientConfig.CONFIG_KEYS, contract.CONFIG_KEYS)
    assert.equal(clientConfig.PRESET_PROFILE, contract.PRESET_PROFILE)
    const strict: [string, Record<string, unknown>][] = [
      ['differs must match presets[base]', { differs: ['gates.audit'] }],
      ['custom names its differences', { preset: 'light' }],
      ['base is the preset of values.profile', { base: 'balanced' }],
      ['a key is listed once', { differs: ['gates.validation', 'gates.validation'] }],
      ['an overridden key is shown read-only', { overridden: ['gates.validation'], readOnly: { mode: 'why' } }],
      ['a preset carries its own profile', { presets: { light: LIGHT, balanced: { ...BALANCED, profile: 'full' }, strict: STRICT } }],
      ['a repo not set up has no nonce', { exists: false }],
      ['a real calendar day', { values: { ...CUSTOM, audit_since: '2026-02-30' } }],
      ['unknown top-level keys are refused', { extra: 1 }],
    ]
    for (const [why, over] of strict) assert.equal(validateRepoConfig({ ...config(), ...over }).ok, false, why)
    assert.equal(validateRepoConfigValues({ ...LIGHT, audit_since: '2026-02-30' }).ok, false, 'not a calendar day')
  })
})

describe('loadConfig', () => {
  it('reads the config route for the Session, validated', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.url.includes('/config?') ? json(config()) : json(fullResponse(general.body)))
    assert.deepEqual(await actions.loadConfig(), config())
    const get = f.fetch.requests.find(r => r.url.includes('/config?'))!
    assert.equal(get.method, 'GET')
    assert.equal(get.url, `${API_BASE}/config?session=s1`)
    f.fetch.handler = r => (r.url.includes('/config?') ? json({ v: 1, path: 'aidlc/aidlc.config.toml' }) : json(fullResponse(general.body)))
    await assert.rejects(actions.loadConfig(), /Cortex sent an answer the pane could not read. Try again./u)
    f.fetch.handler = r => (r.url.includes('/config?') ? json({ code: 'kit-error', message: 'The kit could not read the file.' }, 500) : json(fullResponse(general.body)))
    await assert.rejects(actions.loadConfig(), /The kit could not read the file/u)
    f.feed.dispose()
  })
})

describe('saveConfig', () => {
  it('posts the nonce, the file digest and the whole values, then reads the whole snapshot again', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 40 }) : json(fullResponse(general.body)))
    f.feed.setLive(general.live)
    await settle()
    const values: RepoConfigValues = { ...CUSTOM, gates: { ...CUSTOM.gates, deployment: 'soft' } }
    assert.deepEqual(await actions.saveConfig(config(), values), { ok: true, rev: 40 })
    await settle()
    const p = posts(f)
    assert.equal(p.length, 1)
    assert.equal(p[0]!.url, `${API_BASE}/config`)
    assert.deepEqual(p[0]!.body, { session: 's1', nonce: 'cfg-n1', hash: 'sha256:0f3a', values })
    assert.deepEqual(f.fetch.sinces(), [-1, -1], 'after a save the pane reads the whole snapshot again')
    f.feed.dispose()
  })

  it('a read is spent by one save: the second save of the same read is refused without a request', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: false, code: 'kit-rejected', message: 'resolve --check failed: gates.audit' }, 422) : json(fullResponse(general.body)))
    const read = config()
    assert.deepEqual(await actions.saveConfig(read, CUSTOM), { ok: false, code: 'kit-rejected', message: 'resolve --check failed: gates.audit' }, 'the kit error reaches the layer')
    const again = await actions.saveConfig(read, CUSTOM)
    assert.equal(again.ok, false); assert.equal(!again.ok && again.code, 'nonce-used')
    assert.equal(posts(f).length, 1)
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 41 }) : json(fullResponse(general.body)))
    assert.deepEqual(await actions.saveConfig(config({ nonce: 'cfg-n2', hash: 'sha256:0f3a' }), CUSTOM), { ok: true, rev: 41 }, 'a new read saves')
    assert.equal((posts(f)[1]!.body as { nonce: string }).nonce, 'cfg-n2')
    f.feed.dispose()
  })

  it('refuses without a request: not set up, no nonce, invalid values; a failed save reads nothing', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 1 }) : json(fullResponse(general.body)))
    const codes: string[] = []
    for (const [read, values] of [
      [config({ exists: false, nonce: null, hash: null }), LIGHT],
      [config({ nonce: null }), LIGHT],
      [config(), { ...LIGHT, gates: { ...LIGHT.gates, audit: 'auto' } } as unknown as RepoConfigValues],
    ] as const) {
      const res = await actions.saveConfig(read, values)
      codes.push(res.ok ? 'ok' : res.code)
    }
    assert.deepEqual(codes, ['not-set-up', 'no-nonce', 'bad-values'])
    assert.equal(posts(f).length, 0)
    f.fetch.handler = r => { if (r.method === 'POST') throw new Error('offline'); return json(fullResponse(general.body)) }
    f.feed.setLive(general.live)
    await settle()
    const before = f.fetch.sinces().length
    const net = await actions.saveConfig(config(), LIGHT)
    await settle()
    assert.equal(!net.ok && net.code, 'network', 'nothing throws')
    assert.equal(f.fetch.sinces().length, before, 'no re-read after a failed save')
    f.feed.dispose()
  })
})

describe('setup with the choice held on the setup card', () => {
  const plan = { v: 1, kind: 'init', workspace: '/w/billing', profile: 'standard', mode: 'governance', agent: 'generic', count: 1, files: [{ path: 'aidlc/aidlc.config.toml', action: 'create' }], notes: [] }

  it('the preview names the chosen profile and mode; the consent carries the whole choice', async () => {
    const notSetUp = split(snapshotAt('scn=notinit'))
    // the feed reads the not-set-up body from its very first read (the SessionFeed constructor starts it)
    const { f, actions } = setup(r => (r.url.includes('/setup?') ? json(plan) : r.method === 'POST' ? json({ ok: true, rev: 1 }) : json(fullResponse(notSetUp.body))))
    f.feed.setLive(notSetUp.live)
    await settle(); f.frames.flush()
    const choice: RepoConfigValues = { ...BALANCED, mode: 'governance' }
    assert.deepEqual(await actions.setup(true, choice), plan)
    assert.ok(f.fetch.requests.some(r => r.url === `${API_BASE}/setup?session=s1&preview=1&profile=standard&mode=governance`))
    const open = f.feed.get().snapshot?.approvals.find(a => a.kind === 'setup')
    assert.ok(open, 'the not-set-up snapshot has the open setup approval')
    await actions.setup(false, choice)
    assert.deepEqual(posts(f)[0]!.body, { session: 's1', approval: open.id, nonce: open.nonce, config: choice })
    const bad = await actions.setup(false, { ...choice, profile: 'heavy' } as unknown as RepoConfigValues)
    assert.equal((bad as { code?: string }).code, 'bad-values')
    assert.equal(posts(f).length, 1, 'an invalid choice is not posted')
    f.feed.dispose()
  })
})
