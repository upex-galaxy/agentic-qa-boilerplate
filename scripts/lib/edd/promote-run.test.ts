import type { Repo } from './fixture.ts';
import type { CheckRunRead, MergeRequest, PromoteGit, PromoteHost, PromoteRun, PromoteState, PromotionPr } from './promote-run.ts';

import type { PromoteVerdict } from './promote.ts';
import type { TierResult } from './tier.ts';

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { makeRepo } from './fixture.ts';
import { gitOk } from './git.ts';
import { EDD_CHECK, EXIT, HostError, JUDGE_APP_VARIABLE, promoteJudgeApp, promotionChecks, readChecks, runPromotion } from './promote-run.ts';

interface World {
  heads: Map<string, string>
  parents: Map<string, string[]>
  trees: Map<string, string>
  local: Map<string, string>
  prs: PromotionPr[]
  runs: Map<string, CheckRunRead[]>
  comments: Map<number, string[]>
  calls: string[]
  merges: { number: number, req: MergeRequest }[]
  verifyMergeCode: number
  failOnce: Map<string, 'before' | 'after'>
  onCall: Map<string, () => void>
  mergeSeq: number
}

function world(): World {
  const w: World = { heads: new Map(), parents: new Map(), trees: new Map(), local: new Map(), prs: [], runs: new Map(), comments: new Map(), calls: [], merges: [], verifyMergeCode: 0, failOnce: new Map(), onCall: new Map(), mergeSeq: 0 };
  commit(w, 'T0', []);
  commit(w, 'C1', ['T0']);
  w.heads.set('main', 'T0');
  w.heads.set('staging', 'C1');
  return w;
}

function commit(w: World, sha: string, parents: string[], tree = `tree-${sha}`): void {
  w.parents.set(sha, parents);
  w.trees.set(sha, tree);
}

function ancestor(w: World, a: string, b: string): boolean {
  const seen = new Set<string>();
  const todo = [b];
  while (todo.length > 0) {
    const x = todo.pop() as string;
    if (x === a) { return true; }
    if (seen.has(x)) { continue; }
    seen.add(x);
    todo.push(...(w.parents.get(x) ?? []));
  }
  return false;
}

function green(name: string, conclusion: string | null = 'success', at = '2026-11-30T10:00:00Z', status = 'completed', app: string | null = 'github-actions'): CheckRunRead {
  return { name, status, conclusion, app, startedAt: at };
}

function setRuns(w: World, sha: string, names: string[], conclusion: string | null = 'success'): void {
  w.runs.set(sha, names.map(n => green(n, conclusion, '2026-11-30T10:00:00Z', conclusion === null ? 'in_progress' : 'completed')));
}

function view(w: World, pr: PromotionPr): PromotionPr {
  return { ...pr, headSha: pr.state === 'OPEN' ? (w.heads.get(pr.headRef) ?? '') : pr.headSha };
}

function gate(w: World, name: string): void {
  w.calls.push(name);
  w.onCall.get(name)?.();
  if (w.failOnce.get(name) === 'before') {
    w.failOnce.delete(name);
    throw new HostError(`${name}: HTTP 502`);
  }
}

function after(w: World, name: string): void {
  if (w.failOnce.get(name) === 'after') {
    w.failOnce.delete(name);
    throw new HostError(`${name}: connection reset after the write`);
  }
}

