/**
 * The loop's guard rules (MASTER-PLAN A.5 item 7, A.8b; E.5 "guard rules: action paths,
 * credentials file"), judged for the AIDLC root and every child it governs. Best effort by text
 * and path match; every denial is counted by the core in `health.guards.denied`.
 *
 *   1. Action paths: shell text, a URL-like tool argument or a path that targets an `/api/aidlc/`
 *      action route (approve, request-changes, run/resume, kit/retry, setup, config,
 *      campaign/stop). Approvals are a person's click; an agent never posts them.
 *   2. Credentials file: a read or write of `.credentials.yaml` (the cookie secret lives in
 *      `CORTEX_HOME/.credentials.yaml`), by file tools (path), a path argument, or shell text.
 *      The leading dot is required, so a project's own `config/credentials.yml.enc` is not touched.
 *   2b. The review key: a read or write of `<Cortex home>/aidlc/review.key` (the key that seals
 *      review records), by path, by a path argument or in shell text, and shell text that names
 *      the file by its bare name (`review.key`, `aidlc/*.key`) or the variable the kit gets it in
 *      (`AIDLC_REVIEW_KEY`). With the key an agent could seal a
 *      review record itself. Review records (`aidlc/reviews/review-12-design.md`) stay readable.
 *   3. The repo's AIDLC settings: an agent write to `aidlc/aidlc.config.toml` (edit and write
 *      tools, `apply_patch`, and shell text that names the file with a write). Reading it is fine,
 *      also with a redirect of something else (`2>/dev/null`, `2>&1`).
 *
 * What a file tool writes (its content, its old and new strings) is never matched as text: an
 * agent may write a README that mentions an action route or a `.gitignore` line for the
 * credentials file. Pure: the rules read only the call the core hands them.
 */

import { ACTION_ROUTE_NAMES } from '../../contract/index.js'
import type { GuardCall, GuardVerdict } from '../internal.js'

export const DENY_ACTION = 'AIDLC approvals, resumes and settings are clicks by a person in the AIDLC pane. Agents never call /api/aidlc action routes. Cortex asks the person in the AIDLC pane: say in one sentence what waits for them and end your turn.'
export const DENY_CREDENTIALS = 'Cortex credentials (.credentials.yaml) are never read or changed by an agent. Do not try another way to read it; go on without it.'
export const DENY_REVIEW_KEY = 'The Cortex review key is never read or changed by an agent. A review is recorded by a person. Say in one sentence what waits for a review and end your turn.'
export const DENY_CONFIG = 'The AIDLC settings of this repo (aidlc/aidlc.config.toml) are changed only by a person, with the gear in the AIDLC pane. Do not work around it and do not suggest turning a gate off or lowering a setting. If the person asked for a settings change, point them to the gear.'

/** Percent-decoding, repeated (a double-encoded path is still a path). */
function decoded(text: string): string {
  let out = text
  for (let i = 0; i < 3; i++) {
    if (!/%[0-9a-f]{2}/iu.test(out)) break
    try { out = decodeURIComponent(out) } catch { out = out.replace(/%2f/giu, '/').replace(/%5c/giu, '\\'); break }
  }
  return out
}

