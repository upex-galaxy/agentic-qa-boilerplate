import type { Repo } from './fixture.ts';
import type { PullRef, RunManifestCheck, RunMeta, WorkflowRun, WorkflowRunEvent } from './run-evidence.ts';
import type { AgenticVerdict } from './verify.ts';

import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { loadContract, refReader } from './contract.ts';
import { makeRepo, projectYaml } from './fixture.ts';
import { patchId } from './patch-id.ts';
import { checkRunPayload, CI_CHECK, JUDGE, judgeRange, notRunnable, PLAN_SCHEMA, pushBase, REVIEW_CONTEXT, RUN_MANIFEST, RUN_SCHEMA, RUN_WORKFLOW, runContext, verifyRunEvidence } from './run-evidence.ts';

const EDD = resolve(import.meta.dir, '..', '..', 'edd.ts');
const WORKFLOWS = resolve(import.meta.dir, '..', '..', '..', '.github', 'workflows');

const repos: Repo[] = [];
function repo(): Repo {
  const r = makeRepo();
  repos.push(r);
  return r;
}
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

const CONTRACT = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: specs, kind: test-run, tool: bun, envs: [local], min_depth: standard, cmd: 'bun test {changed} --reporter=junit --reporter-outfile={out}/junit.xml' }
    - { id: smoke, kind: test-run, tool: playwright, envs: [staging], min_depth: standard, cmd: 'run-smoke {url}' }
  depth:
    default: none
    rules:
      - { paths: ['**/*.md'], depth: none }
      - { paths: ['tests/**'], depth: standard }
  human:
    paths: ['.github/workflows/**', 'scripts/edd.ts']
    keys: [evidence, git_strategy.policy]
`;

function run(cwd: string, args: string[]): { code: number, out: string, err: string } {
  const p = Bun.spawnSync(['bun', EDD, ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
}

describe('edd plan --json', () => {
  test('prints the base contract\'s required checks with the commands CI runs and whether it can run each', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CONTRACT) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('test: a spec', { 'tests/a.test.ts': '1\n' });
    const out = join(r.dir, '..', 'run', 'checks');
    const res = run(r.dir, ['plan', '--json', '--base', base, '--out', out]);
    expect(res.code).toBe(0);
    const plan = JSON.parse(res.out.trim()) as { schema: string, base: string, head: string, depth: string, patch_id: string, contract_digest: string, protected: string[], checks: { id: string, env: string, run: string | null, runnable: boolean, why: string | null }[] };
    expect(plan).toMatchObject({ schema: PLAN_SCHEMA, base, head, depth: 'standard', protected: ['main'] });
    expect(plan.patch_id).toMatch(/^[0-9a-f]{40}$/);
    expect(plan.contract_digest).toMatch(/^sha256:/);
    const specs = plan.checks.find(c => c.id === 'specs');
    expect(specs).toMatchObject({ env: 'local', runnable: true, why: null });
    expect(specs?.run).toBe(`bun test 'tests/a.test.ts' --reporter=junit --reporter-outfile=${join(out, 'specs', 'local')}/junit.xml`);
    expect(plan.checks.find(c => c.id === 'smoke')).toMatchObject({ env: 'staging', runnable: false, run: null });
  });

  test('a docs-only change plans no check', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CONTRACT) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.commit('docs: x', { 'README.md': 'x\n' });
    const res = run(r.dir, ['plan', '--json', '--base', base, '--out', join(r.dir, '..', 'run')]);
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out.trim())).toMatchObject({ depth: 'none', checks: [] });
  });
});

const RUN_CONTRACT = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: specs, kind: test-run, tool: bun, envs: [local], min_depth: standard, cmd: 'bun test --reporter=junit --reporter-outfile={out}/junit.xml' }
  depth:
    default: none
    rules:
      - { paths: ['**/*.md'], depth: none }
      - { paths: ['tests/**'], depth: standard }
  human:
    paths: ['.github/workflows/**', 'scripts/edd.ts', 'scripts/lib/edd/**']
    keys: [evidence, git_strategy.policy]
`;

const JUNIT_OK = '<testsuites><testsuite name="a" tests="2" failures="0" errors="0" skipped="0"><testcase name="one"/><testcase name="two"/></testsuite></testsuites>\n';

