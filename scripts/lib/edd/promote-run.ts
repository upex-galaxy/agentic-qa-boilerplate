import type { StaticCheck } from './contract.ts';
import type { PromoteVerdict } from './promote.ts';
import type { LabeledPr, TierResult } from './tier.ts';

import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const EXIT = { ok: 0, refused: 1, noMap: 2, notThisPath: 3 } as const;

export const EDD_CHECK = 'edd/evidence';
export const STATE_SCHEMA = 'edd-promote/1';
export const NOTICE_FIRST_LINE = 'Automatic EDD notice: release';

export class HostError extends Error {}

export const JUDGE_APP_VARIABLE = 'EDD_APP_ID';

export type PromoteJudgeApp = { id: number | null, from: string } | { problem: string };

function positiveInt(v: unknown): number | null {
  if (typeof v !== 'string' && typeof v !== 'number') { return null; }
  const n = Number(typeof v === 'string' ? v.trim() : v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function promoteJudgeApp(read: (path: string) => unknown | null, slug: string | null, target: string, env: Record<string, string | undefined>): PromoteJudgeApp {
  const fromEnv = positiveInt(env[JUDGE_APP_VARIABLE] ?? '');
  if (fromEnv !== null) { return { id: fromEnv, from: `the environment variable ${JUDGE_APP_VARIABLE}` }; }
  const unknown = `so the app that posts ${EDD_CHECK} is unknown and the promotion would wait for a check that never counts: set ${JUDGE_APP_VARIABLE} in the environment (a workflow passes \${{ vars.${JUDGE_APP_VARIABLE} }})`;
  if (slug === null) { return { id: null, from: 'nowhere: origin is not a GitHub repository, so no host is read and no check can be waited for' }; }
  const variable = read(`repos/${slug}/actions/variables/${JUDGE_APP_VARIABLE}`) as { value?: unknown } | null;
  const fromVariable = positiveInt(variable?.value);
  if (fromVariable !== null) { return { id: fromVariable, from: `the repository variable ${JUDGE_APP_VARIABLE}` }; }
  const rules = read(`repos/${slug}/rules/branches/${encodeURIComponent(target)}?per_page=100`);
  if (!Array.isArray(rules)) { return { problem: `${JUDGE_APP_VARIABLE} is not in the environment, the repository variable is not set or not readable with this token (a CI or non-admin token cannot read it), and the rules of ${target} could not be read, ${unknown}` }; }
  const bound = (rules as { type?: unknown, parameters?: { required_status_checks?: unknown } }[])
    .flatMap(r => (r?.type === 'required_status_checks' && Array.isArray(r.parameters?.required_status_checks) ? r.parameters.required_status_checks as { context?: unknown, integration_id?: unknown }[] : []))
    .find(c => c?.context === EDD_CHECK);
  const id = positiveInt(bound?.integration_id);
  return id !== null
    ? { id, from: `the rules of ${target}, which require ${EDD_CHECK} from app ${id}` }
    : { id: null, from: `the rules of ${target}, which bind ${EDD_CHECK} to no app, so it is expected from the GitHub Actions app` };
}

export interface PromotionPr { number: number, url: string, state: 'OPEN' | 'MERGED' | 'CLOSED', headRef: string, baseRef: string, headSha: string, mergeCommit: string | null, title: string, body: string }
export interface CheckRunRead { name: string, status: string, conclusion: string | null, app: string | null, appId?: number | null, startedAt: string | null }
export interface MergeRequest { method: 'merge', matchHeadCommit: string }

export interface PromoteHost {
  openPr: (head: string, base: string) => PromotionPr | null
  createPr: (head: string, base: string, title: string, body: string) => PromotionPr
  editPr: (number: number, title: string, body: string) => void
  viewPr: (number: number) => PromotionPr
  checkRuns: (sha: string) => CheckRunRead[]
  verifyMerge: (base: string, sha: string) => { code: number, message: string }
  merge: (number: number, req: MergeRequest) => void
  comments: (number: number) => string[]
  comment: (number: number, body: string) => void
  labeledPrs: (labels: string[]) => LabeledPr[] | null
}

export interface PromoteGit {
  fetch: (branches: string[]) => void
  tip: (branch: string) => string | null
  isAncestor: (a: string, b: string) => boolean
  parents: (sha: string) => string[]
  tree: (sha: string) => string
}

export type Phase = 'blocked' | 'watching' | 'merging' | 'merged' | 'done';

export interface PromoteState {
  schema: string
  source: string
  target: string
  candidate: string
  targetTip: string
  pr: number | null
  url: string | null
  phase: Phase
  mergeCommit: string | null
  tier: string | null
  reason: string | null
  updatedAt: string
}

export interface StateStore { read: () => PromoteState | null, write: (s: PromoteState) => void }

export interface PromoteRun {
  source: string
  target: string
  candidate: string
  targetTip: string
  mergeMode: string | null
  method: string
  requiredChecks: string[]
  judgeApp?: number | null
  verify: () => PromoteVerdict
  tier: () => TierResult | null
  host: PromoteHost
  git: PromoteGit
  pause: (target: string) => string | null
  state: StateStore
  clock: { now: () => number, sleep: (ms: number) => void }
  timeoutMs: number
  intervalMs: number
  say: (line: string) => void
}

export function promotionChecks(staticChecks: StaticCheck[], tier: TierResult | null): string[] {
  const ci = staticChecks.filter(c => c.where.includes('ci')).map(c => c.id);
  const fromTier = tier ? [...tier.pertinent, ...tier.regression].map(c => c.id) : [];
  return [...new Set([EDD_CHECK, ...ci, ...fromTier])];
}

export function fileState(path: string): StateStore {
  return {
    read: () => {
      if (!existsSync(path)) { return null; }
      try {
        const s = JSON.parse(readFileSync(path, 'utf8')) as PromoteState;
        return s?.schema === STATE_SCHEMA ? s : null;
      }
      catch { return null; }
    },
    write: (s) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, `${JSON.stringify(s, null, 2)}\n`);
      renameSync(`${path}.tmp`, path);
    },
  };
}

