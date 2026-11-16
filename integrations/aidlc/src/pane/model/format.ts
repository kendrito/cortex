/**
 * Number, time and text formatting for the pane (ported from the approved mockup's utilities:
 * fmtClock, fmtDur, fmtMin, fmtK, nf, plural, cap, etaText, pathHTML, unitHTML). Pure: no DOM,
 * no timers. Clock times are local wall-clock hours and minutes, as the mockup draws them.
 */

/*
 * Memo tables for the two hot formatters (D.1): the same ISO strings and the same minutes are
 * formatted for every history segment, gate result and log line on every derive. Both are pure
 * functions of their argument, so a bounded table changes nothing but the cost.
 */
const CACHE_MAX = 4096
const PARSED = new Map<string, number | null>()
const CLOCK = new Map<number, string>()

/** Milliseconds since the epoch for an ISO string or a number; null when absent or unparseable. */
export function toMs(t: string | number | null | undefined): number | null {
  if (t == null) return null
  if (typeof t === 'number') return Number.isFinite(t) ? t : null
  const hit = PARSED.get(t)
  if (hit !== undefined) return hit
  const ms = Date.parse(t)
  const out = Number.isNaN(ms) ? null : ms
  if (PARSED.size >= CACHE_MAX) PARSED.clear()
  PARSED.set(t, out)
  return out
}

const pad2 = (n: number): string => (n < 10 ? '0' + String(n) : String(n))

/** "14:02" (local time). Empty for a missing time. */
export function fmtClock(t: string | number | null | undefined): string {
  const ms = toMs(t)
  if (ms == null) return ''
  const minute = Math.floor(ms / 60000)
  const hit = CLOCK.get(minute)
  if (hit !== undefined) return hit
  const d = new Date(ms)
  const out = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  if (CLOCK.size >= CACHE_MAX) CLOCK.clear()
  CLOCK.set(minute, out)
  return out
}

/** Elapsed time on agent rows: "42s", "1m 08s", "2h 5m". */
export function fmtDur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${String(s)}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${String(m)}m ${pad2(s % 60)}s`
  return `${String(Math.floor(m / 60))}h ${String(m % 60)}m`
}

/** Run length in the done card: "22 min", "1 h 5 min", "2 h". */
export function fmtMin(ms: number): string {
  const m = Math.round(Math.max(0, ms) / 60000)
  return m < 60 ? `${String(m)} min` : m % 60 === 0 ? `${String(m / 60)} h` : `${String(Math.floor(m / 60))} h ${String(m % 60)} min`
}

const EN_US = new Intl.NumberFormat('en-US')

/** Thousands separators: "2,624". */
export function nf(n: number): string {
  const v = Number(n)
  // Safe integers (every count the pane shows) are grouped by hand: Number#toLocaleString builds
  // an ICU formatter per call. Anything else goes through one shared en-US formatter, which gives
  // exactly what toLocaleString('en-US') gives.
  if (Number.isSafeInteger(v) && !Object.is(v, -0)) {
    const digits = String(v < 0 ? -v : v)
    if (digits.length <= 3) return v < 0 ? '-' + digits : digits
    const head = digits.length % 3 || 3
    let out = digits.slice(0, head)
    for (let i = head; i < digits.length; i += 3) out += ',' + digits.slice(i, i + 3)
    return v < 0 ? '-' + out : out
  }
  return EN_US.format(v)
}

/** Compact counts: below 10,000 with separators ("9,569"), above in thousands ("37.1k", "48k"), from a million in millions ("19.6M"). */
export function fmtK(n: number): string {
  // From a million the millions form (FINAL-DESIGN 4.4: never "19554.4k"); a value that would round
  // to "1000k" already reads "1M".
  if (n < 10000) return nf(n)
  const k = (n / 1000).toFixed(1)
  if (Number(k) < 1000) return k.replace(/\.0$/u, '') + 'k'
  return millions(n)
}

/** Millions with one decimal, a trailing ".0" dropped ("19.6M", "1M"). */
function millions(n: number): string {
  return (n / 1_000_000).toFixed(1).replace(/\.0$/u, '') + 'M'
}

/**
 * Line totals in the mockup's one-decimal thousands form ("48.0k", mockup.html 1861), with the
 * millions form of fmtK from the value that would read "1000.0k" ("1.6M"; never "1554.4k"). Below
 * 10,000 the exact count with separators, as fmtK gives it ("143", "9,569"): a small total never
 * reads "0.1k" beside "143 lines" in the same card.
 */
export function fmtK1(n: number): string {
  if (n < 10000) return nf(n)
  const k = (n / 1000).toFixed(1)
  return Number(k) < 1000 ? k + 'k' : millions(n)
}

/** "1 agent", "3 agents", "2 open mismatches" (separators applied, so "2,624 files"). */
export function plural(n: number, word: string, pluralWord?: string): string {
  return `${nf(n)} ${n === 1 ? word : (pluralWord ?? word + 's')}`
}

/** Sentence case for a single word or phrase. */
export function cap(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s
}

/** Whole percent, 0 for an empty total. */
export function pct(part: number, total: number): number {
  return total > 0 ? Math.round(part / total * 100) : 0
}

/** "about 40 min left"; over 90 minutes in hours ("about 5 h 35 min left"). Rounded to 5 minutes, at least 5. */
export function etaText(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes)) return ''
  const m = Math.max(5, Math.round(minutes / 5) * 5)
  if (m > 90) return `about ${String(Math.floor(m / 60))} h${m % 60 ? ` ${String(m % 60)} min` : ''} left`
  return `about ${String(m)} min left`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A milestone due date: "Nov 20" for a date, "Nov 12, 14:20" when the value carries a time. */
export function fmtDue(due: string | null | undefined): string {
  if (!due) return ''
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(due)
  if (day) {
    const month = MONTHS[Number(day[2]) - 1]
    return month ? `${month} ${String(Number(day[3]))}` : due
  }
  const ms = toMs(due)
  if (ms == null) return due
  const d = new Date(ms)
  return `${MONTHS[d.getMonth()]!} ${String(d.getDate())}, ${fmtClock(ms)}`
}

/** A path split so it wraps only at "/" boundaries: each folder keeps its trailing slash (mockup pathHTML). */
export function pathSegments(path: string): string[] {
  const parts = String(path).split('/')
  return parts.map((seg, i) => (i < parts.length - 1 ? seg + '/' : seg))
}

/** A unit name split after "::" and "_", where it may wrap (mockup unitHTML). */
export function unitSegments(name: string): string[] {
  return String(name).split(/(?<=::|_)/u)
}

/** The last segment of a path ("plan-export-v2.md"). */
export function baseName(path: string): string {
  const parts = String(path).split(/[\\/]/u)
  return parts[parts.length - 1] ?? path
}
