/**
 * Tests for the shared escalation vocabulary and choreography: the strictly-
 * wider ladder, the argument-pairing validation, the model-facing markers, and
 * {@link approveEscalation}'s ordered fail-closed sequence. Both enforcing tool
 * families (`cortex-tool-bash`, `cortex-tool-fs`) delegate here, so the ordering and
 * verbatim texts are pinned once, next to the vocabulary that owns them.
 */

import { describe, expect, it } from 'vitest'
import {
  ESCALATION_TARGETS,
  SandboxEscalationError,
  WIDER_MODES,
  approveEscalation,
  escalationHintMarker,
  repositoryGuardNotice,
  sandboxDenialMarker,
  sandboxPermissionsDescription,
  validateEscalationArgs,
} from '@cortex/sandbox'
import type { EscalationApprover, EscalationOutcome, SandboxEscalationErrorCode } from '@cortex/sandbox'

/** The structured identity a failed escalation records on `tool/result`. */
const escalationError = (code: SandboxEscalationErrorCode): unknown => expect.objectContaining({ name: 'SandboxEscalationError', code })

/** The synchronous failure `run` throws. */
function thrown(run: () => void): unknown {
  try {
    run()
  } catch (error: unknown) {
    return error
  }
  throw new Error('expected a throw')
}

describe('the strictly-wider ladder', () => {
  it('read-only escalates to either wider mode; workspace-write only to full access', () => {
    expect(WIDER_MODES['read-only']).toEqual(['workspace-write', 'danger-full-access'])
    expect(WIDER_MODES['workspace-write']).toEqual(['danger-full-access'])
    expect(WIDER_MODES['danger-full-access']).toBeUndefined()
  })

  it('the target enum is the closed set every session could escalate TO (read-only is the floor)', () => {
    expect(ESCALATION_TARGETS).toEqual(['workspace-write', 'danger-full-access'])
  })
})

describe('validateEscalationArgs', () => {
  it('accepts neither field, or both with a non-empty justification', () => {
    expect(() => { validateEscalationArgs(undefined, undefined) }).not.toThrow()
    expect(() => { validateEscalationArgs('workspace-write', 'because the workspace needs it') }).not.toThrow()
  })

  it('rejects one field without the other, and a blank justification', () => {
    expect(() => { validateEscalationArgs('workspace-write', undefined) }).toThrow(/requires a justification/)
    expect(() => { validateEscalationArgs(undefined, 'orphan reason') }).toThrow(/only valid together with sandbox_permissions/)
    expect(() => { validateEscalationArgs('workspace-write', '   ') }).toThrow(/non-empty sentence/)
    for (const [mode, justification] of [['workspace-write', undefined], [undefined, 'orphan reason'], ['workspace-write', '   ']] as const) {
      const error = thrown(() => { validateEscalationArgs(mode, justification) })
      expect(error).toBeInstanceOf(SandboxEscalationError)
      expect(error).toEqual(escalationError('SANDBOX_ESCALATION_INVALID_ARGUMENT'))
    }
  })
})

