/**
 * Repository-metadata guard failure paths and edit shapes with stub binding
 * tables: the deny entry and the label each guard kind merges, the exact
 * deny/label skip (with and without a descriptor, and a failing release), a
 * label build failure releasing the read descriptor, and every outcome of the
 * held-writer probe. Pure stubs, so these run on every platform; the real
 * Win32 round-trip lives in git-guard.spec.ts (win32 only).
 */

import { tmpdir } from 'node:os'
import { Win32Error } from '@cortex/win32-process'
import { describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import koffi from 'koffi'

import { assertNoOpenWriters, guardPath } from '../src/acl.ts'
import type { GuardKind } from '../src/acl.ts'
import { allocBytes, ptrAddress } from '../src/ffi.ts'
import type { NativePtr, Win32Bindings } from '../src/ffi.ts'
import * as abi from '../src/win32-abi.ts'

const PVOID = koffi.pointer('void')

function guardApi(overrides: Partial<Win32Bindings> = {}): Win32Bindings {
  return {
    getTempPathW: vi.fn((_length: number, buffer: Buffer) => {
      const temp = tmpdir().replace(/[\\/]$/u, '')
      buffer.write(temp, 'utf16le')
      return temp.length
    }),
    createFileW: vi.fn(() => 7n),
    lockFileEx: vi.fn(() => 1),
    unlockFileEx: vi.fn(() => 1),
    closeHandle: vi.fn(() => 1),
    getNamedSecurityInfoW: readStub(null, null, null),
    setEntriesInAclW: vi.fn((_count: unknown, _entries: unknown, _old: unknown, newAcl: NativePtr) => {
      koffi.encode(newAcl, PVOID, 9n)
      return 0
    }),
    setNamedSecurityInfoW: vi.fn(() => 0),
    localAlloc: vi.fn(() => 11n),
    getLengthSid: vi.fn(() => 12),
    initializeAcl: vi.fn(() => 1),
    addMandatoryAce: vi.fn(() => 1),
    localFree: vi.fn(() => 0n as NativePtr),
    getLastError: vi.fn(() => 5),
    formatMessageW: vi.fn(() => 0),
    ...overrides,
  } as Win32Bindings
}

/** One 8-byte SID with the given identifier authority byte (5 = NT, 16 = mandatory label). */
function craftSid(authority: number, sub = 0): NativePtr {
  const sid = allocBytes(8)
  koffi.encode(sid, 'uint8', 1)
  koffi.encode(sid, 1, 'uint8', 0)
  koffi.encode(sid, 7, 'uint8', authority)
  koffi.encode(sid, 6, 'uint8', sub)
  return sid
}

/** One ACL holding a single 16-byte ACE (type, flags, mask, inline 8-byte SID). */
function craftAcl(aceType: number, inheritance: number, mask: number, sid: NativePtr): NativePtr {
  const acl = allocBytes(32)
  koffi.encode(acl, 'uint8', 2)
  koffi.encode(acl, 2, 'uint16', 24)
  koffi.encode(acl, 4, 'uint16', 1)
  koffi.encode(acl, 8, 'uint8', aceType)
  koffi.encode(acl, 9, 'uint8', inheritance)
  koffi.encode(acl, 10, 'uint16', 16)
  koffi.encode(acl, 12, 'uint32', mask)
  for (let byte = 0; byte < 8; byte++) koffi.encode(acl, 16 + byte, 'uint8', koffi.decode(sid, byte, 'uint8') as number)
  return acl
}

function readStub(dacl: NativePtr | null, label: NativePtr | null, descriptor: bigint | null) {
  return vi.fn((
    _path: unknown, _type: unknown, _info: unknown, _owner: unknown, _group: unknown,
    daclSlot: NativePtr, saclSlot: NativePtr, descriptorSlot: NativePtr,
  ) => {
    koffi.encode(daclSlot, PVOID, dacl === null ? 0n : ptrAddress(dacl))
    koffi.encode(saclSlot, PVOID, label === null ? 0n : ptrAddress(label))
    koffi.encode(descriptorSlot, PVOID, descriptor ?? 0n)
    return 0
  })
}

/** The merged entry of the last SetEntriesInAclW call: mask, mode and inheritance. */
function mergedEntry(setEntriesInAclW: Mock<Win32Bindings['setEntriesInAclW']>): { mask: number; mode: number; inheritance: number; count: number } {
  const call = setEntriesInAclW.mock.calls.at(-1)
  const entries = call?.[1] as unknown as Buffer
  return { count: call?.[0] as number, mask: entries.readUInt32LE(0), mode: entries.readUInt32LE(4), inheritance: entries.readUInt32LE(8) }
}

const SHAPES: Array<[GuardKind, number, number]> = [
  ['file', abi.GUARD_FILE_MASK, abi.NO_INHERITANCE],
  ['tree', abi.GUARD_TREE_MASK, abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT],
]

describe('guardPath edit shapes', () => {
  it.each(SHAPES)('%s: one deny entry for the write SID and a Medium label with the same inheritance', (kind, mask, inheritance) => {
    const setEntriesInAclW = vi.fn((_count: unknown, _entries: unknown, _old: unknown, newAcl: NativePtr) => {
      koffi.encode(newAcl, PVOID, 9n)
      return 0
    })
    const setNamedSecurityInfoW = vi.fn((..._args: unknown[]) => 0)
    const addMandatoryAce = vi.fn(() => 1)
    const api = guardApi({ setEntriesInAclW, setNamedSecurityInfoW, addMandatoryAce })
    guardPath(api, 'C:\\ws\\.git\\config', kind, craftSid(4, 1), craftSid(16, 0x20))
    expect(mergedEntry(setEntriesInAclW)).toEqual({ count: 1, mask, mode: abi.DENY_ACCESS, inheritance })
    const information = setNamedSecurityInfoW.mock.calls.at(-1)?.[2] as unknown as number
    expect(information & abi.LABEL_SECURITY_INFORMATION).toBe(abi.LABEL_SECURITY_INFORMATION)
    expect(addMandatoryAce).toHaveBeenCalledWith(
      11n, abi.ACL_REVISION, inheritance, abi.SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, expect.anything(),
    )
  })

  it('anchor: one deny entry of rename, delete and re-ACL for the write SID, not inherited, and no label edit', () => {
    const setEntriesInAclW = vi.fn((_count: unknown, _entries: unknown, _old: unknown, newAcl: NativePtr) => {
      koffi.encode(newAcl, PVOID, 9n)
      return 0
    })
    const setNamedSecurityInfoW = vi.fn((..._args: unknown[]) => 0)
    const addMandatoryAce = vi.fn(() => 1)
    const api = guardApi({ setEntriesInAclW, setNamedSecurityInfoW, addMandatoryAce })
    guardPath(api, 'C:\\ws\\cfg', 'anchor', craftSid(4, 1), craftSid(16, 0x20))
    expect(mergedEntry(setEntriesInAclW)).toEqual({
      count: 1, mask: abi.GUARD_ANCHOR_MASK, mode: abi.DENY_ACCESS, inheritance: abi.NO_INHERITANCE,
    })
    const information = setNamedSecurityInfoW.mock.calls.at(-1)?.[2] as unknown as number
    expect(information & abi.LABEL_SECURITY_INFORMATION).toBe(0)
    expect(addMandatoryAce).not.toHaveBeenCalled()
    // Rename and delete need DELETE on the folder; the rest keeps the folder usable.
    expect(abi.GUARD_ANCHOR_MASK).toBe(abi.DELETE | abi.WRITE_DAC | abi.WRITE_OWNER)
    expect(abi.GUARD_ANCHOR_MASK & (abi.FILE_WRITE_DATA | abi.FILE_APPEND_DATA | abi.FILE_DELETE_CHILD)).toBe(0)
  })

  it('the masks deny every write-class right and never touch reading', () => {
    expect(abi.GUARD_FILE_MASK & abi.WRITE_DAC).toBe(abi.WRITE_DAC)
    expect(abi.GUARD_FILE_MASK & abi.WRITE_OWNER).toBe(abi.WRITE_OWNER)
    expect(abi.GUARD_FILE_MASK & abi.DELETE).toBe(abi.DELETE)
    expect(abi.GUARD_FILE_MASK & abi.FILE_WRITE_ATTRIBUTES).toBe(abi.FILE_WRITE_ATTRIBUTES)
    expect(abi.GUARD_TREE_MASK & abi.FILE_DELETE_CHILD).toBe(abi.FILE_DELETE_CHILD)
    // On a folder these are add-file and add-subfolder: a guarded tree takes no new names.
    expect(abi.GUARD_TREE_MASK & (abi.FILE_WRITE_DATA | abi.FILE_APPEND_DATA)).toBe(abi.FILE_WRITE_DATA | abi.FILE_APPEND_DATA)
    expect((abi.GUARD_FILE_MASK | abi.GUARD_TREE_MASK) & 0x1).toBe(0)
  })
})

describe('guardPath exact skip', () => {
  const sid = craftSid(4, 1)
  const medium = craftSid(16, 0x20)

  it('skips the apply when the exact deny and label stand, releasing the descriptor', () => {
    const localFree = vi.fn(() => 0n as NativePtr)
    const setNamedSecurityInfoW = vi.fn(() => 0)
    const api = guardApi({
      getNamedSecurityInfoW: readStub(
        craftAcl(abi.ACCESS_DENIED_ACE_TYPE, abi.NO_INHERITANCE, abi.GUARD_FILE_MASK, sid),
        craftAcl(abi.SYSTEM_MANDATORY_LABEL_ACE_TYPE, abi.NO_INHERITANCE, abi.SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, medium),
        6n,
      ),
      localFree,
      setNamedSecurityInfoW,
    })
    guardPath(api, 'C:\\ws\\.git\\config', 'file', sid, medium)
    expect(setNamedSecurityInfoW).not.toHaveBeenCalled()
    expect(localFree).toHaveBeenCalledWith(6n)
  })

  it('a tree with its inherited deny and label standing is skipped; no descriptor means nothing to release', () => {
    const localFree = vi.fn(() => 0n as NativePtr)
    const setNamedSecurityInfoW = vi.fn(() => 0)
    const inherit = abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT
    const api = guardApi({
      getNamedSecurityInfoW: readStub(
        craftAcl(abi.ACCESS_DENIED_ACE_TYPE, inherit, abi.GUARD_TREE_MASK, sid),
        craftAcl(abi.SYSTEM_MANDATORY_LABEL_ACE_TYPE, inherit, abi.SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, medium),
        null,
      ),
      localFree,
      setNamedSecurityInfoW,
    })
    guardPath(api, 'C:\\ws\\.git', 'tree', sid, medium)
    expect(setNamedSecurityInfoW).not.toHaveBeenCalled()
    expect(localFree).not.toHaveBeenCalled()
  })

  it('an anchor with its exact deny standing is skipped whatever its label', () => {
    const setNamedSecurityInfoW = vi.fn(() => 0)
    const localFree = vi.fn(() => 0n as NativePtr)
    const api = guardApi({
      getNamedSecurityInfoW: readStub(craftAcl(abi.ACCESS_DENIED_ACE_TYPE, abi.NO_INHERITANCE, abi.GUARD_ANCHOR_MASK, sid), null, 6n),
      localFree,
      setNamedSecurityInfoW,
    })
    guardPath(api, 'C:\\ws\\cfg', 'anchor', sid, medium)
    expect(setNamedSecurityInfoW).not.toHaveBeenCalled()
    expect(localFree).toHaveBeenCalledWith(6n)
  })

  it('a standing deny without the label is completed', () => {
    const setNamedSecurityInfoW = vi.fn(() => 0)
    const api = guardApi({
      getNamedSecurityInfoW: readStub(craftAcl(abi.ACCESS_DENIED_ACE_TYPE, abi.NO_INHERITANCE, abi.GUARD_FILE_MASK, sid), null, 6n),
      setNamedSecurityInfoW,
    })
    guardPath(api, 'C:\\ws\\.git\\config', 'file', sid, medium)
    expect(setNamedSecurityInfoW).toHaveBeenCalledTimes(1)
  })

  it('reports a failed descriptor release on the skip path', () => {
    const api = guardApi({
      getNamedSecurityInfoW: readStub(
        craftAcl(abi.ACCESS_DENIED_ACE_TYPE, abi.NO_INHERITANCE, abi.GUARD_FILE_MASK, sid),
        craftAcl(abi.SYSTEM_MANDATORY_LABEL_ACE_TYPE, abi.NO_INHERITANCE, abi.SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, medium),
        6n,
      ),
      localFree: vi.fn(() => 1n as NativePtr),
    })
    expect(() => { guardPath(api, 'C:\\ws\\.git\\config', 'file', sid, medium) }).toThrow(/LocalFree/u)
  })

  it.each([6n, null])('a label build failure releases the read descriptor (%s) and nothing is applied', (descriptor) => {
    const localFree = vi.fn(() => 0n as NativePtr)
    const setNamedSecurityInfoW = vi.fn(() => 0)
    const api = guardApi({
      getNamedSecurityInfoW: readStub(null, null, descriptor),
      getLengthSid: vi.fn(() => 0),
      localFree,
      setNamedSecurityInfoW,
    })
    expect(() => { guardPath(api, 'C:\\ws\\.git\\config', 'file', sid, medium) }).toThrow(/GetLengthSid/u)
    expect(setNamedSecurityInfoW).not.toHaveBeenCalled()
    if (descriptor === null) expect(localFree).not.toHaveBeenCalled()
    else expect(localFree).toHaveBeenCalledWith(6n)
  })
})

describe('assertNoOpenWriters', () => {
  it('opens for reading while sharing only reads, then closes; folders use backup semantics', () => {
    const createFileW = vi.fn((..._args: unknown[]) => 7n as NativePtr)
    const closeHandle = vi.fn(() => 1)
    const api = guardApi({ createFileW, closeHandle })
    assertNoOpenWriters(api, 'C:\\ws\\.git\\config', false)
    assertNoOpenWriters(api, 'C:\\ws\\.git', true)
    expect(createFileW.mock.calls[0]).toEqual(['C:\\ws\\.git\\config', abi.GENERIC_READ, abi.FILE_SHARE_READ, null, abi.OPEN_EXISTING, 0, null])
    expect(createFileW.mock.calls[1]?.[5]).toBe(abi.FILE_FLAG_BACKUP_SEMANTICS)
    expect(closeHandle).toHaveBeenCalledTimes(2)
  })

  it('names a held writer on a sharing violation and the path on any other failure', () => {
    const held = guardApi({ createFileW: vi.fn(() => -1n as NativePtr), getLastError: vi.fn(() => abi.ERROR_SHARING_VIOLATION) })
    expect(() => { assertNoOpenWriters(held, 'C:\\ws\\.git\\config', false) }).toThrow(/held open for writing or deleting/u)
    const missing = guardApi({ createFileW: vi.fn(() => -1n as NativePtr), getLastError: vi.fn(() => 2) })
    let caught: unknown
    try {
      assertNoOpenWriters(missing, 'C:\\ws\\.git\\config', false)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Win32Error)
    expect((caught as Win32Error).win32Code).toBe(2)
    expect((caught as Win32Error).message).not.toMatch(/held open/u)
  })

  it('reports a failed handle close', () => {
    const api = guardApi({ closeHandle: vi.fn(() => 0) })
    expect(() => { assertNoOpenWriters(api, 'C:\\ws\\.git\\config', false) }).toThrow(/CloseHandle/u)
  })
})
