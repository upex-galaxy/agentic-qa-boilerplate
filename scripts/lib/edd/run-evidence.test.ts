import type { AttestedCheck } from './attest.ts';
import type { Repo } from './fixture.ts';
import type { BaseTip, ListedCheckRun, PullRef, RunKey, RunManifestCheck, RunMeta, RunState, SignedNeed, StaticBinding, StaticRun, WorkflowRun, WorkflowRunEvent } from './run-evidence.ts';
import type { AgenticVerdict } from './verify.ts';

import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { AGENTIC_SCHEMA, evidenceMessage } from './attest.ts';
import { ContractError, fromStaticIds, fromStaticProblems, loadContract, refReader } from './contract.ts';
import { makeRepo, projectYaml } from './fixture.ts';
import { patchId } from './patch-id.ts';
import { renderReady } from './record.ts';
import { ADVISORY_CHECK, appCheckPoster, artifactLimitProblem, BASE_MOVED, checkRunPayload, CI_CHECK, CI_DEPLOYED_ENVS, CI_PUSH_CHECK, ciEnvs, editOnlyRun, everyJobSkipped, expectedJudgeApp, FULL_RUN, fullRunMatches, inProgressPayload, JUDGE, JUDGE_APP_ENV, JUDGE_CLIENT_ENV, JUDGE_DONE_ENV, JUDGE_IDENTITY_ENV, JUDGE_TOKEN_ENV, judgedBase, judgedRef, judgeIdentity, judgeRange, judgesNothingVia, judgeVariablesFromEnv, judgeVariablesProblem, LEGACY_CHECK, legacyComment, newerJudgement, NO_CHANGED_TESTS, NOT_FORGERY_PROOF, notRunnable, noVerdictAction, pagedList, PLAN_SCHEMA, protectedBaseTips, pullsToJudge, pushBase, pushJudged, readStaticRun, recordAttestation, refusalPayload, repostProblem, reviewReason, RUN_MANIFEST, RUN_SCHEMA, RUN_WORKFLOW, runAndJudgeFinished, runContext, runnerFilesChanged, STATIC_WORKFLOW, verifyRunEvidence } from './run-evidence.ts';
import { verifyAgentic } from './verify.ts';

const EDD = resolve(import.meta.dir, '..', '..', 'edd.ts');
const WORKFLOWS = resolve(import.meta.dir, '..', '..', '..', '.github', 'workflows');
const ghx = (e: string): string => `\${{ ${e} }}`;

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

  test('a change to the runner\'s own files is marked for the skill-required review and no status gates it', () => {
    const { r, base, head, loaded } = change({ 'scripts/edd.ts': 'changed\n' });
    const dir = artifact(r, { head, base, digest: loaded.digest });
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head) });
    expect(v.runnerFiles).toEqual(['scripts/edd.ts']);
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.review).toContain('the change edits the CI runner\'s own files (scripts/edd.ts)');
    expect(v.problems.join('\n')).not.toContain('edd/review');
    const body = checkRunPayload({ name: CI_CHECK, head, base, baseRef: 'main', verdict: v, digest: loaded.digest, contractFrom: base, recordSha256: 'r', notes: [] });
    expect(body.conclusion).toBe('success');
    expect(body.output.summary).toContain('- review: required by the delivery skill before merge');
  });

  test('the review is marked from depth standard up, and not for a docs-only change', () => {
    expect(reviewReason('standard', [])).toBe('required by the delivery skill before merge: depth standard');
    expect(reviewReason('deep', [])).toContain('depth deep');
    expect(reviewReason('light', [])).toBeNull();
    expect(reviewReason('none', ['package.json'])).toContain('(package.json)');
    const { r, base, head, loaded } = change({ 'README.md': 'x\n' });
    expect(verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) }).review).toBeNull();
  });

  test('the judge workflow reads no commit status, so no edd/review status can gate it', () => {
    const text = readFileSync(join(WORKFLOWS, 'edd-judge.yml'), 'utf8');
    expect(text).not.toContain('statuses:');
    expect(readFileSync(EDD, 'utf8')).not.toContain('edd/review');
  });
});

describe('judgeRange: split coverage, CI for what it can run, a signed commit only for the rest', () => {
  const signedOk = (): AgenticVerdict => ({ ok: true, required: ['specs'], depth: 'standard', depthReasons: [], patchId: 'p', evidenceCommit: 'e', signature: 'valid', signer: 'SHA256:x', checks: [], problems: [] });

  test('a signed evidence commit never stands in for a check CI can run, even when the run left no artifact', () => {
    const { r, base, loaded } = change();
    const head = r.commit('test(evidence): attest 0000000 standard');
    let asked = 0;
    const counted = (): AgenticVerdict => {
      asked++;
      return signedOk();
    };
    const v = judgeRange({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), signed: counted });
    expect(asked).toBe(0);
    expect(v).toMatchObject({ ok: false, source: 'ci-run', fromSigned: [] });
    expect(v.problems.join('\n')).toContain('left no artifact');
    expect(v.depthReasons.join('\n')).toContain('never stands in for a check CI can run');
  });

  test('a passing CI run wins over a signed evidence commit in the range', () => {
    const { r, base, loaded } = change();
    const head = r.commit('test(evidence): attest 0000000 standard');
    const dir = artifact(r, { head, base, digest: loaded.digest });
    expect(judgeRange({ cwd: r.dir, base, head, loaded, dir, run: meta(head), signed: signedOk })).toMatchObject({ ok: true, source: 'ci-run', fromCi: ['specs/local'], fromSigned: [] });
  });

  test('a range with no evidence commit is judged from the run', () => {
    const { r, base, head, loaded } = change();
    const v = judgeRange({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), signed: signedOk });
    expect(v).toMatchObject({ ok: false, source: 'ci-run' });
  });
});

