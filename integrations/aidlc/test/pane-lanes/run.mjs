// Builds and runs the lanes suites (test/pane-lanes/*.spec.ts and .spec.tsx, package A08b) with esbuild and
// `node --test`. Unlike scripts/build-test.mjs (which keeps every package external), these suites render
// React components, so React and react-dom are bundled from the web app's node_modules (the integration
// keeps React as a peer and has no copy of its own). jsdom stays external and resolves from the
// checkout's node_modules. The suites are named *.spec.* so scripts/build-test.mjs does not pick them up
// (it would leave React external and fail to resolve it).
//
//   node test/pane-lanes/run.mjs            build and run every suite
//   node test/pane-lanes/run.mjs render     only suites whose file name contains "render" (several allowed)
//   add --keep to leave the built suites in .cache/pane-lanes
//
// Nothing here reaches the network.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const packageRoot = resolve(here, '..', '..');
const checkoutRoot = resolve(packageRoot, '..', '..');
const webModules = resolve(checkoutRoot, 'apps', 'web', 'node_modules');
const outRoot = resolve(packageRoot, '.cache', 'pane-lanes');
const args = process.argv.slice(2);
const filters = args.filter(a => !a.startsWith('--'));

for (const name of ['react', 'react-dom']) {
  if (!existsSync(resolve(webModules, name, 'package.json'))) {
    console.error(`pane-lanes: ${name} not found under ${webModules}; install the checkout first (a runner step)`);
    process.exit(2);
  }
}

const suites = readdirSync(here).filter(f => /\.spec\.tsx?$/u.test(f)).filter(f => filters.length === 0 || filters.some(x => f.includes(x))).map(f => join(here, f)).sort();
if (suites.length === 0) { console.error('pane-lanes: no suites found'); process.exit(2); }

rmSync(outRoot, { recursive: true, force: true });
await build({
  absWorkingDir: packageRoot, entryPoints: suites, outdir: outRoot, outbase: here,
  bundle: true, format: 'esm', platform: 'node', target: 'node22', jsx: 'automatic',
  sourcemap: 'inline', logLevel: 'warning', nodePaths: [webModules],
  // component names stay as written (the render-count test of interact.spec reads them)
  keepNames: true,
  external: ['jsdom'],
  outExtension: { '.js': '.mjs' },
  define: { 'process.env.NODE_ENV': '"development"' },
  // CommonJS modules bundled into ESM (React, react-dom/server) may require Node built-ins
  banner: { js: "import { createRequire as __aidlcCreateRequire } from 'node:module'; const require = __aidlcCreateRequire(import.meta.url);" },
});
const outputs = suites.map(f => join(outRoot, relative(here, f)).replace(/\.tsx?$/u, '.mjs'));
console.log(`pane-lanes: built ${String(outputs.length)} suite(s) into ${relative(packageRoot, outRoot).split(sep).join('/')}`);
// --test-timeout fails a test that hangs; the spawn timeout is the backstop for a file whose process never exits
const result = spawnSync(process.execPath, ['--test', '--test-timeout=60000', '--test-reporter=spec', ...outputs], { cwd: packageRoot, stdio: 'inherit', timeout: 10 * 60_000, killSignal: 'SIGKILL' });
if (result.error || result.signal) console.error(`pane-lanes: the test run was stopped (${result.signal ?? String(result.error)})`);
if (!args.includes('--keep')) rmSync(outRoot, { recursive: true, force: true });
process.exit(result.status ?? 1);