function fakeHost(w: World): PromoteHost {
  return {
    openPr(head, base) {
      gate(w, 'openPr');
      const found = w.prs.filter(p => p.state === 'OPEN' && p.headRef === head && p.baseRef === base);
      return found[0] ? view(w, found[0]) : null;
    },
    createPr(head, base, title, body) {
      gate(w, 'createPr');
      const pr: PromotionPr = { number: 100 + w.prs.length, url: `https://example.test/pull/${100 + w.prs.length}`, state: 'OPEN', headRef: head, baseRef: base, headSha: w.heads.get(head) ?? '', mergeCommit: null, title, body };
      w.prs.push(pr);
      after(w, 'createPr');
      return view(w, pr);
    },
    editPr(number, title, body) {
      gate(w, 'editPr');
      const pr = w.prs.find(p => p.number === number);
      if (!pr) { throw new HostError('no such PR'); }
      pr.title = title;
      pr.body = body;
    },
    viewPr(number) {
      gate(w, 'viewPr');
      const pr = w.prs.find(p => p.number === number);
      if (!pr) { throw new HostError('no such PR'); }
      return view(w, pr);
    },
    checkRuns(sha) {
      gate(w, `checkRuns:${sha}`);
      return w.runs.get(sha) ?? [];
    },
    verifyMerge(base, sha) {
      gate(w, `verifyMerge:${base}:${sha}`);
      return { code: w.verifyMergeCode, message: w.verifyMergeCode === 0 ? `${base}: every contract check is green` : `${base}: these contract checks are not green: lint` };
    },
    merge(number, req) {
      gate(w, 'merge');
      const pr = w.prs.find(p => p.number === number);
      if (!pr || pr.state !== 'OPEN') { throw new HostError('not open'); }
      const head = w.heads.get(pr.headRef) as string;
      if (req.matchHeadCommit !== head) { throw new HostError('Head branch was modified. Review and try the merge again.'); }
      const base = w.heads.get(pr.baseRef) as string;
      w.mergeSeq += 1;
      const m = `M${w.mergeSeq}`;
      commit(w, m, [base, head], w.trees.get(head));
      w.heads.set(pr.baseRef, m);
      pr.state = 'MERGED';
      pr.headSha = head;
      pr.mergeCommit = m;
      w.merges.push({ number, req });
      after(w, 'merge');
    },
    comments(number) {
      gate(w, 'comments');
      return [...(w.comments.get(number) ?? [])];
    },
    comment(number, body) {
      gate(w, 'comment');
      w.comments.set(number, [...(w.comments.get(number) ?? []), body]);
      after(w, 'comment');
    },
    labeledPrs() {
      gate(w, 'labeledPrs');
      return [];
    },
  };
}

function fakeGit(w: World): PromoteGit {
  return {
    fetch() {
      w.calls.push('fetch');
      for (const [b, s] of w.heads) { w.local.set(b, s); }
    },
    tip: b => w.local.get(b) ?? null,
    isAncestor: (a, b) => ancestor(w, a, b),
    parents: s => w.parents.get(s) ?? [],
    tree: s => w.trees.get(s) ?? '',
  };
}

const HOST_WRITES = ['createPr', 'editPr', 'merge', 'comment'];

function writes(w: World): string[] {
  return w.calls.filter(c => HOST_WRITES.includes(c));
}

function memState(): { store: PromoteRun['state'], value: () => PromoteState | null } {
  let s: PromoteState | null = null;
  return { store: { read: () => s, write: (v) => { s = JSON.parse(JSON.stringify(v)) as PromoteState; } }, value: () => s };
}

interface Opts { verdict?: Partial<PromoteVerdict>, tier?: TierResult | null, mode?: string | null, method?: string, pause?: (when: string) => string | null, state?: ReturnType<typeof memState>, timeoutMs?: number }

function run(w: World, o: Opts = {}): { code: number, out: string[], sleeps: number, pauses: string[] } {
  const g = fakeGit(w);
  g.fetch([]);
  w.calls.length = 0;
  const candidate = g.tip('staging') as string;
  const targetTip = g.tip('main') as string;
  const out: string[] = [];
  let t = 0;
  let sleeps = 0;
  const pauses: string[] = [];
  const st = o.state ?? memState();
  const code = runPromotion({
    source: 'staging',
    target: 'main',
    candidate,
    targetTip,
    mergeMode: o.mode === undefined ? 'auto' : o.mode,
    method: o.method ?? 'merge-commit',
    requiredChecks: ['edd/evidence', 'lint'],
    verify: () => {
      const empty = ancestor(w, candidate, targetTip);
      return { ok: true, noMap: false, empty, method: 'merge-commit', hops: empty ? [] : [{ sha: candidate, kind: 'pr', branch: 'staging', base: targetTip, head: candidate, ok: true, evidenceCommit: `ev-${candidate}`, problems: [] }], problems: [], ...o.verdict };
    },
    tier: () => (o.tier === undefined ? null : o.tier),
    host: fakeHost(w),
    git: g,
    pause: (target) => {
      const when = w.calls.includes('merge') ? 'after-merge' : w.calls.some(c => c.startsWith('checkRuns')) ? 'before-merge' : w.calls.includes('createPr') || w.calls.includes('editPr') ? 'after-open' : 'before-open';
      pauses.push(`${when}:${target}`);
      return o.pause ? o.pause(when) : null;
    },
    state: st.store,
    clock: { now: () => t, sleep: (ms) => { sleeps += 1; t += ms; } },
    timeoutMs: o.timeoutMs ?? 60_000,
    intervalMs: 10_000,
    say: line => out.push(line),
  });
  return { code, out, sleeps, pauses };
}

