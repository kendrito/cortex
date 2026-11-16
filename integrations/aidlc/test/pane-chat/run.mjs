// Builds and runs the mini chat suites (test/pane-chat/*.spec.ts and .spec.tsx) with esbuild and
// `node --test`. Unlike scripts/build-test.mjs (which keeps every package external), these suites render
// React components, so React and react-dom are bundled from the web app's node_modules (the integration
// keeps React as a peer and has no copy of its own). jsdom stays external and resolves from the
// checkout's node_modules. The suites are named *.spec.* so scripts/build-test.mjs does not pick them up
// (it would leave React external and fail to resolve it).
//
//   node test/pane-chat/run.mjs            build and run every suite
//   node test/pane-chat/run.mjs render     only suites whose file name contains "render" (several allowed)
//   add --keep to leave the built suites in .cache/pane-chat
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
const outRoot = resolve(packageRoot, '.cache', 'pane-chat');
const args = process.argv.slice(2);
const filters = args.filter(a => !a.startsWith('--'));

for (const name of ['react', 'react-dom']) {
  if (!existsSync(resolve(webModules, name, 'package.json'))) {
    console.error(`pane-chat: ${name} not found under ${webModules}; install the checkout first (a runner step)`);
    process.exit(2);
  }
}

const suites = readdirSync(here).filter(f => /\.spec\.tsx?$/u.test(f)).filter(f => filters.length === 0 || filters.some(x => f.includes(x))).map(f => join(here, f)).sort();
if (suites.length === 0) { console.error('pane-chat: no suites found'); process.exit(2); }

// The facade suite (facade.spec.ts) runs the mini chat's sender against the real session input facade of
// ui-conversation: the specifier below maps to its source file, which esbuild bundles with its Lexical
// editor and submit machine (resolved from that package's own node_modules). Two things on that path are
// view-only and stubbed: the reference chip's icon (the chip is never rendered headless) and CSS modules.
const facadeSource = resolve(checkoutRoot, 'packages', 'client', 'ui-conversation', 'src', 'client', 'input', 'facade.ts');
if (!existsSync(facadeSource)) { console.error(`pane-chat: the input facade source is missing (${facadeSource})`); process.exit(2); }
const testModules = {
  name: 'pane-chat-test-modules',
  setup(b) {
    b.onResolve({ filter: /^aidlc-test:input-facade$/u }, () => ({ path: facadeSource }));
    b.onResolve({ filter: /^@cortex\/client-ui-primitives$/u }, a => ({ path: a.path, namespace: 'pane-chat-stub' }));
    b.onLoad({ filter: /.*/u, namespace: 'pane-chat-stub' }, () => ({ contents: 'export const ReferenceIconRegular = () => null;', loader: 'js' }));
    b.onLoad({ filter: /\.css$/u }, a => ({
      contents: a.path.endsWith('.module.css') ? 'export default new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) });' : 'export {};',
      loader: 'js',
    }));
  },
};

rmSync(outRoot, { recursive: true, force: true });
await build({
  plugins: [testModules],
  absWorkingDir: packageRoot, entryPoints: suites, outdir: outRoot, outbase: here,
  bundle: true, format: 'esm', platform: 'node', target: 'node22', jsx: 'automatic',
  sourcemap: 'inline', logLevel: 'warning', nodePaths: [webModules],
  external: ['jsdom'],
  outExtension: { '.js': '.mjs' },
  define: { 'process.env.NODE_ENV': '"development"' },
  // CommonJS modules bundled into ESM (React, react-dom/server) may require Node built-ins
  banner: { js: "import { createRequire as __aidlcCreateRequire } from 'node:module'; const require = __aidlcCreateRequire(import.meta.url);" },
});
const outputs = suites.map(f => join(outRoot, relative(here, f)).replace(/\.tsx?$/u, '.mjs'));
console.log(`pane-chat: built ${String(outputs.length)} suite(s) into ${relative(packageRoot, outRoot).split(sep).join('/')}`);
// --test-timeout fails a test that hangs; the spawn timeout is the backstop for a file whose process never exits
const result = spawnSync(process.execPath, ['--test', '--test-timeout=60000', '--test-reporter=spec', ...outputs], { cwd: packageRoot, stdio: 'inherit', timeout: 10 * 60_000, killSignal: 'SIGKILL' });
if (result.error || result.signal) console.error(`pane-chat: the test run was stopped (${result.signal ?? String(result.error)})`);
if (!args.includes('--keep')) rmSync(outRoot, { recursive: true, force: true });
process.exit(result.status ?? 1);
