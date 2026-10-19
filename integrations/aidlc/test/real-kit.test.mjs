/**
 * Runs the host plugin against a real AIDLC kit in a throwaway git repository: the dry run,
 * the install, status, the approval guard and the brief. Skipped unless AIDLC_KIT names an
 * installed kit, since the kit is not part of this repository.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../lib/host.js';
import { makeConfig, makeHost, until } from './harness.mjs';

const KIT = process.env.AIDLC_KIT;
const skip = KIT === undefined || !existsSync(join(KIT, 'aidlc', 'cli', '__main__.py')) ? 'set AIDLC_KIT to an installed AIDLC kit' : false;

test('the real kit: dry run, consented install, status, guard and brief', { skip, timeout: 600_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aidlc-real-'));
  const workspace = join(dir, 'repo');
  mkdirSync(workspace);
  spawnSync('git', ['init', '-q', workspace]);
  try {
    const host = makeHost({ workspace });
    apply(host.ctx, makeConfig({ kitPath: KIT }));
    const agent = host.makeAgent('real');

    const plan = await host.route('/api/aidlc/plan', { query: '?session=real' });
    assert.equal(plan.status, 200, JSON.stringify(plan.body));
    assert.ok(plan.body.plan.files.length > 50, `dry run lists the kit files (${plan.body.plan.files.length})`);
    assert.ok(plan.body.plan.files.some(f => f.path === 'aidlc/core/operating-card.md'));
    assert.deepEqual(readdirSync(workspace).filter(name => name !== '.git'), [], 'the dry run wrote nothing');

    const applied = await host.route('/api/aidlc/init', { method: 'POST', body: JSON.stringify({ session: 'real', confirm: 'install' }) });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.ok(existsSync(join(workspace, 'aidlc', 'aidlc.config.toml')));
    assert.ok(existsSync(join(workspace, 'AI_AGENT.md')), 'generic adapter installed');

    assert.equal((await host.command(agent, 'on')).kind, 'success');
    const status = agent.tools.find(t => t.name === 'aidlc_status');
    assert.ok(status);

    // The kit's own status, run the way the tool runs it.
    const statusRun = spawnSync('python', ['-I', '-S', '-B', '-X', 'utf8', join(KIT, 'aidlc', 'cli'), '--root', workspace, 'status', '--format', 'json'], { encoding: 'utf8' });
    assert.equal(statusRun.status, 0, statusRun.stderr);
    assert.equal(JSON.parse(statusRun.stdout).profile, 'minimal');

    const denied = await host.preExecute(agent, 'bash', { command: 'python aidlc/cli review approve --task 1 --gate design' });
    assert.equal(denied.decision.kind, 'deny');
    assert.match(denied.decision.reason, /AIDLC policy denied/);
    const record = await host.preExecute(agent, 'write', { file_path: 'aidlc/reviews/T1.md', content: '' });
    assert.equal(record.decision.kind, 'deny');
    // A relative path is judged where the tool resolves it: the calling agent's current directory.
    host.cd(agent, join(workspace, 'aidlc'));
    const fromSubdir = await host.preExecute(agent, 'write', { file_path: 'reviews/T1.md', content: '' });
    assert.equal(fromSubdir.decision.kind, 'deny', 'a review record written from a subfolder is still denied');
    host.cd(agent, workspace);
    const child = host.makeAgent('real-child', { parentSession: 'real' });
    host.cd(child, join(workspace, 'aidlc', 'reviews'));
    const fromChild = await host.preExecute(child, 'edit', { file_path: 'T1.md', old_string: 'a', new_string: 'b' });
    assert.equal(fromChild.decision.kind, 'deny', 'a subagent in another folder is judged from its own folder');
    const allowed = await host.preExecute(agent, 'bash', { command: 'git status' });
    assert.equal(allowed.nextCalled, true);
    assert.equal(agent.injected.length, 0, 'no fail-open warning against a working kit');

    const brief = await until(() => host.contexts[0].text({ agent }), 60_000);
    assert.match(brief, /AIDLC resume/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  }
});
