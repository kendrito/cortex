// Durations: "1h 30m" and friends to milliseconds and back.
const UNITS = { d: 86400000, h: 3600000, m: 60000, s: 1000, ms: 1 }

export function parseDuration(text) {
  const re = /(\d+(?:\.\d+)?)\s*(ms|d|h|m|s)/gy
  const src = String(text).trim()
  let total = 0
  let seen = false
  re.lastIndex = 0
  let i = 0
  while (i < src.length) {
    if (src[i] === ' ') { i++; continue }
    re.lastIndex = i
    const m = re.exec(src)
    if (!m) throw new Error(`bad duration: ${text}`)
    total += Number(m[1]) * UNITS[m[2]]
    seen = true
    i = re.lastIndex
  }
  if (!seen) throw new Error(`bad duration: ${text}`)
  return Math.round(total)
}

export function formatDuration(ms, { largest = 2 } = {}) {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError('ms must be a non-negative number')
  if (ms < 1000) return `${Math.round(ms)}ms`
  const parts = []
  let rest = Math.floor(ms / 1000) * 1000
  for (const unit of ['d', 'h', 'm', 's']) {
    const n = Math.floor(rest / UNITS[unit])
    if (n > 0) { parts.push(`${n}${unit}`); rest -= n * UNITS[unit] }
    if (parts.length === largest) break
  }
  return parts.join(' ')
}
