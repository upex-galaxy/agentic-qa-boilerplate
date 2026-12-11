#!/usr/bin/env bun
import type { AgenticCheck, Depth, LoadedContract, ProjectFacts, Reader, StaticCheck } from './lib/edd/contract.ts';
import type { DoctorHost } from './lib/edd/doctor.ts';
import type { Hop, PromoteVerdict } from './lib/edd/promote.ts';
import type { EvidenceRecord, ReadyState, StaticResult } from './lib/edd/record.ts';
import type { BaseTip, CheckRunPost, JudgeHost, JudgeRun, ListedCheckRun, PlanEntry, PullGroup, PullRef, PushActivity, RunKey, RunMeta, RunState, RunVerdict, WorkflowRunEvent } from './lib/edd/run-evidence.ts';
import type { LabeledPr, TierResult } from './lib/edd/tier.ts';
import type { AgenticVerdict } from './lib/edd/verify.ts';

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { AGENTIC_SCHEMA, collectChecks, evidenceMessage, plannedVerdicts } from './lib/edd/attest.ts';
import { BranchPolicyError, resolveBranchPolicy } from './lib/edd/branch-policy.ts';
import { ContractError, DEPTHS, fromStaticIds, loadContract, pushPolicyOf, refReader, sha256, treeReader } from './lib/edd/contract.ts';
import { deployedEnvs, envLabel, findDeployment } from './lib/edd/deployment.ts';
import { fileDepth, gatePathsTouched, globMatch } from './lib/edd/depth.ts';
import { applyFixes, doctorExitCode, doctorReport, formatDoctor, runDoctor } from './lib/edd/doctor.ts';
import { changedFiles, cleanEnv, commitTime, EMPTY_TREE, git, isCommit, isZeroOid, mergeBase, primaryRoot, remoteSlug, repoRoot, resolveCommit, treeOf } from './lib/edd/git.ts';
import { DiffTooLarge, patchId } from './lib/edd/patch-id.ts';
import { fileState, ghHost, gitDeps, incidentPause, promoteJudgeApp, promotionChecks, runPromotion } from './lib/edd/promote-run.ts';
import { checkPromotionRange, verifyPromotion, verifyPromotionMerge } from './lib/edd/promote.ts';
import { artifactsRoot, pruneArtifacts, readRecord, RECORD_SCHEMA, RENDER_MARKER, renderMarkdown, renderReady, scrubLine, writeRecord } from './lib/edd/record.ts';
import { ADVISORY_CHECK, appCheckPoster, changedScope, checkRunPayload, CI_CHECK, CI_PUSH_CHECK, ciEnvs, ciSkipReason, editOnlyRun, everyJobSkipped, expectedJudgeApp, fillChanged, fromStaticWhy, inProgressPayload, JUDGE_DONE_ENV, JUDGE_TOKEN_ENV, judgeIdentity, judgeRange, judgesNothingVia, judgeVariablesFromEnv, legacyComment, newerJudgement, NOT_FORGERY_PROOF, notRunnable, noVerdictAction, pagedList, PLAN_SCHEMA, plannedBase, protectedBaseTips, pullsToJudge, pushBase, pushJudged, readStaticRun, recordAttestation, refusalPayload, repostProblem, RUN_WORKFLOW, runAndJudgeFinished, runContext } from './lib/edd/run-evidence.ts';
import { commitSigners, seedAllowedSigners, seedWarns, signersAt } from './lib/edd/signers.ts';
import { isTestFile } from './lib/edd/test-discovery.ts';
import { candidateDeploymentProblems, labeledPrsFrom, prCommitsFrom, promotionTier } from './lib/edd/tier.ts';
import { authorSessions, changeDepthWithKeys, coverageProblems, gateKeysChanged, isEvidenceCommit, testerProblems, untouchedCopy, verifyAgentic } from './lib/edd/verify.ts';

const USAGE = `Usage: bun run edd <command>

  attest [--base <ref>] [--depth <d>] [--tester <label>] [--verdict pass] [--session <label>] [--worktree <name>]
           Hash the artifacts of HEAD under .session/evidence/artifacts/<sha>/<check>/<env>/
           and create the signed, empty evidence commit on top of HEAD. --tester
           (or EDD_TESTER) is the tester's own label, the verdict_by of every
           check whose verdict.json names none; it must differ from the
           Session trailer of the code commits at depth standard and deeper.
           --verdict pass (needs --tester): for each test-run check folder with
           no verdict.json, write one from its junit.xml (verdict pass, the
           tester as verdict_by, the counts and the contract cmd as claim; zero
           tests only where the check sets allow_empty); for each screenshots
           folder, one whose claim lists each image with its sha256.
           Refused, with nothing written, on a missing or unparsable junit.xml,
           no test run, a failure or error, a screenshots folder with no image or
           with a symbolic link, or a check of another kind.
  plan [--base <ref>]
           Before the first commit of a change: print its depth, the agentic checks it
           needs with the command each one runs, and the next command. Counts
           uncommitted and untracked files too.
  plan --json [--base <ref>] [--out <dir>]
           For the CI run job: print the plan of HEAD against --base as one JSON
           line. With --base the contract is read from that commit. Each required
           check, per env, says whether CI can run it and the command with {out}
           (<dir>/<check>/<env>, default the artifacts folder of HEAD), {env},
           {url} and {changed} filled in. Committed files only.
  gate     Pre-push evidence gate (reads git's pre-push refs on stdin; with none,
           checks HEAD against the production branch). Writes the record.
  plan --promote <source> <target> [<candidate>] [--depth <d>] [--deployment <sha>]
           Print the risk tier of a promotion range (evidence.promote) and the checks
           it needs: before the merge on the exact candidate (default origin/<source>),
           and the smoke after the deploy. --deployment checks that a deployment runs
           the candidate. Exit 0 computed or nothing to promote, 1 refused, 2 no
           branch_policy map or no evidence.promote block. Runs nothing, writes nothing.
  promote <source> <target> [--timeout <minutes>] [--interval <seconds>]
           One hop of the feeds chain on the auto path: verify --promote and the risk
           tier on the candidate (origin/<source>), open or update the one promotion PR
           <source> -> <target>, wait for the required checks on the candidate (default
           30 minutes, every 30 seconds), merge with a merge commit pinned to the
           candidate when git:policy verify --merge agrees, read the merge back, post
           the release notice as a PR comment. State: .session/edd/promote/. Exit 0
           merged and noticed or nothing to promote, 1 blocked or refused (run again
           to resume), 2 no branch_policy map, 3 target human-approves or manual, or
           promote_method ff-only (package 8b).
  deployment <check-id> [<candidate>] [--env-file <path>]
           Before a promotion check runs: when the evidence.agentic check names an env
           other than local, find a GitHub deployment of the candidate (default HEAD)
           in that env (or the GitHub environment evidence.github_environments maps it
           to), in declared order, whose latest status is success. Found: print
           it and, with --env-file (the workflow passes $GITHUB_ENV), write EDD_ENV and
           EDD_DEPLOYMENT_URL. None, or the deployments cannot be read: exit 1 with the
           reason. A check whose envs are only local needs none: exit 0, nothing written.
  verify [--base <ref>] [<head>]
           Check the agentic evidence of a range and print the verdict.
  verify --promote <source> <target> [<candidate>]
           Verify a promotion: every hop (merge commit or direct push) the candidate
           (default origin/<source>) holds over origin/<target> carries valid evidence.
           The contract comes from the default branch. Exit 0 verified or nothing to
           promote, 1 refused, 2 no branch_policy map (no promotion chain).
  verify --ci
           Legacy CI verifier of a signed evidence commit, which no shipped workflow
           runs any more: reads the GitHub event as data, writes the record, the job
           summary and the PR comment.
  verify --ci --ready
           For evidence.yml (pull_request_target): refresh the pull request's ready
           snapshot (threads, bot review, assignee, tracker link, title) in the
           sticky comment. Judges nothing and posts no check. Exit 0.
  verify --ci --run <dir> [--static <dir>]
           CI judge (edd-judge.yml, workflow_run of EDD Run): reads the run named by
           the event and its downloaded artifact <dir> as data (and, for a check that
           declares from_static, the static run the judge workflow downloaded to
           --static <dir>/<id>/), judges it against
           the base contract (verifyRunEvidence; a signed evidence commit in the
           range is judged the legacy way), writes the record and the job summary,
           and posts edd/evidence (or edd/evidence (push)) through the Checks API on
           the head. On the requested event it only marks edd/evidence in progress.
           Exit 0 pass, 1 fail or refused.
  verify --record <file>
           Check that an evidence record is the one the judge wrote: a completed
           edd/evidence or edd/evidence (push) check run of the judge's GitHub App
           on the record's subject names its sha256. Exit 0 attested, 1 not.
  render [--pr] [<sha>]
           Print the record of <sha> (default HEAD) as the PR's ## Evidence block.
  prune [--days <n>] [--dry-run]
           Delete artifact folders past the retention; records are never deleted.
  check <id> [--out <dir>]
           Run one static check of the contract whose where includes ci; {out} in
           its cmd becomes <dir> (default a new temporary folder).
  check --list
           Print the ids of the contract's ci checks as a JSON array.
  check --from-static
           Print the static check ids that an agentic check reads through
           from_static, as a JSON array.
  contract
           Load the evidence contract from the working tree's .agents/project.yaml and
           print the first rule it breaks. Exit 0 valid, 1 rejected. The updater runs
           it after a sync, because a tightened loader can reject a frozen project.yaml.
  doctor [--json] [--offline] [--fix] [--list-tests]
           Check the repository's EDD contract, test discovery, signers, branches,
           and host setup. Exits 0 when clean, 1 on any error or warning, 2 when
           doctor cannot run.
  signers [--replace]
           Write the public key of git's user.signingkey to .agents/edd/allowed_signers
           when the file lists no signer yet (--replace: even when it does).
`;

const argv = process.argv.slice(2);
const cmd = argv[0];

function flag(name: string): string | null {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

function has(name: string): boolean {
  return argv.includes(name);
}

function positional(): string[] {
  const out: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      if (['--base', '--depth', '--tester', '--verdict', '--session', '--worktree', '--days', '--deployment', '--timeout', '--interval', '--env-file', '--out', '--run', '--static', '--record'].includes(argv[i])) { i++; }
      continue;
    }
    out.push(argv[i]);
  }
  return out;
}

function say(line: string): void {
  console.log(scrubLine(line));
}

function die(msg: string): never {
  console.error(scrubLine(`edd: ${msg}`));
  process.exit(1);
}

const CWD = (() => {
  try { return repoRoot(process.cwd()); }
  catch {
    console.error(scrubLine('edd: not inside a git repository'));
    process.exit(cmd === 'doctor' ? 2 : 1);
  }
})();
const PRIMARY = primaryRoot(CWD);

function identity(): { worktree: string, session: string } {
  return {
    worktree: flag('--worktree') ?? process.env.EDD_WORKTREE ?? (CWD === PRIMARY ? 'primary' : basename(CWD)),
    session: flag('--session') ?? process.env.EDD_SESSION ?? 'unknown',
  };
}

function scriptSha(read: Reader): string | null {
  const src = read('scripts/edd.ts');
  return src === null ? null : sha256(src);
}

function originSlug(): string | null {
  return remoteSlug(CWD);
}

function load(read: Reader, source: string): LoadedContract {
  try { return loadContract(read, source); }
  catch (e) {
    if (e instanceof ContractError) { return die(`contract at ${source}: ${e.message}`); }
    throw e;
  }
}

function tryLoad(read: Reader, source: string): LoadedContract | string {
  try { return loadContract(read, source); }
  catch (e) {
    if (e instanceof ContractError) { return `contract at ${source}: ${e.message}`; }
    throw e;
  }
}

function checkEnv(): Record<string, string | undefined> {
  const env = cleanEnv();
  delete env.EDD_PASSED;
  return env;
}