describe('split coverage with a check CI cannot run', () => {
  const SPLIT = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: specs, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: ['tests/**'], cmd: 'bun test --reporter=junit --reporter-outfile={out}/junit.xml' }
    - { id: screens, kind: screenshots, tool: playwright-cli, envs: [local], min_depth: light, paths: ['**/*.css'] }
  depth:
    default: none
    rules:
      - { paths: ['**/*.md'], depth: none }
      - { paths: ['**/*.css'], depth: light }
      - { paths: ['tests/**'], depth: standard }
  human:
    paths: ['.github/workflows/**']
    keys: [evidence]
`;
  const VALID = (): { signature: 'valid', signer: string } => ({ signature: 'valid', signer: 'SHA256:test' });
  const passOf = (id: string, env = 'local'): AttestedCheck => ({ id, verdict: 'pass', verdict_by: 'tester-1', env, artifacts: [{ path: 'a.png', sha256: 'x', bytes: 1 }] });

  function splitChange(files: Record<string, string>): { r: Repo, base: string, loaded: ReturnType<typeof loadContract> } {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(SPLIT), 'README.md': 'x\n' });
    r.commit('feat: change\n\nWorktree: primary\nSession: author-7', files);
    return { r, base, loaded: loadContract(refReader(r.dir, base), base) };
  }

  function attestSigned(r: Repo, base: string, depth: string, digest: string, checks: AttestedCheck[]): string {
    const subject = r.git('rev-parse', 'HEAD');
    const msg = evidenceMessage({ schema: AGENTIC_SCHEMA, subject, patch_id: patchId(r.dir, base, subject), depth: depth as 'light', contract_digest: digest, checks }, 'primary', 'tester-1');
    const file = join(r.dir, '..', 'MSG');
    writeFileSync(file, msg);
    r.git('commit', '-q', '--allow-empty', '-F', file);
    return r.git('rev-parse', 'HEAD');
  }

  const signedBy = (r: Repo, base: string, head: string, loaded: ReturnType<typeof loadContract>) => (cover: SignedNeed[]): AgenticVerdict => verifyAgentic({ cwd: r.dir, base, head, loaded, allowedSigners: null, signatureOf: VALID, cover });

  test('a CSS-only change needs only the signed part: no CI artifact, the signed commit covers screens', () => {
    const { r, base, loaded } = splitChange({ 'app/site.css': 'a{}\n' });
    const ciOnly = verifyRunEvidence({ cwd: r.dir, base, head: r.git('rev-parse', 'HEAD'), loaded, dir: null, run: meta(r.git('rev-parse', 'HEAD')) });
    expect(ciOnly).toMatchObject({ ok: false, fromCi: [], fromSigned: ['screens/local'] });
    expect(ciOnly.problems).toEqual([expect.stringContaining('screens/local: the contract declares no cmd')]);
    const head = attestSigned(r, base, 'light', loaded.digest, [passOf('screens')]);
    let cover: string[] = [];
    const recorded = (c: SignedNeed[]): AgenticVerdict => {
      cover = c.map(n => `${n.check.id}/${n.env}`);
      return signedBy(r, base, head, loaded)(c);
    };
    const v = judgeRange({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), signed: recorded });
    expect(cover).toEqual(['screens/local']);
    expect(v.problems).toEqual([]);
    expect(v).toMatchObject({ ok: true, source: 'ci-run+evidence-commit', fromCi: [], fromSigned: ['screens/local'], evidenceCommit: head });
    const text = checkRunPayload({ name: CI_CHECK, head, base, baseRef: 'main', verdict: v, digest: loaded.digest, contractFrom: base, recordSha256: 'x', notes: [] }).output.summary;
    expect(text).toContain('- from CI: none');
    expect(text).toContain('- from the signed evidence commit: screens/local');
  });

  test('a mixed change needs both parts: the signed commit alone fails, CI alone fails, both pass', () => {
    const { r, base, loaded } = splitChange({ 'app/site.css': 'a{}\n', 'tests/a.test.ts': '1\n' });
    const code = r.git('rev-parse', 'HEAD');
    const dir = artifact(r, { head: code, base, digest: loaded.digest });
    const ciAlone = judgeRange({ cwd: r.dir, base, head: code, loaded, dir, run: meta(code), signed: signedBy(r, base, code, loaded) });
    expect(ciAlone.ok).toBe(false);
    expect(ciAlone.fromCi).toEqual(['specs/local']);
    expect(ciAlone.problems).toEqual([expect.stringContaining('screens/local')]);
    const head = attestSigned(r, base, 'standard', loaded.digest, [passOf('screens')]);
    const signedAlone = judgeRange({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), signed: signedBy(r, base, head, loaded) });
    expect(signedAlone.ok).toBe(false);
    expect(signedAlone.problems.join('\n')).toContain('requires specs and the run 42 left no artifact');
    const both = artifact(r, { head, base, digest: loaded.digest });
    const v = judgeRange({ cwd: r.dir, base, head, loaded, dir: both, run: meta(head), signed: signedBy(r, base, head, loaded) });
    expect(v.problems).toEqual([]);
    expect(v).toMatchObject({ ok: true, source: 'ci-run+evidence-commit', fromCi: ['specs/local'], fromSigned: ['screens/local'] });
  });

  test('a signed commit that attests a check CI can run is refused for it: CI must still cover specs', () => {
    const { r, base, loaded } = splitChange({ 'app/site.css': 'a{}\n', 'tests/a.test.ts': '1\n' });
    const head = attestSigned(r, base, 'standard', loaded.digest, [passOf('screens'), passOf('specs')]);
    const failing = artifact(r, { head, base, digest: loaded.digest, checks: [{ id: 'specs', env: 'local', exit: 1 }] });
    const v = judgeRange({ cwd: r.dir, base, head, loaded, dir: failing, run: meta(head), signed: signedBy(r, base, head, loaded) });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('specs/local: its command exited 1');
    expect(v.depthReasons.join('\n')).toContain('also attests specs/local: ignored');
    expect(v.checks.filter(c => c.id === 'specs').map(c => c.verdict_by)).toEqual([JUDGE]);
  });
});

describe('the legacy sticky comment', () => {
  test('says it is a legacy check that no ruleset requires, and keeps the marker it is found by', () => {
    const md = '<!-- edd-evidence -->\n## Evidence\n\n**Result: FAIL** for x';
    const out = legacyComment(md);
    expect(out.startsWith('<!-- edd-evidence -->\n## Evidence (legacy check, not required)')).toBe(true);
    expect(out).toContain(`\`${LEGACY_CHECK}\`, which no ruleset requires`);
    expect(out).toContain(`The required \`${CI_CHECK}\` is posted by the judge`);
    expect(out).toContain('**Result: FAIL** for x');
  });

  test('the ready refresh keeps the marker, so it replaces the old sticky comment in place, and points to the judge', () => {
    const md = renderReady({ threads_open: 0, bot_review: 'n/a', assignee: true, tracker_link: true, title_ok: true }, CI_CHECK);
    expect(md.startsWith('<!-- edd-evidence -->\n## Ready\n')).toBe(true);
    expect(md).toContain('Ready: threads open 0, bot review n/a, assignee yes, tracker link yes, title ok.');
    expect(md).toContain(`The required \`${CI_CHECK}\` comes from the judge`);
    expect(readFileSync(join(WORKFLOWS, 'evidence.yml'), 'utf8')).not.toContain(LEGACY_CHECK);
  });

  test('edd verify --ci --ready judges nothing: it prints the ready snapshot and exits 0', () => {
    const { r, base, head } = change();
    const path = join(r.dir, '..', 'pr-event.json');
    writeFileSync(path, JSON.stringify({ pull_request: { number: 7, title: 'feat: x', body: '', assignees: [], base: { sha: base, ref: 'main' }, head: { sha: head, ref: 'feat/x' } }, repository: { full_name: 'o/r' } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci', '--ready'], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_EVENT_PATH: path, GITHUB_SHA: base, GH_TOKEN: '', GITHUB_STEP_SUMMARY: '' } });
    const out = `${p.stdout.toString()}${p.stderr.toString()}`;
    expect(p.exitCode).toBe(0);
    expect(out).toContain('edd ready: pull request #7: Ready: threads open');
    expect(out).not.toContain('PASS');
    expect(out).not.toContain('FAIL');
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

  test('a deployed env is CI-runnable only where the check names it as ci_env and the run workflow serves it', () => {
    const base = { id: 'x', tool: null, min_depth: 'standard' as const, kind: 'test-run', cmd: 'bun test' };
    expect(CI_DEPLOYED_ENVS).toEqual(['staging']);
    expect(notRunnable({ ...base, envs: ['local', 'staging'], ci_env: 'staging' }, 'staging')).toBeNull();
    expect(notRunnable({ ...base, envs: ['local', 'staging'] }, 'staging')).toContain('does not reach yet');
    expect(notRunnable({ ...base, envs: ['local', 'production'], ci_env: 'production' }, 'production')).toContain('runs checks against staging only');
    expect(notRunnable({ ...base, kind: 'api-calls', envs: ['staging'], ci_env: 'staging' }, 'staging')).toContain('not attestable by a tool');
  });
});

describe('ciEnvs', () => {
  const base = { id: 'x', tool: null, min_depth: 'standard' as const, kind: 'test-run', cmd: 'bun test' };

  test('without ci_env the CI run picks local when the check names it, every env at deep', () => {
    expect(ciEnvs({ ...base, envs: ['local', 'staging'] }, false)).toEqual(['local']);
    expect(ciEnvs({ ...base, envs: ['staging'] }, false)).toEqual(['staging']);
    expect(ciEnvs({ ...base, envs: ['local', 'staging'] }, true)).toEqual(['local', 'staging']);
  });

  test('a ci_env is the one env the CI run executes, at every depth, so local stops being picked', () => {
    expect(ciEnvs({ ...base, envs: ['local', 'staging'], ci_env: 'staging' }, false)).toEqual(['staging']);
    expect(ciEnvs({ ...base, envs: ['local', 'staging'], ci_env: 'staging' }, true)).toEqual(['staging']);
  });
});

const SHA = 'a'.repeat(40);
const pr = (n: number, head = SHA): PullRef => ({ number: n, base: { ref: 'main', sha: 'b'.repeat(40) }, head: { sha: head } });
const event = (wr: WorkflowRun): WorkflowRunEvent => ({ workflow_run: { id: 42, run_attempt: 1, path: RUN_WORKFLOW, event: 'pull_request', head_sha: SHA, conclusion: 'success', pull_requests: [], ...wr }, repository: { full_name: 'o/r', default_branch: 'main' } });

describe('runContext', () => {
  test('a pull request run names its PR through workflow_run.pull_requests', () => {
    const ctx = runContext(event({ pull_requests: [pr(9)] }), null);
    expect(ctx).toMatchObject({ kind: 'judge', event: 'pull_request', head: SHA, prs: [{ number: 9 }], run: { id: '42', attempt: 1, path: RUN_WORKFLOW } });
  });

  test('a fork run with empty pull_requests is mapped to its PR through the host', () => {
    const ctx = runContext(event({}), () => [pr(3, 'c'.repeat(40)), pr(5)]);
    expect(ctx).toMatchObject({ kind: 'judge', event: 'pull_request', prs: [{ number: 5 }] });
    expect(ctx.kind === 'judge' ? ctx.note : '').toContain('pulls API');
  });

  test('every open pull request with the head is listed, from workflow_run.pull_requests and the pulls API together', () => {
    const intoX: PullRef = { number: 4, base: { ref: 'x', sha: 'c'.repeat(40) }, head: { sha: SHA } };
    const ctx = runContext(event({ pull_requests: [pr(9)] }), () => [pr(9), intoX, pr(2, 'd'.repeat(40))]);
    expect(ctx.kind === 'judge' && ctx.event === 'pull_request' ? ctx.prs.map(p => p.number) : []).toEqual([4, 9]);
  });

  test('an unreadable pulls API is refused even when workflow_run names a pull request, so no same-head pull request is missed', () => {
    expect(runContext(event({ pull_requests: [pr(9)] }), () => null).kind).toBe('refuse');
  });

  test('a fork run with no host to map it is refused', () => {
    expect(runContext(event({}), null).kind).toBe('refuse');
  });

  test('a push run is judged as a push, a rerun keeps its attempt', () => {
    expect(runContext(event({ event: 'push', head_branch: 'main', run_attempt: 2 }), null)).toMatchObject({ kind: 'judge', event: 'push', branch: 'main', run: { attempt: 2 } });
  });

  test('a run of another workflow file with the same name is refused, a run of another event is skipped', () => {
    expect(runContext(event({ path: '.github/workflows/fake.yml', pull_requests: [pr(9)] }), null).kind).toBe('refuse');
    expect(runContext(event({ event: 'schedule' }), null).kind).toBe('skip');
  });

  test('a cancelled, timed-out or skipped run is never skipped silently: it is a judgement that ended without a verdict', () => {
    for (const conclusion of ['cancelled', 'timed_out', 'skipped']) {
      const ctx = runContext(event({ conclusion, pull_requests: [pr(9)] }), null);
      expect(ctx).toMatchObject({ kind: 'judge', event: 'pull_request', prs: [{ number: 9 }] });
      expect(ctx.kind === 'judge' ? ctx.ended : null).toContain(`ended ${conclusion} without a verdict`);
    }
    expect(runContext(event({ conclusion: 'cancelled', event: 'push', head_branch: 'main' }), null)).toMatchObject({ kind: 'judge', event: 'push', ended: expect.stringContaining('cancelled') });
    expect(runContext(event({ conclusion: 'success', pull_requests: [pr(9)] }), null)).toMatchObject({ ended: null });
    expect(runContext(event({ conclusion: null, pull_requests: [pr(9)] }), null)).toMatchObject({ ended: null });
  });
});

describe('pullsToJudge: edd/evidence belongs to the head, judged against the current tip of every protected base branch', () => {
  const XTIP = 'c'.repeat(40);
  const MAIN = 'b'.repeat(40);
  const STAGING = 'e'.repeat(40);
  const OLD = 'f'.repeat(40);
  const tips: Record<string, string> = { x: XTIP, main: MAIN, staging: STAGING };
  const tipOf = (ref: string): string | null => tips[ref] ?? null;
  const intoX: PullRef = { number: 4, base: { ref: 'x', sha: XTIP }, head: { sha: SHA } };
  const intoMain: PullRef = { number: 5, base: { ref: 'main', sha: MAIN }, head: { sha: SHA } };
  const intoStaging: PullRef = { number: 6, base: { ref: 'staging', sha: STAGING }, head: { sha: SHA } };

  test('same head into an unprotected x and into main: the run of the x pull request never judges main, and is advisory only', () => {
    const j = pullsToJudge([intoX, intoMain], ['main'], XTIP, tipOf);
    expect(j.groups).toEqual([]);
    expect(j.advisory).toEqual([intoX]);
    expect(j.problems).toEqual([]);
    expect(j.notes.join('\n')).toContain(ADVISORY_CHECK);
  });

  test('the run of the main pull request judges main against its current tip and leaves x out of it', () => {
    const j = pullsToJudge([intoX, intoMain], ['main'], MAIN, tipOf);
    expect(j.groups).toEqual([{ ref: 'main', tip: MAIN, prs: [intoMain] }]);
    expect(j.advisory).toEqual([]);
    expect(j.problems).toEqual([]);
  });

  test('the re-run order changes nothing: each run decides the same, whichever finishes last', () => {
    const runs = [XTIP, MAIN];
    const forward = runs.map(b => pullsToJudge([intoX, intoMain], ['main'], b, tipOf).groups);
    const backward = [...runs].reverse().map(b => pullsToJudge([intoMain, intoX], ['main'], b, tipOf).groups).reverse();
    expect(forward).toEqual(backward);
    expect(forward).toEqual([[], [{ ref: 'main', tip: MAIN, prs: [intoMain] }]]);
  });

  test('a lone pull request into an unprotected branch never gets edd/evidence', () => {
    expect(pullsToJudge([intoX], ['main'], XTIP, tipOf)).toMatchObject({ groups: [], advisory: [intoX], problems: [] });
  });

  test('two pull requests into main with the same head are one judgement against the tip of main, whatever base sha each recorded', () => {
    const dup: PullRef = { number: 7, base: { ref: 'main', sha: OLD }, head: { sha: SHA } };
    const j = pullsToJudge([intoMain, dup], ['main'], MAIN, tipOf);
    expect(j.groups).toEqual([{ ref: 'main', tip: MAIN, prs: [intoMain, dup] }]);
    expect(j.problems).toEqual([]);
    expect(pullsToJudge([dup, intoMain], ['main'], MAIN, tipOf).problems).toEqual([]);
  });

  test('two protected base branches at different tips are judged together and cannot pass from one run', () => {
    const j = pullsToJudge([intoMain, intoStaging], ['main', 'staging'], MAIN, tipOf);
    expect(j.groups.map(g => g.ref)).toEqual(['main', 'staging']);
    expect(j.problems).toEqual([expect.stringContaining('#6 into staging')]);
    expect(j.problems[0]).toContain('every one passes');
  });

  test('two protected base branches at the same tip are both judged from one run', () => {
    const same = (ref: string): string | null => (ref === 'staging' ? MAIN : tipOf(ref));
    expect(pullsToJudge([intoMain, intoStaging], ['main', 'staging'], MAIN, same)).toMatchObject({ groups: [{ ref: 'main', tip: MAIN }, { ref: 'staging', tip: MAIN }], problems: [] });
  });

  test('with no readable manifest every protected base is judged, so a missing artifact fails closed', () => {
    expect(pullsToJudge([intoX, intoMain], ['main'], null, tipOf)).toMatchObject({ groups: [{ ref: 'main', tip: MAIN }], advisory: [intoX], problems: [] });
  });

  test('a run planned against a base that is no longer the tip of the branch fails with base moved, never silence', () => {
    const j = pullsToJudge([intoMain], ['main'], OLD, tipOf);
    expect(j.groups).toEqual([{ ref: 'main', tip: MAIN, prs: [intoMain] }]);
    expect(j.problems).toEqual([expect.stringContaining(BASE_MOVED)]);
    expect(j.problems[0]).toContain(OLD.slice(0, 12));
    expect(j.problems[0]).toContain(MAIN.slice(0, 12));
    const retargeted: PullRef = { ...intoMain, base: { ref: 'staging', sha: MAIN } };
    expect(pullsToJudge([retargeted], ['main', 'staging'], MAIN, tipOf).problems).toEqual([expect.stringContaining(BASE_MOVED)]);
  });

  test('a protected base whose tip is not in the checkout is a problem, so the check fails instead of keeping an old result', () => {
    const j = pullsToJudge([intoMain], ['main'], MAIN, () => null);
    expect(j.groups).toEqual([]);
    expect(j.problems).toEqual([expect.stringContaining('not in the checkout')]);
  });

  test('the run plans a pull request against the current tip of its base branch, so a re-run plans against the new base', () => {
    const text = readFileSync(join(WORKFLOWS, 'edd-run.yml'), 'utf8');
    expect(text).toContain(`PR_BASE_REF: ${ghx('github.event.pull_request.base.ref')}`);
    expect(text).toContain('refs/remotes/origin/$PR_BASE_REF^{commit}');
    expect(text).toMatch(/types: \[[^\]]*\bedited\b[^\]]*\]/);
    expect(text).toMatch(/types: \[[^\]]*\bsynchronize\b[^\]]*\]/);
  });
});

describe('pushBase', () => {
  test('the base is the push\'s before from the repository activity, so the whole pushed range is judged', () => {
    const { r, base } = change();
    r.commit('test: second', { 'tests/b.test.ts': '2\n' });
    const head = r.commit('test: third', { 'tests/c.test.ts': '3\n' });
    const pb = pushBase(r.dir, head, 'main', [{ activity_type: 'push', ref: 'refs/heads/main', before: base, after: head }], base);
    expect(pb).toEqual({ base, why: expect.stringContaining('whole pushed range') });
  });

  test('no readable activity, no matching push or a non-fast-forward is a problem, never a first-parent guess', () => {
    const { r, base, head } = change();
    expect(pushBase(r.dir, head, 'main', null, base)).toHaveProperty('problem');
    expect(pushBase(r.dir, head, 'main', [{ ref: 'refs/heads/other', before: base, after: head }], base)).toHaveProperty('problem');
    const side = r.commit('chore: later');
    expect(pushBase(r.dir, head, 'main', [{ ref: 'refs/heads/main', before: side, after: head, activity_type: 'force_push' }], base)).toHaveProperty('problem');
  });

  test('a push that created the branch is judged from its merge base with the default branch', () => {
    const { r, base, head } = change();
    const pb = pushBase(r.dir, head, 'release', [{ ref: 'refs/heads/release', before: '0'.repeat(40), after: head, activity_type: 'branch_creation' }], base);
    expect(pb).toMatchObject({ base });
  });

  test('the judge never reads the manifest\'s base_sha for a push', () => {
    expect(readFileSync(EDD, 'utf8')).not.toContain('manifest.base_sha');
  });
});

describe('runnerFilesChanged', () => {
  test('covers the runner, the judge, ready and contract-checks workflows, git-policy, bunfig, the root package.json, lockfiles and every tsconfig', () => {
    const files = ['scripts/edd.ts', 'scripts/git-policy.ts', '.github/workflows/edd-run.yml', '.github/workflows/edd-judge.yml', '.github/workflows/evidence.yml', '.github/workflows/contract-checks.yml', 'bunfig.toml', 'cli/bunfig.toml', 'package.json', 'bun.lock', 'bun.lockb', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'tsconfig.json', 'cli/tsconfig.build.json', 'cli/package.json', 'src/app.ts'];
    expect(runnerFilesChanged(files)).toEqual(files.filter(f => f !== 'cli/package.json' && f !== 'src/app.ts'));
  });
});

