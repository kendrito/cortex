// Builds the TypeScript test suites (test/<folder>/**/*.test.ts and .tsx) into .cache/test with
// esbuild, one bundled ESM file per suite, and with --run executes them with `node --test`.
//
//   node scripts/build-test.mjs                 build every suite
//   node scripts/build-test.mjs --run           build and run every suite
//   node scripts/build-test.mjs --run contract  build and run only test/contract (several folders allowed)
//   add --keep to leave the built suites in .cache/test after a run (they are deleted otherwise)
//
// Sources under src/ are bundled into each suite, so a suite never depends on lib/. Packages from
// node_modules stay external. Only suites in a folder of test/ are built: a *.test.mjs file directly
// in test/ is from before the rebuild and no script runs it (`npm test` runs these suites and
// test/client/run.mjs). Nothing here reaches the network.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const testRoot = resolve(packageRoot, 'test');
const outRoot = resolve(packageRoot, '.cache', 'test');

const args = process.argv.slice(2);
const runAfter = args.includes('--run');
const folders = args.filter(arg => !arg.startsWith('--'));

/** Every suite file under a folder of test/, fixtures excluded. */
function suites(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'fixtures' && entry.name !== 'node_modules') found.push(...suites(path));
    } else if (/\.test\.tsx?$/u.test(entry.name) && dir !== testRoot) {
      found.push(path);
    }
  }
  return found;
}

const roots = folders.length === 0 ? [testRoot] : folders.map(folder => resolve(testRoot, folder));
for (const root of roots) {
  if (!existsSync(root)) {
    console.error(`build-test: no test folder ${relative(packageRoot, root)}`);
    process.exit(2);
  }
}
const entryPoints = roots.flatMap(suites).sort();
if (entryPoints.length === 0) {
  console.error('build-test: no suites found');
  process.exit(2);
}

rmSync(outRoot, { recursive: true, force: true });
await build({
  absWorkingDir: packageRoot, entryPoints, outdir: outRoot, outbase: testRoot,
  bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node22',
  sourcemap: 'inline', jsx: 'automatic', logLevel: 'warning',
  outExtension: { '.js': '.mjs' },
});
const outputs = entryPoints.map(file => join(outRoot, relative(testRoot, file)).replace(/\.tsx?$/u, '.mjs'));
console.log(`build-test: built ${String(outputs.length)} suite(s) into ${relative(packageRoot, outRoot).split(sep).join('/')}`);

if (runAfter) {
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...outputs], { cwd: packageRoot, stdio: 'inherit' });
  // The built suites are scratch output; keep them only when asked (--keep), to save disk.
  if (!args.includes('--keep')) rmSync(outRoot, { recursive: true, force: true });
  process.exit(result.status ?? 1);
}
