export const DIRECT_PUSH_VALUES = ['forbidden', 'confirm', 'allowed', 'evidence'];
export const MERGE_MODES = ['auto', 'human-approves', 'manual'];
export const PROMOTE_VALUES = ['continuous', 'on-demand', 'none'];
export const PROMOTE_METHODS = ['merge-commit', 'ff-only'];
export const BRANCH_POLICY_KEYS = ['direct_push_to_protected', 'merge_mode', 'require_pr_reviews', 'feeds', 'promote', 'promote_method'];
export const DELIVERY_VALUES: Record<string, string[] | null> = {
  preset: null,
  migrations: ['evidence', 'review', 'confirm'],
  incidents: ['agentic', 'restore-only', 'team'],
  notify_on: ['release', 'incident'],
};

export interface EffectivePolicy {
  direct_push_to_protected: string
  merge_mode: string | null
  require_pr_reviews: number | null
  feeds: string | null
  promote: string
  promote_method: string
}

export class BranchPolicyError extends Error {}

type Obj = Record<string, unknown>;

function isObject(v: unknown): v is Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function own(o: Obj, k: string): boolean {
  return Object.hasOwn(o, k);
}

function set(o: Obj, k: string): boolean {
  return own(o, k) && o[k] !== null && o[k] !== undefined;
}

function field(o: unknown, k: string): Obj {
  return isObject(o) && own(o, k) && isObject(o[k]) ? o[k] : {};
}

function oneOf(v: unknown, allowed: string[], at: string): string | null {
  return typeof v === 'string' && allowed.includes(v) ? null : `${at} must be one of ${allowed.join(', ')}, got ${JSON.stringify(v)}`;
}

export function protectedOf(gs: unknown): string[] {
  const g = isObject(gs) ? gs : {};
  const branches = field(g, 'branches');
  const prod = (branches.production ?? 'main') as unknown;
  const integ = (branches.integration ?? null) as unknown;
  const byStrategy: Record<string, unknown[]> = {
    'solo-main': [prod],
    'github-flow': [prod],
    'trunk-based': [prod],
    'main-integration': [prod, integ],
    'enterprise': [prod, integ],
    'gitflow': [prod, integ ?? 'develop'],
    'gitlab-flow': [prod, integ, 'main', 'pre-production', 'production'],
    // `sdet` runs an EPHEMERAL per-suite trunk (`branches.ephemeral_pattern`) with
    // `integration: null`. Protecting it would put ruleset friction on exactly the
    // intermediate merges the strategy exists to keep frictionless, so only the
    // production branch is covered. Listed explicitly rather than left to the
    // default, because "the default happened to be right" is not a decision.
    'sdet': [prod],
  };
  const strategy = typeof g.strategy === 'string' && own(byStrategy, g.strategy) ? g.strategy : null;
  const base = strategy === null ? [prod] : byStrategy[strategy];
  const declared = Array.isArray(g.protected) ? g.protected : [];
  return [...new Set([...base, ...declared].filter((b): b is string => typeof b === 'string' && b.length > 0))];
}

function productionOf(gs: Obj): string {
  const p = field(gs, 'branches').production;
  return typeof p === 'string' && p.length > 0 ? p : 'main';
}

function deliveryErrors(gs: Obj): string[] {
  if (!set(gs, 'delivery')) { return []; }
  const d = gs.delivery;
  if (!isObject(d)) { return ['git_strategy.delivery must be a map']; }
  const out: string[] = [];
  for (const [k, v] of Object.entries(d)) {
    const at = `git_strategy.delivery.${k}`;
    if (!own(DELIVERY_VALUES, k)) { out.push(`${at} is not a delivery key; allowed: ${Object.keys(DELIVERY_VALUES).join(', ')}`); continue; }
    if (v === null || v === undefined) { continue; }
    const allowed = DELIVERY_VALUES[k];
    if (allowed === null) {
      if (typeof v !== 'string') { out.push(`${at} must be a string label, got ${JSON.stringify(v)}`); }
    }
    else if (k === 'notify_on') {
      if (!Array.isArray(v)) { out.push(`${at} must be a list of ${allowed.join(', ')}`); }
      else { v.forEach((x, i) => { const e = oneOf(x, allowed, `${at}[${i}]`); if (e) { out.push(e); } }); }
    }
    else {
      const e = oneOf(v, allowed, at);
      if (e) { out.push(e); }
    }
  }
  return out;
}

