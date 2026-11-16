import { Context } from '@cortex/cordis'
import { HostConnectionService } from '@cortex/client-connection'
import type { BrowserAuth } from '@cortex/client-connection/src/browser-auth.ts'
import type { MessageId } from '@cortex/llm'
import type { SessionEvent, SessionHeader, SessionId, SessionSeq } from '@cortex/session'
import { SESSION_FORMAT_VERSION } from '@cortex/session'
import { SessionPersistenceRevision } from '@cortex/session-persistence'
import type { SessionPersistence } from '@cortex/session-persistence'
import type {} from '@cortex/session-query'
import { brandNumber, brandString } from '@cortex/brand'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/index.ts'
import { SESSION_MARKDOWN_EXPORT_PATH } from '../src/routes.ts'

const SESSION_ID = 'session-markdown-route' as SessionId

/**
 * The real JSONL artifact layout under a Cortex home:
 * `sessions/--<normalized-cwd>--/<session dir>/<file>`. The normalized cwd
 * carries the operating-system user name and workspace path.
 * @param home - Cortex home the store lives under.
 * @returns the absolute artifact path.
 */
function jsonlArtifact(home: string): string {
  return join(
    home,
    'sessions',
    '--C-Users-operator-work-demo--',
    'session-6b1f02c4-61de-44ee-813f-1191894bc2c5',
    'session.v4.jsonl.zstd',
  )
}

const HEADER: SessionHeader = {
  version: SESSION_FORMAT_VERSION,
  id: SESSION_ID,
  createdAt: 1,
  isSeeded: false,
  cwd: '/workspace',
  delegationDepth: 0,
}

const EVENTS: SessionEvent[] = [
  { type: 'turn/start', seq: brandNumber<SessionSeq>(1), time: 1, data: { turn: 1 } },
  {
    type: 'user/message',
    seq: brandNumber<SessionSeq>(2),
    time: 2,
    surfaceOp: 'append',
    data: {
      role: 'user',
      id: brandString<MessageId>('message-1'),
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'Route question' }],
    },
  },
  {
    type: 'session/title',
    seq: brandNumber<SessionSeq>(3),
    time: 3,
    data: { title: 'Route title from events', messageSeqs: [brandNumber<SessionSeq>(2)], source: { kind: 'fallback' } },
  },
  {
    type: 'assistant/message',
    seq: brandNumber<SessionSeq>(4),
    time: 4,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        id: brandString<MessageId>('message-2'),
        source: { kind: 'model', provider: 'test', model: 'test' },
        content: [{ type: 'text', text: 'Route answer' }],
      },
      stream: [],
    },
  },
  { type: 'turn/end', seq: brandNumber<SessionSeq>(5), time: 5, data: { turn: 1, reason: { kind: 'completed' } } },
]

function missingSessionError(): Error {
  return Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
}

function query(overrides: {
  readonly readSession?: (id: SessionId) => Promise<unknown>
} = {}): unknown {
  return {
    readSession: overrides.readSession
      ?? (async () => ({ session: HEADER, inheritedEventCount: 0, events: EVENTS })),
  }
}

async function mounted(
  sessionQuery: unknown,
  persistence?: Pick<SessionPersistence, 'stat'>,
  cortexHome?: string,
): Promise<{
  readonly shared: ReturnType<HostConnectionService['createSharedFetchHandler']>
  readonly dispose: () => Promise<void>
}> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('commands', { register: () => () => {} } as never)
  if (sessionQuery !== undefined) ctx.provide('sessionQuery', sessionQuery as never)
  if (persistence !== undefined) ctx.provide('sessionPersistence', persistence as SessionPersistence)
  if (cortexHome !== undefined) ctx.provide('cortexHomePath', (...segments: string[]) => join(cortexHome, ...segments))
  const connection = new HostConnectionService(ctx, [], {} as BrowserAuth)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber
  return {
    shared: connection.createSharedFetchHandler('/api'),
    dispose: () => fiber.dispose(),
  }
}

