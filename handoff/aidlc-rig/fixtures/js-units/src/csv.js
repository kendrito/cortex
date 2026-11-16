// A small RFC 4180 reader and writer: quoted fields, doubled quotes, CRLF or LF.
export function parseCsv(text, { header = true } = {}) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field); rows.push(row); row = []; field = ''
    } else field += ch
  }
  if (quoted) throw new Error('unterminated quoted field')
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row) }
  if (!header) return rows
  const [head, ...body] = rows
  if (!head) return []
  return body.map(cells => Object.fromEntries(head.map((name, i) => [name, cells[i] ?? ''])))
}

function cell(value) {
  const s = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(records, columns = Object.keys(records[0] ?? {})) {
  const lines = [columns.map(cell).join(',')]
  for (const r of records) lines.push(columns.map(c => cell(r[c])).join(','))
  return lines.join('\n') + '\n'
}