describe('the model-facing markers', () => {
  it('the denial marker names the mode', () => {
    expect(sandboxDenialMarker('read-only')).toBe('[sandbox: file access denied under read-only mode]')
    expect(sandboxDenialMarker('workspace-write')).toBe('[sandbox: file access denied under workspace-write mode]')
  })

  it('the sandbox_permissions description names the family subject', () => {
    expect(sandboxPermissionsDescription('command')).toBe('The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval.')
    expect(sandboxPermissionsDescription('operation')).toBe('The narrowest wider sandbox mode for a one-shot retry of the exact operation the sandbox just denied; the retry asks the user for approval.')
  })

  it('the repository guard notice follows a refused write inside a git folder', () => {
    const notice = '[sandbox: the repository folder (.git) is read-only for sandboxed commands under workspace-write mode — this is the standing Cortex repository guard, not a broken file permission; never diagnose or repair permissions for it]'
    // The exact line of live scenario L1 (git add under the Windows guard).
    expect(repositoryGuardNotice('workspace-write', "fatal: Unable to create 'C:/Users/me/ws/.git/index.lock': Permission denied\n")).toBe(notice)
    for (const output of [
      'error: could not lock config file .git/config: Permission denied',
      "error: cannot lock ref 'refs/heads/f/task-1': Unable to create 'C:/ws/.git/refs/heads/f/task-1.lock': Permission denied",
      'error: insufficient permission for adding an object to repository database .git/objects',
      "Set-Content: Access to the path 'C:\\ws\\.git\\hooks\\pre-commit' is denied.",
      "fatal: Unable to create '/ws/sub/.git/modules/lib/index.lock': Read-only file system",
      'touch: .git/HEAD: Operation not permitted',
      // One error wrapped over two lines by the shell.
      "Out-File: Access to the path\n'C:\\ws\\.GIT\\config' is denied.",
      'cp: cannot create regular file "/ws/.git": Permission denied',
      // The path first, the reason on the next line.
      'error: unable to write file .git/hooks/pre-commit\nPermission denied',
    ]) {
      expect(repositoryGuardNotice('workspace-write', output), output).toBe(notice)
    }
    expect(notice).not.toMatch(/[\r\n]/u)
  })

  it('the repository guard notice stays silent for every other failure', () => {
    for (const output of [
      '',
      // A denial outside a git folder is covered by the plain denial marker.
      "touch: cannot touch '/etc/hosts': Permission denied",
      // Names that only contain the letters are not a git folder.
      'cat: notes.git.md: Permission denied',
      'cp: cannot create regular file "/ws/.github/workflows/ci.yml": Permission denied',
      'cat: .gitignore: Permission denied',
      // A git path without a refused write, and the two far apart.
      'fatal: not a git repository (or any of the parent directories): .git',
      'Permission denied\nline two\nline three\nreading .git/config',
    ]) {
      expect(repositoryGuardNotice('workspace-write', output), output).toBeUndefined()
    }
    // read-only refuses every write; danger-full-access has no guard.
    const refused = "fatal: Unable to create '/ws/.git/index.lock': Permission denied"
    expect(repositoryGuardNotice('read-only', refused)).toBeUndefined()
    expect(repositoryGuardNotice('danger-full-access', refused)).toBeUndefined()
  })

  it('the repository guard notice scans only the tail of a very long output', () => {
    const refused = "fatal: Unable to create '/ws/.git/index.lock': Permission denied\n"
    const filler = 'x'.repeat(70_000)
    expect(repositoryGuardNotice('workspace-write', `${filler}\n${refused}`)).toBeDefined()
    expect(repositoryGuardNotice('workspace-write', `${refused}${filler}`)).toBeUndefined()
  })

  it('the hint marker names the family subject', () => {
    expect(escalationHintMarker('command')).toContain('retry this exact command once with sandbox_permissions')
    expect(escalationHintMarker('operation')).toContain('retry this exact operation once with sandbox_permissions')
  })
})

