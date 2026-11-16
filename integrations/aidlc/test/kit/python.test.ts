// Python probe (MASTER-PLAN A.6 "Python"): setting, python, python3, py -3; 3.11 or newer; cached.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path'
import { PYTHON_PROBE_CODE, createPythonProbe, isPythonInsideWorkspace, isSupportedPython, parsePythonVersion, probePython, splitPythonSetting } from '../../src/kit/index.js'
import type { ProbeExec } from '../../src/kit/index.js'

type Answer = { code: number | null; stdout?: string; error?: string }

/** A probe exec answering per command prefix (the argv before the probe flags). */
function execFor(answers: Record<string, Answer>): ProbeExec & { seen: string[][] } {
  const seen: string[][] = []
  const exec: ProbeExec = async (argv: string[]) => {
    seen.push(argv)
    const cut = argv.indexOf('-I')
    const key = argv.slice(0, cut).join(' ')
    const answer = answers[key] ?? { code: null, error: `spawn ${key} ENOENT` }
    return { code: answer.code, stdout: answer.stdout ?? '', stderr: '', ...answer.error === undefined ? {} : { error: answer.error } }
  }
  return Object.assign(exec, { seen })
}

test('version parsing and the 3.11 floor', () => {
  assert.deepEqual(parsePythonVersion('3.12.10\n'), [3, 12, 10])
  assert.deepEqual(parsePythonVersion('3.11'), [3, 11, 0])
  assert.equal(parsePythonVersion('Python was not found'), null)
  assert.equal(isSupportedPython([3, 10, 11]), false)
  assert.equal(isSupportedPython([3, 11, 0]), true)
  assert.equal(isSupportedPython([4, 0, 0]), true)
  assert.equal(isSupportedPython([2, 7, 18]), false)
})

test('missing: every candidate fails to start -> python-missing, all three fallbacks tried', async () => {
  const exec = execFor({})
  const result = await probePython({ exec })
  assert.equal(result.ok, false)
  assert.ok(!result.ok)
  assert.equal(result.reason.code, 'python-missing')
  assert.match(result.reason.message, /Python 3\.11 or newer was not found/u)
  assert.deepEqual(result.tried.map(entry => entry.argv), [['python'], ['python3'], ['py', '-3']])
})

test('the store alias that prints a hint and exits 9009 counts as missing', async () => {
  const result = await probePython({ exec: execFor({ python: { code: 9009, stdout: 'Python was not found; run without arguments to install' } }) })
  assert.equal(!result.ok && result.reason.code, 'python-missing')
})

test('3.10 only -> python-too-old naming the version', async () => {
  const result = await probePython({ exec: execFor({ python: { code: 0, stdout: '3.10.11\nC:\\Py310\\python.exe\n' } }) })
  assert.ok(!result.ok)
  assert.equal(result.reason.code, 'python-too-old')
  assert.match(result.reason.message, /3\.10\.11/u)
})

test('3.12 on python -> found, with the executable and the probe flags', async () => {
  const exec = execFor({ python: { code: 0, stdout: '3.12.10\r\nC:\\Py312\\python.exe\r\n' } })
  const result = await probePython({ exec })
  assert.ok(result.ok)
  assert.deepEqual(result.argv, ['python'])
  assert.equal(result.version, '3.12.10')
  assert.equal(result.executable, 'C:\\Py312\\python.exe')
  assert.equal(result.source, 'python')
  assert.deepEqual(exec.seen[0], ['python', '-I', '-S', '-B', '-c', PYTHON_PROBE_CODE])
  assert.equal(exec.seen.length, 1, 'stops at the first good one')
})

test('a too-old python is passed over for a newer python3', async () => {
  const result = await probePython({ exec: execFor({ python: { code: 0, stdout: '3.10.2\n' }, python3: { code: 0, stdout: '3.11.9\n/usr/bin/python3\n' } }) })
  assert.ok(result.ok)
  assert.deepEqual(result.argv, ['python3'])
})

test('py -3 when python and python3 are missing', async () => {
  const result = await probePython({ exec: execFor({ 'py -3': { code: 0, stdout: '3.12.1\nC:\\Python312\\python.exe\n' } }) })
  assert.ok(result.ok)
  assert.deepEqual(result.argv, ['py', '-3'])
  assert.equal(result.source, 'py')
})

test('the python setting comes first; a path with spaces, a quoted path with flags, a command with arguments', async () => {
  const spaced = 'C:\\Program Files\\Python312\\python.exe'
  const exec = execFor({ [spaced]: { code: 0, stdout: '3.12.0\n' }, python: { code: 0, stdout: '3.13.0\n' } })
  const result = await probePython({ setting: spaced, exec, exists: path => path === spaced })
  assert.ok(result.ok)
  assert.deepEqual(result.argv, [spaced])
  assert.equal(result.source, 'setting')
  assert.deepEqual(splitPythonSetting(`"${spaced}" -X dev`, () => false), [spaced, '-X', 'dev'])
  assert.deepEqual(splitPythonSetting('py -3.12', () => false), ['py', '-3.12'])
  assert.deepEqual(splitPythonSetting('   ', () => false), [])
  // A setting equal to a fallback is probed once.
  const once = execFor({ 'py -3': { code: 0, stdout: '3.12.0\n' } })
  const viaSetting = await probePython({ setting: 'py -3', exec: once, exists: () => false })
  assert.ok(viaSetting.ok)
  assert.equal(viaSetting.source, 'setting')
  assert.equal(once.seen.length, 1)
})

