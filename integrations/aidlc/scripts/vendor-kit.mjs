// Vendors the AIDLC kit into integrations/aidlc/kit (MASTER-PLAN A.6).
//
//   node scripts/vendor-kit.mjs --from <kit checkout> [--ref <commit>] [--check] [--no-test] [--allow-incomplete]
//
// The files come from the kit repository's git objects at one commit (default HEAD), never from
// its working tree, so the copy is byte-identical to that commit whatever the checkout's line
// endings or untracked files are. Only the allowlist below is copied (the same list as
// src/kit/allowlist.ts; test/kit/vendored.test.ts compares them). The script then
//   1. runs the kit's own `adoption.plan` for every mode against the new copy and against the
//      whole kit at that commit, and stops when the file lists differ (a missing source would make
//      `init` install a silently incomplete lifecycle),
//      Cortex's own versions of a few kit files (scripts/kit-overlay) replace theirs first,
//   2. writes kit/VENDORED.json (name, version, source commit, time, sha256 of every file, the
//      per-mode adoption lists), kit/LICENSE and kit/.gitattributes,
//   3. prints what changed against the previous copy and swaps the new copy in,
//   4. runs the kit test suites (`node scripts/build-test.mjs --run kit`) unless --no-test.
// --check compares only and exits 1 when the vendored copy differs from the commit; it writes
// nothing. The local path given with --from is never written into the tree.
// Nothing here reaches the network: git reads local objects and Python runs the kit offline.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Kept equal to KIT_ALLOW in src/kit/allowlist.ts (strict JSON between the markers).
const ALLOW = /* allowlist:begin */ [
  "aidlc/cli/",
  "aidlc/aidlc.config.toml",
  "aidlc/README.md",
  "aidlc/process-flow.md",
  "aidlc/standards.md",
  "aidlc/profiles.md",
  "aidlc/core/",
  "aidlc/templates/",
  "aidlc/adapters/",
  "aidlc/examples/conftest.py",
  "aidlc/examples/project-magnum/",
  "aidlc/examples/walkthrough/",
  "aidlc/examples/reference-stack/",
  "aidlc/agents/README.md",
  "aidlc/agents/defaults/",
  "aidlc/packs/",
  "aidlc/workflows/",
  "aidlc/schemas/",
  "aidlc/evals/README.md",
  "aidlc/prompt/README.md",
  "pyproject.toml"
] /* allowlist:end */;

// Kept equal to KIT_EXCLUDE and KIT_EXCLUDE_EXCEPT in src/kit/allowlist.ts.
const EXCLUDE = /* exclude:begin */ {
  "paths": [
    "aidlc/tasks/",
    "aidlc/plans/",
    "aidlc/reviews/",
    "aidlc/agent-handoffs/",
    "aidlc/prompt/",
    "aidlc/team.json",
    "aidlc/task-tracker.md",
    "aidlc/evals/cases/",
    "aidlc.config.toml",
    "docs/",
    "prompts/",
    "scripts/",
    "tests/",
    ".claude/",
    ".github/",
    "AGENTS.md",
    "CLAUDE.md",
    "CHANGELOG.md"
  ],
  "except": ["aidlc/prompt/README.md"]
} /* exclude:end */;

// Kept equal to ADOPTION_PLAN_PY in src/kit/allowlist.ts.
const ADOPTION_PLAN_PY = /* adoption-plan:begin */ [
  "import json, sys",
  "from pathlib import Path",
  "kit = Path(sys.argv[1]).resolve()",
  "sys.path.insert(0, str(kit))",
  "from aidlc.cli import adoption",
  "target = Path(sys.argv[2])",
  "print(json.dumps({m: sorted(c.path for c in adoption.plan(kit, target, m).changes) for m in adoption.MODE_ORDER}))"
] /* adoption-plan:end */.join('\n');