async function runStatic(checks: StaticCheck[]): Promise<StaticResult[]> {
  for (const c of checks) { say(`edd: running ${c.id}: ${c.cmd}`); }
  return Promise.all(checks.map(async (c): Promise<StaticResult> => {
    const ranAt = new Date().toISOString();
    const t0 = performance.now();
    const cmd = c.cmd.includes('{out}') ? c.cmd.replaceAll('{out}', mkdtempSync(join(tmpdir(), `edd-static-${c.id}-`))) : c.cmd;
    const p = Bun.spawn(['sh', '-c', cmd], { cwd: CWD, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: checkEnv() });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    const ms = Math.round(performance.now() - t0);
    const output = `${out}${err}`;
    const exit = code ?? 1;
    if (exit !== 0) {
      say(`edd: ${c.id} exited ${exit}, its last lines:`);
      console.log(output.split('\n').slice(-40).join('\n'));
    }
    return { id: c.id, cmd: c.cmd, exit, ms, output_sha256: sha256(output), ran_at: ranAt };
  }));
}

function touches(files: string[], loaded: LoadedContract, base: string, head: string): EvidenceRecord['touches_gate'] {
  const paths = gatePathsTouched(files, loaded.contract.human.paths);
  const keys = gateKeysChanged(CWD, base, head, loaded);
  return { touched: paths.length > 0 || keys.length > 0, paths, keys };
}

function directPushVerdict(v: AgenticVerdict, branch: string): AgenticVerdict {
  const kept = v.evidenceCommit === null ? v.problems : [];
  const problems = v.required.length === 0
    ? kept
    : [...kept, `depth ${v.depth} requires agentic evidence (${v.required.join(', ')}), which CI produces on a pull request: git_strategy.policy.direct_push_to_protected evidence lets a direct push to ${branch} through only when the base contract requires no agentic check, so push a branch and open a pull request into ${branch} that auto-merges once edd/evidence is green`];
  return { ...v, ok: problems.length === 0, evidenceCommit: null, signature: 'absent', signer: null, checks: [], problems };
}

function emptyAgentic(depth: Depth, reasons: string[], pid: string): AgenticVerdict {
  return { ok: true, required: [], depth, depthReasons: reasons, patchId: pid, evidenceCommit: null, signature: 'absent', signer: null, checks: [], problems: [] };
}

function record(parts: {
  sha: string
  base: string
  branch: string | null
  repo: string | null
  remoteRef: string | null
  flow: EvidenceRecord['push']['flow']
  where: EvidenceRecord['push']['where']
  loaded: LoadedContract
  read: Reader
  agentic: AgenticVerdict
  statics: StaticResult[]
  ready: ReadyState | null
  touches: EvidenceRecord['touches_gate']
  problems: string[]
}): EvidenceRecord {
  const { agentic: v } = parts;
  const problems = [...parts.problems, ...v.problems];
  const pass = problems.length === 0 && v.ok && parts.statics.every(s => s.exit === 0);
  const id = identity();
  return {
    schema: RECORD_SCHEMA,
    subject: { sha: parts.sha, tree: treeOf(CWD, parts.sha), patch_id: v.patchId, base: parts.base, branch: parts.branch, repo: parts.repo },
    push: { remote_ref: parts.remoteRef, flow: parts.flow, where: parts.where },
    contract: { digest: parts.loaded.digest, read_from: parts.loaded.source, declared: parts.loaded.declared, shape: parts.loaded.shape, depth: v.depth, depth_reasons: v.depthReasons, warnings: parts.loaded.warnings },
    static: parts.statics,
    agentic: { required: v.required, evidence_commit: v.evidenceCommit, signature: v.signature, signer: v.signer, checks: v.checks },
    ready: parts.ready,
    touches_gate: parts.touches,
    problems,
    producer: { script_sha256: scriptSha(parts.read), worktree: id.worktree, session: id.session },
    result: pass ? 'pass' : 'fail',
    written_at: new Date().toISOString(),
  };
}

interface PushLine { localRef: string, localSha: string, remoteRef: string, remoteSha: string }

function parseRefs(text: string): PushLine[] {
  return text.split('\n').map(l => l.trim().split(/\s+/)).filter(p => p.length >= 4).map(([localRef, localSha, remoteRef, remoteSha]) => ({ localRef, localSha, remoteRef, remoteSha }));
}

interface Target { ref: string, sha: string, why: string }