describe('the plan and the judge agree on a {changed} check with no changed test file', () => {
  const CHANGED = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  agentic:
    - { id: specs, kind: test-run, tool: bun, envs: [local], min_depth: standard, cmd: 'bun test {changed} --reporter=junit --reporter-outfile={out}/junit.xml' }
  depth:
    default: none
    rules:
      - { paths: ['tests/**'], depth: standard }
  human:
    paths: ['.github/workflows/**']
    keys: [evidence]
`;

  const SCOPED = CHANGED.replace('cmd: \'bun test {changed}', 'paths: [\'tests/**\'], cmd: \'bun test {changed}').replace('  depth:\n', '    - { id: app, kind: test-run, tool: bun, envs: [local], min_depth: standard, paths: [\'src/**\'], cmd: \'bun test src --reporter=junit --reporter-outfile={out}/junit.xml\' }\n  depth:\n').replace('      - { paths: [\'tests/**\'], depth: standard }', '      - { paths: [\'**/*.md\'], depth: none }\n      - { paths: [\'tests/**\', \'src/**\'], depth: standard }');
  const FULL_CMD = 'bun test {changed} --reporter=junit --reporter-outfile={out}/junit.xml';

  function planOf(r: Repo, base: string): { id: string, run: string | null, runnable: boolean, why: string | null }[] {
    const res = run(r.dir, ['plan', '--json', '--base', base, '--out', join(r.dir, '..', 'run', 'checks')]);
    expect(res.code).toBe(0);
    return (JSON.parse(res.out.trim()) as { checks: { id: string, run: string | null, runnable: boolean, why: string | null }[] }).checks;
  }

  test('a changed helper under the check\'s paths runs the whole cmd without {changed}, and the judge requires it', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CHANGED), 'tests/a.test.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('test: helper only', { 'tests/helper.ts': 'x\n' });
    const [specs] = planOf(r, base);
    expect(specs).toMatchObject({ id: 'specs', runnable: true });
    expect(specs.why).toContain(FULL_RUN);
    expect(specs.run).toBe(`bun test  --reporter=junit --reporter-outfile=${join(r.dir, '..', 'run', 'checks', 'specs', 'local')}/junit.xml`);
    const loaded = loadContract(refReader(r.dir, base), base);
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.skipped).toEqual([]);
    expect(v.fullRuns).toEqual([expect.stringContaining('tests/helper.ts')]);
    expect(v.problems.join('\n')).toContain('left no artifact');
  });

  test('a deleted test file runs the whole cmd too, never a skip', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CHANGED), 'tests/a.test.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    r.git('rm', '-q', 'tests/a.test.ts');
    r.git('commit', '-q', '-m', 'test: drop a spec');
    const head = r.git('rev-parse', 'HEAD').trim();
    const [specs] = planOf(r, base);
    expect(specs).toMatchObject({ runnable: true });
    expect(specs.why).toContain('a test file was deleted (tests/a.test.ts)');
    const loaded = loadContract(refReader(r.dir, base), base);
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.skipped).toEqual([]);
  });

  test('the skip holds only when nothing under the check\'s paths changed that could affect it', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(SCOPED) });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('feat: app code, outside the check\'s paths', { 'src/app.ts': '1\n', 'tests/README.md': 'notes\n' });
    const checks = planOf(r, base);
    expect(checks.find(c => c.id === 'specs')).toMatchObject({ runnable: false, why: NO_CHANGED_TESTS });
    expect(checks.find(c => c.id === 'app')).toMatchObject({ runnable: true });
    const loaded = loadContract(refReader(r.dir, base), base);
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    expect(v.skipped).toEqual([expect.stringContaining(`specs/local: ${NO_CHANGED_TESTS}`)]);
    expect(v.fullRuns).toEqual([]);
    expect(v.problems.join('\n')).toContain('requires app and the run');
  });

  test('a check required through a reached config is never skipped: the widened file list runs it in full', () => {
    const r = repo();
    const contract = CHANGED.replace('cmd: \'bun test {changed}', 'paths: [\'tests/**\', \'tsconfig.json\'], cmd: \'bun test {changed}').replace('      - { paths: [\'tests/**\'], depth: standard }', '      - { paths: [\'tests/**\', \'tsconfig.json\'], depth: standard }');
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(contract), 'tsconfig.json': '{ "extends": "./config/base.json" }\n', 'config/base.json': '{}\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('chore: the extended config only', { 'config/base.json': '{ "compilerOptions": { "strict": true } }\n' });
    const [specs] = planOf(r, base);
    expect(specs).toMatchObject({ id: 'specs', runnable: true });
    expect(specs.why).toContain(FULL_RUN);
    expect(specs.why).toContain('tsconfig.json');
    const loaded = loadContract(refReader(r.dir, base), base);
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    expect(v.required).toEqual(['specs']);
    expect(v.skipped).toEqual([]);
    expect(v.fullRuns).toEqual([expect.stringContaining('tsconfig.json')]);
    expect(v.problems.join('\n')).toContain('left no artifact');
  });

  test('a gate change no check covers makes every agentic check apply, and a {changed} check then runs in full, never skipped', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CHANGED), 'tests/a.test.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const head = r.commit('ci: a workflow only', { '.github/workflows/ci.yml': 'on: push\n' });
    const [specs] = planOf(r, base);
    expect(specs).toMatchObject({ id: 'specs', runnable: true });
    expect(specs.why).toContain(FULL_RUN);
    expect(specs.why).toContain('every agentic check it declares applies');
    const loaded = loadContract(refReader(r.dir, base), base);
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    expect(v.required).toEqual(['specs']);
    expect(v.skipped).toEqual([]);
    expect(v.fullRuns).toEqual([expect.stringContaining('every agentic check it declares applies')]);
    expect(v.ok).toBe(false);
  });

  test('a full run whose manifest names the changed-files command fails; the full command passes', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CHANGED) });
    const head = r.commit('test: helper and a spec', { 'tests/helper.ts': 'x\n', 'tests/b.test.ts': '1\n' });
    const loaded = loadContract(refReader(r.dir, base), base);
    const out = '/tmp/run/checks/specs/local';
    const narrow = artifact(r, { head, base, digest: loaded.digest, checks: [{ id: 'specs', env: 'local', exit: 0, cmd: `bun test 'tests/b.test.ts' --reporter=junit --reporter-outfile=${out}/junit.xml` }] });
    const bad = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: narrow, run: meta(head) });
    expect(bad.ok).toBe(false);
    expect(bad.problems.join('\n')).toContain(FULL_RUN);
    const whole = artifact(r, { head, base, digest: loaded.digest, checks: [{ id: 'specs', env: 'local', exit: 0, cmd: `bun test  --reporter=junit --reporter-outfile=${out}/junit.xml` }] });
    const good = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: whole, run: meta(head) });
    expect(good.problems).toEqual([]);
    expect(good.ok).toBe(true);
  });

  test('fullRunMatches takes the cmd with {changed} empty and any {out}, {env} or {url}', () => {
    expect(fullRunMatches(FULL_CMD, 'bun test  --reporter=junit --reporter-outfile=/r/specs/local/junit.xml')).toBe(true);
    expect(fullRunMatches(FULL_CMD, 'bun test \'tests/a.test.ts\' --reporter=junit --reporter-outfile=/r/junit.xml')).toBe(false);
    expect(fullRunMatches(FULL_CMD, undefined)).toBe(false);
  });

  test('with a changed test file at the head the check is required and runs', () => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(CHANGED) });
    const head = r.commit('test: a spec', { 'tests/a.test.ts': '1\n' });
    const loaded = loadContract(refReader(r.dir, base), base);
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    expect(v.ok).toBe(false);
    expect(v.skipped).toEqual([]);
    expect(v.problems.join('\n')).toContain('left no artifact');
  });
});

describe('size caps on the run artifact', () => {
  test('a file over the per-file cap, too many files or too many bytes fail closed before any read', () => {
    const { r, base, head, loaded } = change();
    const dir = artifact(r, { head, base, digest: loaded.digest });
    expect(artifactLimitProblem(dir)).toBeNull();
    expect(artifactLimitProblem(dir, { fileBytes: 10, totalBytes: 1e9, files: 100 })).toContain('cap per file');
    expect(artifactLimitProblem(dir, { fileBytes: 1e9, totalBytes: 1e9, files: 1 })).toContain('over 1 files');
    expect(artifactLimitProblem(dir, { fileBytes: 1e9, totalBytes: 100, files: 100 })).toContain('in all');
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir, run: meta(head), limits: { artifact: { fileBytes: 10, totalBytes: 1e9, files: 100 } } });
    expect(v.ok).toBe(false);
    expect(v.checks).toEqual([]);
    expect(v.problems.join('\n')).toContain('refused');
  });
});

describe('pagedList', () => {
  test('reads every page of the fork pull request lookup until a short page', () => {
    const pages: number[] = [];
    const all = pagedList((page) => {
      pages.push(page);
      return page < 3 ? Array.from({ length: 100 }, (_, i) => page * 1000 + i) : [7];
    });
    expect(pages).toEqual([1, 2, 3]);
    expect(all).toHaveLength(201);
  });

  test('an unreadable page or a list longer than the cap is unknown, never a partial answer', () => {
    expect(pagedList(page => (page === 2 ? null : Array.from({ length: 100 }).fill(1)))).toBeNull();
    expect(pagedList(() => Array.from({ length: 2 }).fill(1), 2, 3)).toBeNull();
  });
});

describe('everyJobSkipped', () => {
  test('a run whose jobs were all skipped (a title edit) is not judged', () => {
    expect(everyJobSkipped([{ conclusion: 'skipped' }])).toBe(true);
    expect(everyJobSkipped([{ conclusion: 'success' }, { conclusion: 'skipped' }])).toBe(false);
    expect(everyJobSkipped([])).toBe(false);
    expect(everyJobSkipped(null)).toBe(false);
  });

  test('a run is edit-only only when it was not cancelled or timed out, even with every job skipped', () => {
    const skipped = [{ conclusion: 'skipped' }];
    expect(editOnlyRun('cancelled', skipped)).toBe(false);
    expect(editOnlyRun('timed_out', skipped)).toBe(false);
    expect(editOnlyRun('skipped', skipped)).toBe(true);
    expect(editOnlyRun(null, skipped)).toBe(true);
    expect(editOnlyRun('skipped', [{ conclusion: 'success' }, { conclusion: 'skipped' }])).toBe(false);
    expect(editOnlyRun('skipped', null)).toBe(false);
  });

  test('the judge reads edit-only from the run attempt GitHub reports: skipped with every job skipped, never cancelled or timed out', () => {
    const skipped = [{ conclusion: 'skipped' }];
    const states: Record<string, RunState> = { 50: { status: 'completed', conclusion: 'skipped' }, 51: { status: 'in_progress', conclusion: null }, 52: { status: 'completed', conclusion: 'cancelled' }, 53: { status: 'completed', conclusion: 'timed_out' } };
    const nothing = judgesNothingVia(id => states[id] ?? null, () => skipped);
    expect(nothing({ id: 50, attempt: 1 })).toBe(true);
    expect(nothing({ id: 51, attempt: 1 })).toBe(true);
    expect(nothing({ id: 52, attempt: 1 })).toBe(false);
    expect(nothing({ id: 53, attempt: 1 })).toBe(false);
    expect(nothing({ id: 54, attempt: 1 })).toBe(false);
    expect(judgesNothingVia(id => states[id] ?? null, () => null)({ id: 50, attempt: 1 })).toBe(false);
  });
});

describe('checkRunPayload', () => {
  test('the judge posts the real names, the old workflows the legacy one', () => {
    expect([CI_CHECK, CI_PUSH_CHECK, LEGACY_CHECK]).toEqual(['edd/evidence', 'edd/evidence (push)', 'edd/evidence (legacy)']);
  });

  test('posts edd/evidence on the head with the run, patch id and problems in the output', () => {
    const { r, base, head, loaded } = change();
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    const body = checkRunPayload({ name: CI_CHECK, head, base, baseRef: 'main', verdict: v, digest: loaded.digest, contractFrom: base, recordSha256: 'r', notes: ['push base: x'] });
    expect(body).toMatchObject({ name: 'edd/evidence', head_sha: head, status: 'completed', conclusion: 'failure', external_id: 'edd-run:42:1' });
    expect(body.output.summary).toContain(`patch id: ${v.patchId}`);
    expect(body.output.summary).toContain('run: 42 attempt 1');
    expect(body.output.summary).toContain('left no artifact');
    expect(body.output.text).toContain('push base: x');
    expect(body.output.summary).toContain('identity: posted by the judge\'s GitHub App');
    expect(judgedBase(body)).toBe(base);
    expect(judgedRef(body)).toBe('main');
  });

  test('posted without the app, the output says it is not forgery-proof', () => {
    const { r, base, head, loaded } = change();
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    const body = checkRunPayload({ name: CI_CHECK, head, base, baseRef: 'main', verdict: v, digest: loaded.digest, contractFrom: base, recordSha256: 'r', notes: [], identity: 'actions' });
    expect(body.name).toBe(CI_CHECK);
    expect(body.output.summary).toContain(NOT_FORGERY_PROOF);
    expect(body.output.text).toContain('Not forgery-proof');
  });
});

describe('appCheckPoster', () => {
  const body = { name: CI_CHECK, head_sha: SHA, status: 'completed' as const, conclusion: 'success' as const, external_id: 'edd-run:42:1', output: { title: 't', summary: 's', text: 'x' } };

  test('posts with the judge\'s app token through the injected sender, never with another token', () => {
    const sent: { path: string, body: string, token: string }[] = [];
    const post = appCheckPoster('o/r', 'app-token', (path, b, token) => {
      sent.push({ path, body: b, token });
      return { id: 9, html_url: 'https://x/9', app: { id: 6133680, slug: 'upex-edd-judge' } };
    });
    expect(post(body)).toEqual({ posted: { id: 9, url: 'https://x/9', appId: 6133680, appSlug: 'upex-edd-judge' } });
    expect(sent).toEqual([{ path: 'repos/o/r/check-runs', body: JSON.stringify(body), token: 'app-token' }]);
  });

  test('without the app token nothing is sent and the problem names the variable', () => {
    let calls = 0;
    const post = appCheckPoster('o/r', '', () => {
      calls++;
      return {};
    });
    const res = post(body);
    expect(calls).toBe(0);
    expect('problem' in res ? res.problem : '').toContain(JUDGE_TOKEN_ENV);
    expect(appCheckPoster('o/r', undefined, () => ({}))(body)).toHaveProperty('problem');
  });

  test('with the judge app id passed from vars.EDD_APP_ID, a check posted by any other app is a problem', () => {
    const by = (id: number, slug: string) => () => ({ id: 1, app: { id, slug } });
    expect(appCheckPoster('o/r', 't', by(6133680, 'upex-edd-judge'), 6133680)(body)).toHaveProperty('posted');
    const other = appCheckPoster('o/r', 't', by(77, 'someone-else'), 6133680)(body);
    expect('problem' in other ? other.problem : '').toContain(JUDGE_APP_ENV);
    expect(appCheckPoster('o/r', 't', by(77, 'someone-else'))(body)).toHaveProperty('posted');
    expect(expectedJudgeApp({ [JUDGE_APP_ENV]: ' 6133680 ' })).toBe(6133680);
    expect(expectedJudgeApp({ [JUDGE_APP_ENV]: '' })).toBeNull();
    expect(expectedJudgeApp({})).toBeNull();
  });

  test('without the app the workflow token posts as GitHub Actions, and the check output says it is not forgery-proof', () => {
    const actions = appCheckPoster('o/r', 'workflow-token', () => ({ id: 1, app: { id: 15368, slug: 'github-actions' } }), null, 'actions')(body);
    expect(actions).toEqual({ posted: { id: 1, url: null, appId: 15368, appSlug: 'github-actions' } });
    expect(judgeIdentity({ [JUDGE_IDENTITY_ENV]: 'actions' })).toBe('actions');
    expect(judgeIdentity({})).toBe('app');
  });

  test('a failed send or a check attributed to the GitHub Actions app is a problem', () => {
    expect(appCheckPoster('o/r', 't', () => null)(body)).toHaveProperty('problem');
    const actions = appCheckPoster('o/r', 't', () => ({ id: 1, app: { id: 15368, slug: 'github-actions' } }))(body);
    expect('problem' in actions ? actions.problem : '').toContain('GitHub Actions app');
  });
});

describe('edd verify --ci --run', () => {
  test('judges a workflow_run of EDD Run from its artifact and, with no token, says the check was not posted', () => {
    const { r, base, head, loaded } = change();
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const dir = artifact(r, { head, base, digest: loaded.digest });
    const path = join(r.dir, '..', 'event.json');
    const done = join(r.dir, '..', 'judge-done');
    writeFileSync(path, JSON.stringify({ workflow_run: { id: 42, run_attempt: 1, path: RUN_WORKFLOW, event: 'pull_request', head_sha: head, conclusion: 'success', pull_requests: [{ number: 7, base: { ref: 'main', sha: base }, head: { sha: head } }] }, repository: { full_name: 'o/r', default_branch: 'main' } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci', '--run', dir], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: path, GITHUB_SHA: base, GH_TOKEN: '', GITHUB_STEP_SUMMARY: '', [JUDGE_DONE_ENV]: done } });
    const out = `${p.stdout.toString()}${p.stderr.toString()}`;
    expect(out.indexOf(`${CI_CHECK} (in_progress) was not posted`)).toBeGreaterThan(-1);
    expect(out.indexOf(`${CI_CHECK} (in_progress) was not posted`)).toBeLessThan(out.indexOf(`${CI_CHECK} (success) was not posted`));
    expect(readFileSync(done, 'utf8')).toBe('0\n');
    expect(out).toContain(`edd judge: PASS ${head.slice(0, 12)} against main ${base.slice(0, 12)} at depth standard, source ci-run, required [specs]`);
    expect(out).toContain('edd/evidence (success) was not posted');
    expect(p.exitCode).toBe(0);
    const rec = JSON.parse(readFileSync(join(r.dir, '.session', 'evidence', `${head}.json`), 'utf8')) as { result: string, agentic: { source: string, run: { id: string } } };
    expect(rec).toMatchObject({ result: 'pass', agentic: { source: 'ci-run', run: { id: '42' } } });
  });
});

describe('a direct push to a protected branch is judged under evidence and allowed', () => {
  test('pushJudged: evidence and allowed are judged after the push, forbidden and confirm are not', () => {
    expect(['evidence', 'allowed', 'forbidden', 'confirm'].map(pushJudged)).toEqual([true, true, false, false]);
  });

  function pushRepo(policy: string): { r: Repo, base: string, head: string, loaded: ReturnType<typeof loadContract> } {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(RUN_CONTRACT, policy) });
    const head = r.commit('test: change', { 'tests/a.test.ts': '1\n' });
    return { r, base, head, loaded: loadContract(refReader(r.dir, base), base) };
  }

  function judgePush(r: Repo, base: string, head: string, dir: string): { code: number, out: string, sent: { name: string, status: string, conclusion?: string }[] } {
    const bin = join(r.dir, '..', 'fake-gh');
    mkdirSync(bin, { recursive: true });
    const sent = join(r.dir, '..', 'sent.jsonl');
    writeFileSync(sent, '');
    const activity = JSON.stringify([{ activity_type: 'push', ref: 'refs/heads/main', before: base, after: head }]);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$*" in\n  *"-X POST"*) cat >> "${sent}"; echo >> "${sent}"; echo '{"id":1,"html_url":"u","app":{"id":15368,"slug":"github-actions"}}' ;;\n  *"/activity?"*) echo '${activity}' ;;\n  *"/check-runs?"*) echo '{"check_runs":[]}' ;;\n  *"/jobs?"*) echo '{"jobs":[{"conclusion":"success"}]}' ;;\n  *) echo '{}' ;;\nesac\n`, { mode: 0o755 });
    const path = join(r.dir, '..', 'event.json');
    writeFileSync(path, JSON.stringify({ action: 'completed', workflow_run: { id: 42, run_attempt: 1, path: RUN_WORKFLOW, event: 'push', head_sha: head, head_branch: 'main', conclusion: 'success' }, repository: { full_name: 'o/r', default_branch: 'main' } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci', '--run', dir], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: path, GITHUB_SHA: base, GH_TOKEN: 'x', [JUDGE_TOKEN_ENV]: 'x', [JUDGE_IDENTITY_ENV]: 'actions', GITHUB_STEP_SUMMARY: '' } });
    const lines = readFileSync(sent, 'utf8').split('\n').filter(l => l.trim() !== '');
    return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}`, sent: lines.map(l => JSON.parse(l) as { name: string, status: string, conclusion?: string }) };
  }

  test('an allowed push to main whose run passes posts edd/evidence (push) success after marking it in progress', () => {
    const { r, base, head, loaded } = pushRepo('allowed');
    const res = judgePush(r, base, head, artifact(r, { head, base, digest: loaded.digest }));
    expect(res.code).toBe(0);
    expect(res.sent.map(s => [s.name, s.conclusion ?? s.status])).toEqual([[CI_PUSH_CHECK, 'in_progress'], [CI_PUSH_CHECK, 'success']]);
    expect(res.out).toContain(`edd judge: PASS ${head.slice(0, 12)} against main ${base.slice(0, 12)}`);
  });

  test('an allowed push to main whose run fails posts edd/evidence (push) failure', () => {
    const { r, base, head, loaded } = pushRepo('allowed');
    const res = judgePush(r, base, head, artifact(r, { head, base, digest: loaded.digest, checks: [{ id: 'specs', env: 'local', exit: 1 }] }));
    expect(res.code).toBe(1);
    expect(res.sent[res.sent.length - 1]).toMatchObject({ name: CI_PUSH_CHECK, status: 'completed', conclusion: 'failure' });
  });

  test('a forbidden or confirm push to main is not judged and posts nothing, as before', () => {
    for (const policy of ['forbidden', 'confirm']) {
      const { r, base, head, loaded } = pushRepo(policy);
      const res = judgePush(r, base, head, artifact(r, { head, base, digest: loaded.digest }));
      expect(res.code).toBe(0);
      expect(res.sent).toEqual([]);
      expect(res.out).toContain(`direct_push_to_protected is ${policy} for main at the base, neither evidence nor allowed; nothing to judge, no check posted.`);
    }
  });
});

describe('no stale pass: every judgement path ends the check, never leaving an earlier success', () => {
  const RUN: RunMeta = { id: '42', attempt: 2, path: RUN_WORKFLOW, event: 'pull_request', headSha: SHA };
  const APP = { id: 99, slug: 'upex-edd-judge' };

  test('a judgement starts by posting the check in progress, which replaces any earlier result', () => {
    expect(inProgressPayload({ name: CI_CHECK, head: SHA, run: RUN })).toMatchObject({ name: CI_CHECK, head_sha: SHA, status: 'in_progress', external_id: 'edd-run:42:2' });
    expect(inProgressPayload({ name: CI_CHECK, head: SHA, run: RUN }).conclusion).toBeUndefined();
  });

  test('a refusal posts failure with every reason', () => {
    const body = refusalPayload({ name: CI_CHECK, head: SHA, run: RUN, problems: ['one', 'two'] });
    expect(body).toMatchObject({ status: 'completed', conclusion: 'failure', external_id: 'edd-run:42:2' });
    expect(body.output.summary).toContain('- one');
    expect(body.output.summary).toContain('- two');
  });

  test('the judge of an older run posts nothing once a newer run of the head has posted, by run id then attempt', () => {
    expect(newerJudgement([{ external_id: 'edd-run:43:1', app: APP }], RUN, 'app', 99)).toBe('EDD Run 43 attempt 1 already judged this head');
    expect(newerJudgement([{ external_id: 'edd-run:42:3', app: APP }], RUN, 'app', 99)).toBe('EDD Run 42 attempt 3 already judged this head');
    expect(newerJudgement([{ external_id: 'edd-run:42:2', app: APP }, { external_id: 'edd-run:41:9', app: APP }], RUN, 'app', 99)).toBeNull();
  });

  test('only the judge\'s own checks count as newer: another app, the Actions app or a malformed id is ignored', () => {
    expect(newerJudgement([{ external_id: 'edd-run:50:1', app: { id: 7, slug: 'other' } }], RUN, 'app', 99)).toBeNull();
    expect(newerJudgement([{ external_id: 'edd-run:50:1', app: { id: 15368, slug: 'github-actions' } }], RUN, 'app', null)).toBeNull();
    expect(newerJudgement([{ external_id: 'edd-run:50:x', app: APP }, { external_id: null, app: APP }], RUN, 'app', 99)).toBeNull();
    expect(newerJudgement([{ external_id: 'edd-run:50:1', app: { id: 15368, slug: 'github-actions' } }], RUN, 'actions', null)).toBe('EDD Run 50 attempt 1 already judged this head');
  });

  function judgeEvent(r: Repo, wr: WorkflowRun, dir: string, trusted: string): { out: string, code: number } {
    const path = join(r.dir, '..', 'event.json');
    writeFileSync(path, JSON.stringify({ workflow_run: { id: 42, run_attempt: 1, path: RUN_WORKFLOW, conclusion: 'success', ...wr }, repository: { full_name: 'o/r', default_branch: 'main' } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci', '--run', dir], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: path, GITHUB_SHA: trusted, GH_TOKEN: '', GITHUB_STEP_SUMMARY: '' } });
    return { out: `${p.stdout.toString()}${p.stderr.toString()}`, code: p.exitCode ?? 1 };
  }

  test('a newer run\'s in-progress mark, when it is the latest mark on the head, makes an older run stale: a slow attempt never posts over it', () => {
    expect(newerJudgement([{ id: 1, external_id: 'edd-run:42:2', app: APP, status: 'in_progress' }, { id: 2, external_id: 'edd-run:42:3', app: APP, status: 'in_progress' }], RUN, 'app', 99)).toBe('EDD Run 42 attempt 3 marked this head in progress after this run');
    expect(newerJudgement([{ id: 5, external_id: 'edd-run:43:1', app: APP, status: 'in_progress' }], RUN, 'app', 99)).toContain('EDD Run 43 attempt 1');
    expect(newerJudgement([{ id: 5, external_id: 'edd-run:43:1', app: APP, status: 'completed', conclusion: 'failure' }], RUN, 'app', 99)).toBe('EDD Run 43 attempt 1 already judged this head');
  });

  test('a newer in-progress mark that is no longer the latest mark does not hold the older verdict back', () => {
    expect(newerJudgement([{ id: 5, external_id: 'edd-run:43:1', app: APP, status: 'in_progress' }, { id: 6, external_id: 'edd-run:42:2', app: APP, status: 'in_progress' }], RUN, 'app', 99)).toBeNull();
    expect(newerJudgement([{ id: 5, external_id: 'edd-run:43:1', app: { id: 7, slug: 'other' }, status: 'in_progress' }], RUN, 'app', 99)).toBeNull();
  });

  test('a run the judge refuses to map to its pull requests posts failure', () => {
    const { r, base, head } = change();
    const res = judgeEvent(r, { event: 'pull_request', head_sha: head, pull_requests: [] }, join(r.dir, '..', 'none'), base);
    expect(res.code).toBe(1);
    expect(res.out).toContain('REFUSED');
    expect(res.out).toContain(`${CI_CHECK} (failure) was not posted`);
  });

  test('a head that is not fetched posts failure instead of exiting with nothing posted', () => {
    const { r, base } = change();
    const ghost = '9'.repeat(40);
    const res = judgeEvent(r, { event: 'pull_request', head_sha: ghost, pull_requests: [{ number: 7, base: { ref: 'main', sha: base }, head: { sha: ghost } }] }, join(r.dir, '..', 'none'), base);
    expect(res.code).toBe(1);
    expect(res.out).toContain('is not fetched');
    expect(res.out).toContain(`${CI_CHECK} (failure) was not posted`);
  });

  test('a push whose range cannot be read posts edd/evidence (push) failure', () => {
    const { r, base, head } = change();
    const res = judgeEvent(r, { event: 'push', head_sha: head, head_branch: 'main' }, join(r.dir, '..', 'none'), base);
    expect(res.code).toBe(1);
    expect(res.out).toContain(`${CI_PUSH_CHECK} (failure) was not posted`);
  });
});

describe('a run that ends without a verdict never leaves a stale pass', () => {
  const RUN: RunMeta = { id: '50', attempt: 1, path: RUN_WORKFLOW, event: 'pull_request', headSha: SHA };
  const APP = { id: 99, slug: 'upex-edd-judge' };
  const TIP = 'c'.repeat(40);
  const summary = (base: string, ref = 'main'): string => `Result: PASS for ${SHA}\n\n- base: ${base}\n- base ref: ${ref}\n- depth: standard`;
  const judged = (id: number, conclusion: 'success' | 'failure', base: string, ref = 'main'): ListedCheckRun => ({ id, external_id: `edd-run:${id}:1`, app: APP, status: 'completed', conclusion, output: { title: `${conclusion === 'success' ? 'PASS' : 'FAIL'}: depth standard`, summary: summary(base, ref), text: 'Checks:' } });
  const action = (listed: ListedCheckRun[] | null, bases: BaseTip[] = [{ ref: 'main', tip: TIP }], extra: { editOnly?: boolean, appId?: number | null, finished?: (k: RunKey) => boolean | null, judgesNothing?: (k: RunKey) => boolean } = {}): ReturnType<typeof noVerdictAction> => noVerdictAction({ name: CI_CHECK, head: SHA, run: RUN, reason: 'EDD Run 50 attempt 1 ended cancelled without a verdict', listed, identity: 'app', appId: extra.appId === undefined ? 99 : extra.appId, bases, editOnly: extra.editOnly, finished: extra.finished, judgesNothing: extra.judgesNothing });

  test('a cancelled run with an old success judged against another base posts failure: the pass does not stand for the new base', () => {
    const a = action([judged(40, 'success', 'd'.repeat(40))]);
    expect(a.kind).toBe('post');
    if (a.kind === 'post') {
      expect(a.body).toMatchObject({ name: CI_CHECK, head_sha: SHA, status: 'completed', conclusion: 'failure', external_id: 'edd-run:50:1' });
      expect(a.body.output.summary).toContain('ended cancelled without a verdict');
      expect(a.body.output.summary).toContain(`main is now at ${TIP.slice(0, 12)}`);
    }
  });

  test('a cancelled run with no earlier verdict posts failure', () => {
    const a = action([]);
    expect(a.kind === 'post' ? a.body.conclusion : null).toBe('failure');
  });

  test('a newer completed judgement of the head means this run posts nothing', () => {
    expect(action([judged(60, 'success', TIP)])).toMatchObject({ kind: 'none', why: expect.stringContaining('EDD Run 60 attempt 1 already judged') });
  });

  test('an older run still being judged posts the verdict itself: this run marks the head in progress for that run again, so its own mark does not hold that verdict back', () => {
    const a = action([{ id: 1, external_id: 'edd-run:45:1', app: APP, status: 'in_progress' }, { id: 2, external_id: 'edd-run:50:1', app: APP, status: 'in_progress' }]);
    expect(a).toMatchObject({ kind: 'post', why: expect.stringContaining('EDD Run 45 attempt 1 is still being judged') });
    if (a.kind === 'post') {
      expect(a.body).toMatchObject({ name: CI_CHECK, head_sha: SHA, status: 'in_progress', external_id: 'edd-run:45:1' });
      expect(a.body.conclusion).toBeUndefined();
      const after = [{ id: 1, external_id: 'edd-run:45:1', app: APP, status: 'in_progress' }, { id: 2, external_id: 'edd-run:50:1', app: APP, status: 'in_progress' }, { id: 3, ...a.body, app: APP }];
      expect(newerJudgement(after, { ...RUN, id: '45' }, 'app', 99)).toBeNull();
    }
    expect(action([{ external_id: 'edd-run:45:1', app: APP, status: 'in_progress' }, judged(45, 'success', 'd'.repeat(40))]).kind).toBe('post');
  });

  describe('pending deadlock: push run 45 is judging, then the edit-only run 50 marks the head in progress', () => {
    const RUN45: RunMeta = { ...RUN, id: '45' };
    const marks: ListedCheckRun[] = [
      { id: 1, external_id: 'edd-run:45:1', app: APP, status: 'in_progress' },
      { id: 2, external_id: 'edd-run:45:1', app: APP, status: 'in_progress' },
      { id: 3, external_id: 'edd-run:50:1', app: APP, status: 'in_progress' },
    ];
    const runs: Record<string, { state: RunState, jobs: { conclusion: string | null }[] }> = {
      45: { state: { status: 'in_progress', conclusion: null }, jobs: [{ conclusion: 'success' }, { conclusion: null }] },
      50: { state: { status: 'completed', conclusion: 'skipped' }, jobs: [{ conclusion: 'skipped' }, { conclusion: 'skipped' }] },
    };
    const editRun = judgesNothingVia(id => runs[id]?.state ?? null, id => runs[id]?.jobs ?? null);
    const cancelledEdit = judgesNothingVia(id => (id === '50' ? { status: 'completed', conclusion: 'cancelled' } : runs[id]?.state ?? null), id => runs[id]?.jobs ?? null);
    const timedOutEdit = judgesNothingVia(id => (id === '50' ? { status: 'completed', conclusion: 'timed_out' } : runs[id]?.state ?? null), id => runs[id]?.jobs ?? null);
    const verdict45: ListedCheckRun = { ...judged(45, 'success', TIP), id: 4 };

    test('the completed judge of 45 posts its verdict: the mark of a newer run that judges nothing does not make it stale', () => {
      expect(newerJudgement(marks, RUN45, 'app', 99)).toBe('EDD Run 50 attempt 1 marked this head in progress after this run');
      expect(newerJudgement(marks, RUN45, 'app', 99, editRun)).toBeNull();
      expect(newerJudgement([...marks, { id: 5, external_id: 'edd-run:50:1', app: APP, status: 'completed', conclusion: 'failure' }], RUN45, 'app', 99, editRun)).toBeNull();
      expect(newerJudgement([...marks, { id: 5, external_id: 'edd-run:60:1', app: APP, status: 'in_progress' }], RUN45, 'app', 99, editRun)).toBe('EDD Run 60 attempt 1 marked this head in progress after this run');
    });

    test('50 concluded skipped before the judge of 45 posts: 45 still posts its verdict, whatever 50 left on the head', () => {
      expect(runs[50].state.conclusion).toBe('skipped');
      const reposted: ListedCheckRun = { id: 5, external_id: 'edd-run:45:1', app: APP, status: 'in_progress' };
      const failed50: ListedCheckRun = { id: 5, external_id: 'edd-run:50:1', app: APP, status: 'completed', conclusion: 'failure', output: { title: 'FAIL', summary: 'ended without a verdict', text: '' } };
      const restored40: ListedCheckRun = { ...judged(40, 'success', 'd'.repeat(40)), id: 5 };
      for (const left of [[], [reposted], [failed50], [restored40], [reposted, { ...failed50, id: 6 }]]) {
        expect(newerJudgement([...marks, ...left], RUN45, 'app', 99, editRun)).toBeNull();
      }
      expect(newerJudgement(marks, RUN45, 'app', 99, cancelledEdit)).toBe('EDD Run 50 attempt 1 marked this head in progress after this run');
      expect(newerJudgement([...marks, failed50], RUN45, 'app', 99, cancelledEdit)).toBe('EDD Run 50 attempt 1 already judged this head');
      expect(newerJudgement([...marks, reposted, { id: 6, external_id: 'edd-run:60:1', app: APP, status: 'in_progress' }], RUN45, 'app', 99, editRun)).toBe('EDD Run 60 attempt 1 marked this head in progress after this run');
    });

    test('a newer run cancelled or timed out with every job skipped is not edit-only: its mark still makes the older verdict stale', () => {
      expect(editRun({ id: 50, attempt: 1 })).toBe(true);
      expect(editRun({ id: 45, attempt: 1 })).toBe(false);
      expect(newerJudgement(marks, RUN45, 'app', 99, cancelledEdit)).toBe('EDD Run 50 attempt 1 marked this head in progress after this run');
      expect(newerJudgement(marks, RUN45, 'app', 99, timedOutEdit)).toBe('EDD Run 50 attempt 1 marked this head in progress after this run');
    });

    test('after 45 posted, the judge of 50 restores the verdict of 45', () => {
      const a = action([...marks, verdict45], [{ ref: 'main', tip: TIP }], { editOnly: true, judgesNothing: editRun, finished: () => true });
      expect(a.kind === 'post' ? a.body : null).toMatchObject({ status: 'completed', conclusion: 'success', external_id: 'edd-run:45:1' });
    });

    test('while the judge of 45 still runs, 50 re-posts the mark of 45, and 45 then posts over it', () => {
      const a = action(marks, [{ ref: 'main', tip: TIP }], { editOnly: true, judgesNothing: editRun, finished: () => false });
      expect(a).toMatchObject({ kind: 'post', repost: { id: 45, attempt: 1 } });
      if (a.kind === 'post') {
        expect(a.body).toMatchObject({ status: 'in_progress', external_id: 'edd-run:45:1' });
        expect(newerJudgement([...marks, { id: 5, ...a.body, app: APP }], RUN45, 'app', 99)).toBeNull();
      }
    });

    test('when run 45 and its judge already finished without a verdict, 50 never re-posts its mark: it restores or fails instead', () => {
      const restored = action([...marks, judged(40, 'success', 'd'.repeat(40))], [{ ref: 'main', tip: TIP }], { editOnly: true, judgesNothing: editRun, finished: k => k.id === 45 });
      expect(restored.kind === 'post' ? restored : null).toMatchObject({ body: { status: 'completed', conclusion: 'success', external_id: 'edd-run:40:1' } });
      expect(restored.kind === 'post' ? restored.repost : 'none').toBeUndefined();
      const failed = action(marks, [{ ref: 'main', tip: TIP }], { editOnly: true, judgesNothing: editRun, finished: k => k.id === 45 });
      expect(failed.kind === 'post' ? failed.body : null).toMatchObject({ status: 'completed', conclusion: 'failure', external_id: 'edd-run:50:1' });
      const unknown = action(marks, [{ ref: 'main', tip: TIP }], { editOnly: true, judgesNothing: editRun, finished: () => null });
      expect(unknown.kind === 'post' ? unknown.body : null).toMatchObject({ status: 'completed', conclusion: 'failure', external_id: 'edd-run:50:1' });
    });

    test('re-post race: the mark of 45 is posted again only while the mark of 50 or of 45 is still the latest', () => {
      const self: RunKey = { id: 50, attempt: 1 };
      const of: RunKey = { id: 45, attempt: 1 };
      expect(repostProblem(marks, self, of, 'app', 99)).toBeNull();
      expect(repostProblem(marks.slice(0, 2), self, of, 'app', 99)).toBeNull();
      const newer = repostProblem([...marks, { id: 5, external_id: 'edd-run:60:1', app: APP, status: 'in_progress' }], self, of, 'app', 99);
      expect(newer).toContain('EDD Run 60 attempt 1 (in progress)');
      expect(newer).toContain('is not posted again');
      expect(repostProblem([...marks, verdict45], self, of, 'app', 99)).toContain('EDD Run 45 attempt 1 (success)');
      expect(repostProblem([...marks, { id: 5, external_id: 'edd-run:60:1', app: { id: 7, slug: 'other' }, status: 'in_progress' }], self, of, 'app', 99)).toBeNull();
      expect(repostProblem([], self, of, 'app', 99)).toContain('none of the judge\'s');
    });

    test('a run and its judge finished only when the run attempt completed and no other judge of it is still queued or running', () => {
      expect(runAndJudgeFinished(null, [], null)).toBeNull();
      expect(runAndJudgeFinished({ status: 'completed' }, null, null)).toBeNull();
      expect(runAndJudgeFinished({ status: 'in_progress' }, [], null)).toBe(false);
      expect(runAndJudgeFinished({ status: 'completed' }, [{ id: 1, status: 'completed' }], null)).toBe(true);
      expect(runAndJudgeFinished({ status: 'completed' }, [{ id: 1, status: 'completed' }, { id: 2, status: 'queued' }], null)).toBe(false);
      expect(runAndJudgeFinished({ status: 'completed' }, [{ id: 2, status: 'in_progress' }], 2)).toBe(true);
    });
  });

  test('a newer run\'s in-progress mark, the latest on the head, means this run posts nothing', () => {
    expect(action([judged(40, 'success', TIP), { id: 70, external_id: 'edd-run:60:1', app: APP, status: 'in_progress' }])).toMatchObject({ kind: 'none', why: expect.stringContaining('EDD Run 60 attempt 1 is judging this head after this run') });
  });

  test('an edit-only run restores the latest earlier verdict for the same base branch even after the base moved, as on a pull request nobody edited', () => {
    const old = 'd'.repeat(40);
    const a = action([judged(40, 'success', old), { id: 41, external_id: 'edd-run:50:1', app: APP, status: 'in_progress' }], [{ ref: 'main', tip: TIP }], { editOnly: true });
    expect(a.kind).toBe('post');
    if (a.kind === 'post') {
      expect(a.body).toMatchObject({ status: 'completed', conclusion: 'success', external_id: 'edd-run:40:1' });
      expect(a.why).toContain('a pull request edit that kept the base');
    }
    const failed = action([judged(40, 'failure', old)], [{ ref: 'main', tip: TIP }], { editOnly: true });
    expect(failed.kind === 'post' ? failed.body : null).toMatchObject({ conclusion: 'failure', external_id: 'edd-run:40:1' });
    const noTip = action([judged(40, 'success', old)], [{ ref: 'main', tip: null }], { editOnly: true });
    expect(noTip.kind === 'post' ? noTip.body.conclusion : null).toBe('success');
  });

  test('an edit-only run never restores a verdict judged for another base branch, or one that names none', () => {
    const other = action([judged(40, 'success', TIP, 'staging')], [{ ref: 'main', tip: TIP }], { editOnly: true });
    expect(other.kind === 'post' ? other.body : null).toMatchObject({ conclusion: 'failure', external_id: 'edd-run:50:1' });
    const unnamed: ListedCheckRun = { ...judged(40, 'success', TIP), output: { title: 'PASS', summary: `- base: ${TIP}`, text: '' } };
    const none = action([unnamed], [{ ref: 'main', tip: TIP }], { editOnly: true });
    expect(none.kind === 'post' ? none.body.output.summary : '').toContain('a base branch it does not name');
  });

  test('restore needs the base branch and its tip to match: a pass judged into staging at tip T never restores on a pull request into main at tip T', () => {
    const a = action([judged(40, 'success', TIP, 'staging')], [{ ref: 'main', tip: TIP }]);
    expect(a.kind === 'post' ? a.body : null).toMatchObject({ conclusion: 'failure', external_id: 'edd-run:50:1' });
    expect(a.kind === 'post' ? a.body.output.summary : '').toContain('was judged for staging, not for main');
  });

  test('with the judge app but no EDD_APP_ID, no earlier verdict is restored, since another app\'s check cannot be told apart', () => {
    const foreign = { ...judged(40, 'success', TIP), app: { id: 7, slug: 'other-app' } };
    const a = action([foreign], [{ ref: 'main', tip: TIP }], { appId: null });
    expect(a.kind === 'post' ? a.body : null).toMatchObject({ conclusion: 'failure', external_id: 'edd-run:50:1' });
    expect(a.kind === 'post' ? a.body.output.summary : '').toContain(`${JUDGE_APP_ENV} is empty`);
    const edit = action([foreign], [{ ref: 'main', tip: TIP }], { appId: null, editOnly: true });
    expect(edit.kind === 'post' ? edit.body.conclusion : null).toBe('failure');
  });

  test('the duplicate guard: the latest earlier verdict, judged against the current tip of the one protected base, is restored as it was', () => {
    const a = action([judged(30, 'failure', 'e'.repeat(40)), judged(40, 'success', TIP), { id: 50, external_id: 'edd-run:50:1', app: APP, status: 'in_progress' }]);
    expect(a.kind).toBe('post');
    if (a.kind === 'post') {
      expect(a.body).toMatchObject({ status: 'completed', conclusion: 'success', external_id: 'edd-run:40:1' });
      expect(a.body.output.summary).toBe(summary(TIP));
      expect(a.body.output.text).toContain('Restored by the judge of EDD Run 50 attempt 1');
      expect(a.why).toContain('restored the verdict of EDD Run 40 attempt 1');
    }
  });

  test('without the app, a check of the GitHub Actions app named edd-run:N:1 with base ref main is restored, marked not forgery-proof, and a check of any other app never is', () => {
    const ACTIONS = { id: 15368, slug: 'github-actions' };
    const forged: ListedCheckRun = { ...judged(40, 'success', TIP), app: ACTIONS };
    const without = (listed: ListedCheckRun[]): ReturnType<typeof noVerdictAction> => noVerdictAction({ name: CI_CHECK, head: SHA, run: RUN, reason: 'an edit', listed, identity: 'actions', appId: null, bases: [{ ref: 'main', tip: TIP }], editOnly: true });
    const a = without([forged]);
    expect(a.kind === 'post' ? a.body : null).toMatchObject({ status: 'completed', conclusion: 'success', external_id: 'edd-run:40:1' });
    expect(a.kind === 'post' ? a.body.output.text : '').toContain(NOT_FORGERY_PROOF);
    const other = without([{ ...forged, app: { id: 7, slug: 'other-app' } }]);
    expect(other.kind === 'post' ? other.body : null).toMatchObject({ conclusion: 'failure', external_id: 'edd-run:50:1' });
    const withApp = action([forged], [{ ref: 'main', tip: TIP }], { editOnly: true });
    expect(withApp.kind === 'post' ? withApp.body : null).toMatchObject({ conclusion: 'failure', external_id: 'edd-run:50:1' });
    const restoredByApp = action([judged(40, 'success', TIP)], [{ ref: 'main', tip: TIP }], { editOnly: true });
    expect(restoredByApp.kind === 'post' ? restoredByApp.body.output.text : NOT_FORGERY_PROOF).not.toContain(NOT_FORGERY_PROOF);
  });

  test('another app\'s or the Actions app\'s success is never restored', () => {
    const forged = { ...judged(40, 'success', TIP), app: { id: 15368, slug: 'github-actions' } };
    const a = action([forged]);
    expect(a.kind === 'post' ? a.body.conclusion : null).toBe('failure');
  });

  test('two protected bases, an unreadable list or an unknown tip never restore', () => {
    const two = action([judged(40, 'success', TIP)], [{ ref: 'main', tip: TIP }, { ref: 'staging', tip: TIP }]);
    expect(two.kind === 'post' ? two.body.conclusion : null).toBe('failure');
    expect(two.kind === 'post' ? two.body.output.summary : '').toContain('2 protected branches');
    const unread = action(null);
    expect(unread.kind === 'post' ? unread.body.conclusion : null).toBe('failure');
    const noTip = action([judged(40, 'success', TIP)], [{ ref: 'main', tip: null }]);
    expect(noTip.kind === 'post' ? noTip.body.conclusion : null).toBe('failure');
  });

  test('the base a verdict was judged against is read from its summary line', () => {
    expect(judgedBase(judged(1, 'success', TIP))).toBe(TIP);
    expect(judgedBase({ output: { summary: '- base: short' } })).toBeNull();
    expect(judgedBase({})).toBeNull();
  });

  test('protectedBaseTips lists each protected base of the head once, with its current tip', () => {
    const intoX: PullRef = { number: 4, base: { ref: 'x', sha: 'c'.repeat(40) }, head: { sha: SHA } };
    expect(protectedBaseTips([pr(1), pr(2), intoX], ['main'], ref => (ref === 'main' ? TIP : null))).toEqual([{ ref: 'main', tip: TIP }]);
    expect(protectedBaseTips([intoX], ['main'], () => TIP)).toEqual([]);
  });

  function judgeAction(r: Repo, action: string, wr: WorkflowRun, trusted: string): { out: string, code: number } {
    const path = join(r.dir, '..', 'event.json');
    writeFileSync(path, JSON.stringify({ action, workflow_run: { id: 42, run_attempt: 1, path: RUN_WORKFLOW, ...wr }, repository: { full_name: 'o/r', default_branch: 'main' } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci', '--run', join(r.dir, '..', 'none')], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: path, GITHUB_SHA: trusted, GH_TOKEN: '', GITHUB_STEP_SUMMARY: '' } });
    return { out: `${p.stdout.toString()}${p.stderr.toString()}`, code: p.exitCode ?? 1 };
  }

  test('requested: the check of a pull request into a protected branch goes in progress at once, and nothing is judged', () => {
    const { r, base, head } = change();
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const res = judgeAction(r, 'requested', { event: 'pull_request', head_sha: head, conclusion: null, pull_requests: [{ number: 7, base: { ref: 'main', sha: base }, head: { sha: head } }] }, base);
    expect(res.code).toBe(0);
    expect(res.out).toContain(`${CI_CHECK} (in_progress) was not posted`);
    expect(res.out).not.toContain('(success)');
    expect(res.out).not.toContain('(failure)');
  });

  test('requested: a run whose only pull request targets an unprotected branch marks nothing', () => {
    const { r, base, head } = change();
    const res = judgeAction(r, 'requested', { event: 'pull_request', head_sha: head, conclusion: null, pull_requests: [{ number: 7, base: { ref: 'x', sha: base }, head: { sha: head } }] }, base);
    expect(res.code).toBe(0);
    expect(res.out).toContain(`so ${CI_CHECK} is not marked`);
    expect(res.out).not.toContain('was not posted');
  });

  test('completed as cancelled: the judge posts failure instead of skipping, even with no artifact', () => {
    const { r, base, head } = change();
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const res = judgeAction(r, 'completed', { event: 'pull_request', head_sha: head, conclusion: 'cancelled', pull_requests: [{ number: 7, base: { ref: 'main', sha: base }, head: { sha: head } }] }, base);
    expect(res.code).toBe(1);
    expect(res.out).toContain('ended cancelled without a verdict');
    expect(res.out).toContain(`${CI_CHECK} (failure) was not posted`);
  });

  test('completed as timed out on a push to a protected branch under evidence posts the push check as failure', () => {
    const { r, base, head } = change();
    const res = judgeAction(r, 'completed', { event: 'push', head_sha: head, head_branch: 'main', conclusion: 'timed_out' }, base);
    expect(res.code).toBe(1);
    expect(res.out).toContain(`${CI_PUSH_CHECK} (failure) was not posted`);
  });
});

describe('edd verify --ci --run with several pull requests on one head', () => {
  function judgeWith(r: Repo, dir: string, head: string, trusted: string, prs: PullRef[]): string {
    const path = join(r.dir, '..', 'event.json');
    writeFileSync(path, JSON.stringify({ workflow_run: { id: 42, run_attempt: 1, path: RUN_WORKFLOW, event: 'pull_request', head_sha: head, conclusion: 'success', pull_requests: prs }, repository: { full_name: 'o/r', default_branch: 'main' } }));
    const p = Bun.spawnSync(['bun', EDD, 'verify', '--ci', '--run', dir], { cwd: r.dir, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: path, GITHUB_SHA: trusted, GH_TOKEN: '', GITHUB_STEP_SUMMARY: '' } });
    return `${p.stdout.toString()}${p.stderr.toString()}`;
  }

  function twoBases(): { r: Repo, main: string, x: string, head: string, loaded: ReturnType<typeof loadContract> } {
    const r = repo();
    const main = r.commit('chore: base', { '.agents/project.yaml': projectYaml(RUN_CONTRACT) });
    const x = r.commit('docs: x tip', { 'README.md': 'x\n' });
    const head = r.commit('test: change', { 'tests/a.test.ts': '1\n' });
    r.git('update-ref', 'refs/remotes/origin/main', main);
    r.git('update-ref', 'refs/remotes/origin/x', x);
    return { r, main, x, head, loaded: loadContract(refReader(r.dir, main), main) };
  }

  test('the run of a pull request into an unprotected branch judges no pull request into main: it restores the earlier verdict or fails, never passes from its own run', () => {
    const { r, main, x, head, loaded } = twoBases();
    const dir = artifact(r, { head, base: x, digest: loaded.digest });
    const out = judgeWith(r, dir, head, main, [{ number: 4, base: { ref: 'x', sha: x }, head: { sha: head } }, { number: 5, base: { ref: 'main', sha: main }, head: { sha: head } }]);
    expect(out).toContain('which the default-branch contract does not protect, so it judges no pull request into a protected branch');
    expect(out).toContain(`${ADVISORY_CHECK} (success) was not posted`);
    expect(out).not.toContain(`${CI_CHECK} (success)`);
  });

  test('the run of a lone pull request into an unprotected branch posts no edd/evidence at all', () => {
    const { r, main, x, head, loaded } = twoBases();
    const dir = artifact(r, { head, base: x, digest: loaded.digest });
    const out = judgeWith(r, dir, head, main, [{ number: 4, base: { ref: 'x', sha: x }, head: { sha: head } }]);
    expect(out).toContain(`so ${CI_CHECK} is not posted`);
    expect(out).not.toContain(`${CI_CHECK} (success)`);
    expect(out).not.toContain(`${CI_CHECK} (failure)`);
  });

  test('the run of the pull request into main judges main for edd/evidence', () => {
    const { r, main, x, head, loaded } = twoBases();
    const dir = artifact(r, { head, base: main, digest: loaded.digest });
    const out = judgeWith(r, dir, head, main, [{ number: 4, base: { ref: 'x', sha: x }, head: { sha: head } }, { number: 5, base: { ref: 'main', sha: main }, head: { sha: head } }]);
    expect(out).toContain(`edd judge: PASS ${head.slice(0, 12)} against main ${main.slice(0, 12)}`);
    expect(out).toContain(`${CI_CHECK} (success) was not posted`);
    expect(out).not.toContain(ADVISORY_CHECK);
  });

  test('a duplicate pull request into main with an older recorded base sha is the same judgement, so it cannot keep the other red', () => {
    const { r, main, x, head, loaded } = twoBases();
    const dir = artifact(r, { head, base: main, digest: loaded.digest });
    const out = judgeWith(r, dir, head, main, [{ number: 5, base: { ref: 'main', sha: main }, head: { sha: head } }, { number: 8, base: { ref: 'main', sha: x }, head: { sha: head } }]);
    expect(out).toContain(`edd judge: PASS ${head.slice(0, 12)} against main ${main.slice(0, 12)}`);
    expect(out).toContain(`${CI_CHECK} (success) was not posted`);
    expect(out).not.toContain(`${CI_CHECK} (failure)`);
  });

  test('a run planned against an old tip of main posts a failure that says the base moved', () => {
    const { r, main, head, loaded } = twoBases();
    const dir = artifact(r, { head, base: main, digest: loaded.digest });
    r.git('checkout', '-q', '-b', 'later', main);
    const moved = r.commit('docs: main moves on', { 'NOTES.md': 'n\n' });
    r.git('update-ref', 'refs/remotes/origin/main', moved);
    const out = judgeWith(r, dir, head, main, [{ number: 5, base: { ref: 'main', sha: main }, head: { sha: head } }]);
    expect(out).toContain(BASE_MOVED);
    expect(out).toContain(`${CI_CHECK} (failure) was not posted`);
  });
});

interface Step { uses?: string, run?: string, with?: Record<string, unknown> }
interface Job { name?: string, environment?: unknown, permissions?: Record<string, string>, steps?: Step[] }
interface Workflow { on?: Record<string, unknown>, permissions?: unknown, jobs?: Record<string, Job> }

function workflow(name: string): Workflow {
  return parseYaml(readFileSync(join(WORKFLOWS, name), 'utf8')) as Workflow;
}

describe('the run and judge workflows', () => {
  const run = workflow('edd-run.yml');
  const judge = workflow('edd-judge.yml');
  const jobs = (w: Workflow): Job[] => Object.values(w.jobs ?? {});
  const steps = (w: Workflow): Step[] => jobs(w).flatMap(j => j.steps ?? []);

  test('no job of any workflow takes a name that starts with edd/evidence: the judge alone posts those checks', () => {
    const all = readdirSync(WORKFLOWS).filter(f => /\.ya?ml$/.test(f));
    for (const f of all) {
      for (const j of jobs(workflow(f))) { expect(j.name ?? '', f).not.toMatch(/^edd\/evidence/); }
    }
    expect(all).not.toContain('evidence-push.yml');
    expect(jobs(workflow('evidence.yml')).map(j => j.name)).toEqual(['edd/ready']);
  });

  test('evidence.yml only refreshes the ready snapshot: it fetches nothing of the pull request and runs no verifier', () => {
    const ready = workflow('evidence.yml');
    expect(Object.keys(ready.on ?? {})).toEqual(['pull_request_target']);
    expect(ready.permissions).toEqual({});
    expect(jobs(ready).map(j => j.permissions)).toEqual([{ 'contents': 'read', 'pull-requests': 'write' }]);
    const runs = steps(ready).map(x => x.run ?? '').filter(Boolean);
    expect(runs).toEqual(['bun install --frozen-lockfile --ignore-scripts --production', 'bun scripts/edd.ts verify --ci --ready']);
    for (const x of steps(ready)) {
      if (x.uses?.startsWith('actions/checkout@')) { expect(x.with?.ref).toBeUndefined(); }
      if (x.uses) { expect(x.uses).toMatch(/@[0-9a-f]{40}$/); }
    }
  });

  test('the judge wakes when EDD Run is requested and when it completes, and only the completed judge reads the head or the artifact', () => {
    expect((judge.on?.workflow_run as { types?: string[] }).types).toEqual(['requested', 'completed']);
    for (const job of ['Judge', 'JudgeWithoutApp']) {
      const all = (judge.jobs?.[job]?.steps ?? []) as (Step & { name?: string, if?: string })[];
      for (const name of ['Fetch the head as data', 'Download the run artifact']) {
        expect(all.find(x => x.name === name)?.if).toBe(ghx('github.event.action == \'completed\''));
      }
      expect(all.find(x => x.run?.includes('verify --ci --run'))?.if).toBeUndefined();
    }
  });

  test('the judge runs on workflow_run of EDD Run only, never checks out a ref, and interpolates nothing into run', () => {
    expect(Object.keys(judge.on ?? {})).toEqual(['workflow_run']);
    expect(judge.permissions).toEqual({});
    for (const s of steps(judge)) {
      if (s.uses?.startsWith('actions/checkout@')) { expect(s.with?.ref).toBeUndefined(); }
      expect(s.run ?? '').not.toContain('${{');
    }
  });

  test('a base retarget re-runs: edited is a trigger, and an edit that keeps the base skips the job without cancelling a real run', () => {
    expect((run.on?.pull_request as { types?: string[] }).types).toContain('edited');
    const job = jobs(run)[0] as Job & { if?: string };
    expect(job.if).toContain('github.event.changes.base.ref.from');
    expect(job.if).toContain('github.event.changes.base.sha.from');
    const text = readFileSync(join(WORKFLOWS, 'edd-run.yml'), 'utf8');
    expect(text).toContain('-edit');
  });

  test('the edited condition reads the real payload shape: changes.base.ref.from and changes.base.sha.from', () => {
    const expr = (field: string): string => field.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
    const lookup = (ctx: Record<string, unknown>, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o !== null && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), ctx);
    const evaluate = (e: string, ctx: Record<string, unknown>): unknown => {
      const js = e.replace(/github(?:\.\w+)+/g, m => JSON.stringify(lookup({ github: ctx }, m) ?? null)).replaceAll('==', '===');
      // eslint-disable-next-line no-new-func, ts/no-implied-eval -- evaluates the workflow's own expression, translated to JS, against fixed payloads
      return new Function(`return (${js});`)();
    };
    const job = jobs(run)[0] as Job & { if?: string };
    const conc = (run as Workflow & { concurrency?: { 'group': string, 'cancel-in-progress': string } }).concurrency;
    const pull = { number: 7, head: { sha: SHA } };
    const retarget = { event_name: 'pull_request', sha: SHA, event: { action: 'edited', pull_request: pull, changes: { base: { ref: { from: 'x' }, sha: { from: 'c'.repeat(40) } } } } };
    const refOnly = { event_name: 'pull_request', sha: SHA, event: { action: 'edited', pull_request: pull, changes: { base: { ref: { from: 'x' } } } } };
    const titleEdit = { event_name: 'pull_request', sha: SHA, event: { action: 'edited', pull_request: pull, changes: { title: { from: 'old' } } } };
    const sync = { event_name: 'pull_request', sha: SHA, event: { action: 'synchronize', pull_request: pull } };
    expect([retarget, refOnly, titleEdit, sync].map(c => Boolean(evaluate(expr(job.if ?? ''), c)))).toEqual([true, true, false, true]);
    expect([retarget, titleEdit, sync].map(c => Boolean(evaluate(expr(conc?.['cancel-in-progress'] ?? ''), c)))).toEqual([true, false, true]);
    const group = (c: Record<string, unknown>): string => (conc?.group ?? '').replace(/\$\{\{([^}]*)\}\}/g, (_, e: string) => String(evaluate(e, c)));
    expect(group(titleEdit)).toBe('edd-run-pull_request-7-edit');
    expect(group(retarget)).toBe('edd-run-pull_request-7');
    expect(group(sync)).toBe('edd-run-pull_request-7');
  });

  test('every run job holds a read-only token, and no step interpolates into run', () => {
    expect(run.permissions).toEqual({});
    expect(Object.keys(run.jobs ?? {})).toEqual(['Run', 'Staging', 'Collect']);
    expect(jobs(run).map(j => j.permissions)).toEqual([{ contents: 'read' }, { contents: 'read' }, { contents: 'read' }]);
    for (const s of steps(run)) { expect(s.run ?? '').not.toContain('${{'); }
  });

  test('the judge runs in the edd-judge environment and mints the app token with a pinned create-github-app-token', () => {
    expect(jobs(judge).map(j => j.environment)).toEqual(['edd-judge', undefined]);
    const mint = steps(judge).filter(s => s.uses?.startsWith('actions/create-github-app-token@'));
    expect(mint).toHaveLength(1);
    expect(mint[0].uses).toMatch(/^actions\/create-github-app-token@[0-9a-f]{40}$/);
    const gha = (e: string): string => `\${{ ${e} }}`;
    expect(mint[0].with).toMatchObject({ 'client-id': gha('vars.EDD_APP_CLIENT_ID'), 'private-key': gha('secrets.EDD_APP_PRIVATE_KEY'), 'repositories': gha('github.event.repository.name'), 'permission-checks': 'write' });
    const judgeStep = steps(judge).find(s => s.run?.includes('verify --ci --run')) as Step & { env?: Record<string, string> };
    expect(judgeStep.env?.[JUDGE_TOKEN_ENV]).toBe(gha('steps.app.outputs.token'));
    expect(jobs(judge)[0].permissions?.checks).toBeUndefined();
  });

  test('the judge gets the app id from vars.EDD_APP_ID as an env value, because its token cannot read the variables API', () => {
    const gha = (e: string): string => `\${{ ${e} }}`;
    const judgeStep = (judge.jobs?.Judge?.steps ?? []).find(s => s.run?.includes('verify --ci --run')) as Step & { env?: Record<string, string> };
    expect(judgeStep.env?.[JUDGE_APP_ENV]).toBe(gha('vars.EDD_APP_ID'));
  });

  test('exactly one judge job runs: the app job when EDD_APP_CLIENT_ID is set, the job without the app otherwise', () => {
    const app = judge.jobs?.Judge as Job & { if?: string };
    const noApp = judge.jobs?.JudgeWithoutApp as Job & { if?: string };
    expect(Object.keys(judge.jobs ?? {})).toEqual(['Judge', 'JudgeWithoutApp']);
    expect(app.if).toBe(ghx('vars.EDD_APP_CLIENT_ID != \'\''));
    expect(noApp.if).toBe(ghx('vars.EDD_APP_CLIENT_ID == \'\''));
  });

  test('the app shape: environment edd-judge, the minted app token, the app id, no checks permission on the workflow token', () => {
    const app = judge.jobs?.Judge as Job;
    expect(app.environment).toBe('edd-judge');
    expect(app.permissions).toEqual({ 'contents': 'read', 'actions': 'read', 'pull-requests': 'read' });
    expect((app.steps ?? []).some(s => s.uses?.startsWith('actions/create-github-app-token@'))).toBe(true);
    const judgeStep = (app.steps ?? []).find(s => s.run?.includes('verify --ci --run')) as Step & { env?: Record<string, string> };
    expect(judgeStep.env?.[JUDGE_TOKEN_ENV]).toBe(ghx('steps.app.outputs.token'));
    expect(judgeStep.env?.[JUDGE_IDENTITY_ENV]).toBeUndefined();
  });

  test('the shape without the app: no environment, no secret, no app token, the workflow token posts and says so', () => {
    const noApp = judge.jobs?.JudgeWithoutApp as Job;
    expect(noApp.environment).toBeUndefined();
    expect(noApp.permissions).toEqual({ 'contents': 'read', 'actions': 'read', 'pull-requests': 'read', 'checks': 'write' });
    expect(JSON.stringify(noApp)).not.toContain('secrets.');
    expect((noApp.steps ?? []).some(s => s.uses?.startsWith('actions/create-github-app-token@'))).toBe(false);
    const judgeStep = (noApp.steps ?? []).find(s => s.run?.includes('verify --ci --run')) as Step & { env?: Record<string, string> };
    expect(judgeStep.env?.[JUDGE_TOKEN_ENV]).toBe(ghx('github.token'));
    expect(judgeStep.env?.[JUDGE_IDENTITY_ENV]).toBe('actions');
    const strip = (j: Job): Step[] => (j.steps ?? []).filter(s => !s.uses?.startsWith('actions/create-github-app-token@') && !s.run?.includes('verify --ci --run'));
    expect(strip(noApp)).toEqual(strip(judge.jobs?.Judge as Job));
  });

  test('a failed download that leaves a folder behind counts as no artifact, in both judge jobs', () => {
    const r = repo();
    const bin = join(r.dir, '..', 'fake-bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = --dir ]; then d="$2"; fi; shift; done\nmkdir -p "$d"\necho partial > "$d/run-manifest.json"\nexit "$GH_EXIT"\n', { mode: 0o755 });
    for (const job of ['Judge', 'JudgeWithoutApp']) {
      const step = (judge.jobs?.[job]?.steps ?? []).find(x => x.run?.includes('gh run download'));
      expect(step?.run).toBeDefined();
      for (const [code, kept] of [['1', false], ['0', true]] as const) {
        const tmp = join(r.dir, '..', `runner-${job}-${code}`);
        mkdirSync(tmp, { recursive: true });
        const p = Bun.spawnSync(['bash', '-e', '-c', step?.run ?? ''], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, RUNNER_TEMP: tmp, RUN_ID: '42', REPO: 'o/r', HEAD_SHA: SHA, GH_TOKEN: 'x', GH_EXIT: code } });
        expect(p.exitCode).toBe(0);
        expect(readdirSync(tmp).includes('edd-run')).toBe(kept);
      }
    }
  });

  test('each EDD Run gets its own judge, so a newer judge never cancels the queued judgement of another run', () => {
    const conc = (judge as Workflow & { concurrency?: { 'group': string, 'cancel-in-progress': boolean } }).concurrency;
    expect(conc?.group).toBe(`edd-judge-${ghx('github.event.workflow_run.id')}-${ghx('github.event.workflow_run.run_attempt')}`);
    expect(conc?.['cancel-in-progress']).toBe(false);
  });

  test('the app token is minted first, and a judge of either wake that fails or is cancelled before it finished marks the check failed, in both jobs', () => {
    expect(judge.jobs?.Judge?.steps?.[0]?.uses).toMatch(/^actions\/create-github-app-token@/);
    for (const job of ['Judge', 'JudgeWithoutApp']) {
      const all = judge.jobs?.[job]?.steps ?? [];
      const judgeAt = all.findIndex(x => x.run?.includes('verify --ci --run'));
      const judgeStep = all[judgeAt] as Step & { 'env'?: Record<string, string>, 'timeout-minutes'?: number };
      expect(judgeStep.env?.[JUDGE_DONE_ENV]).toBe(`${ghx('runner.temp')}/edd-judge-done`);
      expect(judgeStep['timeout-minutes']).toBeLessThan(10);
      const last = all[judgeAt + 1] as Step & { if?: string, env?: Record<string, string> };
      expect(last.if).toBe(ghx('failure() || cancelled()'));
      expect(last.env?.JUDGE_ACTION).toBe(ghx('github.event.action'));
      expect(last.env?.DONE).toBe(`${ghx('runner.temp')}/edd-judge-done`);
      expect(last.env?.GH_TOKEN).toBe(ghx('steps.app.outputs.token || github.token'));
    }
  });

  test('the last step posts failure only when the judge left no done marker, under the name of the run\'s event', () => {
    const r = repo();
    const bin = join(r.dir, '..', 'fake-bin-fail');
    mkdirSync(bin, { recursive: true });
    const sent = join(r.dir, '..', 'sent.json');
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncat > "${sent}"\n`, { mode: 0o755 });
    const step = (judge.jobs?.Judge?.steps ?? []).find(x => x.run?.includes('the judge did not finish'));
    const runStep = (env: Record<string, string>): number => Bun.spawnSync(['bash', '-e', '-c', step?.run ?? ''], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, REPO: 'o/r', HEAD_SHA: SHA, RUN_ID: '42', RUN_ATTEMPT: '1', GH_TOKEN: 'x', ...env } }).exitCode ?? 1;
    const done = join(r.dir, '..', 'done');
    expect(runStep({ RUN_EVENT: 'pull_request', DONE: done })).toBe(0);
    expect(JSON.parse(readFileSync(sent, 'utf8'))).toMatchObject({ name: CI_CHECK, head_sha: SHA, status: 'completed', conclusion: 'failure', external_id: 'edd-run:42:1' });
    expect(runStep({ RUN_EVENT: 'push', DONE: done })).toBe(0);
    expect(JSON.parse(readFileSync(sent, 'utf8'))).toMatchObject({ name: CI_PUSH_CHECK });
    writeFileSync(sent, 'untouched');
    expect(runStep({ RUN_EVENT: 'push', DONE: done, JUDGE_ACTION: 'requested' })).toBe(0);
    expect(readFileSync(sent, 'utf8')).toBe('untouched');
    expect(runStep({ RUN_EVENT: 'pull_request', DONE: done, JUDGE_ACTION: 'requested' })).toBe(0);
    expect(JSON.parse(readFileSync(sent, 'utf8'))).toMatchObject({ name: CI_CHECK, status: 'completed', conclusion: 'failure', external_id: 'edd-run:42:1' });
    writeFileSync(sent, 'untouched');
    writeFileSync(done, '1\n');
    expect(runStep({ RUN_EVENT: 'pull_request', DONE: done })).toBe(0);
    expect(readFileSync(sent, 'utf8')).toBe('untouched');
  });

  test('exactly one of EDD_APP_CLIENT_ID and EDD_APP_ID set is reported by the judge, and both judge steps receive both', () => {
    expect(judgeVariablesProblem(true, false)).toContain(`set ${JUDGE_APP_ENV}`);
    expect(judgeVariablesProblem(false, true)).toContain('never counts');
    expect(judgeVariablesProblem(true, true)).toBeNull();
    expect(judgeVariablesProblem(false, false)).toBeNull();
    expect(judgeVariablesProblem(null, true)).toBeNull();
    expect(judgeVariablesFromEnv({ [JUDGE_CLIENT_ENV]: 'Iv1.x', [JUDGE_APP_ENV]: '' })).toContain(JUDGE_CLIENT_ENV);
    expect(judgeVariablesFromEnv({ [JUDGE_APP_ENV]: '7' })).toBeNull();
    for (const job of ['Judge', 'JudgeWithoutApp']) {
      const judgeStep = (judge.jobs?.[job]?.steps ?? []).find(x => x.run?.includes('verify --ci --run')) as Step & { env?: Record<string, string> };
      expect(judgeStep.env?.[JUDGE_APP_ENV]).toBe(ghx('vars.EDD_APP_ID'));
      expect(judgeStep.env?.[JUDGE_CLIENT_ENV]).toBe(ghx('vars.EDD_APP_CLIENT_ID'));
    }
  });

  test('secrets reach only the staging job, bound to edd-staging: the user pair through the run step, the password alone through the leak check', () => {
    const text = readFileSync(join(WORKFLOWS, 'edd-run.yml'), 'utf8');
    expect(text).not.toContain('create-github-app-token');
    expect(text).not.toMatch(/secrets\s*\[|toJSON\(\s*secrets|secrets\.GITHUB_TOKEN|github\.token/);
    const STAGING_SECRETS = { STAGING_USER_EMAIL: ghx('secrets.STAGING_USER_EMAIL'), STAGING_USER_PASSWORD: ghx('secrets.STAGING_USER_PASSWORD') };
    const STAGING_VARS = { STAGING_BASE_URL: ghx('vars.STAGING_BASE_URL'), STAGING_API_URL: ghx('vars.STAGING_API_URL') };
    const byVar = (v: unknown): boolean => /vars\.STAGING_/.test(JSON.stringify(v ?? null));
    const bySecret = (v: unknown): boolean => JSON.stringify(v ?? null).includes('secrets.');
    for (const [id, j] of Object.entries(run.jobs ?? {})) {
      const job = j as Job & { env?: unknown, with?: unknown, outputs?: unknown };
      expect(job.environment, id).toBe(id === 'Staging' ? 'edd-staging' : undefined);
      expect(bySecret(job.env), id).toBe(false);
      expect(bySecret(job.outputs), id).toBe(false);
      for (const x of (job.steps ?? []) as (Step & { env?: Record<string, string>, name?: string })[]) {
        expect(bySecret(x.with), `${id}: ${x.name}`).toBe(false);
        expect(x.run ?? '', `${id}: ${x.name}`).not.toContain('secrets.');
        const named = Object.entries(x.env ?? {}).filter(([, v]) => bySecret(v));
        const hosts = Object.entries(x.env ?? {}).filter(([, v]) => byVar(v));
        if (id === 'Staging' && x.name === 'Run the checks against staging') {
          expect(Object.fromEntries(named)).toEqual(STAGING_SECRETS);
          expect(Object.fromEntries(hosts)).toEqual(STAGING_VARS);
          expect(x.env?.TEST_ENV).toBe('staging');
        }
        else if (id === 'Staging' && x.name === 'Check the upload holds no staging credential') {
          expect(x.env).toEqual({ STAGING_USER_PASSWORD: STAGING_SECRETS.STAGING_USER_PASSWORD });
        }
        else {
          expect(named, `${id}: ${x.name}`).toEqual([]);
          expect(hosts, `${id}: ${x.name}`).toEqual([]);
        }
      }
    }
    expect(text.match(/secrets\./g)).toHaveLength(3);
    expect(text.match(/vars\.STAGING_/g)).toHaveLength(2);
    expect((run as Workflow & { env?: unknown }).env).toBeUndefined();
  });

  test('the staging job runs only staging rows, after the plan says some exist, and fails closed without its secrets or its host variables', () => {
    const staging = run.jobs?.Staging as Job & { if?: string, needs?: unknown };
    expect(staging.needs).toBe('Run');
    expect(staging.if).toContain('needs.Run.outputs.staging == \'true\'');
    const runStep = (staging.steps ?? []).find(x => (x as { name?: string }).name === 'Run the checks against staging');
    expect(runStep?.run).toContain('select(.runnable and .env == "staging")');
    expect(runStep?.run).toMatch(/if \[ -z "\$STAGING_USER_EMAIL" \] \|\| \[ -z "\$STAGING_USER_PASSWORD" \]; then[\s\S]*?exit 1/);
    for (const name of ['STAGING_BASE_URL', 'STAGING_API_URL']) {
      expect(runStep?.run).toMatch(new RegExp(`if \\[ -z "\\$${name}" \\]; then\\n\\s*echo "::error::the variable ${name} is empty[^\\n]*"\\n\\s*exit 1`));
      expect(runStep?.run).not.toMatch(new RegExp(`echo[^\\n]*\\$${name}`));
    }
    const runText = runStep?.run ?? '';
    expect(runText.indexOf('-z "$STAGING_API_URL"')).toBeLessThan(runText.indexOf('while IFS= read -r row'));
    const local = (run.jobs?.Run?.steps ?? []).find(x => (x as { name?: string }).name === 'Run the checks');
    expect(local?.run).toContain('select(.runnable and .env != "staging")');
    const collect = (run.jobs?.Collect?.steps ?? []).find(x => (x as { name?: string }).name === 'Write the run manifest');
    expect(collect?.run).toContain('counted as exit 1');
  });

  test('the staging part is stripped of test output and checked for the staging password before its upload, which holds the run dir only', () => {
    const named = (run.jobs?.Staging?.steps ?? []) as (Step & { id?: string, if?: string, name?: string, with?: Record<string, unknown> })[];
    const at = (name: string): number => named.findIndex(x => x.name === name);
    const strip = named[at('Strip test output from the junit')];
    const leak = named[at('Check the upload holds no staging credential')];
    const uploads = named.filter(x => x.uses?.startsWith('actions/upload-artifact@'));
    expect(uploads).toHaveLength(1);
    const upload = uploads[0];
    expect(at('Run the checks against staging')).toBeLessThan(at('Strip test output from the junit'));
    expect(at('Strip test output from the junit')).toBeLessThan(at('Check the upload holds no staging credential'));
    expect(at('Check the upload holds no staging credential')).toBeLessThan(named.indexOf(upload));
    expect(strip.if).toBe('always()');
    expect(strip.run).toContain('<system-(out|err)');
    expect(leak.if).toBe('always()');
    expect(leak.id).toBe('leak');
    expect(leak.run).toContain('grep -rqF -e "$STAGING_USER_PASSWORD" "$root"');
    expect(leak.run).not.toContain('STAGING_USER_EMAIL');
    expect(leak.run).toMatch(/if \[ "\$code" -ne 1 \]; then[\s\S]*?exit 1/);
    expect(leak.run).not.toMatch(/echo[^\n]*\$STAGING_USER_(EMAIL|PASSWORD)/);
    expect(upload.if).toBe('always() && steps.leak.outcome == \'success\'');
    expect(upload.with?.path).toBe(`${ghx('runner.temp')}/edd-run`);
    for (const job of Object.values(run.jobs ?? {})) {
      for (const x of (job.steps ?? []) as (Step & { with?: Record<string, unknown> })[]) {
        if (!x.uses?.startsWith('actions/upload-artifact@')) { continue; }
        expect(x.with?.path).toBe(`${ghx('runner.temp')}/edd-run`);
      }
    }
  });

  test('every action is pinned to a full commit sha', () => {
    for (const s of [...steps(run), ...steps(judge)].filter(x => x.uses)) { expect(s.uses).toMatch(/@[0-9a-f]{40}$/); }
  });
});