const LICENSE = `MIT License

Copyright (c) AIDLC contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

// The copy is kept byte-exact in this repository: no line-ending conversion on checkout or commit.
const GITATTRIBUTES = '# The vendored kit is byte-identical to its source commit (VENDORED.json).\n* -text\n';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const kitDir = resolve(packageRoot, 'kit');
const MODES = ['governance', 'assisted', 'orchestrated'];

const covers = (rule, path) => rule.endsWith('/') ? path.startsWith(rule) : path === rule;
const isExcluded = path => !EXCLUDE.except.includes(path)
  && (path.split('/').includes('__pycache__') || path.endsWith('.pyc') || EXCLUDE.paths.some(rule => covers(rule, path)));
const isVendored = path => ALLOW.some(rule => covers(rule, path)) && !isExcluded(path);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function fail(message) {
  console.error(`vendor-kit: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function parseArgs(argv) {
  const options = { from: null, ref: 'HEAD', check: false, test: true, allowIncomplete: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--from') options.from = argv[++i] ?? null;
    else if (arg === '--ref') options.ref = argv[++i] ?? 'HEAD';
    else if (arg === '--check') options.check = true;
    else if (arg === '--no-test') options.test = false;
    else if (arg === '--allow-incomplete') options.allowIncomplete = true;
    else fail(`unknown argument ${arg}`);
  }
  if (options.from === null) fail('--from <kit checkout> is required');
  return options;
}

