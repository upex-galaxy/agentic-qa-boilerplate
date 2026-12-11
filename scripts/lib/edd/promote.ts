import type { EffectivePolicy } from './branch-policy.ts';
import type { LoadedContract } from './contract.ts';
import type { ListedCheckRun } from './run-evidence.ts';
import type { Signature } from './verify.ts';

import { resolveBranchPolicy } from './branch-policy.ts';
import { ContractError, loadContract, pushPolicyOf, refReader } from './contract.ts';
import { git, gitOk, parentsOf, rangeCount, resolveCommit, treeOf } from './git.ts';
import { CI_CHECK, JUDGE_APP_ENV, judgedRef } from './run-evidence.ts';
import { signersAt } from './signers.ts';
import { isEvidenceCommit, MAX_COMMITS, verifyAgentic } from './verify.ts';

export const MAX_HOPS = 200;

export type HopKind = 'pr' | 'promotion' | 'back-merge' | 'direct';

export interface Hop { sha: string, kind: HopKind, branch: string, base: string, head: string, ok: boolean, evidenceCommit: string | null, checkRun?: number | null, problems: string[] }

export interface PromoteInput {
  cwd: string
  source: string
  target: string
  candidate: string
  targetTip: string
  loaded: LoadedContract
  contractAt: string
  allowedSigners: string | null
  untouchedCopy?: boolean
  signatureOf?: (sha: string) => { signature: Signature, signer: string | null }
  limits?: { hops?: number, commits?: number }
  judgeChecks?: (sha: string) => ListedCheckRun[] | null
  judgeApp?: number | null
}

export type JudgedHop = { checkRun: number } | { problem: string };

export function judgedHop(runs: ListedCheckRun[] | null, judgeApp: number | null, head: string, baseRef: string, patch: string, digest: string): JudgedHop {
  const at = short(head);
  if (judgeApp === null) { return { problem: `the app that posts ${CI_CHECK} is unknown (${JUDGE_APP_ENV} is not set and no rule binds it), so no check run on ${at} can stand in for an evidence commit` }; }
  if (runs === null) { return { problem: `the ${CI_CHECK} check runs of ${at} could not be read` }; }
  if (!/^[0-9a-f]{40}$/.test(patch)) { return { problem: `the patch id of the hop is ${patch}, so no check run can be matched to it` }; }
  const mine = runs.filter(r => r?.name === CI_CHECK && r.app?.id === judgeApp && typeof r.id === 'number').sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  const latest = mine[0];
  if (latest === undefined) { return { problem: `no ${CI_CHECK} check run of the judge's app ${judgeApp} on ${at}` }; }
  const id = latest.id as number;
  if (latest.status !== 'completed' || latest.conclusion !== 'success') { return { problem: `the latest ${CI_CHECK} check run ${id} of the judge's app ${judgeApp} on ${at} is ${latest.status === 'completed' ? latest.conclusion ?? 'without a conclusion' : latest.status ?? 'not completed'}, not success` }; }
  const summary = latest.output?.summary ?? '';
  const judgedPatch = /^- patch id: (\S+)$/m.exec(summary)?.[1] ?? null;
  const judgedDigest = /^- contract: (\S+) read from /m.exec(summary)?.[1] ?? null;
  const judgedBaseRef = judgedRef(latest);
  if (judgedBaseRef !== baseRef) { return { problem: `the ${CI_CHECK} check run ${id} on ${at} was judged for the base ${judgedBaseRef ?? 'none'}, the hop merges into ${baseRef}` }; }
  if (judgedPatch !== patch) { return { problem: `the ${CI_CHECK} check run ${id} on ${at} judged patch id ${judgedPatch ?? 'none'}, the hop's diff is ${patch}` }; }
  if (judgedDigest !== digest) { return { problem: `the ${CI_CHECK} check run ${id} on ${at} judged contract ${judgedDigest ?? 'none'}, the hop's base contract is ${digest}` }; }
  return { checkRun: id };
}

export interface PromoteVerdict { ok: boolean, noMap: boolean, empty: boolean, method: string | null, hops: Hop[], problems: string[] }

function isAncestor(cwd: string, a: string, b: string): boolean {
  return git(cwd, ['merge-base', '--is-ancestor', a, b]).code === 0;
}

function short(sha: string): string {
  return sha.slice(0, 12);
}

