/**
 * The conditional LUA filter: `LUA_TOKEN` stays on for every caller except an
 * unfiltered administrator token (elevation type Default with an enabled
 * BUILTIN\Administrators group), which cannot start any process from a
 * LUA-filtered restricted token. Pure stubs run on every platform; the last
 * case reads the real process token on Windows.
 */

import { spawnSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import koffi from 'koffi'

import { resolvePwshPath } from '@cortex/pwsh-local'
import { allocBytes, allocUint32, win32Sync } from '../src/ffi.ts'
import type { NativePtr, Win32Bindings } from '../src/ffi.ts'
import { createRestrictedToken, isUnfilteredAdministratorToken, openCurrentProcessToken } from '../src/token.ts'
import * as abi from '../src/win32-abi.ts'

const PVOID = koffi.pointer('void')
const TokenElevationTypeFull = 2
const TokenElevationTypeLimited = 3

/** A SID allocation with explicit sub-authorities. */
function craftSid(authority: number, subAuthorities: readonly number[]): NativePtr {
  const sid = allocBytes(8 + 4 * subAuthorities.length)
  koffi.encode(sid, 'uint8', 1)
  koffi.encode(sid, 1, 'uint8', subAuthorities.length)
  for (let index = 0; index < 6; index += 1) koffi.encode(sid, 2 + index, 'uint8', index === 5 ? authority : 0)
  subAuthorities.forEach((value, index) => { koffi.encode(sid, 8 + index * 4, 'uint32', value) })
  return sid
}

const administrators = (): NativePtr => craftSid(5, [32, 544])
const users = (): NativePtr => craftSid(5, [32, 545])

/** Stub GetTokenInformation answering the elevation type and one TOKEN_GROUPS list. */
function tokenApi(elevationType: number, groups: ReadonlyArray<{ sid: NativePtr | null; attributes: number }>): {
  api: Win32Bindings
  getTokenInformation: ReturnType<typeof vi.fn>
} {
  const needed = abi.TOKEN_GROUPS_OFFSET + groups.length * abi.SID_AND_ATTRIBUTES_SIZE
  const getTokenInformation = vi.fn((_token: unknown, cls: number, info: Buffer | null, _length: number, neededSlot: NativePtr) => {
    if (cls === abi.TokenElevationType) {
      if (info === null) throw new Error('the elevation type has a fixed size')
      info.writeUInt32LE(elevationType, 0)
      return 1
    }
    if (cls !== abi.TokenGroups) throw new Error(`unexpected token information class ${cls}`)
    if (info === null) {
      koffi.encode(neededSlot, 'uint32', needed)
      return 0 // the size probe is expected to "fail"
    }
    info.writeUInt32LE(groups.length, 0)
    groups.forEach((group, index) => {
      const offset = abi.TOKEN_GROUPS_OFFSET + index * abi.SID_AND_ATTRIBUTES_SIZE
      info.writeBigUInt64LE(group.sid === null ? 0n : koffi.address(group.sid), offset)
      info.writeUInt32LE(group.attributes, offset + 8)
    })
    return 1
  })
  const api = {
    getTokenInformation,
    getLastError: vi.fn(() => 5),
    formatMessageW: vi.fn(() => 0),
  } as unknown as Win32Bindings
  return { api, getTokenInformation }
}

const token = 9n as NativePtr

describe('isUnfilteredAdministratorToken', () => {
  it('omits the filter only for a Default token with Administrators enabled', () => {
    const { api } = tokenApi(abi.TokenElevationTypeDefault, [
      { sid: users(), attributes: abi.SE_GROUP_ENABLED },
      { sid: administrators(), attributes: abi.SE_GROUP_ENABLED },
    ])
    expect(isUnfilteredAdministratorToken(api, token)).toBe(true)
  })

  it.each([
    ['UAC-elevated', TokenElevationTypeFull],
    ['UAC-filtered', TokenElevationTypeLimited],
  ])('keeps the filter for a %s token without reading its groups', (_label, type) => {
    const { api, getTokenInformation } = tokenApi(type, [{ sid: administrators(), attributes: abi.SE_GROUP_ENABLED }])
    expect(isUnfilteredAdministratorToken(api, token)).toBe(false)
    expect(getTokenInformation).toHaveBeenCalledTimes(1)
  })

  it('keeps the filter for a standard user without an Administrators group', () => {
    const { api } = tokenApi(abi.TokenElevationTypeDefault, [{ sid: users(), attributes: abi.SE_GROUP_ENABLED }])
    expect(isUnfilteredAdministratorToken(api, token)).toBe(false)
  })

  it.each([
    ['disabled', 0],
    ['deny-only', abi.SE_GROUP_ENABLED | abi.SE_GROUP_USE_FOR_DENY_ONLY],
  ])('keeps the filter when Administrators is %s', (_label, attributes) => {
    const { api } = tokenApi(abi.TokenElevationTypeDefault, [{ sid: administrators(), attributes }])
    expect(isUnfilteredAdministratorToken(api, token)).toBe(false)
  })

  it('does not mistake a SID with another authority for Administrators', () => {
    const { api } = tokenApi(abi.TokenElevationTypeDefault, [{ sid: craftSid(16, [32, 544]), attributes: abi.SE_GROUP_ENABLED }])
    expect(isUnfilteredAdministratorToken(api, token)).toBe(false)
  })

  it.each([
    ['another revision', (): NativePtr => { const sid = administrators(); koffi.encode(sid, 'uint8', 2); return sid }],
    ['three sub-authorities', (): NativePtr => craftSid(5, [32, 544, 1])],
  ])('does not mistake an enabled SID with %s for Administrators', (_label, sid) => {
    const { api } = tokenApi(abi.TokenElevationTypeDefault, [{ sid: sid(), attributes: abi.SE_GROUP_ENABLED }])
    expect(isUnfilteredAdministratorToken(api, token)).toBe(false)
  })

  it('skips a group entry without a SID and keeps the filter', () => {
    const { api } = tokenApi(abi.TokenElevationTypeDefault, [
      { sid: null, attributes: abi.SE_GROUP_ENABLED },
      { sid: users(), attributes: abi.SE_GROUP_ENABLED },
    ])
    expect(isUnfilteredAdministratorToken(api, token)).toBe(false)
  })

  it('fails closed when the elevation type cannot be read', () => {
    const api = {
      getTokenInformation: vi.fn(() => 0),
      getLastError: vi.fn(() => 5),
      formatMessageW: vi.fn(() => 0),
    } as unknown as Win32Bindings
    expect(() => isUnfilteredAdministratorToken(api, token)).toThrow(/GetTokenInformation/u)
  })
})

describe('createRestrictedToken LUA filter', () => {
  function recordFlags(): { api: Win32Bindings; flags: () => number } {
    let seen = -1
    const create = vi.fn((
      _existing: unknown, flags: number, _dc: unknown, _ds: unknown, _pc: unknown, _pd: unknown,
      _count: number, _sids: unknown, slot: NativePtr,
    ) => {
      seen = flags
      koffi.encode(slot, PVOID, 9n)
      return 1
    })
    return { api: { createRestrictedToken: create } as unknown as Win32Bindings, flags: () => seen }
  }

  it('passes LUA_TOKEN by default', () => {
    const { api, flags } = recordFlags()
    createRestrictedToken(api, 1n as NativePtr, allocBytes(12), [], { world: 2n as NativePtr }, 'read-only')
    expect(flags()).toBe(abi.DISABLE_MAX_PRIVILEGE | abi.LUA_TOKEN | abi.WRITE_RESTRICTED)
  })

  it('omits only LUA_TOKEN for an unfiltered administrator caller', () => {
    const { api, flags } = recordFlags()
    createRestrictedToken(api, 1n as NativePtr, allocBytes(12), [3n as NativePtr], { world: 2n as NativePtr }, 'workspace-write', { luaFilter: false })
    expect(flags()).toBe(abi.DISABLE_MAX_PRIVILEGE | abi.WRITE_RESTRICTED)
  })
})

describe.skipIf(process.platform !== 'win32')('isUnfilteredAdministratorToken on the real process token', () => {
  it('keeps the filter for a UAC-split or unprivileged caller', () => {
    const probe = spawnSync(resolvePwshPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '[Environment]::IsPrivilegedProcess'], { encoding: 'utf8' })
    const api = win32Sync()
    const current = openCurrentProcessToken(api)
    try {
      const unfiltered = isUnfilteredAdministratorToken(api, current)
      // No pwsh needed: read the real elevation type with the same api. Only a
      // Default (no linked token) type may yield true; a UAC-split token
      // (Full or Limited) always keeps the filter.
      const elevation = Buffer.alloc(8)
      expect(api.getTokenInformation(current, abi.TokenElevationType, elevation, elevation.length, allocUint32())).not.toBe(0)
      const elevationType = elevation.readUInt32LE(0)
      expect([abi.TokenElevationTypeDefault, TokenElevationTypeFull, TokenElevationTypeLimited]).toContain(elevationType)
      if (unfiltered) expect(elevationType).toBe(abi.TokenElevationTypeDefault)
      if (elevationType === TokenElevationTypeFull || elevationType === TokenElevationTypeLimited) expect(unfiltered).toBe(false)
      // Extra when pwsh is present: an unprivileged caller can never hold an
      // unfiltered administrator token.
      if (probe.status === 0 && probe.stdout.trim() === 'False') expect(unfiltered).toBe(false)
    } finally {
      api.closeHandle(current)
    }
  })
})
