// Turns a title into a URL slug: lower case, ASCII letters and digits, single dashes.
const MARKS = /[̀-ͯ]/g

export function slugify(text, { maxLength = 80, separator = '-' } = {}) {
  if (typeof text !== 'string') throw new TypeError('slugify expects a string')
  const plain = text.normalize('NFD').replace(MARKS, '').toLowerCase()
  let out = ''
  let pending = false
  for (const ch of plain) {
    if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
      if (pending && out.length > 0) out += separator
      out += ch
      pending = false
    } else {
      pending = true
    }
  }
  if (out.length <= maxLength) return out
  const cut = out.slice(0, maxLength)
  const last = cut.lastIndexOf(separator)
  return last > maxLength / 2 ? cut.slice(0, last) : cut
}

export function uniqueSlug(text, taken) {
  const base = slugify(text)
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}