function entryErrors(b: string, e: Obj, protectedSet: Set<string>, known: Set<string>): string[] {
  const at = `git_strategy.branch_policy.${b}`;
  const out: string[] = [];
  for (const k of Object.keys(e)) {
    if (!BRANCH_POLICY_KEYS.includes(k)) { out.push(`${at}.${k} is not a branch policy key; allowed: ${BRANCH_POLICY_KEYS.join(', ')}`); }
  }
  const enums: [string, string[]][] = [['direct_push_to_protected', DIRECT_PUSH_VALUES], ['merge_mode', MERGE_MODES], ['promote', PROMOTE_VALUES], ['promote_method', PROMOTE_METHODS]];
  for (const [k, allowed] of enums) {
    if (!set(e, k)) { continue; }
    const err = oneOf(e[k], allowed, `${at}.${k}`);
    if (err) { out.push(err); }
  }
  if (set(e, 'require_pr_reviews') && !(typeof e.require_pr_reviews === 'number' && Number.isInteger(e.require_pr_reviews) && e.require_pr_reviews >= 0)) {
    out.push(`${at}.require_pr_reviews must be a whole number of approvals, 0 or more, got ${JSON.stringify(e.require_pr_reviews)}`);
  }
  if (set(e, 'feeds')) {
    const f = e.feeds;
    if (typeof f !== 'string' || f.length === 0) { out.push(`${at}.feeds must be a branch name or null, got ${JSON.stringify(f)}`); }
    else if (f === b) { out.push(`${at}.feeds names ${b} itself: the feeds chain has a cycle`); }
    else if (!protectedSet.has(f)) { out.push(known.has(f) ? `${at}.feeds names ${f}, which is not a protected branch; list it in git_strategy.protected` : `${at}.feeds names ${f}, an unknown branch; it must be a protected branch`); }
  }
  else if (set(e, 'promote') && e.promote !== 'none') {
    out.push(`${at}.promote is ${JSON.stringify(e.promote)}, but ${b} feeds no branch: set feeds, or promote none`);
  }
  return out;
}

function fastForwardIntoProduction(gs: Obj, map: Obj, production: string): string[] {
  const decided = field(gs, 'decisions').promote_method;
  return Object.entries(map).flatMap(([b, e]) => {
    if (!isObject(e) || e.feeds !== production) { return []; }
    if (set(e, 'promote_method')) {
      return e.promote_method === 'ff-only' ? [`git_strategy.branch_policy.${b}.promote_method is ff-only, but ${b} feeds the production branch ${production}: the hop into production goes by pull request with a merge commit (merge-commit); fast-forward is allowed only on hops that do not reach production`] : [];
    }
    return decided === 'ff-only' ? [`git_strategy.decisions.promote_method is ff-only and ${b} inherits it, but ${b} feeds the production branch ${production}: set git_strategy.branch_policy.${b}.promote_method to merge-commit; fast-forward is allowed only on hops that do not reach production`] : [];
  });
}

