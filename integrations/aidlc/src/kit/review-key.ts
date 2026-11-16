/**
 * The review-record key (defects/pass-1-r1.md P1-2 fix 2). The kit seals every review record with
 * a hash of its body, and adds an HMAC of it when `AIDLC_REVIEW_KEY` is set; with the key set, its
 * verifier refuses a record whose HMAC is missing or wrong (kit `verifiers/review.py` seal_problem).
 * Without a key, an agent that writes a record by hand, or runs the kit's approve command from its
 * own script, produces a record the kit accepts. So every kit process Cortex starts gets a key that
 * only the host holds:
 *   - one random 256-bit key per installation, in `<Cortex home>/aidlc/review.key` (the Cortex home is
 *     `CORTEX_HOME`, else `~/.cortex`), created on first use with owner-only permissions where the
 *     platform has them, never rewritten;
 *   - read by the host only; it goes into the environment of kit processes and nowhere else (the
 *     host subprocess service drops `*KEY*` names from every other child, and the node spawner's
 *     allowlist never copies it). It is never taken from the environment: a project `.env` can set
 *     environment entries at boot, and the agent can write one.
 * Records sealed without this key (the kit CLI run in a terminal, another machine, a CI secret, or
 * records made before this change) carry no matching HMAC, so in Cortex the kit reports them as not
 * attested and they do not satisfy a gate; approve again in the pane. A person who wants CLI or CI
 * approvals to count in Cortex can put the same key in both places (docs/cortex-aidlc.md).
 * Limit (as for the session cookie, MASTER-PLAN A.5 item 7): the sandbox confines writes, not reads,
 * so an agent that deliberately reads the key file can still compute a valid HMAC.
 */

import { randomBytes } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Reason } from '../contract/index.js'
import { cortexHome } from './home.js'

/** The kit's variable for the seal key (env.ts `kitProcessEnv` sets it on every kit process). */
export const REVIEW_KEY_VAR = 'AIDLC_REVIEW_KEY'
/** A key Cortex made: 32 random bytes as lower-case hex. */
const KEY_FORMAT = /^[0-9a-f]{64}$/u

export type ReviewKeyResult = { ok: true; key: string; created: boolean } | { ok: false; reason: Reason }

export interface ReviewKeyFs {
  /** The file's text; null when it does not exist. Throws on any other failure. */
  read(path: string): string | null
  /** Creates the file with this text unless it exists (false then). Never overwrites. */
  create(path: string, text: string): boolean
}

const errorCode = (error: unknown): string | undefined => (error as { code?: string } | null)?.code

export const nodeReviewKeyFs: ReviewKeyFs = {
  read(path) {
    try {
      return readFileSync(path, 'utf8')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null
      throw error
    }
  },
  create(path, text) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    // Written in full under a private name, then linked into place: another Cortex process never
    // reads a half-written key, and an existing key is never replaced.
    const temp = `${path}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`
    writeFileSync(temp, text, { flag: 'wx', mode: 0o600 })
    try {
      linkSync(temp, path)
      return true
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return false
      // A file system without hard links: exclusive create (a racing reader may then see it empty
      // for a moment; that call fails and the next one reads the key).
      try {
        writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
        return true
      } catch (inner) {
        if (errorCode(inner) === 'EEXIST') return false
        throw inner
      }
    } finally {
      try { unlinkSync(temp) } catch { /* already gone */ }
    }
  },
}

/** `<Cortex home>/aidlc/review.key`; the Cortex home is `cortexHome` (home.ts), resolved as the core does. */
export function reviewKeyFile(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  return join(cortexHome(env, home), 'aidlc', 'review.key')
}

export interface ReviewKeyOptions {
  file: string
  fs?: ReviewKeyFs
  /** 32 random bytes (tests pass a fixed source). */
  random?: () => Buffer
}

const problem = (message: string): ReviewKeyResult => ({ ok: false, reason: { code: 'kit-review-key', message } })

/** Reads the key, creating it on first use. Never prints, logs or returns the key in a message. */
export function loadReviewKey(options: ReviewKeyOptions): ReviewKeyResult {
  const fs = options.fs ?? nodeReviewKeyFs
  const random = options.random ?? (() => randomBytes(32))
  const parse = (text: string): ReviewKeyResult => {
    const key = text.trim()
    return KEY_FORMAT.test(key)
      ? { ok: true, key, created: false }
      : problem(`The review key file ${options.file} is damaged, so Cortex cannot seal or check approvals. Delete it and Cortex makes a new key; approvals sealed with the old key then need approving again.`)
  }
  try {
    const existing = fs.read(options.file)
    if (existing !== null) return parse(existing)
    const fresh = random()
    if (fresh.length !== 32) return problem('Cortex could not make a review key: the random source failed.')
    const key = fresh.toString('hex')
    if (fs.create(options.file, `${key}\n`)) return { ok: true, key, created: true }
    const raced = fs.read(options.file)
    return raced === null ? problem(`The review key file ${options.file} vanished while Cortex created it.`) : parse(raced)
  } catch (error) {
    return problem(`Cortex could not read or create its review key at ${options.file} (${error instanceof Error ? error.message : String(error)}), so it does not run the kit: an approval it cannot seal could be forged.`)
  }
}

/** The host-lifetime source the runner takes: a found key is kept; a failure is retried on the next call. */
export function createReviewKeySource(options: ReviewKeyOptions): () => ReviewKeyResult {
  let found: ReviewKeyResult | null = null
  return () => {
    if (found !== null) return found
    const result = loadReviewKey(options)
    if (result.ok) found = { ok: true, key: result.key, created: false }
    return result
  }
}