const TIER: TierResult = { tier: 'critical', depth: 'deep', reasons: ['the range is at depth deep, at or above regression_at deep'], files: ['db/m.sql'], pertinent: [{ id: 'screens', kind: 'screenshots', tool: null, envs: ['staging'], min_depth: 'light' }], regression: [{ id: 'e2e-regression', kind: 'test-run', tool: 'playwright', envs: ['staging'], min_depth: 'deep' }], smoke: [{ id: 'prod-smoke', kind: 'test-run', tool: 'playwright', envs: ['production'], min_depth: 'none' }] };

describe('edd promote on the auto path (fake host)', () => {
  test('a clean promotion: PR opened, checks green, merged with a merge commit pinned to the candidate, notice posted, each read back', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    const st = memState();
    const r = run(w, { state: st });
    expect(r.code).toBe(EXIT.ok);
    expect(w.prs).toHaveLength(1);
    const pr = w.prs[0];
    expect(pr.headRef).toBe('staging');
    expect(pr.baseRef).toBe('main');
    expect(pr.body).toContain('C1');
    expect(pr.body).toContain('edd/evidence');
    expect(pr.body).toContain('ev-C1');
    expect(pr.state).toBe('MERGED');
    expect(w.merges).toEqual([{ number: pr.number, req: { method: 'merge', matchHeadCommit: 'C1' } }]);
    expect(w.calls).toContain('verifyMerge:main:C1');
    expect(w.calls.indexOf('verifyMerge:main:C1')).toBeLessThan(w.calls.indexOf('merge'));
    const notes = w.comments.get(pr.number) ?? [];
    expect(notes).toHaveLength(1);
    expect((notes[0]).split('\n')[0]).toBe('Automatic EDD notice: release');
    expect(notes[0]).toContain('M1');
    expect(st.value()?.phase).toBe('done');
    expect(st.value()?.mergeCommit).toBe('M1');
  });

  test('the PR body carries the candidate, the tier, the required checks with the tier checks, and the smoke', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint', 'screens', 'e2e-regression']);
    const r = run(w, { tier: TIER });
    expect(r.code).toBe(EXIT.ok);
    const body = (w.prs[0]).body;
    for (const s of ['C1', 'critical', 'regression_at deep', 'screens', 'e2e-regression', 'prod-smoke', 'lint']) { expect(body).toContain(s); }
  });

  test('a tier check that never reports blocks the merge', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint', 'screens']);
    const r = run(w, { tier: TIER });
    expect(r.code).toBe(EXIT.refused);
    expect(w.merges).toHaveLength(0);
    expect(r.out.join('\n')).toContain('e2e-regression');
  });

  test('an open promotion PR is updated, never duplicated', () => {
    const w = world();
    w.prs.push({ number: 7, url: 'u7', state: 'OPEN', headRef: 'staging', baseRef: 'main', headSha: 'C1', mergeCommit: null, title: 'old', body: 'old body' });
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    const r = run(w);
    expect(r.code).toBe(EXIT.ok);
    expect(w.calls).not.toContain('createPr');
    expect(w.calls).toContain('editPr');
    expect(w.prs).toHaveLength(1);
    expect((w.prs[0]).body).toContain('C1');
  });

  test('a newer candidate replaces the old one: a green check of the old sha never merges the new one', () => {
    const w = world();
    const r1 = run(w);
    expect(r1.code).toBe(EXIT.refused);
    expect(w.prs).toHaveLength(1);
    commit(w, 'C2', ['C1']);
    w.heads.set('staging', 'C2');
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    const r2 = run(w);
    expect(r2.code).toBe(EXIT.refused);
    expect(w.merges).toHaveLength(0);
    expect(w.prs).toHaveLength(1);
    expect((w.prs[0]).body).toContain('C2');
    expect(w.calls.some(c => c.startsWith('verifyMerge'))).toBe(false);
    setRuns(w, 'C2', ['edd/evidence', 'lint']);
    const r3 = run(w);
    expect(r3.code).toBe(EXIT.ok);
    expect(w.merges[0]?.req.matchHeadCommit).toBe('C2');
    expect(w.calls).toContain('verifyMerge:main:C2');
  });

  test('verify --promote refuses: no PR is opened and the reason is reported', () => {
    const w = world();
    const r = run(w, { verdict: { ok: false, problems: ['hop C1 pr on staging: signed by a key the base does not list'] } });
    expect(r.code).toBe(EXIT.refused);
    expect(w.calls.filter(c => c === 'openPr' || c === 'createPr')).toHaveLength(0);
    expect(writes(w)).toEqual([]);
    expect(r.out.join('\n')).toContain('signed by a key the base does not list');
  });

  test('a required check fails: no merge and no approval request', () => {
    const w = world();
    w.runs.set('C1', [green('edd/evidence'), green('lint', 'failure')]);
    const r = run(w);
    expect(r.code).toBe(EXIT.refused);
    expect(w.merges).toHaveLength(0);
    expect(writes(w)).toEqual(['createPr']);
    expect(r.out.join('\n')).toContain('lint');
    expect(r.out.join('\n').toLowerCase()).not.toContain('approv');
  });

  test('a required check that never reports times out with a bounded wait: no merge', () => {
    const w = world();
    w.runs.set('C1', [green('edd/evidence')]);
    const r = run(w, { timeoutMs: 60_000 });
    expect(r.code).toBe(EXIT.refused);
    expect(r.sleeps).toBeLessThanOrEqual(6);
    expect(w.merges).toHaveLength(0);
    expect(r.out.join('\n')).toContain('lint');
    expect(r.out.join('\n').toLowerCase()).not.toContain('approv');
  });

  test('a pending check that turns green inside the wait merges', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint'], null);
    let n = 0;
    w.onCall.set('checkRuns:C1', () => {
      n += 1;
      if (n === 3) { setRuns(w, 'C1', ['edd/evidence', 'lint']); }
    });
    const r = run(w);
    expect(r.code).toBe(EXIT.ok);
    expect(r.sleeps).toBe(2);
  });

  test('a check run by another app, or a failed run re-run green, is read by its latest github-actions run', () => {
    const w = world();
    w.runs.set('C1', [green('edd/evidence', 'success', '2026-11-30T10:00:00Z', 'completed', 'forger'), green('lint')]);
    expect(run(w).code).toBe(EXIT.refused);
    const w2 = world();
    w2.runs.set('C1', [green('edd/evidence', 'failure', '2026-11-30T09:00:00Z'), green('edd/evidence', 'success', '2026-11-30T10:00:00Z'), green('lint')]);
    expect(run(w2).code).toBe(EXIT.ok);
  });

  test('verify --merge disagrees: no merge', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    w.verifyMergeCode = 1;
    const r = run(w);
    expect(r.code).toBe(EXIT.refused);
    expect(w.merges).toHaveLength(0);
    expect(r.out.join('\n')).toContain('not green: lint');
  });

  test('a target on human-approves or manual stops with the package 8b message, before any host call', () => {
    for (const mode of ['human-approves', 'manual']) {
      const w = world();
      const r = run(w, { mode });
      expect(r.code).toBe(EXIT.notThisPath);
      expect(r.out.join('\n')).toContain('8b');
      expect(w.calls).toEqual([]);
    }
  });

  test('ff-only declared stops with the package 8b message', () => {
    const w = world();
    const r = run(w, { method: 'ff-only' });
    expect(r.code).toBe(EXIT.notThisPath);
    expect(r.out.join('\n')).toContain('ff-only');
    expect(w.calls).toEqual([]);
  });

  test('no branch_policy map exits 2 as plan and verify --promote do', () => {
    const w = world();
    const r = run(w, { verdict: { ok: false, noMap: true, problems: ['the contract has no git_strategy.branch_policy map'] } });
    expect(r.code).toBe(EXIT.noMap);
    expect(w.calls).toEqual([]);
  });

  test('a head that moved after the checks is not merged', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    w.onCall.set('checkRuns:C1', () => {
      commit(w, 'C9', ['C1']);
      w.heads.set('staging', 'C9');
    });
    const r = run(w);
    expect(r.code).toBe(EXIT.refused);
    expect(w.merges).toHaveLength(0);
    expect(w.calls).not.toContain('merge');
  });

  test('a head that moves between verify --merge and the merge is refused by the pinned sha', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    w.onCall.set('merge', () => {
      commit(w, 'C9', ['C1']);
      w.heads.set('staging', 'C9');
    });
    const r = run(w);
    expect(r.code).toBe(EXIT.refused);
    expect(w.merges).toHaveLength(0);
    expect((w.prs[0]).state).toBe('OPEN');
  });

  test('a target that moved after the verification is not merged', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    w.onCall.set('checkRuns:C1', () => {
      commit(w, 'H1', ['T0']);
      w.heads.set('main', 'H1');
    });
    const r = run(w);
    expect(r.code).toBe(EXIT.refused);
    expect(w.merges).toHaveLength(0);
  });

  test('the pause hook is read before opening and before merging', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    const r = run(w);
    expect(r.code).toBe(EXIT.ok);
    expect(r.pauses).toEqual(['before-open:main', 'before-merge:main']);
    const w2 = world();
    const r2 = run(w2, { pause: when => (when === 'before-open' ? 'edd:incident #12 is open' : null) });
    expect(r2.code).toBe(EXIT.refused);
    expect(writes(w2)).toEqual([]);
    expect(r2.out.join('\n')).toContain('edd:incident #12');
    const w3 = world();
    setRuns(w3, 'C1', ['edd/evidence', 'lint']);
    const r3 = run(w3, { pause: when => (when === 'before-merge' ? 'edd:incident #13 is open' : null) });
    expect(r3.code).toBe(EXIT.refused);
    expect(w3.merges).toHaveLength(0);
  });

  test('nothing to promote exits 0 with no host write', () => {
    const w = world();
    w.heads.set('staging', 'T0');
    const r = run(w);
    expect(r.code).toBe(EXIT.ok);
    expect(writes(w)).toEqual([]);
    expect(r.out.join('\n')).toContain('nothing to promote');
  });

  test('a host error when opening: the next run finds the PR, no duplicate', () => {
    const w = world();
    w.failOnce.set('createPr', 'after');
    const st = memState();
    const r1 = run(w, { state: st });
    expect(r1.code).toBe(EXIT.refused);
    expect(w.prs).toHaveLength(1);
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    const r2 = run(w, { state: st });
    expect(r2.code).toBe(EXIT.ok);
    expect(w.prs).toHaveLength(1);
    expect(w.calls).not.toContain('createPr');
  });

  test('a host error after the merge landed: the next run posts the notice once, the run after that adds nothing', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    w.failOnce.set('merge', 'after');
    const st = memState();
    expect(run(w, { state: st }).code).toBe(EXIT.refused);
    expect(st.value()?.phase).toBe('merging');
    const r2 = run(w, { state: st });
    expect(r2.code).toBe(EXIT.ok);
    expect(w.comments.get(100)).toHaveLength(1);
    expect(w.calls).not.toContain('merge');
    const r3 = run(w, { state: st });
    expect(r3.code).toBe(EXIT.ok);
    expect(w.comments.get(100)).toHaveLength(1);
  });

  test('a notice that failed to post is posted by the next run, once, even when the state was lost after the post', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    w.failOnce.set('comment', 'before');
    const st = memState();
    expect(run(w, { state: st }).code).toBe(EXIT.refused);
    expect(st.value()?.phase).toBe('merged');
    expect(w.comments.get(100) ?? []).toHaveLength(0);
    w.failOnce.set('comment', 'after');
    expect(run(w, { state: st }).code).toBe(EXIT.refused);
    expect(w.comments.get(100)).toHaveLength(1);
    expect(run(w, { state: st }).code).toBe(EXIT.ok);
    expect(w.comments.get(100)).toHaveLength(1);
  });

  test('a promotion PR merged by someone else is not claimed: no merge call, a new PR for the newer candidate', () => {
    const w = world();
    run(w);
    const pr = w.prs[0];
    pr.state = 'MERGED';
    pr.mergeCommit = 'MX';
    commit(w, 'MX', ['T0', 'C1']);
    w.heads.set('main', 'MX');
    commit(w, 'C2', ['C1']);
    w.heads.set('staging', 'C2');
    const r = run(w);
    expect(w.merges).toHaveLength(0);
    expect(w.prs).toHaveLength(2);
    expect(r.code).toBe(EXIT.refused);
  });

  test('a merge whose result does not hold the candidate tree is reported and gets no notice', () => {
    const w = world();
    setRuns(w, 'C1', ['edd/evidence', 'lint']);
    const st = memState();
    w.failOnce.set('merge', 'after');
    run(w, { state: st });
    w.trees.set('M1', 'tree-evil');
    const r = run(w, { state: st });
    expect(r.code).toBe(EXIT.refused);
    expect(w.comments.get(100) ?? []).toHaveLength(0);
    expect(r.out.join('\n')).toContain('tree');
  });
});

