// Guard mapping, apply_patch, prefilter and verdicts (MASTER-PLAN A.3 "Failure handling", D.2 "Guard spawns", #6747).
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  approvesDocument, documentWrites, gitDenial, gitWriteReason, gitWrites, guardStdin, guardVerdict, humanCommandReason, mapToolCall, mightMatch, nearestReal, patchPaths, pushMightMatch, readPaths,
  SELF_APPROVAL_REASON, shellDenial, shellMayBeDenied, UNJUDGED_SHELL_REASON,
} from '../../src/host/guards.js'
import { failed, ok } from './helpers.js'

const CWD = resolve('/work/repo')
const abs = (p: string): string => resolve(CWD, p)

test('shell and file tools map onto the kit dialect, paths made absolute against the caller', () => {
  assert.deepEqual(mapToolCall('bash', { command: 'ls' }, CWD), [{ tool_name: 'Bash', tool_input: { command: 'ls' } }])
  assert.deepEqual(mapToolCall('terminal_send', { input: 'git status' }, CWD), [{ tool_name: 'Bash', tool_input: { command: 'git status' } }])
  assert.deepEqual(mapToolCall('pwsh', { command: 'dir' }, CWD), [{ tool_name: 'PowerShell', tool_input: { command: 'dir' } }])
  assert.deepEqual(mapToolCall('write', { file_path: 'a.md' }, CWD), [{ tool_name: 'Write', tool_input: { file_path: abs('a.md') } }])
  assert.deepEqual(mapToolCall('edit', { path: 'b.md' }, CWD), [{ tool_name: 'Edit', tool_input: { file_path: abs('b.md') } }])
  assert.deepEqual(mapToolCall('str_replace_editor', { command: 'create', path: 'c.md' }, CWD), [{ tool_name: 'Write', tool_input: { file_path: abs('c.md') } }])
  assert.deepEqual(mapToolCall('str_replace_editor', { command: 'view', path: 'c.md' }, CWD), [])
  assert.deepEqual(mapToolCall('read', { file_path: 'x' }, CWD), [])
  assert.deepEqual(mapToolCall('bash', {}, CWD), [])
})

test('apply_patch: one payload per affected path, by operation', () => {
  const input = [
    '*** Begin Patch',
    '*** Add File: src/new.ts', '+export const a = 1',
    '*** Update File: src/old.ts', '*** Move to: src/moved.ts', '@@', '-x', '+y',
    '*** Delete File: aidlc/reviews/review-1-design.md',
    '*** Update File: src/old.ts',
    '*** End Patch',
  ].join('\n')
  const paths = patchPaths(input)
  assert.equal(paths.ok, true)
  assert.deepEqual(paths.add, ['src/new.ts'])
  assert.deepEqual(paths.moveTo, ['src/moved.ts'])
  assert.deepEqual(mapToolCall('apply_patch', { input }, CWD, CWD), [
    { tool_name: 'Write', tool_input: { file_path: abs('src/new.ts') } },
    { tool_name: 'Edit', tool_input: { file_path: abs('src/old.ts') } },
    { tool_name: 'Edit', tool_input: { file_path: abs('aidlc/reviews/review-1-design.md') } },
    { tool_name: 'Write', tool_input: { file_path: abs('src/moved.ts') } },
  ])
})

test('apply_patch: an unparseable patch is judged as a write to the workspace root', () => {
  const root = resolve('/work/root')
  for (const input of ['not a patch', '*** Begin Patch\n*** End Patch', '*** Begin Patch\n*** Add File: x']) {
    assert.deepEqual(mapToolCall('apply_patch', { input }, CWD, root), [{ tool_name: 'Write', tool_input: { file_path: root } }], input)
  }
  assert.deepEqual(mapToolCall('apply_patch', {}, CWD, root), [{ tool_name: 'Write', tool_input: { file_path: root } }])
  assert.equal(patchPaths('*** Begin Patch\r\n*** Add File: a.txt\r\n+x\r\n*** End Patch\r\n').ok, true)
})