function defaultBranch(production: string): { name: string, tip: string | null, label: string } {
  const sym = git(CWD, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const ref = sym.code === 0 ? sym.out.trim() : '';
  if (ref.startsWith('refs/remotes/origin/')) {
    const name = ref.slice('refs/remotes/origin/'.length);
    return { name, tip: resolveCommit(CWD, ref), label: `origin/${name}, the default branch the CI verifier reads` };
  }
  return { name: production, tip: resolveCommit(CWD, `refs/remotes/origin/${production}`), label: `origin/${production} (origin/HEAD is not set: run git remote set-head origin --auto so this is the default branch the CI verifier reads)` };
}

function currentBranch(): string | null {
  const r = git(CWD, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.code === 0 && r.out.trim() ? r.out.trim() : null;
}

function upstreamBranch(branch: string): string | null {
  const r = git(CWD, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`]);
  const up = r.code === 0 ? r.out.trim() : '';
  return up.startsWith('origin/') ? up.slice('origin/'.length) : null;
}

function pullRequestBase(branch: string): string | null {
  const slug = originSlug();
  if (!slug) { return null; }
  try {
    const p = Bun.spawnSync(['gh', 'pr', 'list', '--repo', slug, '--head', branch, '--state', 'open', '--json', 'baseRefName', '--limit', '1', '--jq', '.[0].baseRefName // ""'], { cwd: CWD, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 20_000 });
    const out = p.exitCode === 0 ? p.stdout.toString().trim() : '';
    return out || null;
  }
  catch { return null; }
}

function targetOf(facts: ProjectFacts, branch: string | null, askHost: boolean): Target | null {
  const at = (name: string, why: string): Target | null => {
    const sha = resolveCommit(CWD, `refs/remotes/origin/${name}`);
    return sha ? { ref: `origin/${name}`, sha, why } : null;
  };
  const steps: (() => Target | null)[] = [
    () => branch !== null && facts.protected.includes(branch) ? at(branch, `${branch} is protected, so the change lands on it`) : null,
    () => {
      const pr = branch !== null && askHost ? pullRequestBase(branch) : null;
      return pr ? at(pr, `the base of the open pull request from ${branch}`) : null;
    },
    () => {
      const up = branch === null ? null : upstreamBranch(branch);
      const t = up !== null && up !== branch ? at(up, `the upstream of ${branch}`) : null;
      const tip = resolveCommit(CWD, `refs/heads/${branch}`);
      return t && !(tip && mergeBase(CWD, tip, t.sha) === tip) ? t : null;
    },
    () => facts.integration ? at(facts.integration, 'the integration branch in git_strategy') : null,
    () => at(facts.production, 'the production branch in git_strategy'),
  ];
  for (const step of steps) {
    const t = step();
    if (t) { return t; }
  }
  return null;
}

function resolveTarget(facts: ProjectFacts, branch: string | null, askHost: boolean): Target {
  const explicit = flag('--base');
  if (explicit !== null) {
    const sha = resolveCommit(CWD, explicit);
    if (!sha) { return die(`base ${explicit} is not a commit: fetch it or pass --base`); }
    return { ref: explicit, sha, why: 'given with --base' };
  }
  return targetOf(facts, branch, askHost) ?? die(`base origin/${facts.production} is not a commit: fetch it or pass --base`);
}

function measured(production: string, askHost: boolean): { target: Target, loaded: LoadedContract, read: Reader, at: string, contractLabel: string } {
  const def = defaultBranch(production);
  const judged = def.tip ? load(refReader(CWD, def.tip), `origin/${def.name}`) : null;
  const target = resolveTarget((judged ?? load(treeReader(CWD), 'working tree')).facts, currentBranch(), askHost);
  const targetBranch = target.ref.startsWith('origin/') ? target.ref.slice('origin/'.length) : target.ref;
  if (judged && def.tip && target.sha !== def.tip && !judged.facts.protected.includes(targetBranch)) {
    return { target, loaded: judged, read: refReader(CWD, def.tip), at: def.tip, contractLabel: `${def.label} (${target.ref} is not protected there)` };
  }
  return { target, loaded: load(refReader(CWD, target.sha), target.ref), read: refReader(CWD, target.sha), at: target.sha, contractLabel: `${target.ref}, the base the CI verifier reads` };
}

function containsHead(base: string, head: string): boolean {
  return base !== head && mergeBase(CWD, head, base) === head;
}

function baseFor(head: string, remoteSha: string, tip: string | null): string {
  if (!isZeroOid(remoteSha) && isCommit(CWD, remoteSha)) { return remoteSha; }
  return (tip && mergeBase(CWD, head, tip)) ?? EMPTY_TREE;
}

async function gate(): Promise<number> {
  const wt = tryLoad(treeReader(CWD), 'working tree');
  if (typeof wt === 'string') { return die(wt); }
  let refs: PushLine[];
  if (process.stdin.isTTY) {
    const head = resolveCommit(CWD, 'HEAD');
    if (!head) { return die('no HEAD'); }
    const prod = resolveCommit(CWD, `refs/remotes/origin/${wt.facts.production}`) ?? '0'.repeat(40);
    refs = [{ localRef: 'HEAD', localSha: head, remoteRef: `refs/heads/${wt.facts.production}`, remoteSha: prod }];
  }
  else {
    refs = parseRefs(await Bun.stdin.text());
    if (refs.length === 0) {
      say('edd gate: nothing to gate: no ref arrived on stdin, so no check ran and no record was written. A gated push prints an edd gate: PASS or FAIL line.');
      return 0;
    }
  }
  let failed = false;
  const ran = new Map<string, StaticResult[]>();
  const passed: string[] = [];
  const def = defaultBranch(wt.facts.production);
  const judgedAtDefault = def.tip ? tryLoad(refReader(CWD, def.tip), def.tip) : wt;
  const defaultFacts = (typeof judgedAtDefault === 'string' ? wt : judgedAtDefault).facts;
  for (const r of refs) {
    if (!r.remoteRef.startsWith('refs/heads/')) { continue; }
    if (isZeroOid(r.localSha)) {
      const name = r.remoteRef.slice('refs/heads/'.length);
      const c = typeof judgedAtDefault === 'string' ? wt : judgedAtDefault;
      const blocksDelete = (p: string): boolean => p === 'evidence' || p === 'forbidden';
      if ((blocksDelete(pushPolicyOf(c.facts, name)) || blocksDelete(pushPolicyOf(wt.facts, name))) && c.facts.protected.includes(name)) {
        say(`edd gate: FAIL deleting ${r.remoteRef}: ${name} is protected in the contract read from ${c.source}, and the evidence gate never deletes a protected branch.`);
        failed = true;
      }
      continue;
    }
    const branch = r.remoteRef.slice('refs/heads/'.length);
    const onDefault = branch === def.name;
    const newTip = defaultFacts.protected.includes(branch) || onDefault ? def.tip : (targetOf(defaultFacts, branch, false)?.sha ?? def.tip);
    const base = baseFor(r.localSha, r.remoteSha, newTip);
    const problems: string[] = [];
    const knownRemote = !isZeroOid(r.remoteSha) && isCommit(CWD, r.remoteSha);
    const fromDefault = !onDefault && !(defaultFacts.protected.includes(branch) && knownRemote) && def.tip !== null && def.tip !== base;
    const source = fromDefault && def.tip ? def.tip : base === EMPTY_TREE ? 'working tree' : base;
    const read = source === 'working tree' ? treeReader(CWD) : refReader(CWD, source);
    const tried = fromDefault ? judgedAtDefault : tryLoad(read, source);
    const trustedAt = fromDefault && def.tip ? def.tip : base;
    const loaded = typeof tried === 'string' ? wt : tried;
    if (typeof tried !== 'string') {
      if (!isZeroOid(r.remoteSha) && loaded.facts.protected.includes(branch) && pushPolicyOf(loaded.facts, branch) === 'forbidden') {
        say(`edd gate: FAIL ${r.localSha.slice(0, 12)} -> ${r.remoteRef}: direct push to ${branch} is forbidden by git_strategy.policy.direct_push_to_protected: open a pull request, or declare the solo-main exception (evidence)`);
        failed = true;
        continue;
      }
      if (pushPolicyOf(wt.facts, branch) !== 'evidence' && pushPolicyOf(loaded.facts, branch) !== 'evidence') { continue; }
    }
    if (typeof tried === 'string') { problems.push(tried); }
    const isProtected = loaded.facts.protected.includes(branch);
    const head = resolveCommit(CWD, 'HEAD');
    if (head !== r.localSha) { problems.push(`HEAD is ${head?.slice(0, 12) ?? 'unborn'}, the push sends ${r.localSha.slice(0, 12)}: check out the commit you push so the checks run on it`); }
    const dirty = git(CWD, ['status', '--porcelain', '--untracked-files=no']).out.trim();
    if (dirty) { problems.push('tracked files have uncommitted changes: the checks would not run on the pushed commit'); }
    const prePush = loaded.contract.static.filter(s => s.where.includes('pre-push'));
    const key = `${r.localSha} ${loaded.digest}`;
    let statics: StaticResult[];
    if (problems.length > 0) {
      statics = prePush.map(s => ({ id: s.id, cmd: s.cmd, exit: null, ms: 0, output_sha256: null, ran_at: null, skipped: 'the pushed commit is not the checked-out tree' }));
    }
    else {
      const prior = ran.get(key);
      statics = prior ?? await runStatic(prePush);
      if (!prior) {
        ran.set(key, statics);
        passed.push(...statics.filter(s => s.exit === 0).map(s => `${r.localSha} ${s.cmd}\n`));
      }
    }
    const files = changedFiles(CWD, base, r.localSha);
    let ciRequired: string[] = [];
    const agentic = isProtected
      ? directPushVerdict(verifyAgentic({ cwd: CWD, base, head: r.localSha, loaded, allowedSigners: base === EMPTY_TREE ? null : signersAt(CWD, trustedAt), untouchedCopy: base !== EMPTY_TREE && untouchedCopy(CWD, trustedAt, originSlug()), cover: [] }), branch)
      : (() => {
          const d = changeDepthWithKeys(CWD, base, files, r.localSha, loaded);
          ciRequired = d.required.map(c => c.id);
          try { return emptyAgentic(d.depth, d.reasons, patchId(CWD, base, r.localSha)); }
          catch (e) {
            if (!(e instanceof DiffTooLarge)) { throw e; }
            return { ...emptyAgentic(d.depth, d.reasons, 'unknown'), ok: false, problems: [e.message] };
          }
        })();
    const rec = record({ sha: r.localSha, base, branch, repo: originSlug(), remoteRef: r.remoteRef, flow: isProtected ? 'direct' : 'pr', where: 'pre-push', loaded, read, agentic, statics, ready: null, touches: touches(files, loaded, base, r.localSha), problems });
    const path = writeRecord(PRIMARY, rec);
    say(`edd gate: ${rec.result.toUpperCase()} ${r.localSha.slice(0, 12)} -> ${r.remoteRef} (depth ${rec.contract.depth}). Record: ${path}`);
    for (const p of rec.problems) { say(`  - ${p}`); }
    const forCi = isProtected ? rec.agentic.required : ciRequired;
    say(forCi.length > 0
      ? `  CI runs ${forCi.join(', ')} (the agentic checks the base contract requires) in EDD Run on the pull request, and the judge posts edd/evidence; the gate runs none of them here`
      : '  the base contract requires no agentic check for this range: CI runs only its static checks');
    for (const s of rec.static.filter(x => x.exit !== 0 && !x.skipped)) { say(`  - ${s.id} exited ${s.exit}: ${s.cmd}`); }
    if (rec.touches_gate.touched) { say(`  touches gate files (informational): ${[...rec.touches_gate.paths, ...rec.touches_gate.keys].join(', ')}`); }
    if (rec.result === 'fail' && !loaded.declared) { say('  .agents/project.yaml declares no evidence: block, so the gate ran the shipped default (format:check and lint:check where package.json has them; types:check and test:unit or unit run in CI only). Declare evidence.static (and depth, agentic) to choose the checks.'); }
    if (rec.result === 'fail') { failed = true; }
  }
  if (process.env.EDD_PASSED) { writeFileSync(process.env.EDD_PASSED, passed.join('')); }
  return failed ? 1 : 0;
}

async function attest(): Promise<number> {
  const wt = load(treeReader(CWD), 'working tree');
  const subject = resolveCommit(CWD, 'HEAD');
  if (!subject) { return die('no HEAD'); }
  if (isEvidenceCommit(CWD, subject)) { return die('HEAD is already an evidence commit: make the code commit first'); }
  if (git(CWD, ['status', '--porcelain', '--untracked-files=no']).out.trim()) { return die('tracked files have uncommitted changes: commit them before attesting'); }
  const raise = flag('--depth');
  if (raise !== null && !(DEPTHS as readonly string[]).includes(raise)) { return die(`--depth must be one of ${DEPTHS.join(', ')}`); }
  const tester = flag('--tester') ?? process.env.EDD_TESTER ?? null;
  const verdict = has('--verdict') ? flag('--verdict') : null;
  if (has('--verdict') && verdict !== 'pass') { return die('--verdict accepts only pass'); }
  if (verdict !== null && !tester?.trim()) { return die('--verdict needs --tester <label> (or EDD_TESTER): it is the verdict_by written to each verdict.json'); }
  const { target, loaded, contractLabel } = measured(wt.facts.production, true);
  const base = target.sha;
  say(`edd attest: base ${target.ref} (${target.why}); contract from ${contractLabel}`);
  if (containsHead(base, subject)) { return die(`base ${target.ref} already contains HEAD ${subject.slice(0, 12)}: the change has landed there or the base is not the branch it targets; pass --base <the branch the change targets>`); }
  for (const w of loaded.warnings) { say(`edd: warning: ${w}`); }
  const files = changedFiles(CWD, base, subject);
  const { depth, required } = changeDepthWithKeys(CWD, base, files, subject, loaded, raise as Depth | null);
  if (required.length === 0) {
    say(`edd attest: depth ${depth} requires no agentic evidence; nothing to attest.`);
    return 0;
  }
  const root = artifactsRoot(PRIMARY, subject);
  const planned = verdict === null ? null : plannedVerdicts({ root, required, depth, tester: (tester as string).trim() });
  if (planned && planned.problems.length > 0) {
    say(`edd attest: --verdict refused for ${subject.slice(0, 12)}; no verdict.json was written (artifacts: ${root})`);
    for (const p of planned.problems) { say(`  - ${p}`); }
    return 1;
  }
  const { checks, problems } = collectChecks({ root, required, depth, subjectTime: commitTime(CWD, subject), environments: loaded.facts.environments, tester, verdicts: planned?.verdicts });
  problems.push(...coverageProblems(required, checks, depth), ...testerProblems(checks, authorSessions(CWD, base, subject), depth));
  if (problems.length > 0) {
    say(`edd attest: refused for ${subject.slice(0, 12)} at depth ${depth} (artifacts: ${root})`);
    for (const p of [...new Set(problems)]) { say(`  - ${p}`); }
    return 1;
  }
  const id = identity();
  const msg = evidenceMessage({ schema: AGENTIC_SCHEMA, subject, patch_id: patchId(CWD, base, subject), depth, contract_digest: loaded.digest, checks }, id.worktree, id.session);
  const dir = mkdtempSync(join(tmpdir(), 'edd-attest-'));
  try {
    const file = join(dir, 'MSG');
    writeFileSync(file, msg);
    const p = Bun.spawnSync(['git', 'commit', '--allow-empty', '-S', '-F', file], { cwd: CWD, stdout: 'inherit', stderr: 'inherit', stdin: 'inherit' });
    if (p.exitCode !== 0) { say('edd attest: git commit failed; nothing was created'); return 1; }
  }
  finally { rmSync(dir, { recursive: true, force: true }); }
  for (const [path, v] of planned?.verdicts ?? []) {
    writeFileSync(path, `${JSON.stringify(v, null, 2)}\n`);
    say(`edd attest: wrote ${path}`);
  }
  say(`edd attest: evidence commit ${resolveCommit(CWD, 'HEAD')?.slice(0, 12)} attests ${subject.slice(0, 12)} at depth ${depth}.`);
  return 0;
}

function shellQuote(s: string): string {
  return `'${s.replaceAll('\'', '\'\\\'\'')}'`;
}

function plan(): number {
  const wt = load(treeReader(CWD), 'working tree');
  const { target, loaded, contractLabel } = measured(wt.facts.production, true);
  const baseRef = target.ref;
  const base = target.sha;
  const head = resolveCommit(CWD, 'HEAD');
  if (!head) { return die('no HEAD'); }
  const lines = (args: string[]): string[] => git(CWD, args).out.split('\n').map(s => s.trim()).filter(Boolean);
  const pending = [...new Set([...lines(['diff', '--name-only', '--no-renames', 'HEAD']), ...lines(['ls-files', '--others', '--exclude-standard'])])];
  const files = [...new Set([...changedFiles(CWD, base, head), ...pending])];
  const { depth, reasons, required } = changeDepthWithKeys(CWD, base, files, head, loaded);
  const statics = loaded.contract.static.filter(s => s.where.includes('pre-push')).map(s => s.id);
  say(`edd plan: depth ${depth} for ${files.length} changed file(s) against ${baseRef}${pending.length > 0 ? `, ${pending.length} not committed yet` : ''}`);
  say(`  base: ${baseRef}, ${target.why}; contract from ${contractLabel}`);
  say(`  contract shape ${loaded.shape}; extras on: ${loaded.extras.length > 0 ? loaded.extras.join(', ') : 'none'}`);
  if (containsHead(base, head)) { say(`  warning: ${baseRef} already contains HEAD: the change has landed there or the base is not the branch it targets; pass --base <the branch the change targets>`); }
  for (const r of reasons) { say(`  why: ${r}`); }
  const subject = pending.length === 0 && head !== base && !isEvidenceCommit(CWD, head) ? head : '<code-commit-sha>';
  const realSubject = subject !== '<code-commit-sha>';
  for (const c of required) {
    const changed = files.filter(f => isTestFile(f) && fileDepth(f, loaded.contract.depth).depth !== 'none' && (!c.paths || c.paths.some(p => globMatch(p, f))));
    for (const env of c.envs) {
      const out = join(artifactsRoot(PRIMARY, subject), c.id, env);
      if (realSubject) { mkdirSync(out, { recursive: true }); }
      const cmd = c.cmd
        ? c.cmd.replaceAll('{out}', out).replaceAll('{env}', env).replaceAll('{changed}', changed.length > 0 ? changed.map(shellQuote).join(' ') : '<the specs that exercise the change>')
        : 'no command declared in the contract: name the one you run in verdict.json';
      say(`  check ${c.id} (${c.kind}${c.tool ? `, ${c.tool}` : ''}, ${env}): ${cmd}`);
      say(`    report and verdict.json in: ${out} (${realSubject ? 'created' : 'created after the commit: run edd plan again'})`);
    }
  }
  const first = pending.length > 0 ? 'commit, then ' : '';
  const into = baseRef.startsWith('origin/') ? baseRef.slice('origin/'.length) : loaded.facts.production;
  const policy = pushPolicyOf(wt.facts, into) === 'evidence' || pushPolicyOf(loaded.facts, into) === 'evidence' ? 'evidence' : pushPolicyOf(loaded.facts, into);
  const ciCannot = required.flatMap(c => ciEnvs(c, depth === 'deep').filter(env => notRunnable(c, env) !== null).map(env => `${c.id}/${env}`));
  const signedPart = ciCannot.length > 0 ? ` CI cannot run ${ciCannot.join(', ')} yet: a tester other than this session covers only those with a signed evidence commit (bun run edd attest --tester <label>).` : '';
  if (policy !== 'evidence') {
    const pr = required.length === 0
      ? 'no tester and no attest'
      : `a pull request into ${into} gets edd/evidence from CI: EDD Run runs each check above and the judge posts it`;
    const direct = policy === 'forbidden'
      ? `push a branch and open a pull request into ${into}, never a direct push`
      : `git push${policy === 'confirm' ? ' once the person confirms it' : ''}`;
    say(`  next: ${first}${direct}. Policy ${policy}: no evidence gate runs on a direct push, so it needs no tester and no attest; ${pr}.${required.length > 0 ? signedPart : ''}`);
  }
  else if (required.length === 0) {
    say(`  next: ${first}git push. The pre-push gate runs ${statics.join(', ') || 'no static check'}; no tester and no attest at depth ${depth}.`);
  }
  else {
    say(`  next: ${first}push a branch and open a pull request into ${into} that auto-merges on green: EDD Run runs each check above in CI and the judge posts edd/evidence. Policy evidence lets a direct push through only when the base contract requires no agentic check, so the pre-push gate refuses one at depth ${depth}.${signedPart}`);
  }
  if (pending.some(f => f === '.agents/project.yaml' || /(?:^|\/)package\.(?:json|yaml)$/.test(f))) {
    say('  note: a gate key or a package.json script counts only once committed: run edd plan again after the commit.');
  }
  for (const w of loaded.warnings) { say(`  warning: ${w}`); }
  return 0;
}

function planJson(): number {
  const wt = load(treeReader(CWD), 'working tree');
  const given = flag('--base');
  const m = measured(wt.facts.production, true);
  const base = m.target.sha;
  const loaded = given === null ? m.loaded : load(refReader(CWD, base), given);
  const head = resolveCommit(CWD, 'HEAD');
  if (!head) { return die('no HEAD'); }
  const files = changedFiles(CWD, base, head);
  const { depth, reasons, required, files: reached, escalated } = changeDepthWithKeys(CWD, base, files, head, loaded);
  let pid: string;
  try { pid = patchId(CWD, base, head); }
  catch (e) {
    if (!(e instanceof DiffTooLarge)) { throw e; }
    pid = 'unknown';
  }
  const root = flag('--out') ?? artifactsRoot(PRIMARY, head);
  const checks = required.flatMap(c => ciEnvs(c, depth === 'deep').map((env): PlanEntry => {
    const out = join(root, c.id, env);
    if (c.from_static !== undefined) { return { id: c.id, kind: c.kind, env, cmd: c.cmd ?? null, run: null, out, runnable: false, why: fromStaticWhy(c), from_static: c.from_static }; }
    const scope = changedScope(c, reached, loaded, f => existsSync(join(CWD, f)), escalated);
    const why = ciSkipReason(c, env, scope);
    const run = why === null && c.cmd
      ? fillChanged(c.cmd.replaceAll('{out}', out).replaceAll('{env}', env).replaceAll('{url}', loaded.facts.environments[env]?.web_url ?? ''), scope, shellQuote)
      : null;
    if (run !== null) { mkdirSync(out, { recursive: true }); }
    return { id: c.id, kind: c.kind, env, cmd: c.cmd ?? null, run, out, runnable: run !== null, why: why ?? (scope.mode === 'full' ? scope.why : null) };
  }));
  console.log(JSON.stringify({ schema: PLAN_SCHEMA, base, base_ref: m.target.ref, head, patch_id: pid, depth, reasons, contract_digest: loaded.digest, contract_from: given === null ? m.contractLabel : `${given}, the base commit`, protected: loaded.facts.protected, checks }));
  return 0;
}

function verifyLocal(): number {
  const wt = load(treeReader(CWD), 'working tree');
  const { target, loaded, at } = measured(wt.facts.production, true);
  const base = target.sha;
  const head = resolveCommit(CWD, positional()[0] ?? 'HEAD');
  if (!head) { return die('base or head is not a commit'); }
  const v = verifyAgentic({ cwd: CWD, base, head, loaded, allowedSigners: signersAt(CWD, at), untouchedCopy: untouchedCopy(CWD, at, originSlug()) });
  say(`edd verify: base ${target.ref}, ${target.why}`);
  say(`edd verify: ${v.ok ? 'PASS' : 'FAIL'} depth ${v.depth}, required [${v.required.join(', ')}], evidence ${v.evidenceCommit?.slice(0, 12) ?? 'none'}, signature ${v.signature}`);
  for (const p of v.problems) { say(`  - ${p}`); }
  return v.ok ? 0 : 1;
}

function promoteContract(target: string): { targetTip: string, def: { name: string, tip: string, label: string }, loaded: LoadedContract } {
  const targetTip = resolveCommit(CWD, `refs/remotes/origin/${target}`);
  if (!targetTip) { return die(`origin/${target} is not a commit: fetch it`); }
  const def = defaultBranch(load(refReader(CWD, targetTip), `origin/${target}`).facts.production);
  if (!def.tip) { return die(`the default branch origin/${def.name} is not a commit: fetch it`); }
  const loaded = load(refReader(CWD, def.tip), `origin/${def.name}`);
  if (!loaded.facts.protected.includes(def.name)) {
    return die(`the contract of a promotion comes from the default branch origin/${def.name}, which is not a protected branch of that contract (git_strategy.protected: ${loaded.facts.protected.join(', ')}): whoever can push it could weaken the checks the promotion is judged by; refused. Protect it, or point origin/HEAD at a protected branch`);
  }
  return { targetTip, def: { ...def, tip: def.tip }, loaded };
}

const LABEL_LIMIT = 1000;
const LABELED_PR_LIMIT = 50;
const PR_COMMIT_LIMIT = 250;

function labeledPrs(labels: string[]): LabeledPr[] | null {
  const slug = originSlug();
  if (!slug) { return null; }
  const gh = (args: string[]): string | null => {
    const p = Bun.spawnSync(['gh', ...args], { cwd: CWD, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 60_000 });
    return p.exitCode === 0 ? p.stdout.toString() : null;
  };
  const list = gh(['pr', 'list', '--repo', slug, '--state', 'all', '--limit', String(LABEL_LIMIT), '--json', 'number,labels,mergeCommit,headRefOid']);
  const prs = list === null ? null : labeledPrsFrom(list, labels, LABEL_LIMIT);
  if (prs === null || new Set(prs.map(p => p.number)).size > LABELED_PR_LIMIT) { return null; }
  const commitsOf = new Map<number, string[] | null>();
  for (const n of new Set(prs.map(p => p.number))) {
    const view = gh(['pr', 'view', String(n), '--repo', slug, '--json', 'commits']);
    commitsOf.set(n, view === null ? null : prCommitsFrom(view, PR_COMMIT_LIMIT));
  }
  if ([...commitsOf.values()].includes(null)) { return null; }
  return prs.map(p => ({ ...p, commits: [...new Set([...p.commits, ...(commitsOf.get(p.number) ?? [])])] }));
}

function planPromote(): number {
  const [source, target, given] = positional();
  if (!source || !target) { return die('plan --promote needs <source> <target> [<candidate>]'); }
  const raw = flag('--depth');
  if (raw !== null && !(DEPTHS as readonly string[]).includes(raw)) { return die(`--depth must be one of ${DEPTHS.join(', ')}`); }
  const { targetTip, def, loaded } = promoteContract(target);
  const candidate = resolveCommit(CWD, given ?? `refs/remotes/origin/${source}`);
  if (!candidate) { return die(`candidate ${given ?? `origin/${source}`} is not a commit: fetch it`); }
  const sourceTip = resolveCommit(CWD, `refs/remotes/origin/${source}`);
  if (!sourceTip || git(CWD, ['merge-base', '--is-ancestor', candidate, sourceTip]).code !== 0) { return die(`the candidate ${candidate.slice(0, 12)} is not on origin/${source}: a promotion candidate is a commit of the source branch`); }
  say(`edd plan --promote: ${source} -> ${target}, candidate ${candidate.slice(0, 12)} over ${targetTip.slice(0, 12)}; contract from ${def.label}`);
  const early = checkPromotionRange({ cwd: CWD, source, target, candidate, targetTip, loaded, contractAt: def.tip });
  if (early?.noMap) {
    for (const p of early.problems) { say(`  ${p}`); }
    return 2;
  }
  if (!loaded.contract.promote) {
    say(`  the contract declares no evidence.promote block, so no risk tier is computed: the promotion needs the composed evidence of the range (bun run edd verify --promote ${source} ${target}) and the required checks`);
    return 2;
  }
  if (early?.empty) {
    say('  nothing to promote: the candidate is already on the target');
    return 0;
  }
  if (early) {
    for (const p of early.problems) { say(`  - ${p}`); }
    return 1;
  }
  const t = promotionTier({ cwd: CWD, targetTip, candidate, loaded, raise: raw as Depth | null, labeledPrs });
  const where = (c: AgenticCheck): string => {
    const envs = deployedEnvs(c);
    return envs.length > 0 ? `; needs a successful GitHub deployment of the candidate in ${envs.map(e => envLabel(e, loaded.contract.github_environments)).join(' or ')}` : '; runs where the check runs, no deployment';
  };
  const line = (role: string, c: AgenticCheck, before = false): void => say(`    ${role} ${c.id} (${c.kind}${c.tool ? `, ${c.tool}` : ''}, ${c.envs.join(', ')}): ${c.cmd ?? 'no command declared in the contract: name the one you run in verdict.json'}${before ? where(c) : ''}`);
  say(`  tier ${t.tier}: depth ${t.depth} over ${t.files.length} changed file(s)`);
  for (const r of t.reasons) { say(`  why: ${r}`); }
  say(`  before the merge, on the exact candidate ${candidate} (edd-promotion.yml runs a check that names an env other than local only after it finds a successful GitHub deployment of the candidate there, and fails it when there is none):`);
  say(`    base: the required checks green on the candidate, and the composed evidence of the range: bun run edd verify --promote ${source} ${target} ${candidate.slice(0, 12)}`);
  for (const c of t.pertinent) { line('pertinent', c, true); }
  for (const c of t.regression) { line('regression', c, true); }
  say('  after the deploy, on the deployment whose commit is the merge commit (edd does not run these):');
  for (const c of t.smoke) { line('smoke', c); }
  const dep = flag('--deployment');
  if (dep === null) { return 0; }
  const problems = candidateDeploymentProblems(candidate, resolveCommit(CWD, dep));
  if (problems.length === 0) { say(`  deployment: ${dep} is the candidate`); }
  for (const p of problems) { say(`  - deployment: ${p}`); }
  return problems.length === 0 ? 0 : 1;
}

function verifyPromote(): number {
  const [source, target, given] = positional();
  if (!source || !target) { return die('verify --promote needs <source> <target> [<candidate>]'); }
  const { targetTip, def, loaded } = promoteContract(target);
  const candidate = resolveCommit(CWD, given ?? `refs/remotes/origin/${source}`);
  if (!candidate) { return die(`candidate ${given ?? `origin/${source}`} is not a commit: fetch it`); }
  const app = promoteJudgeApp(path => ghJson([path]), originSlug(), target, process.env);
  const judgeApp = 'problem' in app ? null : app.id;
  if ('problem' in app) { say(`edd verify --promote: no ${CI_CHECK} check run counts for a hop: ${app.problem}`); }
  const v = verifyPromotion({ cwd: CWD, source, target, candidate, targetTip, loaded, contractAt: def.tip, allowedSigners: signersAt(CWD, def.tip), untouchedCopy: untouchedCopy(CWD, def.tip, originSlug()), judgeChecks: judgeCheckRuns(originSlug()), judgeApp });
  say(`edd verify --promote: ${v.ok ? 'PASS' : 'FAIL'} ${source} -> ${target}, candidate ${candidate.slice(0, 12)} over ${targetTip.slice(0, 12)}${v.method ? `, promote_method ${v.method}` : ''}; contract from ${def.label}`);
  if (v.empty) { say('  nothing to promote: the candidate is already on the target'); }
  for (const h of v.hops) { say(`  ${hopLine(h)}`); }
  for (const p of v.problems) { say(`  - ${p}`); }
  if (v.noMap) { return 2; }
  return v.ok ? 0 : 1;
}

function verifyRecord(): number {
  const file = flag('--record');
  if (!file || !existsSync(file)) { return die('verify --record needs the path of an evidence record the judge wrote (the edd-judge-<run id> artifact)'); }
  const bytes = readFileSync(file);
  let named: unknown;
  try { named = (JSON.parse(bytes.toString('utf8')) as { subject?: { sha?: unknown } }).subject?.sha; }
  catch { return die(`${file} is not JSON`); }
  if (typeof named !== 'string' || !/^[0-9a-f]{40}$/.test(named)) { return die(`${file} names no subject sha`); }
  const sha: string = named;
  const slug = originSlug();
  if (slug === null) { return die('origin is not a GitHub repository: no check run to read'); }
  const app = promoteJudgeApp(path => ghJson([path]), slug, load(treeReader(CWD), 'working tree').facts.production, process.env);
  const runs = (name: string): ListedCheckRun[] | null => pagedList((page) => {
    const res = ghJson([`repos/${slug}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=all&per_page=100&page=${page}`]) as { check_runs?: ListedCheckRun[] } | null;
    return res !== null && Array.isArray(res.check_runs) ? res.check_runs : null;
  });
  const pr = runs(CI_CHECK);
  const push = runs(CI_PUSH_CHECK);
  const a = recordAttestation(bytes, pr === null || push === null ? null : [...pr, ...push], 'problem' in app ? null : app.id);
  if ('problem' in a) {
    say(`edd verify --record: FAIL ${file} (sha256 ${a.sha256}, subject ${sha.slice(0, 12)}): ${a.problem}${'problem' in app ? `; ${app.problem}` : ''}`);
    return 1;
  }
  say(`edd verify --record: PASS ${file} (sha256 ${a.sha256}) is the record the judge wrote for ${sha.slice(0, 12)}: ${a.name} check run ${a.checkRun} of the judge's app names it`);
  return 0;
}

function promote(): number {
  const [source, target] = positional();
  if (!source || !target) { return die('promote needs <source> <target>'); }
  const minutes = Number(flag('--timeout') ?? '30');
  const seconds = Number(flag('--interval') ?? '30');
  if (!(minutes > 0) || !(seconds > 0)) { return die('--timeout (minutes) and --interval (seconds) must be positive numbers'); }
  const fetched = git(CWD, ['fetch', '--quiet', 'origin']);
  if (fetched.code !== 0) { return die(`git fetch origin failed, so the candidate and the target are unknown: ${fetched.err.trim().split('\n')[0] ?? ''}`); }
  const { targetTip, def, loaded } = promoteContract(target);
  const candidate = resolveCommit(CWD, `refs/remotes/origin/${source}`);
  if (!candidate) { return die(`origin/${source} is not a commit`); }
  const gs = loaded.doc?.git_strategy;
  let mergeMode: string | null;
  let method: string;
  try {
    mergeMode = resolveBranchPolicy(gs, target).merge_mode;
    method = resolveBranchPolicy(gs, source).promote_method;
  }
  catch (e) {
    if (e instanceof BranchPolicyError) { return die(`contract at ${def.label}: ${e.message}`); }
    throw e;
  }
  const host = ghHost(originSlug(), CWD, labeledPrs);
  const tier = (): TierResult | null => (loaded.contract.promote ? promotionTier({ cwd: CWD, targetTip, candidate, loaded, labeledPrs: host.labeledPrs }) : null);
  say(`edd promote: ${source} -> ${target}, candidate ${candidate.slice(0, 12)} over ${targetTip.slice(0, 12)}; contract from ${def.label}`);
  const app = promoteJudgeApp(path => ghJson([path]), originSlug(), target, process.env);
  if ('problem' in app) {
    say(`edd promote: REFUSED: ${app.problem}`);
    return 1;
  }
  say(`edd promote: ${CI_CHECK} counts only from ${app.id === null ? 'the GitHub Actions app' : `app ${app.id}`}, read from ${app.from}`);
  const judgeAppId = app.id;
  return runPromotion({
    source,
    target,
    candidate,
    targetTip,
    mergeMode,
    method,
    requiredChecks: promotionChecks(loaded.contract.static, null),
    judgeApp: app.id,
    verify: () => verifyPromotion({ cwd: CWD, source, target, candidate, targetTip, loaded, contractAt: def.tip, allowedSigners: signersAt(CWD, def.tip), untouchedCopy: untouchedCopy(CWD, def.tip, originSlug()), judgeChecks: judgeCheckRuns(originSlug()), judgeApp: judgeAppId }),
    tier,
    host,
    git: gitDeps(CWD),
    pause: incidentPause,
    state: fileState(join(PRIMARY, '.session', 'edd', 'promote', `${encodeURIComponent(source)}--${encodeURIComponent(target)}.json`)),
    clock: { now: () => Date.now(), sleep: ms => Bun.sleepSync(ms) },
    timeoutMs: minutes * 60_000,
    intervalMs: seconds * 1000,
    say,
  });
}

const CONVENTIONAL = /^(?:feat|fix|docs|test|refactor|chore|perf|ci|build|style|revert)(?:\([^)]+\))?!?: \S/;