function request(path: string, init?: RequestInit): Request {
  return new Request(`http://host${path}`, init)
}

describe('Session Markdown Fetch route', () => {
  it('registers one GET/HEAD route and removes it with the plugin fiber', async () => {
    const { shared, dispose } = await mounted(query())
    const response = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    const markdown = await response.text()
    expect(markdown).toContain('# Route title from events')
    expect(markdown).toContain('> Route question')
    expect(markdown).toContain('Route answer')
    expect(markdown).not.toContain('Session file:')
    expect(markdown.endsWith('\n')).toBe(true)

    const head = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`, { method: 'HEAD' }),
    )
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('text/markdown; charset=utf-8')
    expect(head.body).toBeNull()

    await dispose()
    expect((await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )).status).toBe(404)
  })

  it('emits the selected artifact path relative to the Cortex home with the project directory masked', async () => {
    const home = resolve('/tmp/operator/.cortex-test-home')
    const sourcePath = jsonlArtifact(home)
    const stat = vi.fn(async (_id: SessionId, _options?: { readonly signal?: AbortSignal }) => ({
      header: HEADER,
      revision: SessionPersistenceRevision('test:location'),
      location: { kind: 'jsonl', path: sourcePath },
    }))
    const { shared, dispose } = await mounted(query(), { stat }, home)
    const response = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(response.status).toBe(200)
    const markdown = await response.text()
    expect(markdown).toContain(
      'Session file:\n\n```text\n'
      + '$CORTEX_HOME/sessions/*/session-6b1f02c4-61de-44ee-813f-1191894bc2c5/session.v4.jsonl.zstd'
      + '\n```',
    )
    expect(markdown).not.toContain(home)
    expect(markdown).not.toContain('operator')
    expect(markdown).not.toContain('work-demo')
    const [requestedId, statOptions] = stat.mock.calls[0]!
    expect(requestedId).toBe(SESSION_ID)
    expect(statOptions?.signal).toBeInstanceOf(AbortSignal)
    await dispose()
  })

  it('emits the artifact path under the default home as ~/.cortex', async () => {
    const home = join(homedir(), '.cortex')
    const sourcePath = jsonlArtifact(home)
    const stat = vi.fn(async () => ({
      header: HEADER,
      revision: SessionPersistenceRevision('test:default-home'),
      location: { kind: 'jsonl', path: sourcePath },
    }))
    const { shared, dispose } = await mounted(query(), { stat }, home)
    const response = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(response.status).toBe(200)
    const markdown = await response.text()
    expect(markdown).toContain(
      'Session file:\n\n```text\n'
      + '~/.cortex/sessions/*/session-6b1f02c4-61de-44ee-813f-1191894bc2c5/session.v4.jsonl.zstd'
      + '\n```',
    )
    expect(markdown).not.toContain(homedir())
    // The display path uses forward slashes, so the check above cannot catch a
    // Windows home; the home's user-name segment itself must be absent too. A
    // filesystem-root home (HOME=/) has an empty basename, which every string
    // contains, so the check only applies to a named home.
    const homeName = basename(homedir())
    if (homeName !== '') expect(markdown).not.toContain(homeName)
    expect(markdown).not.toContain('operator')
    expect(markdown).not.toContain('work-demo')
    await dispose()
  })

  it('masks the project directory when the Cortex home is the JSONL store root', async () => {
    const home = resolve('/tmp/operator/.cortex-store-root')
    const sourcePath = join(
      home,
      '--C-Users-operator-work-demo--',
      'session-6b1f02c4-61de-44ee-813f-1191894bc2c5',
      'session.v4.jsonl.zstd',
    )
    const stat = vi.fn(async () => ({
      header: HEADER,
      revision: SessionPersistenceRevision('test:store-root'),
      location: { kind: 'jsonl', path: sourcePath },
    }))
    const { shared, dispose } = await mounted(query(), { stat }, home)
    const response = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(response.status).toBe(200)
    const markdown = await response.text()
    expect(markdown).toContain(
      'Session file:\n\n```text\n'
      + '$CORTEX_HOME/*/session-6b1f02c4-61de-44ee-813f-1191894bc2c5/session.v4.jsonl.zstd'
      + '\n```',
    )
    expect(markdown).not.toContain(home)
    expect(markdown).not.toContain('operator')
    expect(markdown).not.toContain('work-demo')
    await dispose()
  })

  it.each([
    ['outside the Cortex home', resolve('/tmp/operator/.cortex-test-home')],
    ['without the boot home service', undefined],
  ] as const)('omits an absolute artifact path %s', async (_label, home) => {
    const sourcePath = resolve('/tmp/operator/elsewhere/session.v4.jsonl')
    const stat = vi.fn(async () => ({
      header: HEADER,
      revision: SessionPersistenceRevision('test:outside'),
      location: { kind: 'jsonl', path: sourcePath },
    }))
    const { shared, dispose } = await mounted(query(), { stat }, home)
    const response = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(response.status).toBe(200)
    const markdown = await response.text()
    expect(markdown).not.toContain('Session file:')
    expect(markdown).not.toContain('operator')
    await dispose()
  })

  it('omits the source block when metadata has no materialized location', async () => {
    const stat = vi.fn(async () => ({
      header: HEADER,
      revision: SessionPersistenceRevision('test:no-location'),
    }))
    const { shared, dispose } = await mounted(query(), { stat })
    const response = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(response.status).toBe(200)
    expect(await response.text()).not.toContain('Session file:')
    await dispose()
  })

  it('sanitizes a metadata read failure as a preparation failure', async () => {
    const stat = vi.fn(async () => {
      throw new Error('metadata failed at /private/host/session.v4.jsonl')
    })
    const { shared, dispose } = await mounted(query(), { stat })
    const response = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(response.status).toBe(500)
    const detail = await response.text()
    expect(detail).toBe('session markdown export failed to read the stored log')
    expect(detail).not.toContain('/private/host')
    await dispose()
  })

  it('validates the query before reporting missing Markdown services', async () => {
    const { shared, dispose } = await mounted(undefined)
    expect((await shared.fetch(request(SESSION_MARKDOWN_EXPORT_PATH))).status).toBe(400)
    expect((await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=`),
    )).status).toBe(400)
    expect((await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )).status).toBe(500)
    await dispose()
  })

  it('maps a missing Session to 404 and sanitizes every other read failure', async () => {
    const missing = await mounted(query({ readSession: async () => { throw missingSessionError() } }))
    const missingResponse = await missing.shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(missingResponse.status).toBe(404)
    expect(await missingResponse.text()).toBe('session not found')
    await missing.dispose()

    const broken = await mounted(query({
      readSession: async () => { throw new Error('failed at /private/host/session.jsonl') },
    }))
    const brokenResponse = await broken.shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(brokenResponse.status).toBe(500)
    const detail = await brokenResponse.text()
    expect(detail).toBe('session markdown export failed to read the stored log')
    expect(detail).not.toContain('/private/host')
    await broken.dispose()
  })

  it('folds the title and body from one returned snapshot without a second title read', async () => {
    const readSession = vi.fn(async () => ({ session: HEADER, inheritedEventCount: 0, events: EVENTS }))
    const readTitle = vi.fn(async () => { throw new Error('must not read a second observation') })
    const { shared, dispose } = await mounted({ readSession, readTitle })
    const response = await shared.fetch(
      request(`${SESSION_MARKDOWN_EXPORT_PATH}?sessionId=${SESSION_ID}`),
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('# Route title from events')
    expect(readSession).toHaveBeenCalledOnce()
    expect(readTitle).not.toHaveBeenCalled()
    await dispose()
  })
})