describe('approveEscalation', () => {
  const req = (over: Partial<Parameters<typeof approveEscalation>[0]> = {}) => ({
    requestedMode: 'workspace-write',
    justification: 'the user asked to write in the workspace',
    effectiveMode: 'read-only' as const,
    subject: 'command',
    ...over,
  })
  /** An approver that records the request and returns a fixed outcome. */
  const approver = (outcome: EscalationOutcome, sink?: (req: unknown) => void): EscalationApprover => ({
    request: async (request) => { sink?.(request); return outcome },
  })
  const ingredients = (over: Partial<Parameters<typeof approveEscalation>[1]> = {}) => ({
    approver: approver('allowed-once'),
    agent: {},
    callId: 'call-1',
    toolName: 'bash',
    ...over,
  })

  it('grants: returns the requested mode, asking through the approver with the audit reason', async () => {
    const seen: { reason?: string }[] = []
    const granted = await approveEscalation(req(), ingredients({ approver: approver('allowed-once', r => seen.push(r as { reason?: string })) }))
    expect(granted).toBe('workspace-write')
    expect(seen[0]?.reason).toBe('escalate sandbox to workspace-write: the user asked to write in the workspace')
    expect(seen[0]).toMatchObject({
      displayReason: {
        en: 'Allow this operation with workspace-write permissions: the user asked to write in the workspace',
        zh: '允许本次操作使用 workspace-write 权限：the user asked to write in the workspace',
      },
    })
  })

  it.each(ESCALATION_TARGETS)('repeating %s succeeds without asking for approval', async (mode) => {
    const seen: unknown[] = []
    const request = req({ requestedMode: mode, effectiveMode: mode })
    await expect(approveEscalation(request, ingredients({ approver: approver('rejected', r => seen.push(r)) })))
      .resolves.toBe(mode)
    expect(seen).toEqual([])
    await expect(approveEscalation(request, ingredients({ approver: undefined, agent: undefined })))
      .resolves.toBe(mode)
  })

  it('a narrower or unsupported target fails closed without asking', async () => {
    const seen: unknown[] = []
    const spy = ingredients({ approver: approver('allowed-once', r => seen.push(r)) })
    await expect(approveEscalation(req({ requestedMode: 'read-only', effectiveMode: 'workspace-write' }), spy))
      .rejects.toThrow(/not strictly wider than this call's current "workspace-write" mode/)
    await expect(approveEscalation(req({ requestedMode: 'workspace-write', effectiveMode: 'danger-full-access' as never }), spy))
      .rejects.toThrow(/not strictly wider/)
    await expect(approveEscalation(req({ requestedMode: 'unknown-mode' }), spy))
      .rejects.toThrow(/not strictly wider/)
    await expect(approveEscalation(req({ requestedMode: 'unknown-mode' }), spy))
      .rejects.toEqual(escalationError('SANDBOX_ESCALATION_INVALID_ARGUMENT'))
    expect(seen).toEqual([])
  })

  it('a missing approval service and an agent-less call each fail closed with distinct text', async () => {
    await expect(approveEscalation(req(), ingredients({ approver: undefined }))).rejects.toThrow(/no approval service is composed/)
    await expect(approveEscalation(req(), ingredients({ agent: undefined }))).rejects.toThrow(/no agent to route it through/)
    await expect(approveEscalation(req(), ingredients({ approver: undefined }))).rejects.toEqual(escalationError('SANDBOX_ESCALATION_UNAVAILABLE'))
    await expect(approveEscalation(req(), ingredients({ agent: undefined }))).rejects.toEqual(escalationError('SANDBOX_ESCALATION_UNAVAILABLE'))
  })

  it('maps each non-grant outcome to its distinct verbatim text (subject in the rejection)', async () => {
    await expect(approveEscalation(req({ subject: 'operation' }), ingredients({ approver: approver('rejected') })))
      .rejects.toThrow('the user rejected escalating this operation to "workspace-write"; it stays denied, so stop and explain instead of working around it')
    await expect(approveEscalation(req(), ingredients({ approver: approver('cancelled') })))
      .rejects.toThrow('approval for escalating to "workspace-write" was cancelled')
    await expect(approveEscalation(req(), ingredients({ approver: approver('unavailable') })))
      .rejects.toThrow('no approval channel is available')
  })

  it('codes each non-grant outcome', async () => {
    await expect(approveEscalation(req(), ingredients({ approver: approver('rejected') })))
      .rejects.toEqual(escalationError('SANDBOX_ESCALATION_REJECTED'))
    await expect(approveEscalation(req(), ingredients({ approver: approver('cancelled') })))
      .rejects.toEqual(escalationError('SANDBOX_ESCALATION_CANCELLED'))
    await expect(approveEscalation(req(), ingredients({ approver: approver('unavailable') })))
      .rejects.toEqual(escalationError('SANDBOX_ESCALATION_UNAVAILABLE'))
  })

  it("a cancelled approval for an aborted call rethrows the call's cancellation", async () => {
    const controller = new AbortController()
    const reason = new DOMException('caller stopped', 'AbortError')
    controller.abort(reason)
    await expect(approveEscalation(req(), ingredients({ approver: approver('cancelled'), signal: controller.signal })))
      .rejects.toBe(reason)
  })

  it('an outcome outside the closed union trips the exhaustiveness guard (defensive)', async () => {
    await expect(approveEscalation(req(), ingredients({ approver: approver('bogus' as never) }))).rejects.toThrow()
  })
})