function mergeResultTree(cwd: string, a: string, b: string): string | null {
  const r = git(cwd, ['merge-tree', '--write-tree', '--no-messages', a, b]);
  return r.code === 0 ? r.out.trim().split('\n')[0] : null;
}

function firstParentRange(cwd: string, head: string, exclude: string[]): string[] {
  return gitOk(cwd, ['rev-list', '--first-parent', '--reverse', head, '--not', ...exclude]).split('\n').map(s => s.trim()).filter(Boolean);
}

function result(problems: string[], over: Partial<PromoteVerdict> = {}): PromoteVerdict {
  return { ok: problems.length === 0, noMap: false, empty: false, method: null, hops: [], problems, ...over };
}

export type RangeInput = Pick<PromoteInput, 'cwd' | 'source' | 'target' | 'candidate' | 'targetTip' | 'loaded' | 'contractAt' | 'limits'>;

export function checkPromotionRange(input: RangeInput): PromoteVerdict | null {
  const { cwd, source, target, candidate, targetTip, loaded } = input;
  const gs = loaded.doc?.git_strategy;
  const map = gs !== null && typeof gs === 'object' && !Array.isArray(gs) ? (gs as Record<string, unknown>).branch_policy : undefined;
  if (map === undefined || map === null) {
    return { ...result([`the contract read from ${loaded.source} has no git_strategy.branch_policy map, so there is no promotion chain to verify`]), noMap: true };
  }
  const branches = loaded.facts.protected;
  const policy = new Map<string, EffectivePolicy>(branches.map(b => [b, resolveBranchPolicy(gs, b)]));
  const feedersOf = (b: string): string[] => branches.filter(x => policy.get(x)?.feeds === b);
  if (source === target) { return result([`source and target are both ${source}`]); }
  if (!policy.has(target) || feedersOf(target).length === 0) { return result([`${target} is not in the feeds chain of the contract read from ${loaded.source}: no protected branch feeds it`]); }
  const src = policy.get(source);
  if (!src || src.feeds !== target) { return result([`${source} does not feed ${target} in the contract read from ${loaded.source}${src ? ` (it feeds ${src.feeds ?? 'nothing'})` : ': it is not a protected branch'}; the branch that feeds ${target} is ${feedersOf(target).join(', ')}`]); }
  if (src.promote === 'none') { return result([`${source} declares promote none: it does not promote into ${target}`]); }
  const method = src.promote_method;
  if (candidate === targetTip || isAncestor(cwd, candidate, targetTip)) { return result([], { empty: true, method }); }
  if (!isAncestor(cwd, targetTip, candidate)) {
    return result([`the target tip ${short(targetTip)} of ${target} is not an ancestor of the candidate ${short(candidate)}: ${target} has commits ${source} lacks, so evidence on the candidate would not hold for the merge result; back-merge ${target} into ${source} first`], { method });
  }
  const shared = git(cwd, ['merge-base', '--all', input.contractAt, candidate]).out.split('\n').map(s => s.trim()).filter(Boolean);
  if (shared.some(b => !isAncestor(cwd, b, targetTip))) {
    return result([`the contract commit ${short(input.contractAt)} (${loaded.source}) shares commits with the promoted range, so it is inside the promoted range: the candidate would judge itself; verification refused`], { method });
  }
  const maxCommits = input.limits?.commits ?? MAX_COMMITS;
  const count = rangeCount(cwd, targetTip, candidate);
  if (count > maxCommits) { return result([`the promoted range has ${count} commits, over the ${maxCommits}-commit cap: promote an earlier candidate of ${source} first`], { method }); }
  return null;
}