function ghJson(args: string[], token?: string): unknown {
  const p = Bun.spawnSync(['gh', 'api', ...args], { cwd: CWD, stdout: 'pipe', stderr: 'pipe', env: token ? { ...process.env, GH_TOKEN: token } : process.env });
  if (p.exitCode !== 0) { return null; }
  try { return JSON.parse(p.stdout.toString()); }
  catch { return null; }
}

function judgeCheckRuns(slug: string | null): ((sha: string) => ListedCheckRun[] | null) | undefined {
  if (slug === null) { return undefined; }
  return sha => pagedList((page) => {
    const res = ghJson([`repos/${slug}/commits/${sha}/check-runs?check_name=${encodeURIComponent(CI_CHECK)}&filter=all&per_page=100&page=${page}`]) as { check_runs?: ListedCheckRun[] } | null;
    return res !== null && Array.isArray(res.check_runs) ? res.check_runs : null;
  });
}

function hopLine(h: Hop): string {
  return `hop ${h.sha.slice(0, 12)} ${h.kind} on ${h.branch}: ${h.ok ? 'ok' : 'refused'}${h.evidenceCommit ? `, evidence ${h.evidenceCommit.slice(0, 12)}` : ''}${h.checkRun ? `, ${CI_CHECK} check run ${h.checkRun}` : ''}`;
}