function change(files: Record<string, string> = { 'tests/a.test.ts': '1\n' }): { r: Repo, base: string, head: string, loaded: ReturnType<typeof loadContract> } {
  const r = repo();
  const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(RUN_CONTRACT) });
  const head = r.commit('test: change', files);
  return { r, base, head, loaded: loadContract(refReader(r.dir, base), base) };
}

interface ArtifactOpts { head: string, base: string, digest: string, run?: string, manifestHead?: string, patch?: string, checks?: RunManifestCheck[], junit?: string }

function artifact(r: Repo, o: ArtifactOpts): string {
  const dir = join(r.dir, '..', 'run');
  const out = join(dir, 'checks', 'specs', 'local');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'junit.xml'), o.junit ?? JUNIT_OK);
  writeFileSync(join(dir, RUN_MANIFEST), JSON.stringify({
    schema: RUN_SCHEMA,
    head_sha: o.manifestHead ?? o.head,
    base_sha: o.base,
    run_id: o.run ?? '42',
    run_attempt: '1',
    event: 'pull_request',
    plan: { patch_id: o.patch ?? patchId(r.dir, o.base, o.head), contract_digest: o.digest },
    checks: o.checks ?? [{ id: 'specs', env: 'local', exit: 0 }],
  }));
  return dir;
}

function meta(head: string, path = RUN_WORKFLOW): RunMeta {
  return { id: '42', attempt: 1, path, event: 'pull_request', headSha: head };
}

describe('verifyRunEvidence', () => {
  test('a run whose junit passes every required check passes, judged by the judge, not by the run', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.problems).toEqual([]);
    expect(v).toMatchObject({ ok: true, source: 'ci-run', depth: 'standard', required: ['specs'], patchId: patchId(r.dir, base, head) });
    expect(v.checks).toHaveLength(1);
    expect(v.checks[0]).toMatchObject({ id: 'specs', env: 'local', verdict: 'pass', verdict_by: JUDGE });
    expect(v.checks[0].artifacts.map(a => a.path)).toEqual(['junit.xml']);
    expect(v.checks[0].claim).toContain('2 tests, 0 failures');
  });

  test('a docs-only change needs no run artifact', () => {
    const { r, base, head, loaded } = change({ 'README.md': 'x\n' });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    expect(v).toMatchObject({ ok: true, depth: 'none', required: [], problems: [] });
  });

  test('a required check with no artifact fails', () => {
    const { r, base, head, loaded } = change();
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('left no artifact');
  });

  test('a required check the run did not list fails', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest, checks: [] });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('specs/local: run-manifest.json lists no run of this check');
  });

  test('junit with a failure fails, and so does a non-zero exit', () => {
    const { r, base, head, loaded } = change();
    const junit = '<testsuites><testsuite name="a" tests="1"><testcase name="one"><failure message="no"/></testcase></testsuite></testsuites>\n';
    const dir = artifact(r, { head, base, digest: loaded.digest, junit, checks: [{ id: 'specs', env: 'local', exit: 1 }] });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('1 failure(s)');
    expect(v.problems.join('\n')).toContain('its command exited 1');
    expect(v.checks[0].verdict).toBe('fail');
  });

  test('zero tests fail without allow_empty', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest, junit: '<testsuites><testsuite name="a" tests="0"></testsuite></testsuites>\n' });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('reports no test run');
  });

  test('a manifest of another head or run fails', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest, manifestHead: base, run: '7' });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain(`names head ${base.slice(0, 12)}`);
    expect(v.problems.join('\n')).toContain('names run 7');
  });

  test('a run that measured another patch id fails', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest, patch: 'f'.repeat(40) });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain(`the run measured patch id ${'f'.repeat(40)}`);
  });

  test('a run planned against another contract fails', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: 'sha256:0' });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('the run planned against contract sha256:0');
  });

  test('a run from another workflow path is refused', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head, '.github/workflows/mine.yml') });
    expect(v.ok).toBe(false);
    expect(v.problems).toEqual([`the run came from .github/workflows/mine.yml, not ${RUN_WORKFLOW}: only that workflow's runs are judged`]);
  });

  test('a symbolic link in the artifact is refused', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest });
    symlinkSync('/etc/hosts', join(dir, 'checks', 'specs', 'local', 'other.xml'));
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('symbolic links (checks/specs/local/other.xml)');
  });

  test('a change to the runner\'s own files needs the review status on top of a passing run', () => {
    const { r, base, head, loaded } = change({ 'scripts/edd.ts': 'changed\n' });
    const dir = artifact(r, { head, base, digest: loaded.digest });
    const absent = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(absent.runnerFiles).toEqual(['scripts/edd.ts']);
    expect(absent.ok).toBe(false);
    expect(absent.problems.join('\n')).toContain(`no ${REVIEW_CONTEXT} success (it reads absent)`);
    const reviewed = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head), review: () => 'success' });
    expect(reviewed.problems).toEqual([]);
    expect(reviewed.ok).toBe(true);
  });
});