function chainErrors(feeds: Map<string, string>, production: string): string[] {
  const out: string[] = [];
  if (feeds.has(production)) { out.push(`git_strategy.branch_policy.${production}.feeds: the production branch ${production} ends the chain and feeds nothing`); }
  const feeders = new Map<string, string[]>();
  for (const [from, to] of feeds) { feeders.set(to, [...(feeders.get(to) ?? []), from]); }
  for (const [to, from] of feeders) {
    if (from.length > 1) { out.push(`git_strategy.branch_policy: ${from.join(' and ')} all feed ${to === production ? `the production branch ${to}` : to}; the feeds links must form one chain`); }
  }
  const cycles = new Set<string>();
  const ends = new Map<string, string>();
  for (const start of feeds.keys()) {
    const path = [start];
    let cur = start;
    while (feeds.has(cur)) {
      cur = feeds.get(cur) as string;
      const seen = path.indexOf(cur);
      if (seen >= 0) {
        const loop = path.slice(seen);
        const i = loop.indexOf([...loop].sort()[0]);
        cycles.add([...loop.slice(i), ...loop.slice(0, i), loop[i]].join(' -> '));
        cur = '';
        break;
      }
      path.push(cur);
    }
    if (cur !== '' && !feeders.has(start)) { ends.set(start, cur); }
  }
  for (const c of cycles) { out.push(`git_strategy.branch_policy: the feeds chain ${c} has a cycle`); }
  for (const [start, end] of ends) {
    if (end !== production) { out.push(`git_strategy.branch_policy: the feeds chain from ${start} ends at ${end}, not at the production branch ${production}`); }
  }
  return out;
}

export function validateBranchPolicy(gs: unknown): string[] {
  if (!isObject(gs)) { return []; }
  const out = deliveryErrors(gs);
  if (!set(gs, 'branch_policy')) { return out; }
  const map = gs.branch_policy;
  if (!isObject(map)) { return [...out, 'git_strategy.branch_policy must be a map from branch name to its policy']; }
  const protectedSet = new Set(protectedOf(gs));
  const branches = field(gs, 'branches');
  const known = new Set([...protectedSet, ...Object.keys(map), ...[branches.production, branches.integration].filter((b): b is string => typeof b === 'string')]);
  const feeds = new Map<string, string>();
  for (const [b, raw] of Object.entries(map)) {
    if (!protectedSet.has(b)) { out.push(`git_strategy.branch_policy.${b}: ${b} is not a protected branch; list it in git_strategy.protected`); }
    if (raw === null || raw === undefined) { continue; }
    if (!isObject(raw)) { out.push(`git_strategy.branch_policy.${b} must be a map of policy keys, got ${JSON.stringify(raw)}`); continue; }
    out.push(...entryErrors(b, raw, protectedSet, known));
    if (typeof raw.feeds === 'string' && raw.feeds.length > 0 && raw.feeds !== b) { feeds.set(b, raw.feeds); }
  }
  return [...out, ...chainErrors(feeds, productionOf(gs)), ...fastForwardIntoProduction(gs, map, productionOf(gs))];
}

export function resolveBranchPolicy(gs: unknown, branch: string): EffectivePolicy {
  const errors = validateBranchPolicy(gs);
  if (errors.length > 0) { throw new BranchPolicyError(errors.join('\n')); }
  const policy = field(gs, 'policy');
  const map = field(gs, 'branch_policy');
  const entry = own(map, branch) && isObject(map[branch]) ? map[branch] : {};
  const from = (k: string, fallback: unknown): unknown => (set(entry, k) ? entry[k] : fallback);
  const push = from('direct_push_to_protected', policy.direct_push_to_protected ?? 'forbidden');
  const merge = from('merge_mode', policy.merge_mode ?? null);
  const reviews = from('require_pr_reviews', policy.require_pr_reviews ?? null);
  const feeds = from('feeds', null);
  const decided = field(gs, 'decisions').promote_method;
  return {
    direct_push_to_protected: typeof push === 'string' ? push : 'forbidden',
    merge_mode: typeof merge === 'string' ? merge : null,
    require_pr_reviews: typeof reviews === 'number' ? reviews : null,
    feeds: typeof feeds === 'string' ? feeds : null,
    promote: from('promote', typeof feeds === 'string' ? 'on-demand' : 'none') as string,
    promote_method: from('promote_method', typeof decided === 'string' && PROMOTE_METHODS.includes(decided) ? decided : 'merge-commit') as string,
  };
}