test('the push guard joins only for a push or merge, read on the raw command as the kit reads it', () => {
  assert.equal(pushMightMatch({ tool_name: 'Bash', tool_input: { command: 'git push origin main' } }), true)
  assert.equal(pushMightMatch({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 4' } }), true)
  assert.equal(pushMightMatch({ tool_name: 'PowerShell', tool_input: { command: 'git  push' } }), true)
  assert.equal(pushMightMatch({ tool_name: 'Bash', tool_input: { command: 'git status' } }), false)
  assert.equal(pushMightMatch({ tool_name: 'Write', tool_input: { file_path: 'x' } }), false)
  // Python separates words at 0x1C-0x1F and NEL too (its `\s`), so the host does.
  assert.equal(pushMightMatch({ tool_name: 'Bash', tool_input: { command: 'git\u001fpush' } }), true)
  assert.equal(pushMightMatch({ tool_name: 'Bash', tool_input: { command: 'git\u0085push' } }), true)
  // The kit reads its push pattern on the raw text only: a spliced spelling never reaches it.
  assert.equal(pushMightMatch({ tool_name: 'Bash', tool_input: { command: 'git pu""sh origin main' } }), false)
  assert.equal(pushMightMatch({ tool_name: 'Write', tool_input: { file_path: 'git push' } }), false)
})

test('the prefilter keeps every call the kit guard could deny', () => {
  const shell = (command: string) => mightMatch({ tool_name: 'Bash', tool_input: { command } })
  const write = (file_path: string) => mightMatch({ tool_name: 'Write', tool_input: { file_path } })
  for (const command of [
    'python aidlc/cli review approve --task 4 --gate design', 'aidlc review attest', 'aidlc review finalize', 'aidlc run answer r1 --choice=a',
  ]) assert.equal(shell(command), true, command)
  // The kit shell rule judges words, not where a command writes, and has no push or seal word:
  // these reach the push guard (a push) or nothing, never the approval guard.
  for (const command of ['echo x > aidlc/reviews/review-4-design.md', 'git push', 'gh pr merge 3', 'Copy-Item a aidlc\\reviews\\b.md', 'aidlc review seal']) {
    assert.equal(shell(command), false, command)
  }
  assert.equal(write(abs('aidlc/reviews/review-4-design.md')), true)
  assert.equal(write('C:\\repo\\aidlc\\reviews\\x.md'), true)
  assert.equal(write(abs('docs/reviews/notes.md')), true)
})

test('the prefilter removes at least 90 % of guard spawns in a normal coding turn', () => {
  const turn = [
    ...['npm test', 'npm run build', 'git status', 'git diff', 'ls src', 'cat package.json', 'node scripts/x.mjs', 'pytest -q', 'git add -A', 'git commit -m "fix parser"'].map(command => ({ name: 'bash', args: { command } })),
    ...['src/a.ts', 'src/b.ts', 'src/c.ts', 'test/a.test.ts', 'README.md', 'aidlc/tasks/task-4-parser.md', 'aidlc/task-tracker.md', 'docs/design/hld.md', 'src/d.ts'].map(file_path => ({ name: 'edit', args: { file_path } })),
    { name: 'write', args: { file_path: 'aidlc/reviews/review-4-implementation.md' } },
  ]
  let payloads = 0
  let kept = 0
  for (const call of turn) {
    for (const payload of mapToolCall(call.name, call.args, CWD, CWD)) {
      payloads += 1
      if (mightMatch(payload)) kept += 1
    }
  }
  assert.equal(payloads, 20)
  assert.ok((payloads - kept) / payloads >= 0.9, `kept ${String(kept)} of ${String(payloads)}`)
})

test('the prefilter removes at least 90 % of guard spawns in a PowerShell coding turn (the shell of this platform)', () => {
  const turn = [
    ...[
      'Get-ChildItem src -Filter *.js',
      'Get-ChildItem src | ForEach-Object { $_.Name }',
      "$env:CI='1'; npm test",
      'Select-String -Path src\\*.js -Pattern export',
      'python -c "print(1)"',
      'if (Test-Path x) { npm run build }',
      'Get-Content package.json | ConvertFrom-Json | Select-Object -ExpandProperty scripts',
      'npm run build 2>&1 | Select-Object -Last 20',
      'git status --short; git diff --stat',
      'Remove-Item -Recurse -Force dist -ErrorAction SilentlyContinue',
      '$files = Get-ChildItem -Recurse -Include *.ts,*.tsx src; $files.Count',
      'Get-Process node -ErrorAction SilentlyContinue | Stop-Process -Id { $_.Id }',
      'npx tsc -p . --noEmit; if ($LASTEXITCODE -ne 0) { exit 1 }',
      'Test-Path "$PWD\\node_modules\\.bin\\tsc.cmd"',
      'git log --oneline -5 -- src/*.ts',
      '[System.IO.File]::ReadAllText("$PWD\\README.md").Length',
      'Write-Output ("{0} files" -f (Get-ChildItem src).Count)',
      'node --test test/*.test.mjs',
      'git commit -am "fix the parser"',
      'Copy-Item src\\a.ts src\\b.ts',
    ].map(command => ({ name: 'pwsh', args: { command } })),
    ...['src/a.ts', 'src/b.ts', 'test/a.test.ts', 'README.md', 'aidlc/tasks/task-4-parser.md', 'aidlc/task-tracker.md', 'docs/design/hld.md', 'src/c.ts', 'src/d.ts'].map(file_path => ({ name: 'edit', args: { file_path } })),
    { name: 'write', args: { file_path: 'aidlc/reviews/review-4-implementation.md' } },
  ]
  let payloads = 0
  let kept = 0
  for (const call of turn) {
    for (const payload of mapToolCall(call.name, call.args, CWD, CWD)) {
      payloads += 1
      if (mightMatch(payload)) kept += 1
    }
  }
  assert.equal(payloads, 30)
  assert.ok((payloads - kept) / payloads >= 0.9, `kept ${String(kept)} of ${String(payloads)}`)
})

// The kit's own corpus (kit tests/test_main_session_guard.py, DENIED and ALLOWED): the shell
// prefilter is the kit's rule read the same way, so it sends every denied command to the kit and
// none of the commands the kit lets pass.
const KIT_DENIED: readonly string[] = [
  "python aidlc/cli review approve --task 7 --gate design",
  "python aidlc/cli review attest --task 7 --gate design",
  "python aidlc/cli review init --task 7 --gate design --human",
  "python aidlc/cli run approve r1 sign-off",
  "python aidlc/cli run answer r1 choose --choice a",
  "py -3.12 \"$PROJECT_DIR/aidlc/cli\" run approve r1 g",
  "python -m aidlc.cli review approve --task 7 --gate implementation",
  "aidlc --root . review approve --task 7 --gate design",
  "cd sub && python aidlc/cli run answer r1 q --choice b",
  "bash -c \"python aidlc/cli review approve --task 7 --gate design\"",
  "FOO=1 python aidlc/cli review approve --task 7 --gate design",
  "echo hi\npython aidlc/cli review approve --task 7 --gate design",
  "git status\r\npython aidlc/cli run approve r1 g",
  "git status # check first\npython aidlc/cli review approve --task 7 --gate design",
  "python aidlc/cli review \\\napprove --task 7 --gate design",
  "python aidlc/cli run \\\r\nanswer r1 q --choice a",
  "python aidlc/cli review approve --task 7 --gate design # don't",
  "git commit -m \"explain `aidlc run approve r1 g` in the docs\"",
  "git commit -m \"x $(python aidlc/cli review approve --task 7 --gate design)\"",
  "echo `python aidlc/cli review approve --task 7 --gate design`",
  "if true; then python aidlc/cli review approve --task 7 --gate design; fi",
  "for i in 1; do python aidlc/cli run answer r1 q --choice a; done",
  "{ python aidlc/cli review approve --task 7 --gate design; }",
  "! python aidlc/cli run approve r1 g",
  "eval 'python aidlc/cli review approve --task 7 --gate design'",
  "echo \"$(echo ')' ; python aidlc/cli review approve --task 7 --gate design)\"",
  "echo \"$(echo \\) ; python aidlc/cli run answer r1 q --choice a)\"",
  "x=\"$(printf \"%s\" \"$(python aidlc/cli run approve r1 g)\")\"",
  "python \"aidlc/cli\" review approve --task 7 --gate design # don't",
  "# approve it, it's ready\npython \"aidlc/cli\" review approve --task 7 --gate design",
  "echo \"$(case x in *) python aidlc/cli review approve --task 7 --gate design;; esac)\"",
  "echo \"$(echo hi # )\npython aidlc/cli review approve --task 7 --gate design)\"",
  "python 'aidlc/cli' run approve r1 g",
  "python \"C:\\My Project\\aidlc\\cli\" review approve --task 7 --gate design",
  "echo \"$(case \"a b\" in *) python aidlc/cli run approve r1 g;; esac)\"",
  "echo \"$(echo \"a b\" # )\npython aidlc/cli review approve --task 7 --gate design)\"",
  "echo \"$(case x in *) echo \")\"; python aidlc/cli review approve --task 7 --gate design; echo \"(\";; esac)\"",
  "echo \"$(echo hi # )\necho \")\"; python aidlc/cli review approve --task 7 --gate design; echo \"(\")\"",
  "git commit -m 'explain `aidlc run approve r1 g` in the docs'",
  "git commit -m \"first line\nsee aidlc run approve r1 g\"",
  "# it's ready\necho \"$(case x in *) echo \")\"; python aidlc/cli review approve --task 7 --gate design; echo \"(\";; esac)\"",
  "echo $'\\'' \"$(python aidlc/cli review approve --task 7 --gate design)\"",
  "cat <<'EOF'\nit's\nEOF\npython aidlc/cli run approve r1 g",
  "python aidlc/cli --root \"$PROJECT_DIR\" run approve r1 g",
  "python aidlc/cli --root '.' run approve r1 g",
  "python aidlc/cli --root=\"my dir\" review approve --task 7 --gate design",
  "python aidlc/cli --root  . review approve --task 7 --gate design",
  "python aidlc/cli/ review approve --task 7 --gate design",
  "python aidlc//cli run approve r1 g",
  "aidlc.exe review approve --task 7 --gate design",
  "cd aidlc/cli && python . review approve --task 7 --gate design",
  "python . review approve --task 7 --gate design",
  "python aidlc/cli review appro\"\"ve --task 7 --gate design",
  "python aidlc/cli review ap\\prove --task 7 --gate design",
  "python aid''lc/cli run approve r1 g",
  "cmd /c \"python aidlc\\cli review ap^prove --task 7 --gate design\"",
  "python aidlc/cli review $'approve' --task 7 --gate design",
  "python aidlc/cli review $\"approve\" --task 7 --gate design",
  "python aidlc/cli review appr\\\nove --task 7 --gate design",
  "python aidlc/cli run \"$EMPTY\"answer r1 q --choice a",
  "python aidlc/cli review \"$(true)\"approve --task 7 --gate design",
  "python aidlc/cli review ap${x}prove --task 7 --gate design",
  "python aidlc/cli review ap`true`prove --task 7 --gate design",
  "python aidlc/cli review ap%X%prove --task 7 --gate design",
  "python aidlc/cli review -- approve --task 7 --gate design",
  "python aidlc/cli run -- answer r1 q --choice a",
  "python aidlc/cli run \"--\" approve r1 g",
  "python aidlc/cli review {approve,--task} 7 --gate design",
  "python aidlc/cli run {answer,r1} q --choice a",
  "python aidlc/cli review {approv,--not}e x --task 7 --gate design",
  "python aidlc/cli run {approv,--reason=fin}e r1 g",
  "python aidlc/cli review {--,approve} --task 7 --gate design",
  "python aidlc/cli review appro{v,}e --task 7 --gate design",
  "python aidlc/cli review appro?e --task 7 --gate design",
  "python aidlc/cli run [a]pprove r1 g",
  "python aidlc/cli {review,--} approve --task 7 --gate design",
  "python aidlc/cli {review,} {approv,--note=x}e --task 7 --gate design",
  "python aidlc/cli {run,--} {approv,--reason=x}e r1 g",
  "python aidlc/cli --root r{x,e}view approve --task 7 --gate design",
  "python aidlc/cli --root r{x,}un answer r1 q --choice a",
  "python aidlc/cli {--root=.,{review,approve}} --task 7 --gate design",
  "python aidlc/cli {--,{review,--}} approve --task 7 --gate design",
  "python aidlc/cli r{e..e}view appro{v..v}e --task 7 --gate design",
  "python aidlc/cli revie? appro?e --task 7 --gate design",
  "python aidlc/cli review [^x]pprove --task 7 --gate design",
  "python aidlc/cli review -? approve --task 7 --gate design",
  "python aidlc/cli review >/dev/null approve --task 7 --gate design",
  "python aidlc/cli review 2>x approve --task 7 --gate design",
  "python aidlc/cli run <<<x answer r1 q --choice a",
  "python aidlc/cli review 2>&1 approve --task 7 --gate design",
  "python aidlc/cli review,approve --task 7 --gate design",
  "python aidlc/cli run, answer r1 q --choice a",
  "python aidlc/cli review @(approve) --task 7 --gate design",
  "python aidlc/cli review appro(v|x)e --task 7 --gate design",
  "python aidlc/cli review >\"a b\" approve --task 7 --gate design",
  "python aidlc/cli review 2> 'x y' approve --task 7 --gate design",
  "python aidlc/cli review >a\\ b approve --task 7 --gate design",
  "python aidlc/cli review > >(cat) approve --task 7 --gate design",
  "python aidlc/cli run < <(true) answer r1 q --choice a",
  "python aidlc/cli review {fd}>/dev/null approve --task 7 --gate design",
  "python aidlc/cli review >\"a b\" appro?e --task 7 --gate design",
  "python aidlc/cli review {fd}>x appro?e --task 7 --gate design",
  "python aidlc/cli review @(x|@(approve)) --task 7 --gate design",
  "python aidlc/cli review @(@(approve)) --task 7 --gate design",
  "python aidlc/cli review appro[,v]e --task 7 --gate design",
  "python aidlc/cli revie[,w] approve --task 7 --gate design",
  "python aidlc/cli run ans[,w]er r1 q --choice a",
  "python aidlc/cli review 3>&- appro?e --task 7 --gate design",
  "python aidlc/cli review 2>- appro?e --task 7 --gate design",
  "python aidlc/cli run <&- ans?er r1 q --choice a",
  "python aidlc/cli revie? >$((1)) approve --task 7 --gate design",
  "python aidlc/cli review >$((1)) appro?e --task 7 --gate design",
  "python aidlc/cli review 2>&1 >$(echo x) appro?e --task 7 --gate design",
  "python aidlc/cli revie? 2>&1 >$(echo x) approve --task 7 --gate design",
  "python aidlc/cli review >`echo x` appro?e --task 7 --gate design",
  "python aidlc/cli review >$(echo $(echo x)) appro?e --task 7 --gate design",
  "python aidlc/cli review appro[[:alpha:]]e --task 7 --gate design",
  "python aidlc/cli revie[[:alpha:]] approve --task 7 --gate design",
  "python aidlc/cli review appro[[=v=]]e --task 7 --gate design",
  "echo approve --task 7 --gate design | xargs python aidlc/cli review",
  "GLOBSORT=-name; python aidlc/cli * --task 7 --gate design",
  "python aidlc/cli *(On) --task 7 --gate design",
  "declare GLOB\"\"SORT=-name; python aidlc/cli * --task 7 --gate design",
  "export GLOB\\SORT=-name; python aidlc/cli * --task 7 --gate design",
  "python aidlc/cli *(e|w)(On) --task 7 --gate design",
  "python aidlc/cli review appro[\" \"v]e --task 7 --gate design",
  "python aidlc/cli review appro[';'v]e --task 7 --gate design",
  "python aidlc/cli revie[\" \"w] approve --task 7 --gate design",
  "setopt extendedglob; python aidlc/cli r*~x a*~x --task 7 --gate design",
  "setopt extended_glob; python aidlc/cli review approv#e --task 7 --gate design",
  "setopt EXTENDED_GLOB; python aidlc/cli review ^x --task 7 --gate design",
  "python aidlc/cli review appro[\"\n\"v]e --task 7 --gate design",
  "echo \"x[\" ; python aidlc/cli review appro(v|x)e ; echo \"]y\"",
  "export GLOB{SORT,}=-name; python aidlc/cli * --task 7 --gate design",
  "python aidlc/cli *(e:'echo x':On) --task 7 --gate design",
  "setopt ext_ended_glob; python aidlc/cli r*~x a*~x --task 7 --gate design",
  "setopt Extended__Glob; python aidlc/cli review approv#e --task 7 --gate design",
  "setopt extended{,}glob; python aidlc/cli r*~x a*~x --task 7 --gate design",
  "setopt extendedglob; python aidlc/cli (#a1)reviex (#a1)apprxve --task 7 --gate design",
  "git init && python aidlc/cli review run --task 7 --gate design",
  "npm run build && rm -rf *",
  "cp * /tmp && git init",
  "python aidlc/cli review init --task 7 --gate design",
  "python aidlc/cli review init --task 8 --gate design --hu",
  "python aidlc/cli review finalize --ta 8 --ga design",
  "python aidlc/cli review finalize --task 7 --gate implementation --task 8 --gate design",
  "git log --grep \"run approve\"",
  "grep -rn \"review approve\" docs/",
]
const KIT_ALLOWED: readonly string[] = [
  "python aidlc/cli review run --task 7 --gate implementation",
  "python aidlc/cli review status --task 7",
  "python aidlc/cli run status r1",
  "python aidlc/cli check --strict",
  "echo a\\\\\ngit status",
  "pytest -q tests/test_review_command.py",
  "git commit -F .git/COMMIT_MSG",
  "python aidlc/cli run start feature --task 7",
  "python aidlc/cli init --mode governance",
  "pytest -q tests/test_workflow_approval_required.py",
  "git add aidlc/reviews/review-7-design.md",
  "npm run build",
  "python aidlc/cli run status r1 | ForEach-Object { $_ }",
  "python aidlc/cli review run --task 7 --gate design --format=json",
  "mkdir -p src/{a,b}/{c,d}",
  "for i in {1..300}; do echo $i; done",
  "python aidlc/cli review run --task 7 --gate design 2>&1 | tail -5",
  "(cd sub && python aidlc/cli check --strict) > out.txt",
  "python aidlc/cli review run --task 7 --gate design > out.txt 2>&1",
  "npm run build && rm -rf dist/*",
  "ls *",
  "[ -d dist ] && npm run build",
  "(cd docs && ls *)",
  "grep -n \"^def \" x.py && npm run build",
  "git diff HEAD^ && npm run build",
  "x=$(echo foo); ls *",
  "ls * | head -5",
  "cat <<'EOF'\nthe review is ready to run the checks\nEOF",
]

test('the shell prefilter sends every command of the kit denial corpus to the kit (a superset of the kit rule)', () => {
  for (const command of KIT_DENIED) {
    for (const tool_name of ['Bash', 'PowerShell'] as const) assert.equal(mightMatch({ tool_name, tool_input: { command } }), true, JSON.stringify(command))
  }
  // The kit PowerShell cases, and the bounds: a brace expansion too large to read goes to the kit.
  for (const command of [
    'C:\\py\\python.exe aidlc\\cli run approve r1 g', 'python aidlc\\cli review,approve --task 7 --gate design',
    'python aidlc\\cli review 2>$null approve --task 7 --gate design', 'python aidlc\\cli review ap`prove --task 7 --gate design',
    'echo {a..z}{a..z}{a..z}{a..z}', `echo ${'{a,b}'.repeat(17)}`,
  ]) assert.equal(shellMayBeDenied(command), true, command)
})

test('the shell prefilter lets through every command the kit lets pass (no spawn the kit cannot turn into a deny)', () => {
  for (const command of KIT_ALLOWED) assert.equal(mightMatch({ tool_name: 'Bash', tool_input: { command } }), false, JSON.stringify(command))
  assert.equal(shellMayBeDenied('echo {a..z}{a..z}'), false)
  // Python splits words at its own blanks only: these are one word to the kit and to the host.
  assert.equal(shellMayBeDenied('aidlc review\ufeffapprove'), false)
  // ... and at 0x1C-0x1F and NEL, which JavaScript `\s` does not hold.
  assert.equal(shellMayBeDenied('aidlc review\u001fapprove'), true)
  assert.equal(shellMayBeDenied('aidlc review\u0085approve'), true)
  // A Unicode word character ends a `$NAME` expansion only where Python ends it.
  assert.equal(shellMayBeDenied("aidlc review appr$X\u00e9'ove"), true)
  assert.equal(shellMayBeDenied("aidlc review appr$\u00e9'ove"), false, 'not an expansion to the kit either')
})

test('the shell reading stays linear on long commands (kit TEST-UNIT-0626 inputs)', () => {
  for (const command of [`echo x${'['.repeat(50_000)}`, `x(${'o'.repeat(50_000)}`, `echo ${'*['.repeat(50_000)}`, `x${'@('.repeat(50_000)}`]) {
    const started = performance.now()
    shellMayBeDenied(command)
    assert.ok(performance.now() - started < 5_000, `${command.slice(0, 12)}: ${String(Math.round(performance.now() - started))} ms`)
  }
})

test('guard outcomes: exit 0 allows, exit 2 denies with stderr, a failure is unavailable (fail open)', () => {
  assert.deepEqual(guardVerdict(ok('guard', ''), 'approval guard'), { kind: 'allow' })
  assert.deepEqual(guardVerdict({ ...ok('guard', '', undefined, 2), stderr: 'Only a person approves.\n' }, 'approval guard'), { kind: 'deny', reason: 'Only a person approves.' })
  assert.deepEqual(guardVerdict(ok('guard', '', undefined, 2), 'push guard'), { kind: 'deny', reason: 'Denied by AIDLC push guard.' })
  const down = guardVerdict(failed('guard', 'kit-timeout', 'timed out after 20 s'), 'approval guard')
  assert.equal(down.kind, 'unavailable')
  assert.match((down as { warning: string }).warning, /timed out after 20 s.*allowed unchecked/u)
})

test('the shell prefilter covers the kit guard: joiners, expansions, braces and globs reach the kit', () => {
  const shell = (command: string) => mightMatch({ tool_name: 'Bash', tool_input: { command } })
  // The kit reads `$Xrove` as one expansion (the name runs to the end of the word), so it sees `app`
  // and lets the command pass; a spliced `pu""sh` is no push to the kit push guard (raw text).
  for (const command of ['aidlc review app$Xrove', 'git pu""sh origin main']) assert.equal(shell(command), false, command)
  assert.equal(pushMightMatch({ tool_name: 'Bash', tool_input: { command: 'git pu""sh origin main' } }), false)
  for (const command of [
    'aidlc review init',
    "aidlc review appr''ove",
    'aidlc review appr""ove',
    'aidlc review appr\\ove',
    'aidlc review appr^ove',
    'aidlc review appr`echo`ove',
    'aidlc run a{n,x}swer',
    'aidlc review appro?e',
    'aidlc review appro*',
    'aidlc review appro[v]e',
    'aidlc review appro@(v|x)e',
    'aidlc review appro(v|x)e',
    'aidlc review app${X}rove',
    'aidlc review app$(true)rove',
    'aidlc review app%X%rove',
    "aidlc review $'approve'",
    'aidlc review appr\\\nove',
    'AIDLC REVIEW APPROVE',
    'aidlc review fin""alize',
    'aidlc run ans\\wer',
    'setopt extended_glob; aidlc review x~y',
    // EXTENDED_GLOB turned on through joiners: the kit reads its name from the joined text.
    "setopt extended''glob; aidlc review ^x",
    'setopt extended""glob; aidlc review ^x',
    'setopt extended\\\nglob; aidlc review ^x',
    'setopt extended\\glob; aidlc review ^x',
    'setopt extended^glob; aidlc review ^x',
    'setopt extended_""glob; aidlc review a~ ~',
    'setopt extended_""glob; aidlc review # #',
    'setopt EXTENDED_""GLOB; aidlc review ^x',
  ]) assert.equal(shell(command), true, command)
  for (const command of ['npm test', 'git status', 'ls src', 'pytest -q', 'git commit -m "fix parser"']) assert.equal(shell(command), false, command)
})

test('the write prefilter follows the configured review folder and links into it', () => {
  const root = resolve('/work/repo')
  const records = resolve(root, 'records/approvals')
  const write = (file_path: string, options = {}) => mightMatch({ tool_name: 'Write', tool_input: { file_path } }, options)
  // A configured review folder with another name.
  assert.equal(write(resolve(records, 'review-4-design.md')), false, 'without the configured folder only the default name is known')
  assert.equal(write(resolve(records, 'review-4-design.md'), { reviews: [records] }), true)
  assert.equal(write(resolve(records, 'nested/new.md'), { reviews: [records] }), true)
  assert.equal(write(records, { reviews: [records] }), true, 'the folder itself')
  assert.equal(write(resolve(root, 'records/approvals-old/x.md'), { reviews: [records] }), false, 'a sibling with a longer name')
  assert.equal(write(resolve(root, 'src/a.ts'), { reviews: [records] }), false)
  assert.equal(write(resolve(root, 'RECORDS/Approvals/x.md'), { reviews: [records], caseless: true }), true, 'case-blind on Windows')
  // A linked folder that leads into the review folder: the nearest existing ancestor is resolved.
  const link = resolve(root, 'notes')
  const realpath = (path: string): string | null => {
    if (path === link) return resolve(root, 'aidlc/reviews')
    if (path === root || path === resolve(root, 'aidlc') || path === resolve(root, 'aidlc/reviews')) return path
    return path === resolve('/work') || path === resolve('/') ? path : null
  }
  assert.equal(nearestReal(resolve(link, 'r.md'), realpath), resolve(root, 'aidlc/reviews/r.md'))
  assert.equal(write(resolve(link, 'r.md')), false, 'the text alone does not show it')
  assert.equal(write(resolve(link, 'r.md'), { realpath }), true)
  assert.equal(write(resolve(link, 'deeper/new/r.md'), { realpath }), true, 'missing folders below the link')
  const linkToRecords = (path: string): string | null => (path === link ? records : realpath(path))
  assert.equal(write(resolve(link, 'r.md'), { reviews: [records], realpath: linkToRecords }), true, 'a link into a configured folder')
  assert.equal(write(resolve(root, 'src/a.ts'), { reviews: [records], realpath }), false)
})

test('apply_patch: indented headers and an indented End line inside a hunk are still judged', () => {
  const indented = '*** Begin Patch\n *** Add File: aidlc/reviews/r.md\n+x\n*** End Patch'
  assert.deepEqual(patchPaths(indented).add, ['aidlc/reviews/r.md'])
  assert.deepEqual(mapToolCall('apply_patch', { input: indented }, CWD, CWD), [{ tool_name: 'Write', tool_input: { file_path: abs('aidlc/reviews/r.md') } }])
  const hidden = [
    '*** Begin Patch',
    '*** Update File: src/a.ts',
    '@@',
    ' *** End Patch',
    '-x',
    '+y',
    '*** Add File: aidlc/reviews/review-9-design.md',
    '+sealed',
    '*** End Patch',
  ].join('\n')
  const paths = patchPaths(hidden)
  assert.deepEqual(paths.update, ['src/a.ts'])
  assert.deepEqual(paths.add, ['aidlc/reviews/review-9-design.md'], 'the op after an indented End line is read')
  const payloads = mapToolCall('apply_patch', { input: hidden }, CWD, CWD)
  assert.ok(payloads.some(p => p.tool_name === 'Write' && p.tool_input.file_path === abs('aidlc/reviews/review-9-design.md')))
  assert.ok(payloads.some(p => mightMatch(p)), 'the review write reaches the kit')
  // The heredoc wrapper the tool accepts.
  const wrapped = "<<'EOF'\n*** Begin Patch\n*** Delete File: aidlc/reviews/old.md\n*** End Patch\nEOF"
  assert.deepEqual(patchPaths(wrapped).remove, ['aidlc/reviews/old.md'])
  // Indented Update and Delete headers too.
  assert.deepEqual(patchPaths('*** Begin Patch\n\t*** Delete File: a.md\n  *** Update File: b.md\n@@\n-a\n+b\n*** End Patch').remove, ['a.md'])
})

test('apply_patch: a header path holding U+2028 or U+2029 is still read, so the review write reaches the kit', () => {
  const add = 'aidlc/reviews/a\u2028b.md'
  const update = 'aidlc/reviews/c\u2029d.md'
  const moved = 'aidlc/reviews/e\u2028f\u2029g.md'
  const remove = 'aidlc/reviews/h\u2029i.md'
  const input = [
    '*** Begin Patch',
    `*** Add File: ${add}`, '+sealed',
    `*** Update File: ${update}`, `*** Move to: ${moved}`, '@@', '-x', '+y',
    `*** Delete File: ${remove}`,
    '*** End Patch',
  ].join('\n')
  const paths = patchPaths(input)
  assert.equal(paths.ok, true)
  assert.deepEqual(paths.add, [add])
  assert.deepEqual(paths.update, [update])
  assert.deepEqual(paths.moveTo, [moved])
  assert.deepEqual(paths.remove, [remove])
  const payloads = mapToolCall('apply_patch', { input }, CWD, CWD)
  assert.deepEqual(payloads.map(p => p.tool_input.file_path), [abs(add), abs(update), abs(remove), abs(moved)])
  for (const payload of payloads) assert.equal(mightMatch(payload), true, payload.tool_input.file_path)
  // A header holding only the separator after the colon is no path.
  assert.equal(patchPaths('*** Begin Patch\n*** Add File: \u2028\n+x\n*** End Patch').ok, false)
})

test('apply_patch: U+0085 (NEL), which the tool trims as White_Space and JS trim does not, never hides a review write', () => {
  const review = abs('aidlc/reviews/a.md')
  const reaches = (input: string, tool: 'Write' | 'Edit', file = review): void => {
    const payloads = mapToolCall('apply_patch', { input }, CWD, CWD)
    const hit = payloads.find(p => p.tool_name === tool && p.tool_input.file_path === file)
    assert.ok(hit !== undefined, `${tool} ${JSON.stringify(file)} in ${JSON.stringify(payloads)}`)
    assert.equal(mightMatch(hit), true, 'the prefilter sends it to the kit')
    assert.ok(!payloads.some(p => p.tool_input.file_path === resolve(CWD)), 'judged as the patch, not as a write of the root')
  }
  // (a) NEL before the Begin line (the tool trims the whole patch and applies it).
  const a = '\u0085*** Begin Patch\n*** Add File: aidlc/reviews/a.md\n+x\n*** End Patch'
  assert.equal(patchPaths(a).ok, true)
  reaches(a, 'Write')
  // (b) NEL after the End line.
  const b = '*** Begin Patch\n*** Add File: aidlc/reviews/a.md\n+x\n*** End Patch\u0085'
  assert.equal(patchPaths(b).ok, true)
  reaches(b, 'Write')
  // (c) NEL in front of a header outside an update hunk (the tool trims it into a header).
  const c = '*** Begin Patch\n*** Add File: src/ok.ts\n+y\n\u0085*** Add File: aidlc/reviews/a.md\n+x\n*** End Patch'
  assert.deepEqual(patchPaths(c).add, ['src/ok.ts', 'aidlc/reviews/a.md'])
  reaches(c, 'Write')
  const update = '*** Begin Patch\n\u0085*** Update File: aidlc/reviews/a.md\n@@\n-x\n+y\n*** End Patch'
  reaches(update, 'Edit')
  reaches('*** Begin Patch\n\u0085\u0085*** Delete File: aidlc/reviews/a.md\n*** End Patch', 'Edit')
  // A path ending in NEL: the tool's spelling (trailing White_Space dropped) and the raw one are both judged.
  const tail = '*** Begin Patch\n*** Add File: aidlc/reviews/a.md\u0085\n+x\n*** End Patch'
  assert.deepEqual(patchPaths(tail).add, ['aidlc/reviews/a.md', 'aidlc/reviews/a.md\u0085'])
  reaches(tail, 'Write')
  reaches(tail, 'Write', abs('aidlc/reviews/a.md\u0085'))
  // Leading blanks of a path are kept by the tool: that spelling is judged next to the trimmed one.
  const lead = '*** Begin Patch\n*** Add File: \u0085aidlc/reviews/a.md\u0085 \n+x\n*** End Patch'
  assert.deepEqual(patchPaths(lead).add, ['aidlc/reviews/a.md', '\u0085aidlc/reviews/a.md', '\u0085aidlc/reviews/a.md\u0085'])
  reaches(lead, 'Write')
  // CRLF lines as the tool splits them; a header of blanks only is no path.
  reaches('*** Begin Patch\r\n*** Add File: aidlc/reviews/a.md\r\n+x\r\n*** End Patch\r\n', 'Write')
  assert.equal(patchPaths('*** Begin Patch\n*** Add File: \u0085\n+x\n*** End Patch').ok, false)
})

test('guard stdin carries the hook payload and read tools name their paths', () => {
  const stdin = JSON.parse(guardStdin('s1', CWD, { tool_name: 'Write', tool_input: { file_path: 'x' } })) as Record<string, unknown>
  assert.deepEqual(stdin, { session_id: 's1', cwd: CWD, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'x' } })
  assert.deepEqual(readPaths('read', { file_path: '.credentials.yaml' }, CWD), [abs('.credentials.yaml')])
  assert.deepEqual(readPaths('bash', { command: 'cat x' }, CWD), [])
})

// L1 w1 (reports/L1-aw1.md finding 9): the kit text for a shell line its glob reading could turn into a human-only command,
// as the kit guard really prints it on stderr (kit review/guards.py: the prefix, the denial, a line end).
const KIT_PREFIX = 'AIDLC policy denied this tool call: '
const KIT_SHELL_DENIAL = (pair: string): string => `${KIT_PREFIX}${KIT_SHELL_BARE(pair)}\n`
// Two more lines of the recorded run (model-trace.json): an everyday `run` in inline code and in an npm script call.
const RECORDED_RUN_PROBE = "$env:PROBE = @'\nconst e = require('./src/expenses.js');\nconst row = (c) => ({ month: '2024-01', category: 'Food', amountCents: c });\nconst run = (rows) => { try { return e.summarizeExpenses(rows); } catch (x) { return 'ERR: ' + x.message; } };\nconsole.log(run([row(1)]));\n'@\nnode -e $env:PROBE"
const RECORDED_NPM_RUN = 'npm run build *> $null'
/** The same text without the prefix (a second input: the host must read both). */
const KIT_SHELL_BARE = (pair: string): string => `\`${pair}\` names, or may expand to, a command that creates or seals a human approval, which an AI agent never runs. Ask the human to run the command themselves: \`! <the command>\` in Claude Code, or in their own terminal (ADR-008 decision 4). Text that only mentions such a command goes through the editor tools or a file, never a shell command line.`
const RECORDED_PROBE = 'node -e "console.log(JSON.stringify(e.formatSummary([{month:1}])))"'
const RECORDED_BLOCK = '$r = Get-Content out.json | ConvertFrom-Json\nif ($r.total -ne 3) { throw "bad total" }\n$r.items | ForEach-Object { $_.name }'

test('a shell denial with no human-only word in the line is unjudged and tells the model to use a script file', () => {
  // The prefilter sends the recorded probe to the kit, whose glob reading denies it.
  assert.ok(shellMayBeDenied(RECORDED_PROBE))
  for (const command of [RECORDED_PROBE, RECORDED_BLOCK]) {
    for (const tool_name of ['PowerShell', 'Bash'] as const) {
      // The real kit stderr, the same trimmed (as guardVerdict hands it on), and the bare text without the prefix.
      for (const kit of [KIT_SHELL_DENIAL('review approve'), KIT_SHELL_DENIAL('run approve').trim(), `${KIT_SHELL_BARE('review approve')}\n`]) {
        const read = shellDenial({ tool_name, tool_input: { command } }, kit)
        assert.deepEqual(read, { reason: UNJUDGED_SHELL_REASON, unjudged: true }, command)
      }
    }
  }
  assert.match(UNJUDGED_SHELL_REASON, /cannot judge inline code with brackets, braces or wildcards on a command line/u)
  assert.match(UNJUDGED_SHELL_REASON, /script file inside the workspace/u)
  // A role that writes no files (tester, reviewer) has a way forward too.
  assert.match(UNJUDGED_SHELL_REASON, /If your role writes no files, do not use inline code: run the project commands and test files with plain arguments \(npm test, node --test, node <file> <args>\) and report what you could not check, so a test author can add it\./u)
  assert.ok(!/claude|codex|anthropic|openai|deepseek|ADR-008|review approve/iu.test(UNJUDGED_SHELL_REASON))
})

test('everyday uses of run, review, answer and init in a denied line are unjudged, never a human-approval denial', () => {
  const lines = [
    RECORDED_RUN_PROBE,
    RECORDED_NPM_RUN,
    'npm run test -- --grep "[a-z]+"',
    'node -e "const answer = run(rows); console.log([answer])"',
    'node -e "const review = init([1]); console.log(review.answer, run)"',
    'npm run init -- --names "[a-z]*"',
  ]
  for (const command of lines) {
    for (const pair of ['review approve', 'run answer', 'review init']) {
      assert.deepEqual(shellDenial({ tool_name: 'PowerShell', tool_input: { command } }, KIT_SHELL_DENIAL(pair)), { reason: UNJUDGED_SHELL_REASON, unjudged: true }, command)
    }
  }
})

test('a shell denial that names a human-only command stays a human-approval denial, in neutral words', () => {
  const real = shellDenial({ tool_name: 'Bash', tool_input: { command: 'python -m aidlc review approve --task 3' } }, KIT_SHELL_DENIAL('review approve'))
  assert.equal(real?.unjudged, false)
  assert.match(real!.reason!, /^`review approve` creates or seals a human approval/u)
  assert.ok(!/claude|ADR-008/iu.test(real!.reason!))
  // The same without the kit prefix.
  assert.deepEqual(shellDenial({ tool_name: 'Bash', tool_input: { command: 'python -m aidlc review approve --task 3' } }, KIT_SHELL_BARE('review approve')), real)
  // Quotes and escapes are joined away the way the kit reads them.
  assert.equal(shellDenial({ tool_name: 'PowerShell', tool_input: { command: 'aidlc r"u"n ap`prove 4' } }, KIT_SHELL_DENIAL('run approve'))?.reason, humanCommandReason('run approve'))
  // The everyday action words make a human-approval denial only right after their command word.
  assert.deepEqual(shellDenial({ tool_name: 'Bash', tool_input: { command: 'aidlc run answer 7 yes' } }, KIT_SHELL_DENIAL('run answer')), { reason: humanCommandReason('run answer'), unjudged: false })
  assert.deepEqual(shellDenial({ tool_name: 'Bash', tool_input: { command: 'AIDLC Review Init --task 3' } }, KIT_SHELL_DENIAL('review init')), { reason: humanCommandReason('review init'), unjudged: false })
  // The command named through a wildcard, or an approval word written out away from its command word: the script-file advice, but a counted denial.
  for (const command of ['aidlc review appr*', 'aidlc rev[i]ew approve 3', 'aidlc run a?swer 7', 'aidlc review --task 3 approve', 'node -e "approve([1])"']) {
    assert.deepEqual(shellDenial({ tool_name: 'Bash', tool_input: { command } }, KIT_SHELL_DENIAL('review approve')), { reason: UNJUDGED_SHELL_REASON, unjudged: false }, command)
  }
  // A word that only holds a command word is not that word.
  assert.equal(shellDenial({ tool_name: 'Bash', tool_input: { command: 'node -e "runner.prune([1])"' } }, KIT_SHELL_DENIAL('run approve'))?.unjudged, true)
})

test('other kit denials keep the kit text: a write, another message, the brace bound', () => {
  assert.equal(shellDenial({ tool_name: 'Write', tool_input: { file_path: 'aidlc/reviews/r.md' } }, KIT_SHELL_DENIAL('review approve')), null)
  assert.equal(shellDenial({ tool_name: 'Bash', tool_input: { command: RECORDED_PROBE } }, `${KIT_PREFIX}Reviews are written by the review command.\n`), null)
  const bare = "this command's brace expansion is larger than the human-approval guard can judge, so it is denied (ADR-008 decision 4). Split it, or put it in a script file."
  for (const large of [`${KIT_PREFIX}${bare}\n`, bare]) {
    assert.deepEqual(shellDenial({ tool_name: 'Bash', tool_input: { command: 'echo {1..99999}{1..99999}' } }, large), { reason: null, unjudged: true })
    // A command word right before the unread brace group, or a written-out pair: a counted denial, kit text kept.
    assert.deepEqual(shellDenial({ tool_name: 'Bash', tool_input: { command: 'aidlc review {1..99999}{1..99999}' } }, large), { reason: null, unjudged: false })
    assert.deepEqual(shellDenial({ tool_name: 'Bash', tool_input: { command: 'aidlc review approve {1..99999}{1..99999}' } }, large), { reason: null, unjudged: false })
  }
})

test('L2-aw1: git writes in the shell are found, read-only git is not', () => {
  // The two recorded lines of the L2 run.
  assert.deepEqual(gitWrites('git add -A; git commit -m "Initial commit" | Out-String; git log --oneline -1'), ['add', 'commit'])
  assert.deepEqual(gitWrites('git checkout -b f/task-1-inventory-model'), ['checkout'])
  for (const line of ['git init', 'git -C C:/w commit -m x', '& "C:\\Program Files\\Git\\bin\\git.exe" add .', 'cd repo && git merge main', 'git branch feature-x', 'git switch -c t1',
    'git stash', 'git reset --hard', 'git rebase main', 'git tag v1', 'git config user.name bot', 'pwsh -Command "git add ."', "bash -c 'git commit -am wip'", 'GIT_AUTHOR_NAME=x git commit -m y']) {
    assert.ok(gitWrites(line).length > 0, line)
  }
  for (const line of ['git status', 'git diff --stat', 'git log --oneline -5', 'git show HEAD', 'git branch', 'git branch --show-current', 'git branch -a', 'git stash list',
    'git config --get user.name', 'git rev-parse HEAD', 'git tag', 'git tag -l', 'echo "git commit -m x"', "Write-Host 'run git add later'", 'node scripts/git-add.mjs', 'npm run commit-msg']) {
    assert.deepEqual(gitWrites(line), [], line)
  }
})

test('L2-aw1: a git write under a sandbox and any escalation for git are refused; full access keeps git writes', () => {
  const shell = (command: string) => mapToolCall('pwsh', { command }, CWD)
  assert.equal(gitDenial({ command: 'git add -A' }, shell('git add -A'), true), 'write')
  assert.equal(gitDenial({ command: 'git add -A' }, shell('git add -A'), false), null, 'full access: the sandbox is not in the way')
  assert.equal(gitDenial({ command: 'git status' }, shell('git status'), true), null)
  // Escalation asked for git (the sandbox hint followed word for word), in any mode.
  const escalated = { command: 'git commit -m "Task 1"', sandbox_permissions: 'danger-full-access', justification: 'commit' }
  assert.equal(gitDenial(escalated, shell(escalated.command), false), 'escalation')
  const repair = { command: 'icacls .git /grant Everyone:F /T', sandbox_permissions: 'danger-full-access', justification: 'repair' }
  assert.equal(gitDenial(repair, shell(repair.command), true), 'escalation')
  const hookWrite = { file_path: '.git/hooks/pre-commit', content: '#!/bin/sh', sandbox_permissions: 'danger-full-access', justification: 'hook' }
  assert.equal(gitDenial(hookWrite, mapToolCall('write', hookWrite, CWD), true), 'escalation')
  // Escalation for something else is left to the person.
  const install = { command: 'npm install', sandbox_permissions: 'danger-full-access', justification: 'network' }
  assert.equal(gitDenial(install, shell(install.command), true), null)
  // The reason names the task tool only for an agent that has it, and never invites escalation.
  assert.match(gitWriteReason(true), /aidlc_task_write \(op status starts the task branch, op commit commits\)/u)
  assert.doesNotMatch(gitWriteReason(false), /aidlc_task_write/u)
  for (const reason of [gitWriteReason(true), gitWriteReason(false)]) assert.match(reason, /Do not ask for full access/u)
})

test('L2-aw1: an approved status line is found in the forms documents use; Draft is not', () => {
  const hld = '# Inventory HLD\n\n**Status:** Approved\n**Owner:** team\n'
  assert.equal(approvesDocument(hld), true)
  for (const text of ['Status: Accepted', '- Status: approved', '| Status | Approved |', '---\nstatus: accepted\n---', '> **Status**: Approved']) assert.equal(approvesDocument(text), true, text)
  for (const text of ['**Status:** Draft', '**Status:** Draft | Approved | Superseded', 'The status is approved by a person later.', 'Status: Proposed']) assert.equal(approvesDocument(text), false, text)
  assert.match(SELF_APPROVAL_REASON, /Status: Draft/u)
})

test('L2-aw1: the texts a file tool call writes, per path', () => {
  assert.deepEqual(documentWrites('write', { file_path: 'docs/design/hld/H.md', content: 'x' }, CWD), [{ path: abs('docs/design/hld/H.md'), text: 'x', replaced: null, whole: true }])
  assert.deepEqual(documentWrites('edit', { file_path: 'a.md', old_string: 'Status: Draft', new_string: 'Status: Approved' }, CWD), [{ path: abs('a.md'), text: 'Status: Approved', replaced: 'Status: Draft', whole: false }])
  const patch = '*** Begin Patch\n*** Update File: docs/requirements/REQS.md\n@@\n-Status: Draft\n+Status: Approved\n*** Add File: docs/design/N.md\n+**Status:** Accepted\n*** End Patch'
  const writes = documentWrites('apply_patch', { input: patch }, CWD)
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[0], { path: abs('docs/requirements/REQS.md'), text: 'Status: Approved\n', replaced: 'Status: Draft\n', whole: false })
  assert.deepEqual(writes[1], { path: abs('docs/design/N.md'), text: '**Status:** Accepted\n', replaced: null, whole: true })
  assert.deepEqual(documentWrites('bash', { command: 'ls' }, CWD), [])
})