describe('judgeRange', () => {
  const legacy = (): AgenticVerdict => ({ ok: true, required: ['specs'], depth: 'standard', depthReasons: [], patchId: 'p', evidenceCommit: 'e', signature: 'valid', signer: 'SHA256:x', checks: [], problems: [] });

  test('a range that holds a signed evidence commit is judged by the legacy path', () => {
    const { r, base, loaded } = change();
    const head = r.commit('test(evidence): attest 0000000 standard');
    const v = judgeRange({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), legacy });
    expect(v).toMatchObject({ ok: true, source: 'evidence-commit', evidenceCommit: 'e', signature: 'valid' });
  });

  test('a range with no evidence commit is judged from the run', () => {
    const { r, base, head, loaded } = change();
    const v = judgeRange({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), legacy });
    expect(v).toMatchObject({ ok: false, source: 'ci-run' });
  });
});

describe('notRunnable', () => {
  test('the CI run takes local test-run and screenshots checks that declare a cmd', () => {
    const base = { id: 'x', tool: null, min_depth: 'standard' as const };
    expect(notRunnable({ ...base, kind: 'test-run', envs: ['local'], cmd: 'bun test' }, 'local')).toBeNull();
    expect(notRunnable({ ...base, kind: 'test-run', envs: ['staging'], cmd: 'bun test' }, 'staging')).toContain('deployment');
    expect(notRunnable({ ...base, kind: 'api-calls', envs: ['local'] }, 'local')).toContain('not attestable by a tool');
    expect(notRunnable({ ...base, kind: 'screenshots', envs: ['local'] }, 'local')).toContain('no cmd');
  });
});

const SHA = 'a'.repeat(40);
const pr = (n: number, head = SHA): PullRef => ({ number: n, base: { ref: 'main', sha: 'b'.repeat(40) }, head: { sha: head } });
const event = (wr: WorkflowRun): WorkflowRunEvent => ({ workflow_run: { id: 42, run_attempt: 1, path: RUN_WORKFLOW, event: 'pull_request', head_sha: SHA, conclusion: 'success', pull_requests: [], ...wr }, repository: { full_name: 'o/r', default_branch: 'main' } });

describe('runContext', () => {
  test('a pull request run names its PR through workflow_run.pull_requests', () => {
    const ctx = runContext(event({ pull_requests: [pr(9)] }), null);
    expect(ctx).toMatchObject({ kind: 'judge', event: 'pull_request', head: SHA, pr: { number: 9 }, run: { id: '42', attempt: 1, path: RUN_WORKFLOW } });
  });

  test('a fork run with empty pull_requests is mapped to its PR through the host', () => {
    const ctx = runContext(event({}), () => [pr(3, 'c'.repeat(40)), pr(5)]);
    expect(ctx).toMatchObject({ kind: 'judge', event: 'pull_request', pr: { number: 5 } });
    expect(ctx.kind === 'judge' ? ctx.note : '').toContain('pulls API');
  });

  test('a fork run with no host to map it is refused', () => {
    expect(runContext(event({}), null).kind).toBe('refuse');
  });

  test('a push run is judged as a push, a rerun keeps its attempt', () => {
    expect(runContext(event({ event: 'push', head_branch: 'main', run_attempt: 2 }), null)).toMatchObject({ kind: 'judge', event: 'push', branch: 'main', run: { attempt: 2 } });
  });

  test('a run of another workflow file with the same name is refused, a cancelled run is skipped', () => {
    expect(runContext(event({ path: '.github/workflows/fake.yml', pull_requests: [pr(9)] }), null).kind).toBe('refuse');
    expect(runContext(event({ conclusion: 'cancelled', pull_requests: [pr(9)] }), null).kind).toBe('skip');
    expect(runContext(event({ event: 'schedule' }), null).kind).toBe('skip');
  });
});