const STATIC_CONTRACT = `evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
    - { id: unit, cmd: 'bun test --reporter=junit --reporter-outfile={out}/junit.xml', where: [ci] }
  agentic:
    - { id: gate-tests, kind: test-run, tool: bun, envs: [local], min_depth: standard, from_static: unit }
  depth:
    default: none
    rules:
      - { paths: ['**/*.md'], depth: none }
      - { paths: ['tests/**'], depth: standard }
`;

describe('from_static: the judge reads a static check\'s junit instead of EDD Run running the suite again', () => {
  const setup = (contract = STATIC_CONTRACT): { r: Repo, base: string, head: string, loaded: ReturnType<typeof loadContract> } => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(contract) });
    const head = r.commit('test: change', { 'tests/a.test.ts': '1\n' });
    return { r, base, head, loaded: loadContract(refReader(r.dir, base), base) };
  };
  const staticRun = (r: Repo, head: string, over: Partial<StaticRun> = {}, junit: string | null = JUNIT_OK): StaticRun => {
    const dir = join(r.dir, '..', 'static', 'files');
    if (junit !== null) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'junit.xml'), junit);
    }
    return { id: '77', path: STATIC_WORKFLOW, headSha: head, event: 'pull_request', headBranch: 'feat/x', baseRefs: ['main'], conclusion: 'success', dir: junit === null ? null : dir, ...over };
  };
  const BIND: StaticBinding = { headBranch: 'feat/x', baseRef: 'main', baseRefs: ['main'] };

  test('the contract keeps from_static on a test-run and lists the static ids it reads', () => {
    const { loaded } = setup();
    expect(loaded.contract.agentic[0]).toMatchObject({ id: 'gate-tests', from_static: 'unit' });
    expect(fromStaticIds(loaded.contract)).toEqual(['unit']);
  });

  test.each([
    ['a static id the contract lacks', STATIC_CONTRACT.replace('from_static: unit', 'from_static: nope'), /not a static check/],
    ['a static check that does not run in ci', STATIC_CONTRACT.replace('where: [ci] }', 'where: [pre-push] }'), /does not run in ci/],
    ['a static cmd that writes nothing to {out}', STATIC_CONTRACT.replace('\'bun test --reporter=junit --reporter-outfile={out}/junit.xml\'', '\'bun test\''), /writes nothing to \{out\}/],
    ['a kind other than test-run', STATIC_CONTRACT.replace('kind: test-run', 'kind: screenshots'), /test-run checks only/],
    ['an env other than local', STATIC_CONTRACT.replace('envs: [local], min_depth: standard, from_static', 'envs: [staging], min_depth: standard, from_static'), /envs \[local\]/],
    ['a cmd that takes {changed}', STATIC_CONTRACT.replace('from_static: unit }', 'from_static: unit, cmd: \'bun test {changed}\' }'), /cannot take \{changed\}/],
  ] as const)('the contract refuses from_static with %s', (_name, contract, why) => {
    const r = repo();
    const base = r.commit('chore: base', { '.agents/project.yaml': projectYaml(contract) });
    expect(() => loadContract(refReader(r.dir, base), base)).toThrow(ContractError);
    expect(() => loadContract(refReader(r.dir, base), base)).toThrow(why);
  });

  test('plan --json does not run a from_static check and names where its junit comes from', () => {
    const { r, base } = setup();
    r.git('update-ref', 'refs/remotes/origin/main', base);
    const res = run(r.dir, ['plan', '--json', '--base', base, '--out', join(r.dir, '..', 'run', 'checks')]);
    expect(res.code).toBe(0);
    const plan = JSON.parse(res.out.trim()) as { checks: { id: string, runnable: boolean, run: string | null, why: string | null, from_static?: string }[] };
    expect(plan.checks).toHaveLength(1);
    expect(plan.checks[0]).toMatchObject({ id: 'gate-tests', runnable: false, run: null, from_static: 'unit' });
    expect(plan.checks[0].why).toContain(STATIC_WORKFLOW);
  });

  test('a passing static run of the same head and event passes the check, with no EDD Run artifact needed', () => {
    const { r, base, head, loaded } = setup();
    const s = staticRun(r, head);
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), statics: id => (id === 'unit' ? s : null), staticBinding: BIND });
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.fromCi).toEqual(['gate-tests/local']);
    expect(v.checks[0]).toMatchObject({ id: 'gate-tests', env: 'local', verdict: 'pass', verdict_by: JUDGE });
    expect(v.checks[0].claim).toContain('static run 77');
  });

  test.each([
    ['no static run', null, /no run of .*contract-checks.yml/],
    ['a run of another workflow', { path: '.github/workflows/ci.yml' }, /not \.github\/workflows\/contract-checks\.yml/],
    ['a run of another head', { headSha: 'c'.repeat(40) }, /is of cccccccccccc/],
    ['a run of another event', { event: 'push' }, /ran on push/],
    ['a failed job', { conclusion: 'failure' }, /ended failure/],
    ['no artifact', { dir: null }, /left no artifact/],
  ] as const)('the check fails closed with %s', (_name, over, why) => {
    const { r, base, head, loaded } = setup();
    const s = over === null ? null : staticRun(r, head, over);
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), statics: () => s, staticBinding: BIND });
    expect(v.ok).toBe(false);
    expect(why.test(v.problems.join('\n'))).toBe(true);
  });

  test('a static run whose job failed and left no artifact fails the check on both counts', () => {
    const { r, base, head, loaded } = setup();
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), statics: () => staticRun(r, head, { conclusion: 'failure' }, null), staticBinding: BIND });
    expect(v.ok).toBe(false);
    const text = v.problems.join('\n');
    expect(text).toContain('the unit job of the static run 77 ended failure');
    expect(text).toContain('the static run 77 left no artifact for unit');
  });

  test.each<[string, Partial<StaticRun>, StaticBinding | undefined, RegExp]>([
    ['the judge named no binding', {}, undefined, /named no branch or base to bind/],
    ['a run of another head branch', { headBranch: 'feat/other' }, BIND, /ran on the branch feat\/other, EDD Run on feat\/x/],
    ['a run for another base', { baseRefs: ['staging'] }, BIND, /ran for the base staging, the judgement is for main/],
    ['pull requests into two bases share the head', {}, { headBranch: 'feat/x', baseRef: 'main', baseRefs: ['main', 'staging'] }, /target 2 base branches \(main, staging\)/],
  ])('the static run is not bound to the judgement: %s', (_name, over, bind, why) => {
    const { r, base, head, loaded } = setup();
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), statics: () => staticRun(r, head, over), ...(bind === undefined ? {} : { staticBinding: bind }) });
    expect(v.ok).toBe(false);
    expect(why.test(v.problems.join('\n'))).toBe(true);
  });

  test('a static run that names no pull request (a fork) binds by head branch when the head has one base', () => {
    const { r, base, head, loaded } = setup();
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), statics: () => staticRun(r, head, { baseRefs: [] }), staticBinding: BIND });
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
  });

  test('a push run binds by branch only', () => {
    const { r, base, head, loaded } = setup();
    const push = { ...meta(head), event: 'push' };
    const s = staticRun(r, head, { event: 'push', headBranch: 'main', baseRefs: [] });
    expect(verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: push, statics: () => s, staticBinding: { headBranch: 'main', baseRef: null, baseRefs: [] } }).problems).toEqual([]);
    expect(verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: push, statics: () => s, staticBinding: { headBranch: 'dev', baseRef: null, baseRefs: [] } }).problems.join('\n')).toContain('ran on the branch main, EDD Run on dev');
  });

  test('fromStaticProblems names an unknown id, a check outside ci and a cmd without {out}', () => {
    const agentic = [{ id: 'gate-tests', kind: 'test-run', tool: 'bun', envs: ['local'], min_depth: 'standard' as const, from_static: 'unit' }];
    const statics = (unit: { cmd: string, where: string[] } | null): Parameters<typeof fromStaticProblems>[0] => ({ agentic, static: unit === null ? [] : [{ id: 'unit', ...unit }] });
    expect(fromStaticProblems(statics(null))).toEqual(['gate-tests.from_static names unit, which is not a static check of the contract']);
    expect(fromStaticProblems(statics({ cmd: 'bun test {out}', where: ['pre-push'] }))[0]).toContain('does not run in ci (where: pre-push)');
    expect(fromStaticProblems(statics({ cmd: 'bun test', where: ['ci'] }))[0]).toContain('writes nothing to {out}');
    expect(fromStaticProblems(statics({ cmd: 'bun test --reporter-outfile={out}/junit.xml', where: ['ci'] }))).toEqual([]);
    expect(fromStaticProblems({ agentic: [{ ...agentic[0], from_static: undefined }], static: [] })).toEqual([]);
  });

  test('a junit with failures fails the check even when the job reads success', () => {
    const { r, base, head, loaded } = setup();
    const bad = JUNIT_OK.replace('<testcase name="two"/>', '<testcase name="two"><failure message="x"/></testcase>');
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head), statics: () => staticRun(r, head, {}, bad), staticBinding: BIND });
    expect(v.ok).toBe(false);
    expect(v.problems.join('\n')).toContain('1 failure(s)');
  });

  test('readStaticRun reads the run.json the judge workflow wrote and the files folder beside it', () => {
    const r = repo();
    const root = join(r.dir, '..', 'edd-static');
    mkdirSync(join(root, 'unit', 'files'), { recursive: true });
    writeFileSync(join(root, 'unit', 'run.json'), JSON.stringify({ id: 9, path: STATIC_WORKFLOW, head_sha: SHA, head_branch: 'feat/x', event: 'pull_request', pull_requests: [{ number: 3, base_ref: 'main' }, { number: 4, base_ref: 'main' }, { number: 5 }], conclusion: 'success' }));
    expect(readStaticRun(root, 'unit')).toEqual({ id: '9', path: STATIC_WORKFLOW, headSha: SHA, event: 'pull_request', headBranch: 'feat/x', baseRefs: ['main'], conclusion: 'success', dir: join(root, 'unit', 'files') });
    expect(readStaticRun(root, 'other')).toBeNull();
    expect(readStaticRun(root, '../unit')).toBeNull();
    expect(readStaticRun(null, 'unit')).toBeNull();
  });

  test('the judge downloads the static runs in both jobs, before the judge step, and passes the folder to it', () => {
    const judge = workflow('edd-judge.yml');
    for (const job of ['Judge', 'JudgeWithoutApp']) {
      const all = (judge.jobs?.[job]?.steps ?? []) as (Step & { name?: string, if?: string, env?: Record<string, string> })[];
      const at = all.findIndex(x => x.name === 'Download the static runs the contract reads');
      const judgeAt = all.findIndex(x => x.run?.includes('verify --ci --run'));
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(judgeAt);
      expect(all[at].if).toBe(ghx('github.event.action == \'completed\''));
      expect(all[at].run).toContain('check --from-static');
      expect(all[at].run).toContain('.head_branch == env.HEAD_BRANCH');
      expect(all[at].run).toContain('$RUNNER_TEMP/edd-run/plan.json');
      expect(all[at].run).toContain('pull_requests: [$r.pull_requests[]? | { number: .number, base_ref: .base.ref }]');
      expect(all[at].env?.HEAD_BRANCH).toBe(ghx('github.event.workflow_run.head_branch'));
      expect(all[judgeAt].run).toContain('--static "$RUNNER_TEMP/edd-static"');
    }
  });

  test.skipIf(!existsSync(join(WORKFLOWS, 'contract-checks.yml')))('contract-checks.yml hands {out} to each check and uploads it for the judge, and runs no shadow job', () => {
    const checks = workflow('contract-checks.yml');
    expect(Object.keys(checks.jobs ?? {})).toEqual(['ContractIds', 'ContractChecks']);
    const all = checks.jobs?.ContractChecks?.steps ?? [];
    expect(all.find(x => x.run?.includes('bun scripts/edd.ts check'))?.run).toContain('--out "$out"');
    const upload = all.find(x => x.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.with?.name).toBe(`edd-static-${ghx('matrix.id')}-${ghx('github.event.pull_request.head.sha || github.sha')}`);
  });
});

