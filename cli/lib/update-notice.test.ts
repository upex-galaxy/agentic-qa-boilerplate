import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { commitsBehind, renderHookOutput, updateNoticeLine } from '../../.agents/hooks/personality-reinject.mjs';

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) { rmSync(roots.pop() as string, { recursive: true, force: true }); }
});

function project(lock: unknown = { templateRepo: 'o/boilerplate', templateCommit: 'abc1234' }): string {
  const root = mkdtempSync(join(tmpdir(), 'update-notice-'));
  roots.push(root);
  if (lock !== null) {
    mkdirSync(join(root, '.template'), { recursive: true });
    writeFileSync(join(root, '.template/boilerplate.lock.json'), typeof lock === 'string' ? lock : JSON.stringify(lock));
  }
  return root;
}

function counter(answer: number | null): { fetch: (repo: string, commit: string) => number | null, calls: string[] } {
  const calls: string[] = [];
  return { calls, fetch: (repo, commit) => { calls.push(`${repo}@${commit}`); return answer; } };
}

describe('commitsBehind', () => {
  test('a project with no lock, an unreadable lock or an invalid repo or commit answers null and never calls gh', () => {
    const c = counter(5);
    for (const lock of [null, '{ not json', {}, { templateRepo: 'no-slash', templateCommit: 'abc1234' }, { templateRepo: 'o/r', templateCommit: 'main; rm -rf' }]) {
      expect(commitsBehind(project(lock), { fetchAheadBy: c.fetch })).toBeNull();
    }
    expect(c.calls).toEqual([]);
  });

  test('asks upstream once, then serves the cache until it expires', () => {
    const root = project();
    const c = counter(3);
    expect(commitsBehind(root, { fetchAheadBy: c.fetch, now: 1000 })).toBe(3);
    expect(commitsBehind(root, { fetchAheadBy: c.fetch, now: 2000 })).toBe(3);
    expect(c.calls).toEqual(['o/boilerplate@abc1234']);
    const later = counter(4);
    expect(commitsBehind(root, { fetchAheadBy: later.fetch, now: 1000 + 12 * 60 * 60 * 1000 })).toBe(4);
    expect(later.calls).toHaveLength(1);
  });

  test('a new templateCommit after a sync ignores the cache of the old one', () => {
    const root = project();
    commitsBehind(root, { fetchAheadBy: counter(3).fetch, now: 1000 });
    writeFileSync(join(root, '.template/boilerplate.lock.json'), JSON.stringify({ templateRepo: 'o/boilerplate', templateCommit: 'def5678' }));
    const c = counter(0);
    expect(commitsBehind(root, { fetchAheadBy: c.fetch, now: 2000 })).toBe(0);
    expect(c.calls).toEqual(['o/boilerplate@def5678']);
  });

  test('a failed lookup answers null and is not cached, so the next session retries', () => {
    const root = project();
    expect(commitsBehind(root, { fetchAheadBy: counter(null).fetch, now: 1000 })).toBeNull();
    const retry = counter(2);
    expect(commitsBehind(root, { fetchAheadBy: retry.fetch, now: 2000 })).toBe(2);
    expect(retry.calls).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(root, '.session/update-notice.json'), 'utf8')).behind).toBe(2);
  });
});

describe('updateNoticeLine and the SessionStart startup branch', () => {
  test('one UPDATE line when behind, nothing when up to date', () => {
    expect(updateNoticeLine(project(), { fetchAheadBy: counter(1).fetch })).toContain('1 commit behind');
    expect(updateNoticeLine(project(), { fetchAheadBy: counter(7).fetch })).toContain('7 commits behind');
    expect(updateNoticeLine(project(), { fetchAheadBy: counter(0).fetch })).toBe('');
  });

  test('startup prints the notice as additionalContext; compact and clear print nothing', () => {
    const root = project();
    const options = { env: { CLAUDE_PROJECT_DIR: root }, repoRoot: root, updateNotice: { fetchAheadBy: counter(2).fetch } };
    const out = renderHookOutput({ ...options, hookInput: { hook_event_name: 'SessionStart', source: 'startup' } });
    const parsed = JSON.parse(out) as { hookSpecificOutput: { hookEventName: string, additionalContext: string } };
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(parsed.hookSpecificOutput.additionalContext).toContain('2 commits behind');
    expect(renderHookOutput({ ...options, hookInput: { hook_event_name: 'SessionStart', source: 'resume' } })).toBe('');
  });

  test('startup in a project that is up to date prints nothing', () => {
    const root = project();
    const out = renderHookOutput({ env: {}, repoRoot: root, updateNotice: { fetchAheadBy: counter(0).fetch }, hookInput: { hook_event_name: 'SessionStart', source: 'startup' } });
    expect(out).toBe('');
  });
});
