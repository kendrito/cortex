/**
 * A small, dependency-free runtime checker for the contract shapes. A check walks a value and
 * pushes `path: problem` lines; validation stops collecting after MAX_PROBLEMS. Objects are strict
 * by default (an unknown key is a problem, which catches producer typos); record payloads use the
 * lenient form so a newer build's records still fold in an older one. Every key lookup is an own
 * property lookup, so inherited names (`constructor`, `toString`, a parsed `__proto__`) never pass
 * as contract keys.
 */

export type Check = (value: unknown, path: string, out: string[]) => void
export type Validation<T> = { ok: true; value: T } | { ok: false; problems: string[] }

export const MAX_PROBLEMS = 20
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u

export function problem(out: string[], path: string, message: string): void {
  if (out.length < MAX_PROBLEMS) out.push(`${path || '$'}: ${message}`)
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether `key` is an own property of `value` (never an inherited one). */
export const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)

/** A string of at most `max` UTF-16 code units; `nonEmpty` refuses "". */
export const str = (max: number, nonEmpty = false): Check => (value, path, out) => {
  if (typeof value !== 'string') problem(out, path, 'must be a string')
  else if (value.length > max) problem(out, path, `must be at most ${String(max)} characters`)
  else if (nonEmpty && value.length === 0) problem(out, path, 'must not be empty')
}

/** A finite number within [min, max]. */
export const num = (min = -Infinity, max = Infinity): Check => (value, path, out) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) problem(out, path, 'must be a finite number')
  else if (value < min || value > max) problem(out, path, `must be between ${String(min)} and ${String(max)}`)
}

/** A safe integer within [min, max]; non-negative by default. */
export const int = (min = 0, max = Number.MAX_SAFE_INTEGER): Check => (value, path, out) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) problem(out, path, 'must be an integer')
  else if (value < min || value > max) problem(out, path, `must be between ${String(min)} and ${String(max)}`)
}

export const bool: Check = (value, path, out) => {
  if (typeof value !== 'boolean') problem(out, path, 'must be a boolean')
}

/** A UTC ISO 8601 time with optional milliseconds. */
export const iso: Check = (value, path, out) => {
  if (typeof value !== 'string' || !ISO.test(value)) problem(out, path, 'must be a UTC ISO 8601 time')
}

/** One of the listed literal values. */
export const lit = (...values: readonly (string | number | boolean)[]): Check => (value, path, out) => {
  if (!values.includes(value as string)) problem(out, path, `must be one of ${values.map(item => JSON.stringify(item)).join(', ')}`)
}

export const nullable = (check: Check): Check => (value, path, out) => {
  if (value !== null) check(value, path, out)
}

/** An array of at most `max` items, each checked. */
export const arr = (item: Check, max: number): Check => (value, path, out) => {
  if (!Array.isArray(value)) { problem(out, path, 'must be an array'); return }
  if (value.length > max) { problem(out, path, `must have at most ${String(max)} items`); return }
  for (let i = 0; i < value.length && out.length < MAX_PROBLEMS; i++) item(value[i], `${path}[${String(i)}]`, out)
}

export type Shape = Readonly<Record<string, Check>>

/**
 * An object with required keys, optional keys (absent or undefined passes), and, when strict,
 * no other keys.
 */
export const obj = (required: Shape, optional: Shape = {}, strict = true): Check => {
  // Entries are taken once per shape, not once per checked value.
  const requiredEntries = Object.entries(required)
  const optionalEntries = Object.entries(optional)
  return (value, path, out) => {
    if (!isPlainObject(value)) { problem(out, path, 'must be an object'); return }
    for (const [key, check] of requiredEntries) {
      if (!hasOwn(value, key)) problem(out, `${path}.${key}`, 'is required')
      else check(value[key], `${path}.${key}`, out)
    }
    for (const [key, check] of optionalEntries) {
      if (hasOwn(value, key) && value[key] !== undefined) check(value[key], `${path}.${key}`, out)
    }
    if (strict) {
      for (const key of Object.keys(value)) {
        if (!hasOwn(required, key) && !hasOwn(optional, key)) problem(out, `${path}.${key}`, 'is not part of the contract')
      }
    }
  }
}

/** A partial record whose keys come from `keys` and whose values pass `item`. */
export const partialRecord = (keys: readonly string[], item: Check): Check => (value, path, out) => {
  if (!isPlainObject(value)) { problem(out, path, 'must be an object'); return }
  for (const [key, entry] of Object.entries(value)) {
    if (!keys.includes(key)) problem(out, `${path}.${key}`, 'is not a known key')
    else item(entry, `${path}.${key}`, out)
  }
}

/**
 * Runs `check`, then `rule` when the shape passed; `rule` returns a problem or undefined. When the
 * problem list is already full, a failing inner check cannot add a line, so "nothing was added" no
 * longer proves the shape passed: the rule is skipped then (the validation has failed anyway), so a
 * rule never runs on a malformed value.
 */
export const refine = (check: Check, rule: (value: never) => string | undefined): Check => (value, path, out) => {
  const before = out.length
  check(value, path, out)
  if (out.length !== before || out.length >= MAX_PROBLEMS) return
  const message = rule(value as never)
  if (message !== undefined) problem(out, path, message)
}

/** Runs one check over a value. */
export function run<T>(check: Check, value: unknown, path = '$'): Validation<T> {
  const out: string[] = []
  check(value, path, out)
  return out.length === 0 ? { ok: true, value: value as T } : { ok: false, problems: out }
}

/** Serialized size in UTF-8 bytes, or undefined when the value is not JSON-serializable. */
export function jsonBytes(value: unknown): number | undefined {
  let json: string | undefined
  try {
    json = JSON.stringify(value)
  } catch {
    return undefined
  }
  return json === undefined ? undefined : new TextEncoder().encode(json).length
}
