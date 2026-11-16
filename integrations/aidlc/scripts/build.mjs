// Builds the AIDLC integration into lib/ (MASTER-PLAN A.2, A.7, C.4):
//
//   lib/<path>.js       the host side: every src/**/*.ts outside the browser code (src/client/ and the
//                       pane's React, motion, style, chat and dev folders), transpiled one file per source
//                       (ESM for Node), so lib/host.js and whatever it imports (host/, kit/, snapshot/,
//                       detect/, campaign/, contract/, pane/model/) keep their layout, and the kit and grammar
//                       lookups that walk up from their own module still find kit/ and vendor/
//   lib/client.js       the browser plugin: one bundle the Cortex module loader serves from /plugins, React
//                       and react-dom left to the page (module-table seeds)
//   lib/client.dev.js   the in-app scripted scenarios (dev only): a package-local chunk (the loader accepts
//                       chunks named client.<name>.js) fetched only when the host config reports
//                       devScenarios and the page URL asks for a scenario
//
// The build fails when the main client bundle contains any scenario code (src/pane/dev/** or the dev
// entry), so the product never ships the scripted source (C.4).
//
// lib/ is never half-written (L5-av1: a server started during a build loaded a new index.js beside an old
// loop.js and failed to import the plugin). Everything is built into a staging folder beside lib/
// (.cache/lib-build-<pid>), checked there, and only then swapped in with two renames: lib/ moves aside and
// the staging folder becomes lib/. A failed build or a failed check leaves the old lib/ as it was. A whole
// new folder also means a removed source never leaves a stale file behind. If lib/ cannot be moved (a
// process holds a handle inside it), the new files are copied over the old ones one by one, each through a
// rename, and files that are no longer built are removed, so lib/ is at no point empty. Nothing here
// reaches the network.
//
//   node scripts/build.mjs          build everything
//   node scripts/build.mjs --check  also list the inputs of lib/client.js by folder
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const lib = resolve(packageRoot, 'lib');
const src = resolve(packageRoot, 'src');
const cache = resolve(packageRoot, '.cache');
const stage = resolve(cache, `lib-build-${String(process.pid)}`);
const retired = resolve(cache, `lib-old-${String(process.pid)}`);
const args = process.argv.slice(2);
const posix = path => path.split(sep).join('/');
const rel = path => posix(relative(packageRoot, path));

/** Host sources: every .ts under src/ except the browser code (client, and pane folders other than the pure model). */
function hostSources(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const r = posix(relative(src, path));
    if (entry.isDirectory()) {
      if (r === 'client' || (r.startsWith('pane/') && r !== 'pane/model' && !r.startsWith('pane/model/'))) continue;
      out.push(...hostSources(path));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(path);
    }
  }
  return out;
}

const remove = path => { try { rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* left for the next build to clear */ } };
const sleep = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** Every file under a folder, as paths relative to it. */
function filesUnder(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path, base));
    else out.push(relative(base, path));
  }
  return out;
}

