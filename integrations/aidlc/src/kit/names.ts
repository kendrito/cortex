/**
 * Maker names (MASTER-PLAN A.6 "Maker names"): the two agent product names other vendors ship and
 * their two company names, matched case-insensitively anywhere in a word, so adapter ids and
 * file names count too. The vendored kit is byte-identical, so its files keep these names; the
 * real-kit test records which installed files carry them (kit/NAMES-REPORT.json) and requires
 * that the kit JSON reaching the pane carries none. The host neutraliser (src/snapshot/neutral.ts)
 * may import this list so both use one constant.
 */
export const MAKER_NAMES: readonly string[] = ['claude', 'codex', 'anthropic', 'openai']

const PATTERN = new RegExp(MAKER_NAMES.join('|'), 'giu')
const ANY = new RegExp(MAKER_NAMES.join('|'), 'iu')

/** Each maker name found in `text`, lower case, with its count; empty when there is none. */
export function findMakerNames(text: string): Record<string, number> {
  const found: Record<string, number> = {}
  for (const match of text.matchAll(PATTERN)) {
    const name = match[0].toLowerCase()
    found[name] = (found[name] ?? 0) + 1
  }
  return found
}

export const hasMakerName = (text: string): boolean => ANY.test(text)

/** One maker-name hit inside a JSON value: where (a JSONPath-like trail) and the string's start. */
export interface JsonNameHit { at: string; names: Record<string, number>; text: string }

/** Keys whose values are file paths: paths are data (A.6) and are not judged here. */
const PATH_KEYS = new Set(['location', 'file', 'path', 'paths', 'task_file', 'files', 'root', 'cwd'])
const PATH_LIKE = /^(?:[A-Za-z]:)?[\w.@~-]*(?:[\\/][\w.@~-]*)+$/u

/**
 * Every string value inside `value` that names a maker, skipping values under path keys and strings
 * that are one bare relative or absolute path. `strip` lists absolute paths (kit root, workspace)
 * removed from every string first, so a folder name on this machine is never counted.
 */
export function findMakerNamesInJson(value: unknown, strip: readonly string[] = []): JsonNameHit[] {
  const hits: JsonNameHit[] = []
  const variants = strip.flatMap(path => [path, path.replaceAll('\\', '/'), path.replaceAll('/', '\\')]).filter(path => path !== '')
    .sort((a, b) => b.length - a.length)
  const visit = (node: unknown, at: string, key: string | null): void => {
    if (typeof node === 'string') {
      if (key !== null && PATH_KEYS.has(key)) return
      let text = node
      for (const path of variants) text = text.split(path).join('<path>')
      if (PATH_LIKE.test(text.trim())) return
      const names = findMakerNames(text)
      if (Object.keys(names).length > 0) hits.push({ at, names, text: text.slice(0, 200) })
    } else if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${at}[${String(index)}]`, key))
    } else if (node !== null && typeof node === 'object') {
      for (const [name, item] of Object.entries(node)) visit(item, `${at}.${name}`, name)
    }
  }
  visit(value, '$', null)
  return hits
}
