import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  slugify, uniqueSlug, parseMoney, formatMoney, splitEvenly, parseDuration, formatDuration, parseCsv, toCsv, renderTable, groupSum,
} from '../src/index.js'

test('slugify', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world')
  assert.equal(slugify('Crème brûlée'), 'creme-brulee')
  assert.equal(slugify('  --a--  '), 'a')
  assert.equal(slugify('alpha beta gamma', { maxLength: 12 }), 'alpha-beta')
  assert.equal(slugify('A B', { separator: '_' }), 'a_b')
  assert.throws(() => slugify(42), TypeError)
})

test('uniqueSlug', () => {
  assert.equal(uniqueSlug('A b', new Set()), 'a-b')
  assert.equal(uniqueSlug('A b', new Set(['a-b', 'a-b-2'])), 'a-b-3')
})

test('money', () => {
  assert.equal(parseMoney('$1,234.5'), 123450)
  assert.equal(parseMoney('-12'), -1200)
  assert.equal(parseMoney(' 7.05 '), 705)
  assert.throws(() => parseMoney('12.345'))
  assert.throws(() => parseMoney('ten'))
  assert.equal(formatMoney(123456789), '$1,234,567.89')
  assert.equal(formatMoney(-5), '-$0.05')
  assert.equal(formatMoney(100, { symbol: 'EUR ' }), 'EUR 1.00')
  assert.throws(() => formatMoney(1.5), TypeError)
  assert.deepEqual(splitEvenly(100, 3), [34, 33, 33])
  assert.deepEqual(splitEvenly(-100, 3), [-34, -33, -33])
  assert.throws(() => splitEvenly(100, 0), RangeError)
})

test('durations', () => {
  assert.equal(parseDuration('1h 30m'), 5400000)
  assert.equal(parseDuration('250ms'), 250)
  assert.equal(parseDuration('1.5s'), 1500)
  assert.equal(parseDuration('2d'), 172800000)
  assert.throws(() => parseDuration('abc'))
  assert.throws(() => parseDuration(''))
  assert.equal(formatDuration(500), '500ms')
  assert.equal(formatDuration(5400000), '1h 30m')
  assert.equal(formatDuration(90061000, { largest: 3 }), '1d 1h 1m')
  assert.throws(() => formatDuration(-1), RangeError)
})

test('csv', () => {
  assert.deepEqual(parseCsv('a,b\n1,"x, y"\n2,"he said ""hi"""\n'), [{ a: '1', b: 'x, y' }, { a: '2', b: 'he said "hi"' }])
  assert.deepEqual(parseCsv('a\r\n1\r\n'), [{ a: '1' }])
  assert.deepEqual(parseCsv('1,2\n3,4', { header: false }), [['1', '2'], ['3', '4']])
  assert.deepEqual(parseCsv(''), [])
  assert.throws(() => parseCsv('a\n"open'))
  assert.equal(toCsv([{ a: 1, b: 'x,y' }]), 'a,b\n1,"x,y"\n')
  assert.equal(toCsv([{ a: 'say "no"', b: null }]), 'a,b\n"say ""no""",\n')
})

test('tables', () => {
  assert.deepEqual(groupSum([{ c: 'b', v: 2 }, { c: 'a', v: 1 }, { c: 'b', v: 3 }], 'c', 'v'), [{ c: 'a', v: 1 }, { c: 'b', v: 5 }])
  const out = renderTable(
    [{ name: 'Rent', amount: 120000 }, { name: 'Tea', amount: 450 }],
    [{ key: 'name', title: 'Item' }, { key: 'amount', title: 'Amount', money: true }],
  )
  assert.equal(out, [
    'Item' + ' '.repeat(5) + 'Amount',
    '----' + '  ' + '-'.repeat(9),
    'Rent' + '  ' + '$1,200.00',
    'Tea' + ' '.repeat(7) + '$4.50',
  ].join('\n'))
})
