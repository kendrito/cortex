/**
 * What an `apply_patch` call does to a file, worked out by the host before the tool runs (hand-off
 * review round 3, R3-01 and R3-02): the waiver and scope guards judge the text a task file will
 * hold, so they need the result of a patch, not its added lines. This is the tool's own reading
 * (`@cortex/fs-patch` `parsePatch` and `applyHunks`: the frame, the file headers, the hunks, the
 * four matching passes) written out again, because the host core imports nothing from the Cortex
 * tree. Pure.
 *
 * Where the tool would refuse the patch (a syntax fault, a hunk it cannot find) the answer here is
 * null: the caller then falls back to its rule on the added and removed lines.
 */

const BEGIN = '*** Begin Patch'
const END = '*** End Patch'
const END_OF_FILE = '*** End of File'
const MOVE = '*** Move to: '
const ADD = '*** Add File: '
const DELETE = '*** Delete File: '
const UPDATE = '*** Update File: '

const LEADING_SPACE = /^\p{White_Space}+/u
const TRAILING_SPACE = /\p{White_Space}+$/u
const trimEnd = (value: string): string => value.replace(TRAILING_SPACE, '')
const trim = (value: string): string => trimEnd(value.replace(LEADING_SPACE, ''))

/** One hunk of an update: the `@@ ` line it follows (if any), the lines it replaces and the lines it puts there. */
export interface PatchHunkLike { context?: string; oldLines: string[]; newLines: string[]; isEndOfFile: boolean }

/** One file of a patch, with the path as the patch spells it. */
export type PatchFile =
  | { kind: 'add'; path: string; content: string }
  | { kind: 'delete'; path: string }
  | { kind: 'update'; path: string; moveTo?: string; hunks: PatchHunkLike[] }

const emptyHunk = (hunk: PatchHunkLike): boolean => hunk.oldLines.length === 0 && hunk.newLines.length === 0

/** The files of a patch as the tool reads them, or null where the tool refuses the patch. */
export function patchFiles(patch: string): PatchFile[] | null {
  let lines = trim(patch).split(/\r?\n/u)
  if (['<<EOF', "<<'EOF'", '<<"EOF"'].includes(lines[0]!) && lines.at(-1)!.endsWith('EOF') && lines.length >= 4) lines = lines.slice(1, -1)
  if (trim(lines[0]!) !== BEGIN || trim(lines.at(-1)!) !== END) return null
  lines = lines.map((line, index) => index < lines.length - 1 ? line.replace(/\r$/u, '') : line)
  const files: PatchFile[] = []
  // An update needs a hunk, and its last hunk needs a line.
  const closed = (file: PatchFile | undefined): boolean => file?.kind !== 'update' || (file.hunks.length > 0 && !emptyHunk(file.hunks.at(-1)!))
  let ended = false
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index]!
    const last = index === lines.length - 1
    const file = files.at(-1)
    const header = file?.kind === 'update' && !last ? trimEnd(line) : trim(line)
    if (ended && !last) { if (trim(line) !== '') return null; continue }
    if (header === END) {
      if (!closed(file)) return null
      ended = true
    } else if (header.startsWith(ADD) || header.startsWith(DELETE) || header.startsWith(UPDATE)) {
      if (!closed(file)) return null
      if (header.startsWith(ADD)) files.push({ kind: 'add', path: header.slice(ADD.length), content: '' })
      else if (header.startsWith(DELETE)) files.push({ kind: 'delete', path: header.slice(DELETE.length) })
      else files.push({ kind: 'update', path: header.slice(UPDATE.length), hunks: [] })
    } else if (file?.kind === 'add' && line.startsWith('+')) {
      file.content += `${line.slice(1)}\n`
    } else if (file?.kind === 'update') {
      if (!updateLine(file, line)) return null
    } else {
      return null
    }
  }
  return files
}