describe('pushBase', () => {
  test('the base the run reported is used only when it is an ancestor of the head', () => {
    const { r, base, head } = change();
    expect(pushBase(r.dir, head, base).base).toBe(base);
    const side = r.commit('chore: later');
    expect(pushBase(r.dir, head, side).base).toBe(base);
    expect(pushBase(r.dir, head, null).why).toContain('first parent');
  });
});

describe('checkRunPayload', () => {
  test('posts the shadow name on the head with the run, patch id and problems in the output', () => {
    const { r, base, head, loaded } = change();
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    const body = checkRunPayload({ name: CI_CHECK, head, base, verdict: v, digest: loaded.digest, contractFrom: base, recordSha256: 'r', notes: ['push base: x'] });
    expect(body).toMatchObject({ name: 'edd/evidence (ci)', head_sha: head, status: 'completed', conclusion: 'failure', external_id: 'edd-run:42:1' });
    expect(body.output.summary).toContain(`patch id: ${v.patchId}`);
    expect(body.output.summary).toContain('run: 42 attempt 1');
    expect(body.output.summary).toContain('left no artifact');
    expect(body.output.text).toContain('push base: x');
  });
});

describe('edd verify --ci --run', () => {
  test('judges a workflow_run of EDD Run from its artifact and, with no token, says the check was not posted', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest });
    const path = join(r.dir, '..', 'event.json');
    writeFileSync(path, JSON.stringify({ workflow_run: { id: 42, run_attempt: 1, path: RUN_WORKFLOW, event: 'pull_request', head_sha: head, conclusion: 'success', pull_requests: [{ number: 7, base: { ref: 'main', sha: base }, head: { sha: head } }] }, repository: { full_name: 'o/r', default_branch: 'main' } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci', '--run', dir], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: path, GITHUB_SHA: base, GH_TOKEN: '', GITHUB_STEP_SUMMARY: '' } });
    const out = `${p.stdout.toString()}${p.stderr.toString()}`;
    expect(out).toContain(`edd judge: PASS ${head.slice(0, 12)} at depth standard, source ci-run, required [specs]`);
    expect(out).toContain('edd/evidence (ci) (success) was not posted');
    expect(p.exitCode).toBe(0);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8')) as { result: string, agentic: { source: string, run: { id: string } } };
    expect(rec).toMatchObject({ result: 'pass', agentic: { source: 'ci-run', run: { id: '42' } } });
  });
});

interface Step { uses?: string, run?: string, with?: Record<string, unknown> }
interface Job { name?: string, permissions?: Record<string, string>, steps?: Step[] }
interface Workflow { on?: Record<string, unknown>, permissions?: unknown, jobs?: Record<string, Job> }

function workflow(name: string): Workflow {
  return parseYaml(readFileSync(join(WORKFLOWS, name), 'utf8')) as Workflow;
}

describe('the run and judge workflows', () => {
  const run = workflow('edd-run.yml');
  const judge = workflow('edd-judge.yml');
  const jobs = (w: Workflow): Job[] => Object.values(w.jobs ?? {});
  const steps = (w: Workflow): Step[] => jobs(w).flatMap(j => j.steps ?? []);

  test('no job of either takes the bare required name edd/evidence', () => {
    for (const j of [...jobs(run), ...jobs(judge)]) { expect(j.name).not.toBe('edd/evidence'); }
  });

  test('the judge runs on workflow_run of EDD Run only, never checks out a ref, and interpolates nothing into run', () => {
    expect(Object.keys(judge.on ?? {})).toEqual(['workflow_run']);
    expect(judge.permissions).toEqual({});
    for (const s of steps(judge)) {
      if (s.uses?.startsWith('actions/checkout@')) { expect(s.with?.ref).toBeUndefined(); }
      expect(s.run ?? '').not.toContain('${{');
    }
  });

  test('the run job holds a read-only token and no secret', () => {
    expect(run.permissions).toEqual({});
    expect(jobs(run).map(j => j.permissions)).toEqual([{ contents: 'read' }]);
    expect(readFileSync(join(WORKFLOWS, 'edd-run.yml'), 'utf8')).not.toContain('secrets.');
    for (const s of steps(run)) { expect(s.run ?? '').not.toContain('${{'); }
  });

  test('every action is pinned to a full commit sha', () => {
    for (const s of [...steps(run), ...steps(judge)].filter(x => x.uses)) { expect(s.uses).toMatch(/@[0-9a-f]{40}$/); }
  });
});