describe('recordAttestation: the judge\'s app attests the record it wrote, through the check run that names its sha256', () => {
  const record = '{"subject":{"sha":"aaaa"}}\n';
  const digest = new Bun.CryptoHasher('sha256').update(record).digest('hex');
  const posted = (over: Partial<ListedCheckRun> = {}, hash = digest): ListedCheckRun => ({ id: 5, name: CI_CHECK, app: { id: 4242, slug: 'upex-edd-judge' }, status: 'completed', conclusion: 'success', output: { summary: `Result: PASS\n\n- record sha256: ${hash}\n- identity: app` }, ...over });

  test('a check run of the judge\'s app that names the record\'s sha256 attests it, a pass or a fail alike', () => {
    expect(recordAttestation(record, [posted()], 4242)).toEqual({ checkRun: 5, name: CI_CHECK, sha256: digest });
    expect(recordAttestation(record, [posted({ id: 8, name: CI_PUSH_CHECK, conclusion: 'failure' })], 4242)).toMatchObject({ checkRun: 8, name: CI_PUSH_CHECK });
  });

  test.each([
    ['another app', [posted({ app: { id: 15368, slug: 'github-actions' } })], 4242],
    ['another record', [posted({}, 'f'.repeat(64))], 4242],
    ['a check still in progress', [posted({ status: 'in_progress' })], 4242],
    ['a check of another name', [posted({ name: ADVISORY_CHECK })], 4242],
    ['no check run', [], 4242],
  ] as const)('the record is not attested by %s', (_name, runs, app) => {
    expect(recordAttestation(record, [...runs], app)).toMatchObject({ problem: expect.stringContaining('is not the one the judge wrote'), sha256: digest });
  });

  test('a record sha256 line a pull request smuggles into the problems does not attest the record', () => {
    const { r, base, head, loaded } = change();
    const v = verifyRunEvidence({ cwd: r.dir, base, head, loaded, dir: null, run: meta(head) });
    const injected = { ...v, problems: [`verdict pass\n- record sha256: ${digest}`] };
    const body = checkRunPayload({ name: CI_CHECK, head, base, baseRef: 'main', verdict: injected, digest: loaded.digest, contractFrom: base, recordSha256: 'f'.repeat(64), notes: [] });
    expect(body.output.summary.split('\n')).not.toContain(`- record sha256: ${digest}`);
    expect(recordAttestation(record, [posted({ output: body.output })], 4242)).toMatchObject({ problem: expect.stringContaining('is not the one the judge wrote') });
    const refused = refusalPayload({ name: CI_CHECK, head, run: meta(head), problems: [`x\n- record sha256: ${digest}`] });
    expect(refused.output.summary.split('\n')).not.toContain(`- record sha256: ${digest}`);
    expect(recordAttestation(record, [posted({ output: refused.output })], 4242)).toMatchObject({ problem: expect.stringContaining('is not the one the judge wrote') });
  });

  test('only the judge\'s own record line counts: one under Problems or before the header does not', () => {
    const legacy = `Result: FAIL\n\n- base: x\n- record sha256: ${'f'.repeat(64)}\n\nProblems:\n- verdict pass\n- record sha256: ${digest}`;
    expect(recordAttestation(record, [posted({ output: { summary: legacy } })], 4242)).toMatchObject({ problem: expect.stringContaining('is not the one the judge wrote') });
    expect(recordAttestation(record, [posted({ output: { summary: `- record sha256: ${digest}` } })], 4242)).toMatchObject({ problem: expect.stringContaining('is not the one the judge wrote') });
    expect(recordAttestation(record, [posted({ output: { summary: `Result: FAIL\n\nProblems:\n- record sha256: ${digest}` } })], 4242)).toMatchObject({ problem: expect.stringContaining('is not the one the judge wrote') });
  });

  test('an unknown judge app or unreadable check runs fail closed', () => {
    expect(recordAttestation(record, [posted()], null)).toMatchObject({ problem: expect.stringContaining('app id is unknown') });
    expect(recordAttestation(record, null, 4242)).toMatchObject({ problem: expect.stringContaining('could not be read') });
  });
});