/** One line of an update section; false where the tool refuses it. */
function updateLine(file: Extract<PatchFile, { kind: 'update' }>, line: string): boolean {
  const text = trimEnd(line)
  const previous = file.hunks.at(-1)
  const marker = text === '@@' || text.startsWith('@@ ')
  if (previous?.isEndOfFile === true) {
    if (text === '') return true
    if (!marker) return false
  }
  if (previous === undefined && file.moveTo === undefined && text.startsWith(MOVE)) { file.moveTo = text.slice(MOVE.length); return true }
  if (marker) {
    if (previous !== undefined && emptyHunk(previous)) return false
    file.hunks.push({ ...text.startsWith('@@ ') ? { context: text.slice(3) } : {}, oldLines: [], newLines: [], isEndOfFile: false })
    return true
  }
  if (text === END_OF_FILE) {
    if (previous === undefined) return true
    if (emptyHunk(previous)) return false
    previous.isEndOfFile = true
    return true
  }
  const prefix = line[0]
  if (line !== '' && prefix !== ' ' && prefix !== '+' && prefix !== '-') return false
  let hunk = previous
  if (hunk === undefined) { hunk = { oldLines: [], newLines: [], isEndOfFile: false }; file.hunks.push(hunk) }
  const content = line.slice(1)
  if (prefix === '+') hunk.newLines.push(content)
  else if (prefix === '-') hunk.oldLines.push(content)
  else { hunk.oldLines.push(content); hunk.newLines.push(content) }
  return true
}

const normalizePunctuation = (value: string): string => trim(value)
  .replace(/[\u2010-\u2015\u2212]/gu, '-')
  .replace(/[\u2018-\u201B]/gu, "'")
  .replace(/[\u201C-\u201F]/gu, '"')
  .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/gu, ' ')

/** The tool's four passes: as written, trailing blanks cut, both ends cut, punctuation folded. */
const MATCH_PASSES: readonly ((value: string) => string)[] = [value => value, trimEnd, trim, normalizePunctuation]

function seek(lines: readonly string[], pattern: readonly string[], start: number, eof: boolean): number | undefined {
  if (pattern.length === 0) return start
  if (pattern.length > lines.length) return undefined
  const last = lines.length - pattern.length
  for (const normalize of MATCH_PASSES) {
    const expected = pattern.map(normalize)
    for (let index = eof ? last : start; index <= last; index++) {
      if (expected.every((line, offset) => normalize(lines[index + offset]!) === line)) return index
    }
  }
  return undefined
}

/**
 * The text of a file after the hunks of an update (line ends as `\n`, as the tool writes it), or
 * null when a hunk is not found in it: the tool then changes nothing.
 */
export function applyPatchHunks(before: string, hunks: readonly PatchHunkLike[]): string | null {
  const original = before.replace(/\r\n/gu, '\n').split('\n')
  if (original.at(-1) === '') original.pop()
  const replacements: { start: number; oldLength: number; newLines: readonly string[] }[] = []
  let at = 0
  for (const hunk of hunks) {
    if (hunk.context !== undefined) {
      const found = seek(original, [hunk.context], at, false)
      if (found === undefined) return null
      at = found + 1
    }
    if (hunk.oldLines.length === 0) {
      replacements.push({ start: original.at(-1) === '' ? original.length - 1 : original.length, oldLength: 0, newLines: hunk.newLines })
      continue
    }
    let pattern: readonly string[] = hunk.oldLines
    let newLines: readonly string[] = hunk.newLines
    let found = seek(original, pattern, at, hunk.isEndOfFile)
    if (found === undefined && pattern.at(-1) === '') {
      pattern = pattern.slice(0, -1)
      if (newLines.at(-1) === '') newLines = newLines.slice(0, -1)
      found = seek(original, pattern, at, hunk.isEndOfFile)
    }
    if (found === undefined) return null
    replacements.push({ start: found, oldLength: pattern.length, newLines })
    at = found + pattern.length
  }
  // A stable sort keeps the patch order of insertions at one place, as the tool does.
  replacements.sort((left, right) => left.start - right.start)
  let lines: string[] = original
  for (const replacement of replacements.reverse()) {
    lines = [...lines.slice(0, replacement.start), ...replacement.newLines, ...lines.slice(replacement.start + replacement.oldLength)]
  }
  if (lines.at(-1) !== '') lines.push('')
  return lines.join('\n')
}