function short(sha: string): string {
  return sha.slice(0, 12);
}

export function promotionMarker(source: string, target: string): string {
  return `<!-- edd:promotion ${source} -> ${target} -->`;
}

export function noticeMarker(mergeCommit: string): string {
  return `<!-- edd:release-notice ${mergeCommit} -->`;
}

function tierLines(t: TierResult | null): string[] {
  if (!t) { return ['Not computed: the contract declares no `evidence.promote` block, so the promotion needs the composed evidence below and the required checks.']; }
  return [`Tier **${t.tier}**: depth ${t.depth} over ${t.files.length} changed file(s).`, ...t.reasons.map(r => `- why: ${r}`)];
}

export function promotionBody(run: Pick<PromoteRun, 'source' | 'target' | 'candidate' | 'targetTip'>, verdict: PromoteVerdict, tier: TierResult | null, checks: string[]): string {
  const { source, target, candidate, targetTip } = run;
  const hops = verdict.hops.map(h => `- hop \`${short(h.sha)}\` ${h.kind} on ${h.branch}: ${h.ok ? 'ok' : 'refused'}${h.evidenceCommit ? `, evidence \`${short(h.evidenceCommit)}\`` : ''}${h.checkRun ? `, \`${EDD_CHECK}\` check run ${h.checkRun}` : ''}`);
  const smoke = tier?.smoke.map(c => c.id) ?? [];
  return [
    `## Promotion ${source} -> ${target}`,
    '',
    `Candidate: \`${candidate}\` (origin/${source}), over \`${targetTip}\` (origin/${target}).`,
    `Merge: a merge commit pinned to the candidate (\`--match-head-commit ${candidate}\`), only when every required check below is green on the candidate and \`bun run git:policy verify --merge ${target}\` exits 0. A check or an approval on any other commit does not merge this pull request.`,
    '',
    '### Risk tier',
    '',
    ...tierLines(tier),
    '',
    '### Required checks on the candidate',
    '',
    ...checks.map(c => `- \`${c}\``),
    '',
    '### Evidence found (`bun run edd verify --promote`)',
    '',
    ...(hops.length > 0 ? hops : ['- no hop: the range carries no change that needs evidence']),
    '',
    '### After the deploy',
    '',
    smoke.length > 0 ? `Smoke: ${smoke.map(s => `\`${s}\``).join(', ')}, on the deployment whose commit is the merge commit; \`edd promote\` does not run it.` : 'Smoke: none declared.',
    '',
    `Opened and updated by \`bun run edd promote ${source} ${target}\`.`,
    promotionMarker(source, target),
  ].join('\n');
}