describe('promoteJudgeApp: which app edd/evidence must come from, readable in CI', () => {
  const VAR = `repos/o/r/actions/variables/${JUDGE_APP_VARIABLE}`;
  const RULES = 'repos/o/r/rules/branches/main?per_page=100';
  const rules = (integration?: number): unknown[] => [{ type: 'pull_request' }, { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'lint', integration_id: 15368 }, { context: EDD_CHECK, ...(integration === undefined ? {} : { integration_id: integration }) }] } }];
  const reader = (answers: Record<string, unknown>, reads: string[] = []) => (path: string): unknown => {
    reads.push(path);
    return path in answers ? answers[path] : null;
  };

  test('the environment value wins and reads nothing, the way a workflow passes vars.EDD_APP_ID', () => {
    const reads: string[] = [];
    expect(promoteJudgeApp(reader({}, reads), 'o/r', 'main', { [JUDGE_APP_VARIABLE]: ' 77 ' })).toEqual({ id: 77, from: `the environment variable ${JUDGE_APP_VARIABLE}` });
    expect(reads).toEqual([]);
  });

  test('then the repository variable, for an admin token that can read it', () => {
    expect(promoteJudgeApp(reader({ [VAR]: { value: '6133680' } }), 'o/r', 'main', {})).toMatchObject({ id: 6133680 });
  });

  test('a token that cannot read the variable (CI, non-admin) gets the id from the rules the host enforces on the target', () => {
    const reads: string[] = [];
    expect(promoteJudgeApp(reader({ [RULES]: rules(6133680) }, reads), 'o/r', 'main', {})).toMatchObject({ id: 6133680, from: expect.stringContaining('the rules of main') });
    expect(reads).toEqual([VAR, RULES]);
  });

  test('rules that bind edd/evidence to no app mean the GitHub Actions app, the setup without the judge\'s app', () => {
    expect(promoteJudgeApp(reader({ [RULES]: rules() }), 'o/r', 'main', {})).toMatchObject({ id: null });
    expect(promoteJudgeApp(reader({ [RULES]: [] }), 'o/r', 'main', {})).toMatchObject({ id: null });
  });

  test('nothing readable fails closed: a problem that says to pass the variable, never a silent wait for the Actions app', () => {
    const res = promoteJudgeApp(reader({}), 'o/r', 'main', {});
    expect('problem' in res ? res.problem : '').toContain(`set ${JUDGE_APP_VARIABLE} in the environment`);
    expect(promoteJudgeApp(reader({ [RULES]: { message: 'Not Found' } }), 'o/r', 'main', { [JUDGE_APP_VARIABLE]: 'x' })).toHaveProperty('problem');
  });

  test('with origin not on GitHub nothing is read and no app is expected', () => {
    const reads: string[] = [];
    expect(promoteJudgeApp(reader({}, reads), null, 'main', {})).toMatchObject({ id: null });
    expect(reads).toEqual([]);
  });
});