export function verifyPromotion(input: PromoteInput): PromoteVerdict {
  const early = checkPromotionRange(input);
  if (early !== null) { return early; }
  const { cwd, source, candidate, targetTip, loaded } = input;
  const gs = (loaded.doc as Record<string, unknown>).git_strategy;
  const branches = loaded.facts.protected;
  const policy = new Map<string, EffectivePolicy>(branches.map(b => [b, resolveBranchPolicy(gs, b)]));
  const feedersOf = (b: string): string[] => branches.filter(x => policy.get(x)?.feeds === b);
  const method = (policy.get(source) as EffectivePolicy).promote_method;
  const maxHops = input.limits?.hops ?? MAX_HOPS;
  const hops: Hop[] = [];
  const problems: string[] = [];
  const hopContext = (base: string): { loaded: LoadedContract, allowedSigners: string | null } | { error: string } => {
    if (problems.length > 0 || base === input.contractAt) {
      return { loaded: input.loaded, allowedSigners: input.allowedSigners };
    }
    try {
      return { loaded: loadContract(refReader(cwd, base), `hop base ${short(base)}`), allowedSigners: signersAt(cwd, base) };
    }
    catch (e) {
      if (e instanceof ContractError) { return { error: `contract at hop base ${short(base)}: ${e.message}` }; }
      throw e;
    }
  };
  const agentic = (base: string, head: string): ReturnType<typeof verifyAgentic> => {
    const ctx = hopContext(base);
    if ('error' in ctx) {
      return { ok: false, required: [], depth: 'none', depthReasons: [], patchId: 'unknown', evidenceCommit: null, signature: 'absent', signer: null, checks: [], problems: [ctx.error] };
    }
    return verifyAgentic({ cwd, base, head, loaded: ctx.loaded, allowedSigners: ctx.allowedSigners, untouchedCopy: input.untouchedCopy, signatureOf: input.signatureOf });
  };
  const add = (hop: Omit<Hop, 'ok'>): void => {
    const ok = hop.problems.length === 0;
    hops.push({ ...hop, ok });
    const label = hop.kind === 'direct' ? `direct push on ${hop.branch}` : hop.kind === 'promotion' ? `promotion merge on ${hop.branch}` : hop.kind === 'back-merge' ? `back-merge on ${hop.branch}` : `pull request merge on ${hop.branch}`;
    for (const p of hop.problems) { problems.push(`hop ${short(hop.sha)} (${label}): ${p}`); }
  };
  const inlineOf = (b: string): string[] => [b, ...feedersOf(b).filter(f => policy.get(f)?.promote_method === 'ff-only').flatMap(inlineOf)];

  const runHop = (branch: string, inline: string[], start: string, run: string[]): void => {
    const blocked = inline.filter(b => pushPolicyOf(loaded.facts, b) !== 'evidence');
    const tip = run[run.length - 1];
    if (blocked.length > 0) {
      add({ sha: tip, kind: 'direct', branch, base: start, head: tip, evidenceCommit: null, problems: [`${run.length} commit(s) (${run.map(short).join(', ')}) landed outside a merge, as a direct push or a squash or rebase merge, and direct_push_to_protected is ${blocked.map(b => `${pushPolicyOf(loaded.facts, b)} for ${b}`).join(', ')}: a promotion composes only merge commits there`] });
      return;
    }
    let from = start;
    let pending: string[] = [];
    const close = (head: string): void => {
      const candidates = [from, ...pending.filter(c => c !== head)];
      let chosen: { base: string, v: ReturnType<typeof verifyAgentic> } | null = null;
      for (const s of candidates) {
        if (s !== from) {
          const pre = agentic(from, s);
          if (!pre.ok || pre.required.length > 0) { break; }
        }
        const v = agentic(s, head);
        if (v.ok) { chosen = { base: s, v }; break; }
        if (chosen === null && s === from) { chosen = { base: s, v }; }
      }
      const { base, v } = chosen ?? { base: from, v: agentic(from, head) };
      add({ sha: head, kind: 'direct', branch, base, head, evidenceCommit: v.evidenceCommit, problems: v.ok ? [] : v.problems });
      from = head;
      pending = [];
    };
    for (const c of run) {
      pending.push(c);
      if (isEvidenceCommit(cwd, c)) { close(c); }
    }
    if (pending.length > 0) { close(pending[pending.length - 1]); }
  };

  const walk = (branch: string, head: string, exclude: string[]): void => {
    const inline = inlineOf(branch);
    const commits = firstParentRange(cwd, head, exclude);
    let run: string[] = [];
    let runStart: string | null = null;
    const flush = (): void => {
      if (run.length > 0 && runStart !== null) { runHop(branch, inline, runStart, run); }
      run = [];
      runStart = null;
    };
    for (const c of commits) {
      if (hops.length > maxHops) { return; }
      const parents = parentsOf(cwd, c);
      if (parents.length < 2) {
        if (run.length === 0) { runStart = parents[0] ?? null; }
        if (runStart === null) {
          add({ sha: c, kind: 'direct', branch, base: c, head: c, evidenceCommit: null, problems: ['a root commit inside the promoted range: nothing to verify it against'] });
          continue;
        }
        run.push(c);
        continue;
      }
      flush();
      const [p1, p2] = parents;
      const base = { sha: c, branch, base: p1, head: p2, evidenceCommit: null };
      if (parents.length > 2) { add({ ...base, kind: 'pr', problems: [`an octopus merge of ${parents.length} parents: a promotion composes two-parent merges only`] }); continue; }
      const bases = git(cwd, ['merge-base', '--all', p1, p2]).out.split('\n').filter(Boolean);
      if (bases.length !== 1) { add({ ...base, kind: 'pr', problems: [`its parents have ${bases.length} merge bases: the diff it brings has no single base to verify against`] }); continue; }
      const merged = mergeResultTree(cwd, p1, p2);
      if (merged === null || merged !== treeOf(cwd, c)) {
        add({ ...base, kind: 'pr', problems: [merged === null ? 'its parents conflict, so the merge commit carries a hand resolution that no evidence covers' : 'the merge commit changes content beyond the clean merge of its parents: no evidence covers that content'] });
        continue;
      }
      if (isAncestor(cwd, p2, p1) || exclude.some(x => isAncestor(cwd, p2, x))) {
        add({ ...base, kind: 'back-merge', problems: [] });
        continue;
      }
      const from = inline.flatMap(feedersOf).filter(w => !inline.includes(w) || policy.get(w)?.promote_method !== 'ff-only');
      const lower = [...new Set([...from, ...inline.slice(1)])].find((w) => {
        const tipW = resolveCommit(cwd, `refs/remotes/origin/${w}`);
        return tipW !== null && isAncestor(cwd, p2, tipW) && firstParentRange(cwd, tipW, [p1]).includes(p2);
      });
      if (lower !== undefined) {
        if (policy.get(lower)?.promote_method === 'ff-only') {
          add({ ...base, kind: 'promotion', problems: [`it merges ${lower}, which promotes by fast-forward (promote_method ff-only): a merge commit there is not the declared method`] });
          continue;
        }
        const before = problems.length;
        walk(lower, p2, [p1, ...exclude]);
        add({ ...base, kind: 'promotion', problems: problems.length > before ? [`the promoted range of ${lower} it merges holds a refused hop`] : [] });
        continue;
      }
      const v = agentic(p1, p2);
      if (v.ok) {
        add({ ...base, kind: 'pr', evidenceCommit: v.evidenceCommit, problems: [] });
        continue;
      }
      const why = v.evidenceCommit === null && v.required.length > 0 ? [`no evidence commit on the merged branch ${short(p2)}: ${v.problems.join('; ')}`] : v.problems;
      if (input.judgeChecks === undefined) {
        add({ ...base, kind: 'pr', evidenceCommit: v.evidenceCommit, problems: why });
        continue;
      }
      const ctx = hopContext(p1);
      const app = input.judgeApp ?? null;
      const judged = 'error' in ctx ? { problem: ctx.error } : judgedHop(app === null ? [] : input.judgeChecks(p2), app, p2, branch, v.patchId, ctx.loaded.digest);
      if ('checkRun' in judged) {
        add({ ...base, kind: 'pr', evidenceCommit: null, checkRun: judged.checkRun, problems: [] });
        continue;
      }
      add({ ...base, kind: 'pr', evidenceCommit: v.evidenceCommit, problems: [...why, `and no ${CI_CHECK} check run of the judge stands in: ${judged.problem}`] });
    }
    flush();
  };
  walk(source, candidate, [targetTip]);
  if (hops.length > maxHops) { return result([`the promoted range holds more than ${maxHops} hops, over the cap: promote an earlier candidate of ${source} first`], { method, hops }); }
  return result(problems, { method, hops });
}

export function verifyPromotionMerge(input: Omit<PromoteInput, 'candidate' | 'targetTip'> & { merge: string }): PromoteVerdict {
  const { cwd, merge } = input;
  const parents = parentsOf(cwd, merge);
  if (parents.length !== 2) { return result([`${short(merge)} is not a two-parent merge commit, so it lands no promotion`]); }
  const [p1, p2] = parents;
  const merged = mergeResultTree(cwd, p1, p2);
  if (merged === null || merged !== treeOf(cwd, merge)) {
    return result([merged === null ? 'the promotion merge commit has conflicting parents, so it carries a hand resolution that no evidence covers' : 'the promotion merge commit changes content beyond the clean merge of its parents: no evidence covers that content']);
  }
  return verifyPromotion({ ...input, candidate: p2, targetTip: p1 });
}