test('a broken setting falls through to the fallbacks', async () => {
  const result = await probePython({ setting: 'C:\\nowhere\\python.exe', exec: execFor({ python3: { code: 0, stdout: '3.11.0\n' } }), exists: () => false })
  assert.ok(result.ok)
  assert.deepEqual(result.argv, ['python3'])
})

test('the probe is cached per setting until reset', async () => {
  const exec = execFor({ python: { code: 0, stdout: '3.12.0\n' } })
  const probe = createPythonProbe(exec, () => false)
  await probe.get()
  await probe.get('')
  await Promise.all([probe.get(' '), probe.get()])
  assert.equal(exec.seen.length, 1)
  await probe.get('python3')
  assert.equal(exec.seen.length, 3, 'a new setting probes again (python3 missing, then python)')
  probe.reset()
  await probe.get()
  assert.equal(exec.seen.length, 4)
})

// Hand-off review H4-2: a probe for a workspace searches the PATH without that workspace.
test('the probe is per workspace search path: the path reaches the exec, and each path is probed once', async () => {
  const paths: (string | null)[] = []
  const exec: ProbeExec = async (_argv, _timeoutMs, searchPath) => {
    paths.push(searchPath === undefined || searchPath === null ? null : `${searchPath.name}=${searchPath.value}`)
    return { code: 0, stdout: '3.12.0\n/usr/bin/python\n', stderr: '' }
  }
  const probe = createPythonProbe(exec, () => false, workspace => workspace === '/w/none' ? null : { name: 'PATH', value: workspace === '/w/a' ? '/bin' : '/bin:/opt' })
  await probe.get('', '/w/a')
  await probe.get('', '/w/a')
  assert.deepEqual(paths, ['PATH=/bin'], 'one probe for the workspace, with its cleaned PATH')
  await probe.get('', '/w/b')
  assert.deepEqual(paths, ['PATH=/bin', 'PATH=/bin:/opt'], 'another search path is another probe')
  await probe.get('', '/w/c')
  assert.equal(paths.length, 2, 'the same search path shares the answer')
  await probe.get()
  await probe.get('', '/w/none')
  assert.deepEqual(paths.slice(2), [null], 'without a workspace (or without a PATH) the host search is used, probed once')
  await probe.get('python3', '/w/a')
  assert.equal(paths.length, 4, 'the setting is part of the key')
  probe.reset()
  await probe.get('', '/w/a')
  assert.equal(paths.length, 5)
})

test('the default search path of a workspace probe drops that workspace and relative entries from the host PATH', async () => {
  const name = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH')
  if (name === undefined) return
  const seen: string[] = []
  const exec: ProbeExec = async (_argv, _timeoutMs, searchPath) => {
    seen.push(searchPath?.value ?? '')
    return { code: 0, stdout: '3.12.0\n', stderr: '' }
  }
  const first = (process.env[name] ?? '').split(delimiter).find(entry => isAbsolute(entry))
  if (first === undefined) return
  await createPythonProbe(exec, () => false).get('', first)
  assert.equal(seen.length, 1)
  const kept = (seen[0] ?? '').split(delimiter)
  assert.ok(!kept.some(entry => entry.toLowerCase() === first.toLowerCase()), 'the workspace folder itself is not searched')
  assert.ok(kept.every(entry => isAbsolute(entry)), 'no relative entry is searched')
})

// Hand-off review R2-2: a configured interpreter inside the workspace is a program agent processes
// can replace. It is never started, not even to ask its version. No model here: a failure is a
// product bug.
test('a python setting that names a program inside the workspace starts no probe process', async () => {
  const ws = resolve(sep, 'w', 'project')
  const venv = join(ws, '.venv', 'Scripts', 'python.exe')
  const outside = resolve(sep, 'opt', 'python', 'python.exe')
  const exec = execFor({ [venv]: { code: 0, stdout: `3.12.0\n${outside}\n` }, python: { code: 0, stdout: '3.12.0\n' }, [outside]: { code: 0, stdout: '3.12.1\n' } })
  const probe = createPythonProbe(exec, path => path === venv || path === outside, () => null, { realpath: path => path })
  for (const setting of [venv, `"${venv}"`, `"${venv}" -X dev`, `  ${venv}  `]) {
    const result = await probe.get(setting, ws)
    assert.equal(result.ok, false, setting)
    assert.equal(!result.ok && result.reason.code, 'python-inside-workspace', setting)
    assert.match(!result.ok ? result.reason.message : '', /is inside this workspace or a folder its agents may write, where an agent can replace it\. Set "Python"/u)
    assert.ok(!result.ok && result.reason.message.includes(venv), 'the sentence names the program')
  }
  assert.equal(exec.seen.length, 0, 'no process: neither the configured program nor a fallback')
  // The same setting for another workspace, and an interpreter outside this one, are probed.
  const other = await probe.get(venv, resolve(sep, 'w', 'other'))
  assert.ok(other.ok)
  assert.deepEqual(other.argv, [venv])
  const fine = await probe.get(outside, ws)
  assert.ok(fine.ok)
  assert.deepEqual(exec.seen.map(argv => argv[0]), [venv, outside])
  // A bare command is searched on the cleaned PATH (H4-2) and is not a path inside the workspace.
  assert.equal((await probe.get('python', ws)).ok, true)
})