describe('promotionChecks', () => {
  test('edd/evidence plus every static check that runs in ci, plus the tier checks', () => {
    const checks = promotionChecks([{ id: 'lint', cmd: 'x', where: ['pre-push', 'ci'] }, { id: 'local', cmd: 'y', where: ['pre-push'] }], TIER);
    expect(checks).toEqual(['edd/evidence', 'lint', 'screens', 'e2e-regression']);
    expect(promotionChecks([], null)).toEqual(['edd/evidence']);
  });
});

const EDD = resolve(import.meta.dir, '..', '..', 'edd.ts');

const S1 = `git_strategy:
  strategy: main-integration
  branches: { production: main, integration: staging }
  protected: [main, staging]
  policy: { direct_push_to_protected: forbidden, merge_mode: auto }
  branch_policy:
    staging: { feeds: main, promote: continuous }
    main: { feeds: null }
environments:
  local:
    web_url: http://localhost:3000
evidence:
  static:
    - { id: lint, cmd: 'true', where: [pre-push, ci] }
  depth:
    default: none
`;

const NO_MAP = S1.replace(/ {2}branch_policy:\n.*\n.*\n/, '');

const repos: Repo[] = [];
afterEach(() => {
  while (repos.length > 0) { repos.pop()?.cleanup(); }
});

