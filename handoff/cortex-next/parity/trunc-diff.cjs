// Compares two `trunc-cases.json` files (`node trunc.cjs --all-cases`, one per target) case by case
// (requests/A21.md item 24): for one kind of finding (default `allowed` with rule `mc-last`, the collapsed
// chat bar), the cases (query + viewport) only the first file has, only the second has, and both have, each
// with both targets' chat facts (`min`, height, `#mc-last` text, scrollWidth / clientWidth, `#mc-min`
// aria-expanded), so a reader can tell a different squeeze decision from a different bar text.
//   node trunc-diff.cjs <first trunc-cases.json> <second trunc-cases.json> [--kind=allowed] [--rule=mc-last] [--name=<substring>] [--out=<dir>]
// Writes trunc-diff.json (default folder: next to the second file) and prints a summary. Reads files only.
'use strict';
const path = require('node:path');
const fs = require('node:fs');

function diffCases(first, second, opts = {}) {
  const kind = opts.kind || 'allowed'; const rule = opts.rule === undefined ? 'mc-last' : opts.rule; const name = opts.name || '';
  const pick = file => {
    const keys = new Map();
    for (const r of file.rows || []) {
      if (r.kind !== kind || (rule && r.rule !== rule) || (name && !String(r.name).includes(name))) continue;
      const k = `${r.query} ${r.w}x${r.h}`; keys.set(k, (keys.get(k) || 0) + 1);
    }
    return keys;
  };
  const facts = file => new Map((file.chats || []).map(c => [`${c.query} ${c.w}x${c.h}`, c]));
  const A = pick(first), B = pick(second), FA = facts(first), FB = facts(second);
  const row = k => ({ case: k, [first.target || 'first']: { count: A.get(k) || 0, ...(FA.get(k) || {}) }, [second.target || 'second']: { count: B.get(k) || 0, ...(FB.get(k) || {}) } });
  const onlyFirst = [...A.keys()].filter(k => !B.has(k)).sort().map(row);
  const onlySecond = [...B.keys()].filter(k => !A.has(k)).sort().map(row);
  const both = [...A.keys()].filter(k => B.has(k)).sort().map(row);
  const total = m => [...m.values()].reduce((s, n) => s + n, 0);
  return { filter: { kind, rule, name }, totals: { [first.target || 'first']: total(A), [second.target || 'second']: total(B) }, onlyFirst, onlySecond, both };
}

if (require.main === module) {
  const argv = process.argv.slice(2); const files = argv.filter(x => !x.startsWith('--'));
  const opt = Object.fromEntries(argv.filter(x => x.startsWith('--')).map(x => { const m = /^--([^=]+)(?:=(.*))?$/u.exec(x); return [m[1], m[2] === undefined ? true : m[2]]; }));
  if (files.length !== 2) { console.error('usage: node trunc-diff.cjs <first trunc-cases.json> <second trunc-cases.json> [--kind=allowed] [--rule=mc-last] [--name=...] [--out=<dir>]'); process.exit(2); }
  const [first, second] = files.map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
  const d = diffCases(first, second, { kind: opt.kind, rule: opt.rule === true ? '' : opt.rule, name: opt.name });
  const out = path.resolve(opt.out || path.dirname(path.resolve(files[1]))); fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, 'trunc-diff.json'); fs.writeFileSync(file, JSON.stringify(d, null, 2));
  console.log(`trunc-diff (${d.filter.kind}${d.filter.rule ? ' ' + d.filter.rule : ''}${d.filter.name ? ' ' + d.filter.name : ''}): totals ${JSON.stringify(d.totals)}; only in ${first.target || 'first'}: ${d.onlyFirst.length} cases; only in ${second.target || 'second'}: ${d.onlySecond.length}; in both: ${d.both.length}`);
  for (const r of d.onlyFirst) console.log(`  only ${first.target || 'first'}: ${r.case}`);
  for (const r of d.onlySecond) console.log(`  only ${second.target || 'second'}: ${r.case}`);
  console.log(`details in ${file}`);
}

module.exports = { diffCases };
