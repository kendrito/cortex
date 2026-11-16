// Plain-text tables with aligned columns.
import { formatMoney } from './money.js'

export function renderTable(rows, columns) {
  const cols = columns ?? Object.keys(rows[0] ?? {}).map(key => ({ key, title: key }))
  const text = (row, col) => {
    const v = row[col.key]
    if (col.money) return formatMoney(v)
    return v === null || v === undefined ? '' : String(v)
  }
  const widths = cols.map(col => Math.max(col.title.length, ...rows.map(r => text(r, col).length)))
  const pad = (s, w, right) => (right ? s.padStart(w) : s.padEnd(w))
  const line = cells => cells.join('  ').replace(/\s+$/, '')
  const out = [line(cols.map((c, i) => pad(c.title, widths[i], c.money))), line(widths.map(w => '-'.repeat(w)))]
  for (const r of rows) out.push(line(cols.map((c, i) => pad(text(r, c), widths[i], c.money))))
  return out.join('\n')
}

export function groupSum(rows, by, field) {
  const totals = new Map()
  for (const r of rows) totals.set(r[by], (totals.get(r[by]) ?? 0) + r[field])
  return [...totals].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([key, sum]) => ({ [by]: key, [field]: sum }))
}