/** Renames with a few short retries: on Windows a scanner or a reader can hold a handle for a moment. */
function renameWithRetry(from, to, tries = 6) {
  for (let i = 0; ; i++) {
    try { renameSync(from, to); return true; } catch (error) {
      if (i >= tries - 1 || !['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(error?.code)) return false;
      sleep(50 * (i + 1));
    }
  }
}

/** Puts the finished staging folder in place of lib/. Returns how it was done, for the summary line. */
function swapIn() {
  if (!existsSync(lib)) {
    if (renameWithRetry(stage, lib)) return 'created';
  } else if (renameWithRetry(lib, retired)) {
    if (renameWithRetry(stage, lib)) { remove(retired); return 'swapped in'; }
    // The new folder could not take the name: put the old one back, then fall through to the copy.
    if (!renameWithRetry(retired, lib)) {
      console.error(`build: could not put ${rel(stage)} in place; the previous build is in ${rel(retired)}`);
      process.exit(1);
    }
  }
  // lib/ is held by another process: replace file by file (each file through a rename, so no reader
  // sees a half-written file), then drop what is no longer built.
  mkdirSync(lib, { recursive: true });
  const fresh = filesUnder(stage);
  const keep = new Set(fresh.map(posix));
  for (const file of fresh) {
    const to = join(lib, file);
    mkdirSync(dirname(to), { recursive: true });
    const part = `${to}.${String(process.pid)}.part`;
    copyFileSync(join(stage, file), part);
    if (!renameWithRetry(part, to)) {
      remove(part);
      console.error(`build: could not replace ${rel(to)}; lib/ may hold files of two builds, run the build again`);
      process.exit(1);
    }
  }
  for (const file of filesUnder(lib)) if (!keep.has(posix(file))) remove(join(lib, file));
  remove(stage);
  return 'copied over file by file (lib/ was in use)';
}

/** Stops a failed build: the staging folder goes, lib/ stays as it was. */
function fail(message) {
  console.error(message);
  remove(stage);
  process.exit(1);
}

// Leftovers of builds that were killed (older than ten minutes, so a build running beside this one keeps its folder).
if (existsSync(cache)) {
  for (const entry of readdirSync(cache, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^lib-(?:build|old)-\d+$/u.test(entry.name)) continue;
    const path = join(cache, entry.name);
    try { if (Date.now() - statSync(path).mtimeMs > 600_000) remove(path); } catch { /* gone already */ }
  }
}
remove(stage);
mkdirSync(stage, { recursive: true });

// Host: plain ESM for Node, one file per source.
const hostEntries = hostSources(src).sort();
try {
  await build({
    absWorkingDir: packageRoot, entryPoints: hostEntries, outdir: stage, outbase: src,
    bundle: false, format: 'esm', platform: 'node', target: 'node22', logLevel: 'warning',
  });
} catch { fail('build: the host build failed; lib/ is unchanged'); }

// Client: one browser module registered with the module loader. The factory's `require` is kept as
// `__aidlcRequire`, so the plugin can load its dev chunk with `require.async('./client.dev.js')`.
const clientOptions = {
  absWorkingDir: packageRoot, bundle: true, format: 'cjs', platform: 'browser', target: 'es2022', minify: true,
  jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
  define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'none', logLevel: 'warning', metafile: true,
  footer: { js: 'return module.exports;}});' },
};
let main, dev;
try {
  main = await build({
    ...clientOptions, entryPoints: ['src/client/index.ts'], outfile: resolve(stage, 'client.js'),
    banner: { js: 'window.__ModuleLoader__.load({id:"@cortex/aidlc",factory:(require)=>{var __aidlcRequire=require;var module={exports:{}};var exports=module.exports;' },
  });
  dev = await build({
    ...clientOptions, entryPoints: ['src/client/dev-entry.ts'], outfile: resolve(stage, 'client.dev.js'),
    banner: { js: 'window.__ModuleLoader__.load({id:"@cortex/aidlc",chunk:"client.dev.js",factory:(require)=>{var module={exports:{}};var exports=module.exports;' },
  });
} catch { fail('build: the client build failed; lib/ is unchanged'); }

// The split (C.4): no scenario code in the product bundle, and the dev chunk really carries the scenarios.
// Product modules import `src/pane/dev/props.ts` for types only (erased at build), so no file of
// `src/pane/dev/` may reach lib/client.js.
const inputsOf = result => Object.keys(result.metafile.inputs).map(posix);
const mainInputs = inputsOf(main);
const leaked = mainInputs.filter(path => path.startsWith('src/pane/dev/') || path === 'src/client/dev-entry.ts');
if (leaked.length > 0) fail(`build: lib/client.js contains scenario code: ${leaked.join(', ')}; lib/ is unchanged`);
if (!inputsOf(dev).includes('src/pane/dev/source.ts')) fail('build: lib/client.dev.js does not contain the scripted source (src/pane/dev/source.ts); lib/ is unchanged');
const hostBuilt = existsSync(resolve(stage, 'host.js'));

// Everything is built and checked: put it in place.
const placed = swapIn();

const kb = path => `${(statSync(path).size / 1024).toFixed(0)} KiB`;
console.log(`build: ${String(hostEntries.length)} host file(s) into ${rel(lib)}; client.js ${kb(resolve(lib, 'client.js'))}; client.dev.js ${kb(resolve(lib, 'client.dev.js'))}; no scenario code in client.js; lib ${placed}`);
if (args.includes('--check')) {
  const byFolder = new Map();
  for (const path of mainInputs) { const key = path.split('/').slice(0, 3).join('/'); byFolder.set(key, (byFolder.get(key) ?? 0) + 1); }
  for (const [folder, n] of [...byFolder].sort()) console.log(`  ${folder}: ${String(n)} file(s)`);
}
if (!hostBuilt) console.warn('build: lib/host.js was not produced (src/host.ts is missing)');
