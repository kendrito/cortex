// Money helpers for the TypeScript accuracy corpus of the campaign indexer (written for these tests).

export type Cents = number

export function toCents(amount: number): Cents {
  return Math.round(amount * 100)
}

export function format(cents: Cents, currency = 'EUR'): string {
  const whole = Math.trunc(cents / 100)
  const rest = Math.abs(cents % 100)
  return `${whole}.${pad(rest)} ${currency}`
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

export const sum = (values: Cents[]): Cents => values.reduce((a, b) => a + b, 0)

export const percent = (cents: Cents, rate: number): Cents => toCents((cents / 100) * rate / 100)

export function parse(text: string): Cents
export function parse(text: string, fallback: Cents): Cents
export function parse(text: string, fallback?: Cents): Cents {
  const value = Number.parseFloat(text)
  if (Number.isNaN(value)) {
    if (fallback === undefined) throw new Error(`not an amount: ${text}`)
    return fallback
  }
  return toCents(value)
}

export function splitEvenly(total: Cents, parts: number): Cents[] {
  function share(i: number): Cents {
    const base = Math.floor(total / parts)
    return i < total - base * parts ? base + 1 : base
  }
  return Array.from({ length: parts }, (_, i) => share(i))
}