interface PullRequestEvent {
  number: number
  title?: string
  body?: string | null
  assignees?: unknown[]
  base: { sha: string, ref: string, repo?: { full_name?: string } | null }
  head: { sha: string, ref: string, repo?: { full_name?: string } | null }
}

const THREADS_QUERY = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{isResolved comments(first:1){nodes{author{login}}}}}}}}';

function readyState(pr: PullRequestEvent, repo: string, loaded: LoadedContract): ReadyState {
  const [owner, name] = repo.split('/');
  const res = ghJson(['graphql', '-f', `query=${THREADS_QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `number=${pr.number}`]) as { data?: { repository?: { pullRequest?: { reviewThreads?: { nodes?: { isResolved: boolean, comments?: { nodes?: { author?: { login?: string } }[] } }[] } } } } } | null;
  const threads = res?.data?.repository?.pullRequest?.reviewThreads?.nodes ?? null;
  const open = threads === null ? null : threads.filter(t => !t.isResolved);
  const bot = loaded.contract.review.bot;
  let botReview = 'n/a';
  if (bot) {
    const reviews = ghJson([`repos/${repo}/pulls/${pr.number}/reviews?per_page=100`]) as { user?: { login?: string }, state?: string }[] | null;
    const last = Array.isArray(reviews) ? reviews.filter(r => r.user?.login === bot).at(-1) : undefined;
    const botOpen = open?.some(t => t.comments?.nodes?.[0]?.author?.login === bot) ?? true;
    botReview = last && last.state !== 'CHANGES_REQUESTED' && !botOpen ? 'clean' : 'dirty';
  }
  const title = pr.title ?? '';
  const key = pr.head.ref.match(/[A-Z][A-Z0-9]+-\d+/)?.[0] ?? null;
  const state: ReadyState = {
    threads_open: open === null ? null : open.length,
    bot_review: botReview,
    assignee: Array.isArray(pr.assignees) && pr.assignees.length > 0,
    tracker_link: key === null || (pr.body ?? '').includes(key),
    title_ok: CONVENTIONAL.test(title) && title.length < 70,
  };
  return state;
}

function upsertComment(repo: string, number: number, body: string): void {
  const jq = `.[] | select(.user.login == "github-actions[bot]" and ((.body // "") | startswith("${RENDER_MARKER}"))) | .id`;
  const p = Bun.spawnSync(['gh', 'api', '--paginate', `repos/${repo}/issues/${number}/comments?per_page=100`, '--jq', jq], { cwd: CWD, stdout: 'pipe', stderr: 'pipe', env: process.env });
  const id = p.exitCode === 0 ? p.stdout.toString().split('\n').map(s => s.trim()).find(Boolean) : undefined;
  const args = id
    ? ['-X', 'PATCH', `repos/${repo}/issues/comments/${id}`, '-f', `body=${body}`]
    : ['-X', 'POST', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`];
  if (ghJson(args) === null) { say('edd: warning: the PR comment could not be written'); }
}

function otherRefs(branch: string): string[] {
  const out = git(CWD, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin', 'refs/tags']).out.split('\n').map(s => s.trim()).filter(Boolean);
  return out.filter(r => r !== 'refs/remotes/origin/HEAD' && r !== `refs/remotes/origin/${branch}`);
}

function ciPromotion(pr: PullRequestEvent | null, repo: string | null, branch: string | null, base: string, head: string, loaded: LoadedContract, contractAt: string, copy: boolean): PromoteVerdict | null {
  const { production, integration } = loaded.facts;
  if (integration === null) { return null; }
  const input = { cwd: CWD, source: integration, target: production, loaded, contractAt, allowedSigners: signersAt(CWD, contractAt), untouchedCopy: copy, judgeChecks: judgeCheckRuns(repo), judgeApp: expectedJudgeApp(process.env) };
  let v: PromoteVerdict;
  if (pr) {
    const sameRepo = repo !== null && pr.head.repo?.full_name === repo && pr.base.repo?.full_name === repo;
    if (!sameRepo || pr.base.ref !== production || pr.head.ref !== integration) { return null; }
    v = verifyPromotion({ ...input, candidate: head, targetTip: base });
  }
  else {
    const tip = resolveCommit(CWD, `refs/remotes/origin/${integration}`);
    const [p1, p2, ...more] = git(CWD, ['rev-list', '--parents', '-n', '1', head]).out.trim().split(/\s+/).slice(1);
    if (branch !== production || tip === null || p1 !== base || !p2 || more.length > 0 || git(CWD, ['merge-base', '--is-ancestor', p2, tip]).code !== 0) { return null; }
    v = verifyPromotionMerge({ ...input, merge: head });
  }
  return v.noMap ? null : v;
}

function verifyCi(): number {
  const eventName = process.env.GITHUB_EVENT_NAME ?? '';
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) { return die('verify --ci needs GITHUB_EVENT_PATH (run it inside GitHub Actions)'); }
  const ev = JSON.parse(readFileSync(eventPath, 'utf8')) as { pull_request?: PullRequestEvent, before?: string, after?: string, ref?: string, created?: boolean, forced?: boolean, repository?: { id?: number, full_name?: string, default_branch?: string } };
  const repo = ev.repository?.full_name ?? null;
  const problems: string[] = [];
  let base: string;
  let head: string;
  let branch: string | null;
  let flow: EvidenceRecord['push']['flow'];
  let pr: PullRequestEvent | null = null;
  let pushContract: string | null = null;
  let knownPushBefore = false;
  if (eventName === 'pull_request_target' && ev.pull_request) {
    pr = ev.pull_request;
    base = pr.base.sha;
    head = pr.head.sha;
    branch = pr.head.ref;
    if (!isCommit(CWD, base)) { return die(`the base commit ${base} is not in the checkout (fetch-depth 0)`); }
    if (!isCommit(CWD, head)) { return die(`the PR head ${head} is not fetched: fetch refs/pull/${pr.number}/head as data first`); }
    flow = 'pr';
  }
  else if (eventName === 'push' && ev.after && ev.ref) {
    head = ev.after;
    branch = ev.ref.startsWith('refs/heads/') ? ev.ref.slice('refs/heads/'.length) : null;
    const before = ev.before ?? '';
    const prod = ev.repository?.default_branch ?? 'main';
    const absent = before === '' || isZeroOid(before);
    const known = !absent && isCommit(CWD, before);
    if (branch === prod && (!known || ev.forced === true)) {
      const others = absent ? otherRefs(branch) : [];
      if (absent && ev.created === true && ev.forced !== true && others.length === 0) {
        say(`edd verify: ${ev.ref} was created by this push and the repository holds no other branch or tag, so this is its first push: there is no previous tip to verify against. Nothing is verified; the next push is verified against this one.`);
        return 0;
      }
      say(absent
        ? `edd verify: ${ev.ref} was created by this push, but the repository already holds ${others.length > 0 ? others.slice(0, 3).join(', ') : 'a push GitHub did not mark as a creation'}, so this may be a delete and recreate of a branch that existed: there is no previous tip to verify against and no base contract to read; verification refused.`
        : `edd verify: a force push rewrote the default branch ${ev.ref} (previous tip ${before.slice(0, 12)}${known ? '' : ', not in the checkout'}), so the range and its base contract cannot be trusted; verification refused.`);
      return 1;
    }
    const prodTip = branch === prod ? null : resolveCommit(CWD, `refs/remotes/origin/${prod}`);
    base = known ? before : ((prodTip && mergeBase(CWD, head, prodTip)) ?? EMPTY_TREE);
    pushContract = prodTip;
    knownPushBefore = known;
    flow = 'direct';
  }
  else { return die(`verify --ci handles pull_request_target and push, not ${eventName || 'no event'}`); }
  const defaultName = ev.repository?.default_branch;
  let source: string;
  let loaded: LoadedContract;
  let scriptRead: Reader;
  if (pr) {
    const trusted = resolveCommit(CWD, process.env.GITHUB_SHA ?? 'HEAD') ?? resolveCommit(CWD, 'HEAD');
    if (!trusted) { return die('the default branch commit of the checkout cannot be resolved'); }
    scriptRead = refReader(CWD, trusted);
    const defaultLoaded = load(scriptRead, `default branch ${trusted}`);
    if (defaultLoaded.facts.protected.includes(pr.base.ref)) {
      source = base;
      loaded = load(refReader(CWD, source), `PR base ${source}`);
    }
    else {
      source = trusted;
      loaded = defaultLoaded;
      loaded.warnings.push(`PR base branch ${pr.base.ref} is not protected in the default-branch contract, so the contract and allowed signers are read from the default branch ${trusted}`);
    }
    if (defaultName && !defaultLoaded.facts.protected.includes(defaultName)) {
      loaded.warnings.push(`the default branch ${defaultName} is not protected in git_strategy: whoever can push it can change the verifier and trusted branch list; add ${defaultName} to git_strategy.protected`);
    }
    if (pr.base.ref !== loaded.facts.production) { flow = 'chain'; }
  }
  else {
    const baseSource = base === EMPTY_TREE ? head : base;
    if (pushContract !== null) {
      const defaultLoaded = load(refReader(CWD, pushContract), pushContract);
      if (defaultName && !defaultLoaded.facts.protected.includes(defaultName)) {
        defaultLoaded.warnings.push(`the contract is read from the default branch ${defaultName}, which git_strategy does not protect: whoever can push it can weaken the checks this change is judged by; add ${defaultName} to git_strategy.protected`);
      }
      if (branch === null || !defaultLoaded.facts.protected.includes(branch)) {
        say(`edd verify: ${ev.ref} is not a protected branch in the base contract; nothing to verify.`);
        return 0;
      }
      source = knownPushBefore ? base : pushContract;
      loaded = source === pushContract ? defaultLoaded : load(refReader(CWD, source), source);
    }
    else {
      source = baseSource;
      loaded = load(refReader(CWD, source), source);
      if (branch === null || !loaded.facts.protected.includes(branch)) {
        say(`edd verify: ${ev.ref} is not a protected branch in the base contract; nothing to verify.`);
        return 0;
      }
    }
    scriptRead = refReader(CWD, source);
  }
  const pushed = pushPolicyOf(loaded.facts, branch);
  if (eventName === 'push' && pushed !== 'evidence') {
    say(`edd verify: direct_push_to_protected is ${pushed} at the base, not evidence; a direct push carries no evidence to verify.`);
    return 0;
  }
  const copy = repo !== null && untouchedCopy(CWD, source, repo, typeof ev.repository?.id === 'number' ? ev.repository.id : null);
  const promo = base === EMPTY_TREE ? null : ciPromotion(pr, repo, branch, base, head, loaded, source, copy);
  let agentic = verifyAgentic({ cwd: CWD, base, head, loaded, allowedSigners: !pr && base === EMPTY_TREE ? null : signersAt(CWD, source), untouchedCopy: copy });
  if (promo) {
    const hops = promo.hops.map(h => `promotion ${hopLine(h)}`);
    say(`edd verify --ci: promotion ${loaded.facts.integration} -> ${loaded.facts.production}, verified per hop (${promo.hops.length} hop(s))`);
    for (const h of hops) { say(`  ${h}`); }
    const problems = promo.empty ? ['the promotion range is empty: nothing is promoted, so nothing is verified'] : promo.problems;
    agentic = { ...agentic, ok: problems.length === 0, required: [], depthReasons: [...agentic.depthReasons, ...hops], evidenceCommit: null, signature: 'absent', signer: null, checks: [], problems };
  }
  const ready = pr && repo ? readyState(pr, repo, loaded) : null;
  const rec = record({ sha: head, base, branch, repo, remoteRef: pr ? `refs/heads/${pr.base.ref}` : (ev.ref ?? null), flow, where: 'ci', loaded, read: scriptRead, agentic, statics: [], ready, touches: touches(changedFiles(CWD, base, head), loaded, base, head), problems });
  const path = writeRecord(PRIMARY, rec);
  const md = renderMarkdown(rec);
  say(`edd verify --ci: ${rec.result.toUpperCase()} ${head.slice(0, 12)}. Record: ${path}`);
  for (const p of rec.problems) { say(`  - ${p}`); }
  if (process.env.GITHUB_STEP_SUMMARY) { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`); }
  if (pr && repo && process.env.GH_TOKEN) { upsertComment(repo, pr.number, legacyComment(md)); }
  return rec.result === 'pass' ? 0 : 1;
}

function readyCi(): number {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || process.env.GITHUB_EVENT_NAME !== 'pull_request_target') { return die('verify --ci --ready refreshes the ready snapshot of a pull_request_target event (run it in evidence.yml)'); }
  const ev = JSON.parse(readFileSync(eventPath, 'utf8')) as { pull_request?: PullRequestEvent, repository?: { full_name?: string } };
  const pr = ev.pull_request;
  const repo = ev.repository?.full_name ?? null;
  if (!pr || repo === null) { return die('the event carries no pull request or repository'); }
  const trusted = resolveCommit(CWD, process.env.GITHUB_SHA ?? 'HEAD');
  if (!trusted) { return die('the default branch commit of the checkout cannot be resolved'); }
  const loaded = load(refReader(CWD, trusted), `default branch ${trusted}`);
  const md = renderReady(readyState(pr, repo, loaded), CI_CHECK);
  say(`edd ready: pull request #${pr.number}: ${md.split('\n').find(l => l.startsWith('Ready:')) ?? ''}`);
  if (process.env.GITHUB_STEP_SUMMARY) { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`); }
  if (process.env.GH_TOKEN) { upsertComment(repo, pr.number, md); }
  return 0;
}

function ghSend(args: string[], body: string, token?: string): unknown {
  const p = Bun.spawnSync(['gh', 'api', ...args, '--input', '-'], { cwd: CWD, stdin: Buffer.from(body), stdout: 'pipe', stderr: 'pipe', env: token === undefined ? process.env : { ...process.env, GH_TOKEN: token }, timeout: 60_000 });
  if (p.exitCode !== 0) {
    say(`edd: gh api ${args.join(' ')} failed: ${p.stderr.toString().trim().split('\n')[0] ?? ''}`);
    return null;
  }
  try { return JSON.parse(p.stdout.toString()); }
  catch { return null; }
}

function judgeHost(repo: string | null): JudgeHost | null {
  if (repo === null || !process.env.GH_TOKEN) { return null; }
  return {
    pullsForHead: () => pagedList((page) => {
      const list = ghJson([`repos/${repo}/pulls?state=open&per_page=100&page=${page}`]);
      return Array.isArray(list) ? list as PullRef[] : null;
    }),
    runJobs: (runId, attempt) => {
      const res = ghJson([`repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`]) as { jobs?: { conclusion?: string | null }[] } | null;
      return res !== null && Array.isArray(res.jobs) ? res.jobs : null;
    },
    runAttempt: (runId, attempt) => {
      const res = ghJson([`repos/${repo}/actions/runs/${runId}/attempts/${attempt}`]) as RunState | null;
      return res !== null && typeof res === 'object' ? res : null;
    },
    judgeRuns: (runId) => {
      const all = pagedList((page) => {
        const res = ghJson([`repos/${repo}/actions/workflows/edd-judge.yml/runs?event=workflow_run&per_page=100&page=${page}`]) as { workflow_runs?: (JudgeRun & { display_title?: string })[] } | null;
        return res !== null && Array.isArray(res.workflow_runs) ? res.workflow_runs : null;
      });
      return all === null ? null : all.filter(r => r.display_title === `EDD Judge of run ${runId}`);
    },
    pushActivity: (branch) => {
      const list = ghJson([`repos/${repo}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=100`]);
      return Array.isArray(list) ? list as PushActivity[] : null;
    },
    checkRuns: (sha, name) => pagedList((page) => {
      const res = ghJson([`repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=all&per_page=100&page=${page}`], process.env[JUDGE_TOKEN_ENV]) as { check_runs?: ListedCheckRun[] } | null;
      return res !== null && Array.isArray(res.check_runs) ? res.check_runs : null;
    }),
    postCheck: appCheckPoster(repo, process.env[JUDGE_TOKEN_ENV], (path, body, token) => ghSend(['-X', 'POST', path], body, token), expectedJudgeApp(process.env), judgeIdentity(process.env)),
  };
}

function judgeCi(): number {
  const code = judgeCiRun();
  const done = process.env[JUDGE_DONE_ENV];
  if (done) { writeFileSync(done, `${code}\n`); }
  return code;
}

function judgeCiRun(): number {
  const t0 = Date.now();
  const dirArg = flag('--run');
  if (dirArg === null) { return die('verify --ci --run needs the folder the run artifact was downloaded to'); }
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || process.env.GITHUB_EVENT_NAME !== 'workflow_run') { return die('verify --ci --run judges a workflow_run event (run it in edd-judge.yml)'); }
  const ev = JSON.parse(readFileSync(eventPath, 'utf8')) as WorkflowRunEvent;
  const repo = ev.repository?.full_name ?? null;
  const host = judgeHost(repo);
  const wr = ev.workflow_run;
  const identity = judgeIdentity(process.env);
  const appId = expectedJudgeApp(process.env);
  const mismatch = judgeVariablesFromEnv(process.env);
  if (mismatch !== null) { say(`edd judge: warning: ${mismatch}`); }
  const judgesNothing = host === null ? (): boolean => false : judgesNothingVia(host.runAttempt, host.runJobs);
  const ownJudge = Number(process.env.GITHUB_RUN_ID);
  const finished = (k: RunKey): boolean | null => (host === null ? null : runAndJudgeFinished(host.runAttempt(String(k.id), k.attempt), host.judgeRuns(String(k.id)), Number.isInteger(ownJudge) && ownJudge > 0 ? ownJudge : null));
  const deliver = (body: CheckRunPost, run: RunMeta, what: string, guard?: (listed: ListedCheckRun[]) => string | null): 'posted' | 'stale' | 'failed' | 'offline' => {
    const state = body.conclusion ?? body.status;
    if (host === null) {
      say(`edd judge: no GH_TOKEN or repository, so ${body.name} (${state}) was not posted.`);
      return 'offline';
    }
    const listed = host.checkRuns(body.head_sha, body.name);
    const newer = listed === null ? null : newerJudgement(listed, run, identity, appId, judgesNothing);
    if (newer !== null) {
      say(`edd judge: ${newer} (${body.head_sha.slice(0, 12)}, ${body.name}), so this older run ${run.id} attempt ${run.attempt} posts nothing (${state} not posted)`);
      return 'stale';
    }
    const blocked = guard === undefined ? null : listed === null ? `the ${body.name} checks on this head could not be read again` : guard(listed);
    if (blocked !== null) {
      say(`edd judge: ${blocked}, so ${body.name} (${state}) was not posted`);
      return 'stale';
    }
    const t1 = Date.now();
    const sent = host.postCheck(body);
    if ('problem' in sent) {
      say(`edd judge: ${sent.problem} (after ${Date.now() - t1} ms).`);
      return 'failed';
    }
    const posted = sent.posted;
    say(`edd judge: posted ${body.name} = ${state} on ${body.head_sha} for ${what}: check run ${posted.id ?? '?'} by app ${posted.appId ?? '?'} (${posted.appSlug ?? '?'}) ${posted.url ?? ''}`);
    if (identity === 'actions') { say(`edd judge: warning: ${NOT_FORGERY_PROOF}`); }
    return 'posted';
  };
  const requested = ev.action === 'requested';
  say(`edd judge: workflow_run ${ev.action ?? 'completed'} ${wr?.id ?? '?'} attempt ${wr?.run_attempt ?? '?'} of ${wr?.path ?? '?'} on ${wr?.event ?? '?'}, head ${wr?.head_sha ?? '?'}, conclusion ${wr?.conclusion ?? '?'}; run created ${wr?.created_at ?? '?'}, started ${wr?.run_started_at ?? '?'}, updated ${wr?.updated_at ?? '?'}; judge started ${new Date(t0).toISOString()}`);
  const jobs = !requested && host !== null && typeof wr?.id === 'number' ? host.runJobs(String(wr.id), typeof wr.run_attempt === 'number' ? wr.run_attempt : 1) : null;
  const allSkipped = everyJobSkipped(jobs);
  const ctx = runContext(ev, host ? host.pullsForHead : null);
  if (ctx.kind === 'skip') {
    say(`edd judge: nothing to judge: ${ctx.reason}`);
    return 0;
  }
  if (ctx.kind === 'refuse') {
    say(`edd judge: REFUSED: ${ctx.problem}`);
    const sha = wr?.head_sha ?? '';
    if (wr?.event === 'pull_request' && typeof wr.id === 'number' && /^[0-9a-f]{40}$/.test(sha)) {
      const run: RunMeta = { id: String(wr.id), attempt: typeof wr.run_attempt === 'number' ? wr.run_attempt : 1, path: wr.path ?? '', event: wr.event, headSha: sha };
      deliver(refusalPayload({ name: CI_CHECK, head: sha, run, problems: [ctx.problem], identity }), run, 'a refused run');
    }
    return 1;
  }
  if (ctx.note) { say(`edd judge: ${ctx.note}`); }
  const head = ctx.head;
  const checkName = ctx.event === 'pull_request' ? CI_CHECK : CI_PUSH_CHECK;
  const editOnly = editOnlyRun(wr?.conclusion, jobs);
  const ended = ctx.ended ?? (allSkipped ? `every job of EDD Run ${ctx.run.id} attempt ${ctx.run.attempt} was skipped (a pull request edit that did not change the base), so it ended without a verdict` : null);
  const refuse = (name: string, problems: string[]): number => {
    for (const p of problems) { say(`edd judge: REFUSED: ${p}`); }
    deliver(refusalPayload({ name, head, run: ctx.run, problems, identity }), ctx.run, 'a refused judgement');
    return 1;
  };
  const tipOf = (ref: string): string | null => resolveCommit(CWD, `refs/remotes/origin/${ref}`);
  const noVerdict = (bases: BaseTip[], reason: string, edit = false): number => {
    const action = noVerdictAction({ name: CI_CHECK, head, run: ctx.run, reason, listed: host ? host.checkRuns(head, CI_CHECK) : null, identity, appId, bases, editOnly: edit, finished, judgesNothing });
    say(`edd judge: ${reason}; ${action.why}`);
    if (action.kind === 'none') { return 0; }
    const repost = action.repost;
    const self: RunKey = { id: Number(ctx.run.id), attempt: ctx.run.attempt };
    deliver(action.body, ctx.run, 'a run that ended without a verdict', repost === undefined ? undefined : listed => repostProblem(listed, self, repost, identity, appId));
    return action.body.conclusion === 'failure' ? 1 : 0;
  };
  try {
    const trusted = resolveCommit(CWD, process.env.GITHUB_SHA ?? 'HEAD') ?? resolveCommit(CWD, 'HEAD');
    if (!trusted) { return refuse(checkName, ['the default branch commit of the checkout cannot be resolved']); }
    const defaultLoaded = load(refReader(CWD, trusted), `default branch ${trusted}`);
    if (requested || ended !== null) {
      if (ctx.event === 'push') {
        const branch = ctx.branch;
        if (requested || branch === null || !defaultLoaded.facts.protected.includes(branch) || !pushJudged(pushPolicyOf(defaultLoaded.facts, branch))) {
          say(`edd judge: ${requested ? 'a push run is marked when it completes' : `${branch ?? 'the pushed ref'} is not a protected branch under direct_push_to_protected: evidence or allowed in the default-branch contract`}; nothing posted.`);
          return 0;
        }
        return refuse(CI_PUSH_CHECK, [ended ?? 'the run ended without a verdict']);
      }
      const bases = protectedBaseTips(ctx.prs, defaultLoaded.facts.protected, tipOf);
      if (bases.length === 0) {
        say(`edd judge: no open pull request with this head targets a protected branch, so ${CI_CHECK} is not ${requested ? 'marked' : 'posted'}.`);
        return 0;
      }
      if (requested) {
        deliver(inProgressPayload({ name: CI_CHECK, head, run: ctx.run }), ctx.run, `pull request(s) ${ctx.prs.map(p => `#${p.number}`).join(', ')}, as soon as EDD Run was requested`);
        return 0;
      }
      return noVerdict(bases, ended ?? 'the run ended without a verdict', editOnly);
    }
    if (!isCommit(CWD, head)) { return refuse(checkName, [`the head ${head} is not fetched: fetch it as data first`]); }
    const dir = existsSync(dirArg) ? dirArg : null;
    const judgeOne = (j: { base: string, branch: string, source: string, loaded: LoadedContract, flow: EvidenceRecord['push']['flow'], notes: string[] }): Judged => {
      const notes = [...j.notes, ...j.loaded.warnings.map(w => `warning: ${w}`)];
      const copy = repo !== null && untouchedCopy(CWD, j.source, repo, typeof ev.repository?.id === 'number' ? ev.repository.id : null);
      const verdict = judgeRange({
        cwd: CWD,
        base: j.base,
        head,
        loaded: j.loaded,
        dir,
        run: ctx.run,
        statics: id => readStaticRun(flag('--static'), id),
        staticBinding: { headBranch: wr?.head_branch ?? null, baseRef: ctx.event === 'pull_request' ? j.branch : null, baseRefs: ctx.event === 'pull_request' ? [...new Set(ctx.prs.map(p => p.base.ref))] : [] },
        signed: cover => verifyAgentic({ cwd: CWD, base: j.base, head, loaded: j.loaded, allowedSigners: signersAt(CWD, j.source), untouchedCopy: copy, cover }),
      });
      const rec = record({ sha: head, base: j.base, branch: ctx.event === 'pull_request' ? null : j.branch, repo, remoteRef: `refs/heads/${j.branch}`, flow: j.flow, where: 'ci', loaded: j.loaded, read: refReader(CWD, trusted), agentic: verdict, statics: [], ready: null, touches: touches(changedFiles(CWD, j.base, head), j.loaded, j.base, head), problems: [] });
      rec.agentic = { ...rec.agentic, source: verdict.source, run: { id: ctx.run.id, attempt: ctx.run.attempt, workflow: ctx.run.path, event: ctx.run.event } };
      const path = writeRecord(PRIMARY, rec);
      say(`edd judge: ${rec.result.toUpperCase()} ${head.slice(0, 12)} against ${j.branch} ${j.base.slice(0, 12)} at depth ${rec.contract.depth}, source ${verdict.source}, required [${verdict.required.join(', ')}]. Record: ${path}`);
      for (const p of rec.problems) { say(`  - ${p}`); }
      for (const n of notes) { say(`  ${n}`); }
      if (process.env.GITHUB_STEP_SUMMARY) { appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${renderMarkdown(rec)}\n`); }
      return { base: j.base, branch: j.branch, loaded: j.loaded, verdict: { ...verdict, ok: rec.result === 'pass', problems: rec.problems }, recordSha256: sha256(readFileSync(path)), notes };
    };
    const post = (name: string, judged: Judged[], extra: string[], extraProblems: string[], what: string): boolean => {
      const lead = judged.find(x => !x.verdict.ok) ?? judged[0];
      if (!lead && extraProblems.length === 0) { return true; }
      const body = lead
        ? checkRunPayload({ name, head, base: lead.base, baseRef: lead.branch, verdict: { ...lead.verdict, ok: lead.verdict.ok && extraProblems.length === 0 && judged.every(x => x.verdict.ok), problems: [...extraProblems, ...lead.verdict.problems] }, digest: lead.loaded.digest, contractFrom: lead.loaded.source, recordSha256: lead.recordSha256, notes: [...extra, ...(mismatch === null ? [] : [`warning: ${mismatch}`]), ...lead.notes], identity })
        : refusalPayload({ name, head, run: ctx.run, problems: extraProblems, identity });
      const ok = body.conclusion === 'success';
      const sent = deliver(body, ctx.run, what);
      if (sent === 'failed') { return false; }
      if (sent === 'posted') { say(`edd judge: timings: judged and posted in ${Date.now() - t0} ms; judged run ${ctx.run.id} attempt ${ctx.run.attempt} of ${RUN_WORKFLOW}`); }
      return ok;
    };
    const start = (name: string, what: string): void => {
      deliver(inProgressPayload({ name, head, run: ctx.run }), ctx.run, what);
    };
    if (ctx.event === 'pull_request') {
      const pulls = pullsToJudge(ctx.prs, defaultLoaded.facts.protected, plannedBase(dir), tipOf);
      for (const n of pulls.notes) { say(`edd judge: ${n}`); }
      for (const p of pulls.problems) { say(`edd judge: problem: ${p}`); }
      const judgeGroup = (g: PullGroup): Judged => {
        const loaded = load(refReader(CWD, g.tip), `${g.ref} tip ${g.tip}`);
        return judgeOne({ base: g.tip, branch: g.ref, source: g.tip, loaded, flow: g.ref === loaded.facts.production ? 'pr' : 'chain', notes: [`judged against the current tip of ${g.ref} for pull request(s) ${g.prs.map(p => `#${p.number}`).join(', ')}`] });
      };
      const judgeAdvisory = (pr: PullRef): Judged | null => {
        const base = tipOf(pr.base.ref) ?? pr.base.sha;
        if (!isCommit(CWD, base)) {
          say(`edd judge: the base commit ${base} of pull request #${pr.number} is not in the checkout (fetch-depth 0)`);
          return null;
        }
        const loaded = load(refReader(CWD, trusted), `default branch ${trusted}`);
        loaded.warnings.push(`PR base branch ${pr.base.ref} is not protected in the default-branch contract, so the contract is read from the default branch ${trusted}`);
        return judgeOne({ base, branch: pr.base.ref, source: trusted, loaded, flow: 'chain', notes: [`judged for pull request #${pr.number} into ${pr.base.ref}`] });
      };
      let ok = true;
      const required = pulls.groups.flatMap(g => g.prs);
      if (pulls.groups.length > 0 || pulls.problems.length > 0) {
        if (pulls.groups.length > 0) { start(CI_CHECK, `pull request(s) ${required.map(p => `#${p.number}`).join(', ')}, while this run is judged`); }
        const judged = pulls.groups.map(judgeGroup);
        const extra = pulls.groups.length > 1 ? [`${CI_CHECK} passes only when the judgement against every protected base passes: ${pulls.groups.map((g, i) => `${g.ref} ${judged[i].verdict.ok ? 'pass' : 'fail'}`).join(', ')}`] : [];
        ok = post(CI_CHECK, judged, extra, pulls.problems, `pull request(s) ${required.map(p => `#${p.number}`).join(', ') || 'into protected branches'}`);
      }
      else {
        const bases = protectedBaseTips(ctx.prs, defaultLoaded.facts.protected, tipOf);
        if (bases.length > 0) { ok = noVerdict(bases, `EDD Run ${ctx.run.id} attempt ${ctx.run.attempt} planned against the base of ${pulls.advisory.map(p => `#${p.number}`).join(', ') || 'a pull request'}, which the default-branch contract does not protect, so it judges no pull request into a protected branch`) === 0; }
        else { say(`edd judge: no open pull request with this head into a protected branch is judged by this run, so ${CI_CHECK} is not posted.`); }
      }
      if (pulls.advisory.length > 0) {
        const done = pulls.advisory.map(judgeAdvisory).filter((x): x is Judged => x !== null);
        const advisoryOk = post(ADVISORY_CHECK, done, [`advisory only: these pull requests target branches the default-branch contract does not protect, so this result never counts as ${CI_CHECK}`], [], `pull request(s) ${pulls.advisory.map(p => `#${p.number}`).join(', ')}`);
        if (pulls.groups.length === 0 && pulls.problems.length === 0) { ok = ok && advisoryOk; }
      }
      return ok ? 0 : 1;
    }
    const branch = ctx.branch;
    if (branch === null || !defaultLoaded.facts.protected.includes(branch)) {
      say(`edd judge: ${branch ?? 'the pushed ref'} is not a protected branch in the default-branch contract; nothing to judge, no check posted.`);
      return 0;
    }
    const pb = pushBase(CWD, head, branch, host ? host.pushActivity(branch) : null, trusted);
    if ('problem' in pb) {
      if (pushJudged(pushPolicyOf(defaultLoaded.facts, branch))) { return refuse(CI_PUSH_CHECK, [pb.problem]); }
      say(`edd judge: REFUSED, no check posted (the default-branch policy for ${branch} is neither evidence nor allowed): ${pb.problem}`);
      return 1;
    }
    const loaded = load(refReader(CWD, pb.base), pb.base);
    if (!pushJudged(pushPolicyOf(loaded.facts, branch))) {
      say(`edd judge: direct_push_to_protected is ${pushPolicyOf(loaded.facts, branch)} for ${branch} at the base, neither evidence nor allowed; nothing to judge, no check posted.`);
      return 0;
    }
    start(CI_PUSH_CHECK, `push to ${branch}, while this run is judged`);
    const judged = judgeOne({ base: pb.base, branch, source: pb.base, loaded, flow: 'direct', notes: [`push base: ${pb.why}`] });
    return post(CI_PUSH_CHECK, [judged], [], [], `push to ${branch}`) ? 0 : 1;
  }
  catch (e) {
    return refuse(checkName, [`the judge failed before it reached a verdict: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`]);
  }
}

interface Judged { base: string, branch: string, loaded: LoadedContract, verdict: RunVerdict, recordSha256: string, notes: string[] }

function render(): number {
  const ref = positional()[0] ?? 'HEAD';
  const sha = resolveCommit(CWD, ref);
  if (!sha) { return die(`${ref} is not a commit`); }
  const rec = has('--pr') ? null : readRecord(PRIMARY, sha);
  if (rec) {
    console.log(renderMarkdown(rec));
    say(`<!-- rendered from the record ${sha.slice(0, 12)}.json -->`);
    return 0;
  }
  const wt = load(treeReader(CWD), 'working tree');
  const { target, loaded, read, at } = measured(wt.facts.production, true);
  const baseRef = target.ref;
  const base = mergeBase(CWD, sha, target.sha) ?? EMPTY_TREE;
  const agentic = verifyAgentic({ cwd: CWD, base, head: sha, loaded, allowedSigners: signersAt(CWD, at), untouchedCopy: untouchedCopy(CWD, at, originSlug()) });
  const fresh = record({ sha, base, branch: null, repo: originSlug(), remoteRef: null, flow: 'pr', where: 'pre-push', loaded, read, agentic, statics: [], ready: null, touches: touches(changedFiles(CWD, base, sha), loaded, base, sha), problems: [] });
  console.log(renderMarkdown(fresh));
  say(`<!-- ${has('--pr') ? 'the local record is ignored' : `no record for ${sha.slice(0, 12)}`}: rendered from a fresh verification of ${baseRef}...${sha.slice(0, 12)}; static checks were not run, the pre-push gate or CI runs them -->`);
  return 0;
}

function prune(): number {
  const wt = load(treeReader(CWD), 'working tree');
  const raw = flag('--days');
  const days = raw === null ? wt.contract.record.artifact_retention_days : Number(raw);
  if (!Number.isFinite(days) || days < 0) { return die('--days must be a non-negative number'); }
  const dry = has('--dry-run');
  const r = pruneArtifacts(PRIMARY, days, Date.now(), dry);
  say(`edd prune: ${dry ? 'would delete' : 'deleted'} ${r.deleted.length} artifact folder(s) older than ${days} day(s), kept ${r.kept.length}; records are never deleted.`);
  for (const d of r.deleted) { say(`  - ${d}`); }
  return 0;
}

function deployment(): number {
  const [id, given] = positional();
  if (!id) { return die('deployment needs <check-id> [<candidate>]'); }
  const candidate = resolveCommit(CWD, given ?? 'HEAD');
  if (!candidate) { return die(`${given ?? 'HEAD'} is not a commit: fetch it`); }
  const wt = load(treeReader(CWD), 'working tree');
  const c = wt.contract.agentic.find(a => a.id === id);
  if (!c) { return die(`${id} is not an evidence.agentic check of the contract read from ${wt.source}`); }
  const envs = deployedEnvs(c);
  if (envs.length === 0) {
    say(`edd deployment: ${id} names only ${c.envs.join(', ')}: no deployment needed`);
    return 0;
  }
  const slug = originSlug();
  const r = findDeployment({
    get: (path) => {
      if (slug === null) { throw new Error('origin is not a GitHub remote'); }
      const p = Bun.spawnSync(['gh', 'api', path], { cwd: CWD, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 60_000 });
      if (p.exitCode !== 0) { throw new Error(p.stderr.toString().trim().split('\n')[0] || `gh api exit ${p.exitCode ?? 'signal'}`); }
      return JSON.parse(p.stdout.toString()) as unknown;
    },
  }, slug ?? '', candidate, envs, wt.contract.github_environments);
  if (!r.ok) {
    say(`edd deployment: ${id} FAIL: ${r.reason}`);
    return 1;
  }
  say(`edd deployment: ${id} runs against ${envLabel(r.env, wt.contract.github_environments)}: GitHub deployment ${r.id} of the candidate ${candidate.slice(0, 12)} reads success${r.url ? ` at ${r.url}` : ''}`);
  for (const n of r.notes) { say(`  - ${n}`); }
  const out = flag('--env-file');
  if (out !== null) {
    if (!/^[\w.-]+$/.test(r.env)) { return die(`the env name ${JSON.stringify(r.env)} cannot be written to ${out}`); }
    appendFileSync(out, `EDD_ENV=${r.env}\nEDD_DEPLOYMENT_URL=${r.url ?? ''}\n`);
  }
  return 0;
}

function check(): number {
  const baseRef = flag('--base') ?? process.env.EDD_BASE ?? '';
  const base = baseRef && !isZeroOid(baseRef) ? resolveCommit(CWD, baseRef) : null;
  const wt = base ? load(refReader(CWD, base), base) : load(treeReader(CWD), 'working tree');
  if (has('--list')) {
    say(JSON.stringify(wt.contract.static.filter(c => c.where.includes('ci')).map(c => c.id)));
    return 0;
  }
  if (has('--from-static')) {
    say(JSON.stringify(fromStaticIds(wt.contract)));
    return 0;
  }
  const id = positional()[0];
  if (!id) { return die('check needs a static check id'); }
  const s = wt.contract.static.find(c => c.id === id && c.where.includes('ci'));
  if (!s) {
    say(`edd check: ${id} is not a ci check of the evidence contract; nothing to run.`);
    return 0;
  }
  const out = s.cmd.includes('{out}') ? (flag('--out') ?? mkdtempSync(join(tmpdir(), `edd-static-${id}-`))) : null;
  if (out !== null) { mkdirSync(out, { recursive: true }); }
  const cmd = out === null ? s.cmd : s.cmd.replaceAll('{out}', out);
  say(`edd check ${id}: ${cmd} (contract read from ${wt.source})`);
  const p = Bun.spawnSync(['sh', '-c', cmd], { cwd: CWD, stdout: 'inherit', stderr: 'inherit', env: cleanEnv() });
  return p.exitCode ?? 1;
}

const DOCTOR_FLAGS = new Set(['--json', '--offline', '--fix', '--list-tests']);

function doctorHost(): DoctorHost | null {
  if (has('--offline') || originSlug() === null) { return null; }
  return {
    read: (path, extra = []) => {
      try {
        const p = Bun.spawnSync(['gh', 'api', ...extra, path], { cwd: CWD, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 20_000 });
        if (p.exitCode !== 0) { return null; }
        return JSON.parse(p.stdout.toString()) as unknown;
      }
      catch { return null; }
    },
  };
}

function doctor(): number {
  for (const arg of argv.slice(1)) {
    if (!DOCTOR_FLAGS.has(arg)) {
      console.error(scrubLine(`edd doctor: unknown flag ${arg}`));
      return 2;
    }
  }
  const loaded = tryLoad(treeReader(CWD), 'working tree');
  if (typeof loaded === 'string') {
    console.error(scrubLine(`edd doctor: ${loaded}`));
    return 2;
  }
  const listTests = has('--list-tests');
  const host = doctorHost();
  let findings = runDoctor({ cwd: CWD, primary: PRIMARY, loaded, host, listTests });
  if (has('--fix')) {
    const applied = applyFixes(findings, { cwd: CWD, primary: PRIMARY });
    if (!has('--json')) {
      for (const item of applied.fixed) { say(`fixed: ${item}`); }
      for (const item of applied.failed) { say(`fix failed: ${item}`); }
    }
    findings = runDoctor({ cwd: CWD, primary: PRIMARY, loaded, host, listTests });
  }
  if (has('--json')) {
    console.log(JSON.stringify(doctorReport(findings), null, 2));
  }
  else {
    for (const line of formatDoctor(findings).split('\n')) { say(line); }
  }
  return doctorExitCode(findings);
}

function contractCmd(): number {
  const tried = tryLoad(treeReader(CWD), 'working tree');
  if (typeof tried === 'string') {
    say(`edd contract: ${tried}`);
    return 1;
  }
  say(`edd contract: ok (${tried.contract.static.length} static, ${tried.contract.agentic.length} agentic checks)`);
  return 0;
}

async function main(): Promise<number> {
  if (has('--help') || has('-h')) {
    console.log(USAGE);
    return 0;
  }
  switch (cmd) {
    case 'attest': return attest();
    case 'gate': return gate();
    case 'plan': return has('--promote') ? planPromote() : has('--json') ? planJson() : plan();
    case 'verify': return has('--record') ? verifyRecord() : has('--ci') ? (has('--run') ? judgeCi() : has('--ready') ? readyCi() : verifyCi()) : has('--promote') ? verifyPromote() : verifyLocal();
    case 'promote': return promote();
    case 'render': return render();
    case 'prune': return prune();
    case 'check': return check();
    case 'contract': return contractCmd();
    case 'doctor': return doctor();
    case 'deployment': return deployment();
    case 'signers': {
      const copy = untouchedCopy(CWD, 'HEAD', originSlug());
      const seed = seedAllowedSigners(CWD, { replace: has('--replace') || copy, copy });
      say(seed.message);
      if (copy && seed.status === 'written') {
        const id = identity();
        const sha = commitSigners(CWD, id.session === 'unknown' ? null : id);
        say(sha ? `edd signers: committed .agents/edd/allowed_signers on its own as ${sha.slice(0, 12)}.` : 'edd signers: the commit failed; commit .agents/edd/allowed_signers on its own before anything else.');
      }
      return seedWarns(seed) ? 1 : 0;
    }
    case undefined:
    case '--help':
    case '-h':
      console.log(USAGE);
      return cmd === undefined ? 1 : 0;
    default:
      console.error(`edd: unknown command ${cmd}\n${USAGE}`);
      return 1;
  }
}

process.exit(await main());
