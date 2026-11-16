// Money in integer cents, so sums never drift.
export function parseMoney(text) {
  const m = /^\s*(-)?\$?\s*(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?\s*$/.exec(String(text))
  if (!m) throw new Error(`not an amount: ${text}`)
  const whole = Number(m[2].replace(/,/g, ''))
  const cents = m[3] === undefined ? 0 : Number(m[3].padEnd(2, '0'))
  const value = whole * 100 + cents
  return m[1] ? -value : value
}

export function formatMoney(cents, { symbol = '$' } = {}) {
  if (!Number.isInteger(cents)) throw new TypeError('cents must be an integer')
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${symbol}${whole}.${String(abs % 100).padStart(2, '0')}`
}

export function splitEvenly(cents, parts) {
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError('parts must be a positive integer')
  const base = Math.trunc(cents / parts)
  let rest = cents - base * parts
  const out = []
  for (let i = 0; i < parts; i++) {
    const extra = rest > 0 ? 1 : rest < 0 ? -1 : 0
    out.push(base + extra)
    rest -= extra
  }
  return out
}