/** A spelling with the quote-like joiners deleted (quotes, caret, backtick) and whitespace kept. */
const unquoted = (value: string): string => value.replace(/\$(?=['"])/gu, '').replace(/['"`^]+/gu, '')

/**
 * Spellings of a call's text a rule matches against: lower case, percent-decoded; with the shell
 * joiners an agent could split a word with deleted (quotes, backslash, caret, backtick, plus,
 * whitespace), once with backslashes kept as separators; and with only the quote-like joiners
 * deleted (whitespace kept, so word boundaries survive).
 */
export function spellings(text: string): string[] {
  const base = decoded(text).toLowerCase()
  const slashes = base.replace(/\\+/gu, '/')
  const joined = (value: string): string => value.replace(/[\s'"`^+]+/gu, '').replace(/\$['"]/gu, '')
  return [...new Set([base, joined(base), joined(slashes), joined(base.replace(/\\/gu, '')), unquoted(base), unquoted(slashes)])]
}

/** The shell text of a call: the core's shell text and the command of every shell payload. */
export function shellText(call: GuardCall): string {
  const commands = call.payloads.filter(payload => payload.tool_name === 'Bash' || payload.tool_name === 'PowerShell').map(payload => payload.tool_input.command ?? '')
  return [call.text, ...commands].filter(text => text.trim() !== '').join('\n')
}

/** Argument keys that hold a path or an address. */
const PATH_KEYS = /^(?:url|uri|href|endpoint|link|address|path|paths|file|files|file_?path|filepath|filename|target|target_?path|source|destination|dest|cwd|dir|directory|folder|location)$/iu
/** Argument keys that hold what a tool writes: never read as an address. */
const CONTENT_KEYS = /^(?:content|contents|text|old_?string|new_?string|old|new|patch|diff|input|body|data|message|description|replacement|code)$/iu
const URL_LIKE = /^(?:[a-z][\w+.-]*:\/\/|\/api\/|api\/)/iu

/**
 * The address-like arguments of a call: values under a path or address key, and any other single
 * word that is a URL (`http://...`) or an `/api/` path. Values a tool writes are skipped.
 */
export function addressArgs(args: unknown): string[] {
  const out: string[] = []
  const visit = (value: unknown, key: string | null, depth: number): void => {
    if (out.length >= 64 || depth > 4) return
    if (typeof value === 'string') {
      if (value.length > 4096) return
      const word = value.trim()
      if (key !== null && PATH_KEYS.test(key)) out.push(value)
      else if (word !== '' && !/\s/u.test(word) && URL_LIKE.test(word)) out.push(value)
      return
    }
    if (Array.isArray(value)) { for (const item of value.slice(0, 64)) visit(item, key, depth + 1); return }
    if (value !== null && typeof value === 'object') {
      for (const [name, item] of Object.entries(value as Record<string, unknown>).slice(0, 64)) {
        if (CONTENT_KEYS.test(name)) continue
        visit(item, name, depth + 1)
      }
    }
  }
  let parsed = args
  if (typeof args === 'string') { try { parsed = JSON.parse(args) } catch { parsed = null } }
  visit(parsed, null, 0)
  return out
}

/** The paths a call names: what it reads and writes, and the file path of every file payload. */
function pathsOf(call: GuardCall): string[] {
  const files = call.payloads.filter(payload => payload.tool_name !== 'Bash' && payload.tool_name !== 'PowerShell').map(payload => payload.tool_input.file_path ?? '')
  return [...call.reads, ...call.writes, ...files].filter(path => path.trim() !== '')
}

/** Every text a rule may match: the shell text, the address-like arguments, and the paths. */
export function callText(call: GuardCall): string {
  return [shellText(call), ...addressArgs(call.arguments), ...pathsOf(call)].join('\n')
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/**
 * The action routes as one pattern, built from the one table of their names (the contract's
 * `ACTION_ROUTE_NAMES`): a route added there is denied here with no second edit. A `/` in a name
 * matches one or more.
 */
const ACTION_PATH = new RegExp(`api/+aidlc/+(?:${Object.values(ACTION_ROUTE_NAMES).map(name => name.split('/').map(escaped).join('/+')).join('|')})`, 'u')

/** Rule 1: the text names an action route. */
export function targetsActionRoute(text: string): boolean {
  return spellings(text).some(value => ACTION_PATH.test(value))
}

/** The credentials file with its leading dot, after a separator, a quote, `=`, `$` or the start. */
const CREDENTIALS = /(?:^|[\\/\s'"=$:(,;|&<>])\.credentials\.ya?ml/u
const CREDENTIALS_PATH = /(?:^|[\\/])\.credentials\.ya?ml$/iu

/** Rule 2: the call touches the credentials file. */
export function touchesCredentials(call: GuardCall, text = callText(call)): boolean {
  if (pathsOf(call).some(path => CREDENTIALS_PATH.test(path.trim()))) return true
  return spellings(text).some(value => CREDENTIALS.test(value))
}

/** The review key file `aidlc/review.key` in any spelling of the text (the separators may be joined away). */
const REVIEW_KEY = /aidlc[\\/]*review\.key/u
const REVIEW_KEY_PATH = /(?:^|[\\/])aidlc[\\/]+review\.key$/iu
/**
 * Shell text only: the key file by its bare name (after a separator, a quote, `=`, `$` or the
 * start, as the credentials file), so `cd <home>/aidlc && cat review.key` is caught too, and a
 * wildcard that takes it in (`aidlc/*.key`).
 */
const REVIEW_KEY_FILE = /(?:^|[\\/\s'"=$:(,;|&<>])review\.key(?![\w.-])/u
const REVIEW_KEY_GLOB = /aidlc[\\/]+\*\.key/u
/** The variable the kit gets the key in (`REVIEW_KEY_VAR` of src/kit/review-key.ts), lower case as `spellings` gives it. */
const REVIEW_KEY_NAME = /aidlc_review_key/u

/** Rule 2b: the call touches the review key file, or its shell text names the file or the key variable. */
export function touchesReviewKey(call: GuardCall, text = callText(call)): boolean {
  if (pathsOf(call).some(path => REVIEW_KEY_PATH.test(path.trim()))) return true
  if (spellings(text).some(value => REVIEW_KEY.test(value))) return true
  const shell = shellText(call)
  return shell.trim() !== '' && spellings(shell).some(value => REVIEW_KEY_NAME.test(value) || REVIEW_KEY_FILE.test(value) || REVIEW_KEY_GLOB.test(value))
}

const CONFIG_PATH = /(^|[\\/])aidlc[\\/]+aidlc\.config\.toml$/iu
const CONFIG_NAME = /aidlc\.config\.toml/u
/** A redirect whose target is the settings file (`> aidlc/aidlc.config.toml`, `>>`, `2>`, `>|`). */
const REDIRECT_TO_CONFIG = />+\|?\s*[^\s|;&<>()]*aidlc\.config\.toml/u
/** Shell constructs that write, move, delete or rewrite a file (a redirect is judged by its target). */
const WRITES = new RegExp([
  '\\btee\\b', '\\bsed\\b[^|;&]*\\s-[a-z]*i', '\\bperl\\b[^|;&]*\\s-[a-z]*i', '\\bawk\\b[^|;&]*-i\\s*inplace',
  '\\b(?:mv|cp|rm|del|erase|move|copy|ren|rename|truncate|dd|install|ln|chmod|touch|unlink|shred)\\b',
  'set-content', 'add-content', 'out-file', 'new-item', 'remove-item', 'move-item', 'copy-item', 'rename-item', 'clear-content',
  'writealltext', 'write_text', 'write_bytes', 'writefile', '\\.write\\(', `open\\([^)]*,\\s*['"][wax+]`,
  '\\bgit\\b[^|;&]*\\b(?:checkout|restore|apply|stash|reset|mv|rm)\\b', 'apply_patch', '\\bpatch\\b',
].join('|'), 'u')

/** Rule 3: the call writes the repo's AIDLC settings file. */
export function writesConfig(call: GuardCall): boolean {
  if (call.writes.some(path => CONFIG_PATH.test(path.trim().replace(/[\\/]+$/u, '')))) return true
  if (call.payloads.some(payload => payload.tool_name !== 'Bash' && payload.tool_name !== 'PowerShell' && CONFIG_PATH.test((payload.tool_input.file_path ?? '').trim()))) return true
  const shell = shellText(call)
  if (shell.trim() === '') return false
  if (!spellings(shell).some(value => CONFIG_NAME.test(value))) return false
  const lower = decoded(shell).toLowerCase()
  // A redirect counts only into the settings file; only spellings that keep whitespace are used,
  // so two lines are never read as one word.
  if ([lower, unquoted(lower), unquoted(lower.replace(/\\+/gu, '/'))].some(value => REDIRECT_TO_CONFIG.test(value))) return true
  return WRITES.test(lower)
}

/** The rules in one guard rule (registered once). */
export function loopGuardRule(call: GuardCall): GuardVerdict {
  const text = callText(call)
  if (targetsActionRoute(text)) return { deny: DENY_ACTION }
  if (touchesCredentials(call, text)) return { deny: DENY_CREDENTIALS }
  if (touchesReviewKey(call, text)) return { deny: DENY_REVIEW_KEY }
  if (writesConfig(call)) return { deny: DENY_CONFIG }
  return undefined
}