export function noticeBody(s: PromoteState, prUrl: string, smoke: string[]): string {
  return [
    NOTICE_FIRST_LINE,
    '',
    `- Target: ${s.target}`,
    `- Merge commit: \`${s.mergeCommit ?? ''}\``,
    `- Range: \`${short(s.targetTip)}..${short(s.candidate)}\` (${s.source} -> ${s.target})`,
    `- Risk tier: ${s.tier ?? 'not computed (no evidence.promote block)'}`,
    `- Evidence: ${prUrl}`,
    `- Smoke: ${smoke.length > 0 ? `${smoke.join(', ')}, not run by edd promote` : 'none declared'}`,
    '',
    noticeMarker(s.mergeCommit ?? ''),
  ].join('\n');
}

interface Verdict { green: string[], pending: string[], failed: string[] }

export function readChecks(required: string[], runs: CheckRunRead[], judgeApp: number | null = null): Verdict {
  const v: Verdict = { green: [], pending: [], failed: [] };
  const fromItsApp = (r: CheckRunRead): boolean => (r.name === EDD_CHECK && judgeApp !== null ? r.appId === judgeApp : r.app === 'github-actions');
  const at = (r: CheckRunRead): number => Date.parse(r.startedAt ?? '');
  for (const name of required) {
    const all = runs.filter(r => r.name === name && fromItsApp(r));
    const newest = Math.max(...all.map(at).filter(t => !Number.isNaN(t)));
    const latest = all.filter(r => Number.isNaN(at(r)) || at(r) === newest);
    const open = latest.find(r => r.status !== 'completed');
    const bad = latest.find(r => r.status === 'completed' && r.conclusion !== 'success');
    if (latest.length === 0) { v.pending.push(`${name} (never reported)`); }
    else if (bad) { v.failed.push(`${name} (${bad.conclusion ?? 'no conclusion'})`); }
    else if (open) { v.pending.push(`${name} (${open.status})`); }
    else { v.green.push(name); }
  }
  return v;
}