function git(from, args, input) {
  const result = spawnSync('git', ['-C', from, ...args], {
    input, maxBuffer: 256 * 1024 * 1024, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error) fail(`git ${args[0]} could not start: ${result.error.message}`);
  if (result.status !== 0) fail(`git ${args.join(' ')} exited ${result.status}: ${result.stderr.toString().trim()}`);
  return result.stdout;
}

/** Every blob of the commit as { path, mode, oid }. */
function treeOf(from, commit) {
  const out = git(from, ['ls-tree', '-r', '-z', '--full-tree', commit]).toString('utf8');
  const entries = [];
  for (const record of out.split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const [mode, type, oid] = record.slice(0, tab).split(' ');
    entries.push({ mode, type, oid, path: record.slice(tab + 1) });
  }
  return entries;
}

/** Reads blobs in one `git cat-file --batch` call; returns Map oid -> Buffer. */
function readBlobs(from, oids) {
  const unique = [...new Set(oids)];
  const blobs = new Map();
  if (unique.length === 0) return blobs;
  const out = git(from, ['cat-file', '--batch'], unique.join('\n') + '\n');
  let at = 0;
  while (at < out.length) {
    const eol = out.indexOf(0x0a, at);
    const header = out.subarray(at, eol).toString('utf8');
    const [oid, type, size] = header.split(' ');
    if (type !== 'blob') fail(`object ${oid} is ${type ?? 'missing'}, not a blob`);
    const start = eol + 1;
    const end = start + Number(size);
    blobs.set(oid, out.subarray(start, end));
    at = end + 1;
  }
  return blobs;
}

function writeTree(root, files) {
  for (const [path, bytes] of files) {
    const target = join(root, ...path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

/** Python 3.11 or newer: AIDLC_PYTHON (a command), then python, python3, py -3. */
function findPython() {
  const candidates = [];
  const configured = (process.env.AIDLC_PYTHON ?? '').trim();
  if (configured !== '') candidates.push(existsSync(configured) ? [configured] : configured.split(/\s+/u));
  candidates.push(['python'], ['python3'], ['py', '-3']);
  for (const argv of candidates) {
    const probe = spawnSync(argv[0], [...argv.slice(1), '-I', '-S', '-B', '-c', 'import sys;print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
    const match = /^(\d+)\.(\d+)/u.exec((probe.stdout ?? '').trim());
    if (probe.status === 0 && match !== null && (Number(match[1]) > 3 || (Number(match[1]) === 3 && Number(match[2]) >= 11))) return argv;
  }
  fail('Python 3.11 or newer was not found (set AIDLC_PYTHON to its command)');
}

function adoptionPlans(python, kitRoot, scratch) {
  const target = join(scratch, `empty-target-${randomBytes(4).toString('hex')}`);
  const result = spawnSync(python[0], [...python.slice(1), '-I', '-S', '-B', '-c', ADOPTION_PLAN_PY, kitRoot, target], {
    encoding: 'utf8', windowsHide: true, timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0) fail(`adoption.plan failed for ${kitRoot === kitDir ? 'the vendored kit' : 'a kit copy'}: ${(result.stderr ?? '').trim().split('\n').slice(-5).join(' | ')}`);
  const plans = JSON.parse(result.stdout);
  for (const mode of MODES) if (!Array.isArray(plans[mode])) fail(`adoption.plan printed no list for ${mode}`);
  return Object.fromEntries(MODES.map(mode => [mode, plans[mode]]));
}

function listDiff(name, wanted, got) {
  const missing = wanted.filter(path => !got.includes(path));
  const extra = got.filter(path => !wanted.includes(path));
  if (missing.length === 0 && extra.length === 0) return null;
  return `${name}: ${missing.length} missing (${missing.slice(0, 10).join(', ')}), ${extra.length} extra (${extra.slice(0, 10).join(', ')})`;
}

function versionOf(files) {
  const init = files.get('aidlc/cli/__init__.py');
  const match = init === undefined ? null : /^__version__\s*=\s*["']([^"']+)["']/mu.exec(init.toString('utf8'));
  if (match === null) fail('aidlc/cli/__init__.py has no __version__');
  return match[1];
}

function nameOf(files) {
  const pyproject = files.get('pyproject.toml');
  const match = pyproject === undefined ? null : /^name\s*=\s*"([^"]+)"/mu.exec(pyproject.toString('utf8'));
  return match === null ? 'aidlc-kit' : match[1];
}

// Cortex's own versions of kit files (scripts/kit-overlay). Each replaces one exact kit file, so a kit that changed
// the file stops here instead of losing either change.
function applyOverlay(files) {
  const root = resolve(packageRoot, 'scripts', 'kit-overlay');
  const { replaces } = JSON.parse(readFileSync(join(root, 'OVERLAY.json'), 'utf8'));
  for (const [path, replaced] of Object.entries(replaces)) {
    const upstream = files.get(path);
    if (upstream === undefined) fail(`kit-overlay: the kit has no ${path}`);
    if (sha256(upstream) !== replaced) fail(`kit-overlay: the kit changed ${path}; bring scripts/kit-overlay/${path} and OVERLAY.json up to date`);
    files.set(path, readFileSync(join(root, ...path.split('/'))));
  }
  return Object.keys(replaces).sort();
}

function previousManifest() {
  try { return JSON.parse(readFileSync(join(kitDir, 'VENDORED.json'), 'utf8')); } catch { return null; }
}

function summary(before, after) {
  const old = before?.files ?? {};
  const added = Object.keys(after).filter(path => !(path in old));
  const removed = Object.keys(old).filter(path => !(path in after));
  const changed = Object.keys(after).filter(path => path in old && old[path] !== after[path]);
  return { added, removed, changed, same: added.length + removed.length + changed.length === 0 };
}

function printSummary(diff, previous, commit) {
  console.log(`vendor-kit: ${previous === null ? 'no previous copy' : `previous copy from ${String(previous.sourceCommit).slice(0, 12)}`}, new copy from ${commit.slice(0, 12)}`);
  console.log(`  ${diff.added.length} added, ${diff.changed.length} changed, ${diff.removed.length} removed`);
  for (const [label, list] of [['added', diff.added], ['changed', diff.changed], ['removed', diff.removed]]) {
    for (const path of list.slice(0, 50)) console.log(`  ${label.padEnd(8)} ${path}`);
    if (list.length > 50) console.log(`  ... and ${list.length - 50} more ${label}`);
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const from = resolve(options.from);
  const commit = git(from, ['rev-parse', '--verify', `${options.ref}^{commit}`]).toString('utf8').trim();
  const entries = treeOf(from, commit);

  const chosen = entries.filter(entry => isVendored(entry.path));
  for (const entry of chosen) {
    if (entry.type !== 'blob' || entry.mode === '120000') fail(`${entry.path} is a ${entry.mode === '120000' ? 'symbolic link' : entry.type}; the kit copy holds plain files only`);
  }
  for (const rule of ALLOW) {
    if (!chosen.some(entry => covers(rule, entry.path))) fail(`allowlist entry ${rule} matches nothing at ${commit.slice(0, 12)}`);
  }
  const whole = entries.filter(entry => entry.type === 'blob' && entry.path.startsWith('aidlc/') && entry.mode !== '120000');
  const blobs = readBlobs(from, [...chosen, ...whole].map(entry => entry.oid));
  const files = new Map(chosen.map(entry => [entry.path, blobs.get(entry.oid)]));
  const changedByCortex = applyOverlay(files);
  const hashes = Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, bytes]) => [path, sha256(bytes)]));

  const previous = previousManifest();
  const diff = summary(previous, hashes);
  if (options.check) {
    printSummary(diff, previous, commit);
    if (!diff.same) process.exitCode = 1;
    return;
  }

  const scratch = join(tmpdir(), `aidlc-vendor-${process.pid}-${randomBytes(4).toString('hex')}`);
  const staging = resolve(packageRoot, `kit.staging-${process.pid}`);
  try {
    // The whole kit at the commit (aidlc/ only), for the completeness comparison.
    const full = join(scratch, 'full');
    writeTree(full, whole.map(entry => [entry.path, blobs.get(entry.oid)]));
    rmSync(staging, { recursive: true, force: true });
    writeTree(staging, files);

    const python = findPython();
    const vendoredPlans = adoptionPlans(python, staging, scratch);
    const fullPlans = adoptionPlans(python, full, scratch);
    const problems = MODES.map(mode => listDiff(mode, fullPlans[mode], vendoredPlans[mode])).filter(line => line !== null);
    if (problems.length > 0) {
      for (const line of problems) console.error(`vendor-kit: adoption plan differs, ${line}`);
      if (!options.allowIncomplete) fail('the vendored copy would install a different lifecycle than the kit; extend the allowlist');
    }

    const manifest = {
      name: nameOf(files),
      version: versionOf(files),
      license: 'MIT',
      sourceCommit: commit,
      vendoredAt: new Date().toISOString(),
      files: hashes,
      adoption: fullPlans,
      changedByCortex,
    };
    writeFileSync(join(staging, 'VENDORED.json'), JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(staging, 'LICENSE'), LICENSE);
    writeFileSync(join(staging, '.gitattributes'), GITATTRIBUTES);
    // The maker-name report is written by the real-kit test; keep the last one until it reruns.
    const report = join(kitDir, 'NAMES-REPORT.json');
    if (existsSync(report)) writeFileSync(join(staging, 'NAMES-REPORT.json'), readFileSync(report));

    printSummary(diff, previous, commit);
    const old = resolve(packageRoot, `kit.old-${process.pid}`);
    if (existsSync(kitDir)) renameSync(kitDir, old);
    try {
      renameSync(staging, kitDir);
    } catch (error) {
      if (existsSync(old)) renameSync(old, kitDir);
      throw error;
    }
    rmSync(old, { recursive: true, force: true });
    console.log(`vendor-kit: kit ${manifest.version} at ${commit.slice(0, 12)}: ${Object.keys(hashes).length} files in ${kitDir}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  if (options.test) {
    const run = spawnSync(process.execPath, ['scripts/build-test.mjs', '--run', 'kit'], {
      cwd: packageRoot, stdio: 'inherit', env: { ...process.env, AIDLC_KIT_SOURCE: from },
    });
    process.exitCode = run.status ?? 1;
  }
}

// Runs only when executed directly (the test suites read this file as text, never import it).
const fold = path => (process.platform === 'win32' ? path.toLowerCase() : path);
const self = fold(fileURLToPath(import.meta.url));
if (process.argv[1] !== undefined && fold(resolve(process.argv[1])) === self) {
  try { main(); } catch (error) {
    if (process.exitCode !== 1) console.error(`vendor-kit: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
