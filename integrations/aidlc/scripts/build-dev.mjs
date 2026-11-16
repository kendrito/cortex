// Builds the stand-alone AIDLC pane harness (MASTER-PLAN C.4) into .cache/dev (ignored scratch output):
//
//   .cache/dev/index.html          the harness page (copied from dev/index.html)
//   .cache/dev/harness.js          one classic script: harness, scripted source, React and the pane
//   .cache/dev/probe-network.mjs   the network allowlist for the parity probes (src/pane/dev/network.ts)
//
//   node scripts/build-dev.mjs           production React (what the probes measure)
//   node scripts/build-dev.mjs --react-dev   development React (readable errors)
//   node scripts/build-dev.mjs --profiling   profiling React DOM, unminified, into .cache/dev-prof (the
//                                           parity burst probe: commit durations and the component that
//                                           started each commit, through the DevTools hook)
//   node scripts/build-dev.mjs --clean   delete .cache/dev and .cache/dev-prof and stop
//
// The pane module: src/pane/components/shell/Pane.tsx (named export `Pane`) once A08a has written it,
// else the placeholder in dev/placeholder-pane.tsx. React comes from the web app's node_modules (the
// integration keeps React external everywhere else). Dev only: nothing here is packed or loaded by
// Cortex, and the build fails if the bundle contains a network call. Nothing reaches the network.
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const checkoutRoot = resolve(packageRoot, '..', '..');
const args = process.argv.slice(2);
const profiling = args.includes('--profiling');
const devDir = resolve(packageRoot, '.cache', 'dev');
const profDir = resolve(packageRoot, '.cache', 'dev-prof');
const outDir = profiling ? profDir : devDir;
const rel = path => relative(packageRoot, path).split(sep).join('/');

if (args.includes('--clean')) {
  for (const dir of [devDir, profDir]) rmSync(dir, { recursive: true, force: true });
  console.log(`build-dev: removed ${rel(devDir)} and ${rel(profDir)}`);
  process.exit(0);
}

const webModules = resolve(checkoutRoot, 'apps', 'web', 'node_modules');
for (const name of ['react', 'react-dom']) {
  if (!existsSync(resolve(webModules, name, 'package.json'))) {
    console.error(`build-dev: ${name} not found under ${webModules}; install the checkout first (a runner step, not this script)`);
    process.exit(2);
  }
}

const realPane = resolve(packageRoot, 'src', 'pane', 'components', 'shell', 'Pane.tsx');
const placeholder = !existsSync(realPane);
const paneEntry = {
  name: 'aidlc-pane-entry',
  setup(b) {
    b.onResolve({ filter: /^\.\/pane-entry\.js$/u }, a => (placeholder || dirname(a.importer) !== resolve(packageRoot, 'dev'))
      ? undefined
      : { path: 'aidlc-pane-entry', namespace: 'aidlc-dev' });
    b.onLoad({ filter: /.*/u, namespace: 'aidlc-dev' }, () => ({
      contents: `export { Pane } from ${JSON.stringify(realPane.split(sep).join('/'))}\nexport const IS_PLACEHOLDER = false\n`,
      loader: 'ts', resolveDir: resolve(packageRoot, 'dev'),
    }));
  },
};

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const reactDev = args.includes('--react-dev') && !profiling;
// --profiling: every import of `react-dom` (the harness's `react-dom/client` requires it) resolves to the
// profiling build, so there is one renderer and it reports `actualDuration`; production React otherwise
const profilingDom = {
  name: 'aidlc-profiling-dom',
  setup(b) {
    b.onResolve({ filter: /^react-dom$/u }, () => ({ path: resolve(webModules, 'react-dom', 'profiling.js') }));
  },
};
await build({
  absWorkingDir: packageRoot, entryPoints: ['dev/harness.tsx'], outfile: resolve(outDir, 'harness.js'),
  bundle: true, format: 'iife', platform: 'browser', target: 'es2022', jsx: 'automatic', sourcemap: profiling ? false : 'inline',
  minify: !reactDev && !profiling, keepNames: profiling, nodePaths: [webModules], plugins: profiling ? [paneEntry, profilingDom] : [paneEntry], logLevel: 'warning',
  define: { 'process.env.NODE_ENV': reactDev ? '"development"' : '"production"' },
});
copyFileSync(resolve(packageRoot, 'dev', 'index.html'), resolve(outDir, 'index.html'));
await build({
  absWorkingDir: packageRoot, entryPoints: ['src/pane/dev/network.ts'], outfile: resolve(outDir, 'probe-network.mjs'),
  bundle: true, format: 'esm', platform: 'node', target: 'node22', logLevel: 'warning',
});

// The harness must not reach the network (C.2 "0 network requests on the harness"). The inline source map
// is left out of the check because it quotes the sources' comments.
const code = readFileSync(resolve(outDir, 'harness.js'), 'utf8').split('//# sourceMappingURL=')[0];
const calls = ['fetch(', 'new WebSocket(', 'new EventSource(', 'XMLHttpRequest', 'sendBeacon('].filter(token => code.includes(token));
if (calls.length > 0) {
  console.error(`build-dev: the harness bundle contains network calls: ${calls.join(', ')}`);
  process.exit(1);
}
const kb = path => `${(statSync(path).size / 1024).toFixed(0)} KiB`;
console.log(`build-dev: ${rel(resolve(outDir, 'index.html'))}${profiling ? ' (profiling React DOM, unminified)' : ''}, harness.js ${kb(resolve(outDir, 'harness.js'))}, pane: ${placeholder ? 'placeholder (src/pane/components/shell/Pane.tsx not written yet)' : rel(realPane)}`);
console.log(`build-dev: open file:///${resolve(outDir, 'index.html').split(sep).join('/')}?scn=general&at=24`);