interface Cli { r: Repo, log: string, run: (args: string[]) => { code: number, out: string }, ghCalls: () => string[] }

function cli(project: string, setup: (r: Repo) => void = () => undefined): Cli {
  const r = makeRepo('edd-promote-cli-');
  repos.push(r);
  const main = r.commit('chore: base\n\nSession: author', { '.agents/project.yaml': project, 'app/base.ts': '0\n' });
  r.git('branch', 'staging', main);
  setup(r);
  const root = join(r.dir, '..');
  const bare = join(root, 'origin.git');
  gitOk(root, ['init', '--bare', '-q', bare]);
  r.git('remote', 'add', 'origin', bare);
  r.git('push', '-q', 'origin', '--all');
  r.git('fetch', '-q', 'origin');
  r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const log = join(root, 'gh.log');
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$GH_LOG"\nexit 1\n');
  chmodSync(join(bin, 'gh'), 0o755);
  return {
    r,
    log,
    run: (args) => {
      const p = Bun.spawnSync(['bun', EDD, ...args], { cwd: r.dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, GH_LOG: log } });
      return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}` };
    },
    ghCalls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []),
  };
}

describe('edd promote (command)', () => {
  test('nothing to promote exits 0 and calls no host', () => {
    const c = cli(S1);
    const res = c.run(['promote', 'staging', 'main']);
    expect(res.out).toContain('nothing to promote');
    expect(res.code).toBe(0);
    expect(c.ghCalls()).toEqual([]);
  });

  test('no branch_policy map exits 2 and calls no host', () => {
    const c = cli(NO_MAP, r => r.git('checkout', '-q', 'staging'));
    const res = c.run(['promote', 'staging', 'main']);
    expect(res.out).toContain('no git_strategy.branch_policy');
    expect(res.code).toBe(2);
    expect(c.ghCalls()).toEqual([]);
  });

  test('a target on human-approves exits 3 with the package 8b message', () => {
    const c = cli(S1.replace('main: { feeds: null }', 'main: { feeds: null, merge_mode: human-approves }'));
    const res = c.run(['promote', 'staging', 'main']);
    expect(res.code).toBe(3);
    expect(res.out).toContain('8b');
    expect(c.ghCalls()).toEqual([]);
  });

  test('an unprotected default branch supplies no contract: refused before any host call', () => {
    const c = cli(S1, r => r.git('branch', 'other'));
    c.r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/other');
    const res = c.run(['promote', 'staging', 'main']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('not a protected branch');
    expect(c.ghCalls()).toEqual([]);
  });

  test('a range with no evidence is refused before any host call, and the state records it', () => {
    const c = cli(S1, (r) => {
      r.git('checkout', '-q', 'staging');
      r.commit('feat: direct\n\nSession: author', { 'app/x.ts': '1\n' });
    });
    const res = c.run(['promote', 'staging', 'main']);
    expect(res.code).toBe(1);
    expect(res.out).toContain('BLOCKED');
    expect(c.ghCalls()).toEqual([]);
    const state = JSON.parse(readFileSync(join(c.r.dir, '.session', 'edd', 'promote', 'staging--main.json'), 'utf8')) as { phase: string };
    expect(state.phase).toBe('blocked');
  });

  test('missing arguments are a usage error', () => {
    const c = cli(S1);
    expect(c.run(['promote', 'staging']).code).toBe(1);
  });
});

describe('fixes after the first tester run', () => {
  test('a run with no start time or a tie with a failure never outvotes to green', () => {
    expect(readChecks(['lint'], [green('lint', 'success', '2026-11-30T09:00:00Z'), { name: 'lint', status: 'queued', conclusion: null, app: 'github-actions', startedAt: null }]).green).toEqual([]);
    expect(readChecks(['lint'], [green('lint', 'success', '2026-11-30T10:00:00Z'), green('lint', 'failure', '2026-11-30T10:00:00Z')]).failed).toHaveLength(1);
    expect(readChecks(['lint'], [green('lint', 'failure', '2026-11-30T09:00:00Z'), green('lint', 'success', '2026-11-30T10:00:00Z')]).green).toEqual(['lint']);
    expect(readChecks(['lint'], [green('lint', 'failure', '2026-11-30T10:00:00Z'), { name: 'lint', status: 'completed', conclusion: 'success', app: 'github-actions', startedAt: null }]).failed).toHaveLength(1);
    expect(readChecks(['lint'], [green('lint', 'success', '2026-11-30T10:00:00Z'), { name: 'lint', status: 'completed', conclusion: 'failure', app: 'github-actions', startedAt: null }]).failed).toHaveLength(1);
  });

  test('with the judge\'s GitHub App configured, edd/evidence counts only from that app, as git:policy reads it', () => {
    const judge = (conclusion: string, appId: number, app = 'upex-edd-judge'): CheckRunRead => ({ name: 'edd/evidence', status: 'completed', conclusion, app, appId, startedAt: '2026-11-30T10:00:00Z' });
    expect(readChecks(['edd/evidence'], [judge('success', 6133680)], 6133680).green).toEqual(['edd/evidence']);
    expect(readChecks(['edd/evidence'], [green('edd/evidence')], 6133680).pending).toEqual(['edd/evidence (never reported)']);
    expect(readChecks(['edd/evidence'], [judge('success', 99, 'other-app')], 6133680).pending).toHaveLength(1);
    expect(readChecks(['edd/evidence', 'lint'], [judge('success', 6133680), green('lint')], 6133680).green).toEqual(['edd/evidence', 'lint']);
    expect(readChecks(['edd/evidence'], [green('edd/evidence')]).green).toEqual(['edd/evidence']);
    expect(readChecks(['edd/evidence'], [judge('success', 6133680)]).pending).toHaveLength(1);
  });

  test('a blocked candidate fast-forwarded into the target outside edd promote is reported', () => {
    const w = world();
    w.runs.set('C1', [green('edd/evidence'), green('lint', 'failure')]);
    const st = memState();
    expect(run(w, { state: st }).code).toBe(EXIT.refused);
    w.heads.set('main', 'C1');
    const r = run(w, { state: st });
    expect(r.code).toBe(EXIT.refused);
    expect(r.out.join('\n')).toContain('outside edd promote');
    expect(writes(w)).toEqual([]);
  });

  test('a blocked candidate merged outside edd promote is reported on the next run, not passed off as nothing to promote', () => {
    const w = world();
    w.runs.set('C1', [green('edd/evidence'), green('lint', 'failure')]);
    const st = memState();
    expect(run(w, { state: st }).code).toBe(EXIT.refused);
    const pr = w.prs[0];
    commit(w, 'MX', ['T0', 'C1']);
    w.heads.set('main', 'MX');
    pr.state = 'MERGED';
    pr.mergeCommit = 'MX';
    const r = run(w, { state: st });
    expect(r.code).toBe(EXIT.refused);
    expect(r.out.join('\n')).toContain('outside edd promote');
    expect(writes(w)).toEqual([]);
    expect(w.comments.get(pr.number) ?? []).toHaveLength(0);
  });

  test('resume posts no notice for a merged PR that is not this hop\'s promotion PR', () => {
    const w = world();
    commit(w, 'MX', ['T0', 'C1'], 'tree-C1');
    w.heads.set('main', 'MX');
    w.prs.push({ number: 55, url: 'u55', state: 'MERGED', headRef: 'feature', baseRef: 'main', headSha: 'C1', mergeCommit: 'MX', title: 'feat', body: 'a person merged this' });
    const st = memState();
    st.store.write({ schema: 'edd-promote/1', source: 'staging', target: 'main', candidate: 'C1', targetTip: 'T0', pr: 55, url: 'u55', phase: 'merging', mergeCommit: null, tier: null, reason: null, updatedAt: '' });
    const r = run(w, { state: st });
    expect(r.code).toBe(EXIT.refused);
    expect(w.comments.get(55) ?? []).toHaveLength(0);
  });
});