export function runPromotion(run: PromoteRun): number {
  const { source, target, candidate, targetTip, host, git, say } = run;
  const hop = `${source} -> ${target}`;
  const stamp = (): string => new Date(run.clock.now()).toISOString();
  const save = (s: Omit<PromoteState, 'schema' | 'source' | 'target' | 'updatedAt'>): PromoteState => {
    const full: PromoteState = { schema: STATE_SCHEMA, source, target, ...s, updatedAt: stamp() };
    run.state.write(full);
    return full;
  };
  const block = (reason: string, extra: Partial<PromoteState> = {}): number => {
    say(`edd promote: BLOCKED ${hop}, candidate ${short(candidate)}: ${reason}`);
    say('  the candidate is blocked; fix forward on the source branch, which makes the next candidate, or run this again to resume');
    save({ candidate, targetTip, pr: null, url: null, phase: 'blocked', mergeCommit: null, tier: null, reason, ...extra });
    return EXIT.refused;
  };

  const verdict = run.verify();
  if (verdict.noMap) {
    for (const p of verdict.problems) { say(`edd promote: ${p}`); }
    return EXIT.noMap;
  }
  if (run.method === 'ff-only') {
    say(`edd promote: ${source} declares promote_method ff-only: a fast-forward promotion is package 8b, not built; nothing done`);
    return EXIT.notThisPath;
  }
  if (run.mergeMode !== 'auto') {
    say(`edd promote: the merge_mode of ${target} is ${run.mergeMode ?? 'not declared'}: only the auto path is built; promotions that wait for a person (human-approves, manual) are package 8b; nothing done`);
    return EXIT.notThisPath;
  }

  try {
    const prior = run.state.read();
    if (prior && prior.pr !== null && (prior.phase === 'merging' || prior.phase === 'merged')) {
      const seen = host.viewPr(prior.pr);
      if (seen.state === 'MERGED' && seen.headSha === prior.candidate && seen.headRef === source && seen.baseRef === target && seen.body.includes(promotionMarker(source, target))) {
        say(`edd promote: resuming ${hop}: pull request #${prior.pr} merged candidate ${short(prior.candidate)}`);
        return finish(run, prior, seen, save);
      }
    }
    if (verdict.empty && prior && prior.phase !== 'done' && git.isAncestor(prior.candidate, targetTip)) {
      say(`edd promote: ${hop}: nothing to promote, but the candidate ${short(prior.candidate)} reached ${target} outside edd promote while it was ${prior.phase}${prior.reason ? ` (${prior.reason})` : ''}${prior.pr !== null ? `, pull request #${prior.pr}` : ''}: not verified by this command, no release notice; read what landed`);
      return EXIT.refused;
    }
    if (verdict.empty) {
      say(`edd promote: ${hop}: nothing to promote, the candidate ${short(candidate)} is already on ${target}`);
      return EXIT.ok;
    }
    if (!verdict.ok) {
      for (const p of verdict.problems) { say(`  - ${p}`); }
      return block(`edd verify --promote refused the range ${short(targetTip)}..${short(candidate)}${verdict.problems[0] ? `: ${verdict.problems[0]}` : ''}`);
    }
    const tier = run.tier();
    const checks = [...new Set([...run.requiredChecks, ...promotionChecks([], tier)])];
    const paused = run.pause(target);
    if (paused !== null) { return block(`promotions into ${target} are paused: ${paused}`); }

    const title = `chore(release): promote ${source} to ${target}`;
    const body = promotionBody(run, verdict, tier, checks);
    let pr = host.openPr(source, target);
    if (pr === null) {
      say(`edd promote: opening the promotion pull request ${hop} for candidate ${short(candidate)}`);
      pr = host.createPr(source, target, title, body);
    }
    else if (pr.body !== body || pr.title !== title) {
      say(`edd promote: updating pull request #${pr.number} for candidate ${short(candidate)}`);
      host.editPr(pr.number, title, body);
    }
    const base = { candidate, targetTip, pr: pr.number, url: pr.url, mergeCommit: null, tier: tier ? `${tier.tier} (depth ${tier.depth})` : null, reason: null };
    save({ ...base, phase: 'watching' });

    const deadline = run.clock.now() + run.timeoutMs;
    for (;;) {
      const now = host.viewPr(pr.number);
      if (now.state !== 'OPEN') {
        return block(`pull request #${pr.number} is ${now.state.toLowerCase()} and was not merged by edd promote; read it before acting`, base);
      }
      if (now.headSha !== candidate) {
        return block(`the head of pull request #${pr.number} is ${short(now.headSha)}, not the candidate: a newer candidate replaced it; run edd promote again`, base);
      }
      const v = readChecks(checks, host.checkRuns(candidate), run.judgeApp ?? null);
      if (v.failed.length > 0) { return block(`required checks failed on the candidate: ${v.failed.join(', ')}`, base); }
      if (v.pending.length === 0) { break; }
      const left = deadline - run.clock.now();
      if (left <= 0) { return block(`required checks did not report success on the candidate within ${Math.round(run.timeoutMs / 1000)} s: ${v.pending.join(', ')}`, base); }
      run.clock.sleep(Math.min(run.intervalMs, left));
    }
    say(`edd promote: every required check is green on ${short(candidate)}: ${checks.join(', ')}`);

    const pausedNow = run.pause(target);
    if (pausedNow !== null) { return block(`promotions into ${target} are paused: ${pausedNow}`, base); }
    git.fetch([source, target]);
    const targetNow = git.tip(target);
    if (targetNow !== targetTip) {
      return block(`origin/${target} moved from ${short(targetTip)} to ${targetNow ? short(targetNow) : 'nothing'} after the verification; run edd promote again to verify the new range`, base);
    }
    const vm = host.verifyMerge(target, candidate);
    say(`  git:policy verify --merge ${target}: ${vm.message}`);
    if (vm.code !== 0) { return block(`git:policy verify --merge ${target} exited ${vm.code}`, base); }
    const last = host.viewPr(pr.number);
    if (last.state !== 'OPEN' || last.headSha !== candidate) {
      return block(`pull request #${pr.number} changed before the merge (${last.state}, head ${short(last.headSha)}); run edd promote again`, base);
    }
    const merging = save({ ...base, phase: 'merging' });
    say(`edd promote: merging pull request #${pr.number} with a merge commit, pinned to ${short(candidate)}`);
    host.merge(pr.number, { method: 'merge', matchHeadCommit: candidate });
    return finish(run, merging, host.viewPr(pr.number), save);
  }
  catch (e) {
    if (!(e instanceof HostError)) { throw e; }
    say(`edd promote: host error, stopped: ${e.message}`);
    say('  the state is saved; run edd promote again to resume: it finds the open pull request and posts no notice twice');
    return EXIT.refused;
  }
}

function finish(run: PromoteRun, s: PromoteState, seen: PromotionPr, save: (s: Omit<PromoteState, 'schema' | 'source' | 'target' | 'updatedAt'>) => PromoteState): number {
  const { host, git, say } = run;
  const keep = { candidate: s.candidate, targetTip: s.targetTip, pr: s.pr, url: s.url, tier: s.tier, reason: null };
  const m = seen.mergeCommit;
  if (seen.state !== 'MERGED' || !m || seen.headSha !== s.candidate) {
    say(`edd promote: pull request #${s.pr ?? '?'} reads ${seen.state} with head ${short(seen.headSha)} after the merge call; not merged as the candidate ${short(s.candidate)}`);
    return EXIT.refused;
  }
  git.fetch([run.target]);
  const tip = git.tip(run.target);
  const parents = git.parents(m);
  const problems: string[] = [];
  if (!tip || !git.isAncestor(m, tip)) { problems.push(`the merge commit ${short(m)} is not on origin/${run.target}`); }
  if (parents.length !== 2 || parents[1] !== s.candidate) { problems.push(`the merge commit ${short(m)} is not a merge commit of the candidate (parents: ${parents.map(short).join(', ') || 'unreadable'})`); }
  if (git.tree(m) !== git.tree(s.candidate)) { problems.push(`the tree of the merge commit ${short(m)} differs from the tree of the candidate ${short(s.candidate)}: the evidence does not hold for what landed`); }
  if (problems.length > 0) {
    for (const p of problems) { say(`  - ${p}`); }
    save({ ...keep, phase: 'merging', mergeCommit: m, reason: problems.join('; ') });
    say('edd promote: the merge landed but does not read back as the verified candidate; no release notice; report the discrepancy');
    return EXIT.refused;
  }
  const merged = save({ ...keep, phase: 'merged', mergeCommit: m });
  say(`edd promote: merged ${short(s.candidate)} into ${run.target} as ${short(m)}, read back on origin/${run.target}`);
  const marker = noticeMarker(m);
  const smoke = run.tier()?.smoke.map(c => c.id) ?? [];
  if (!host.comments(seen.number).some(c => c.includes(marker))) {
    host.comment(seen.number, noticeBody(merged, seen.url, smoke));
  }
  if (!host.comments(seen.number).some(c => c.includes(marker))) {
    say(`edd promote: the release notice is not readable on pull request #${seen.number}; run edd promote again`);
    return EXIT.refused;
  }
  save({ ...keep, phase: 'done', mergeCommit: m });
  say(`edd promote: release notice posted on pull request #${seen.number}`);
  return EXIT.ok;
}

export function incidentPause(_target: string): string | null {
  // Package 10 reads the open edd:incident issue here and fails closed when it cannot.
  return null;
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}

const PR_FIELDS = 'number,url,state,headRefName,baseRefName,headRefOid,mergeCommit,title,body,isCrossRepository';

function prFrom(o: unknown): PromotionPr {
  const p = o as { number?: unknown, url?: unknown, state?: unknown, headRefName?: unknown, baseRefName?: unknown, headRefOid?: unknown, mergeCommit?: { oid?: unknown } | null, title?: unknown, body?: unknown, isCrossRepository?: unknown } | null;
  const state = p?.state;
  if (typeof p?.number !== 'number' || typeof p.headRefOid !== 'string' || (state !== 'OPEN' && state !== 'MERGED' && state !== 'CLOSED') || typeof p.headRefName !== 'string' || typeof p.baseRefName !== 'string') {
    throw new HostError('gh returned a pull request this command cannot read');
  }
  if (p.isCrossRepository === true) { throw new HostError(`pull request #${p.number} comes from a fork: a promotion pull request is never one`); }
  const oid = p.mergeCommit?.oid;
  return { number: p.number, url: typeof p.url === 'string' ? p.url : '', state, headRef: p.headRefName, baseRef: p.baseRefName, headSha: p.headRefOid, mergeCommit: typeof oid === 'string' ? oid : null, title: typeof p.title === 'string' ? p.title : '', body: typeof p.body === 'string' ? p.body : '' };
}

export function ghHost(slug: string | null, cwd: string, labeledPrs: (labels: string[]) => LabeledPr[] | null): PromoteHost {
  const gh = (args: string[], input?: string): string => {
    if (slug === null) { throw new HostError('origin is not a GitHub remote: no host to promote on'); }
    let dir: string | null = null;
    const full = [...args];
    if (input !== undefined) {
      dir = mkdtempSync(join(tmpdir(), 'edd-promote-'));
      writeFileSync(join(dir, 'body.md'), input);
      full.push('--body-file', join(dir, 'body.md'));
    }
    try {
      const p = Bun.spawnSync(['gh', ...full, ...(args[0] === 'api' ? [] : ['--repo', slug])], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 60_000 });
      if (p.exitCode !== 0) { throw new HostError(`gh ${args.slice(0, 2).join(' ')} failed: ${firstLine(p.stderr.toString()) || `exit ${p.exitCode ?? 'signal'}`}`); }
      return p.stdout.toString();
    }
    finally {
      if (dir !== null) { rmSync(dir, { recursive: true, force: true }); }
    }
  };
  const json = (args: string[]): unknown => {
    try { return JSON.parse(gh(args)); }
    catch (e) {
      if (e instanceof HostError) { throw e; }
      throw new HostError(`gh ${args.slice(0, 2).join(' ')} returned no JSON`);
    }
  };
  const viewPr = (n: number): PromotionPr => prFrom(json(['pr', 'view', String(n), '--json', PR_FIELDS]));
  return {
    openPr: (head, base) => {
      const list = json(['pr', 'list', '--head', head, '--base', base, '--state', 'open', '--json', PR_FIELDS]);
      if (!Array.isArray(list)) { throw new HostError('gh pr list returned no list'); }
      const mine = list.filter(p => (p as { isCrossRepository?: unknown }).isCrossRepository !== true).map(prFrom).filter(p => p.headRef === head && p.baseRef === base);
      if (mine.length > 1) { throw new HostError(`${mine.length} open pull requests from ${head} into ${base}: ${mine.map(p => `#${p.number}`).join(', ')}; close all but one`); }
      return mine[0] ?? null;
    },
    createPr: (head, base, title, body) => {
      const out = gh(['pr', 'create', '--head', head, '--base', base, '--title', title], body);
      const m = /\/pull\/(\d+)/.exec(out);
      if (!m) { throw new HostError('gh pr create printed no pull request URL'); }
      return viewPr(Number(m[1]));
    },
    editPr: (n, title, body) => { gh(['pr', 'edit', String(n), '--title', title], body); },
    viewPr,
    checkRuns: (sha) => {
      const body = json(['api', `repos/${slug ?? ''}/commits/${sha}/check-runs?per_page=100`]) as { total_count?: unknown, check_runs?: unknown } | null;
      const runs = Array.isArray(body?.check_runs) ? body.check_runs as { name?: unknown, status?: unknown, conclusion?: unknown, app?: { slug?: unknown, id?: unknown } | null, started_at?: unknown }[] : null;
      if (runs === null) { throw new HostError(`the check runs of ${sha} are unreadable`); }
      if (typeof body?.total_count === 'number' && body.total_count > runs.length) { throw new HostError(`${sha} has ${body.total_count} check runs, more than one page: read them by hand`); }
      return runs.map(r => ({ name: String(r.name ?? ''), status: String(r.status ?? ''), conclusion: typeof r.conclusion === 'string' ? r.conclusion : null, app: typeof r.app?.slug === 'string' ? r.app.slug : null, appId: typeof r.app?.id === 'number' ? r.app.id : null, startedAt: typeof r.started_at === 'string' ? r.started_at : null }));
    },
    verifyMerge: (base, sha) => {
      const p = Bun.spawnSync(['bun', join(cwd, 'scripts', 'git-policy.ts'), 'verify', '--merge', base, '--head', sha], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: { ...process.env, NO_COLOR: '1' }, timeout: 120_000 });
      const text = `${p.stdout.toString()}\n${p.stderr.toString()}`.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '').split('\n').map(l => l.trim()).filter(Boolean).join(' ');
      return { code: p.exitCode ?? 1, message: text || `exit ${p.exitCode ?? 'signal'}` };
    },
    merge: (n, req) => { gh(['pr', 'merge', String(n), `--${req.method}`, '--match-head-commit', req.matchHeadCommit]); },
    comments: (n) => {
      const body = json(['pr', 'view', String(n), '--json', 'comments']) as { comments?: unknown } | null;
      if (!Array.isArray(body?.comments)) { throw new HostError(`the comments of pull request #${n} are unreadable`); }
      return (body.comments as { body?: unknown }[]).map(c => (typeof c?.body === 'string' ? c.body : ''));
    },
    comment: (n, body) => { gh(['pr', 'comment', String(n)], body); },
    labeledPrs,
  };
}

export function gitDeps(cwd: string): PromoteGit {
  const run = (args: string[]): { code: number, out: string, err: string } => {
    const p = Bun.spawnSync(['git', ...args], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: process.env });
    return { code: p.exitCode ?? 1, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  return {
    fetch: (branches) => {
      const r = run(['fetch', '--quiet', 'origin', ...branches.map(b => `+refs/heads/${b}:refs/remotes/origin/${b}`)]);
      if (r.code !== 0) { throw new HostError(`git fetch origin failed: ${firstLine(r.err)}`); }
    },
    tip: (b) => {
      const r = run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}^{commit}`]);
      return r.code === 0 ? r.out.trim() : null;
    },
    isAncestor: (a, b) => run(['merge-base', '--is-ancestor', a, b]).code === 0,
    parents: (sha) => {
      const r = run(['rev-list', '--parents', '-n', '1', sha]);
      return r.code === 0 ? r.out.trim().split(/\s+/).slice(1) : [];
    },
    tree: (sha) => {
      const r = run(['rev-parse', '--verify', '--quiet', `${sha}^{tree}`]);
      return r.code === 0 ? r.out.trim() : '';
    },
  };
}