test('a python setting that only resolves into the workspace (a link outside it) starts no probe process either', async () => {
  const ws = resolve(sep, 'w', 'project')
  const alias = resolve(sep, 'links', 'py', 'python.exe')
  const target = join(ws, 'tools', 'python.exe')
  const realpath = (path: string) => path === alias ? target : path
  const exec = execFor({ [alias]: { code: 0, stdout: '3.12.0\n' } })
  const probe = createPythonProbe(exec, () => true, () => null, { realpath })
  const result = await probe.get(alias, ws)
  assert.equal(!result.ok && result.reason.code, 'python-inside-workspace')
  assert.equal(exec.seen.length, 0)
  assert.equal(isPythonInsideWorkspace(alias, ws, process.platform, realpath), true)
  assert.equal(isPythonInsideWorkspace(alias, ws, process.platform, path => path), false)
  // The workspace opened through a link: the interpreter is inside what it resolves to.
  const linkedWs = resolve(sep, 'links', 'ws')
  assert.equal(isPythonInsideWorkspace(target, linkedWs, process.platform, path => path === linkedWs ? ws : path), true)
  // Not a path, a relative path, nothing: never "inside".
  for (const value of ['python', 'py', join('.venv', 'python'), '', null, undefined]) assert.equal(isPythonInsideWorkspace(value, ws), false, String(value))
  // A path that cannot be resolved is judged as written.
  assert.equal(isPythonInsideWorkspace(target, ws, process.platform, () => { throw new Error('ENOENT') }), true)
  assert.equal(isPythonInsideWorkspace(alias, ws, process.platform, () => { throw new Error('ENOENT') }), false)
})

// Hand-off review R3-3: the extra writable folders of a session are the agent's ground too.
test('a python setting inside an extra writable folder starts no probe process, and the probe PATH leaves that folder out', async () => {
  const ws = resolve(sep, 'w', 'project')
  const repo = resolve(sep, 'srv', 'repo')
  const venv = join(repo, '.venv', 'bin', 'python')
  const outside = resolve(sep, 'opt', 'python', 'python')
  const exec = execFor({ [venv]: { code: 0, stdout: '3.12.0\n' }, [outside]: { code: 0, stdout: '3.12.1\n' }, python: { code: 0, stdout: '3.12.2\n' } })
  const asked: { workspace: string; writable: readonly string[] }[] = []
  const probe = createPythonProbe(
    exec, path => path === venv || path === outside,
    (workspace, writable) => { asked.push({ workspace, writable }); return { name: 'PATH', value: `clean-${String(writable.length)}` } },
    { realpath: path => path, writableRoots: workspace => workspace === ws ? [repo] : [] },
  )
  const refused = await probe.get(venv, ws)
  assert.equal(!refused.ok && refused.reason.code, 'python-inside-workspace')
  assert.match(!refused.ok ? refused.reason.message : '', /or a folder its agents may write/u)
  assert.ok(!refused.ok && refused.reason.message.includes(venv))
  assert.equal(exec.seen.length, 0, 'no process')
  // A session without that folder may use it; an interpreter outside both is probed.
  assert.equal((await probe.get(venv, resolve(sep, 'w', 'other'))).ok, true)
  assert.equal((await probe.get(outside, ws)).ok, true)
  // The search path of the probe is asked with the same folders the refusal used.
  assert.equal((await probe.get('python', ws)).ok, true)
  assert.deepEqual(asked.filter(entry => entry.workspace === ws).map(entry => entry.writable), [[repo], [repo]])
  // A provider that throws counts as no extra folder and never fails the probe.
  const broken = createPythonProbe(exec, () => true, () => null, { realpath: path => path, writableRoots: () => { throw new Error('gone') } })
  assert.equal((await broken.get(outside, ws)).ok, true)
  // The pure check: as written, through a link, and never for the workspace-less forms.
  assert.equal(isPythonInsideWorkspace(venv, ws, process.platform, path => path), false)
  assert.equal(isPythonInsideWorkspace(venv, ws, process.platform, path => path, [repo]), true)
  const alias = resolve(sep, 'links', 'py')
  assert.equal(isPythonInsideWorkspace(alias, ws, process.platform, path => path === alias ? venv : path, [repo]), true)
  assert.equal(isPythonInsideWorkspace(outside, ws, process.platform, path => path, [repo, '']), false)
  assert.equal(isPythonInsideWorkspace(venv, '', process.platform, path => path, [repo]), true, 'an extra folder counts even without a workspace')
})
