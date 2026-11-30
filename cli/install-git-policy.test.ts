import { describe, expect, test } from 'bun:test';

import { gitPolicySetupArgs, parseGitPolicyQuestions } from './install.ts';

describe('installer git policy step: plan and preflight only', () => {
  test('a non-interactive run asks nothing and passes no answer', () => {
    expect(gitPolicySetupArgs(null)).toEqual(['scripts/git-policy.ts', 'setup', '--plan-only']);
  });

  test('answers from the installer write the yaml keys and still stop at the plan', () => {
    const args = gitPolicySetupArgs({ strategy: 'main-integration', push: 'forbidden', merge: 'auto' });
    expect(args).toEqual(['scripts/git-policy.ts', 'setup', '--plan-only', '--strategy', 'main-integration', '--push', 'forbidden', '--merge', 'auto', '--write-policy']);
    expect(args).not.toContain('--yes');
    expect(args).not.toContain('--allow-loosening');
  });

  test('questions are read only when they have the expected shape', () => {
    const q = { id: 'strategy', title: 't', default: 'solo-main', choices: [{ value: 'solo-main', label: 'l', day: 'd' }] };
    expect(parseGitPolicyQuestions(JSON.stringify([q, { ...q, id: 'push' }, { ...q, id: 'merge' }]))).toHaveLength(3);
    expect(parseGitPolicyQuestions(JSON.stringify([q]))).toBeNull();
    expect(parseGitPolicyQuestions(JSON.stringify([q, q, { ...q, choices: [] }]))).toBeNull();
    expect(parseGitPolicyQuestions('not json')).toBeNull();
  });
});

describe('installer git policy step: the delivery preset', () => {
  test('a chosen preset passes --preset and the strategy, never push or merge', () => {
    const args = gitPolicySetupArgs({ preset: 'continuous', strategy: 'main-integration' });
    expect(args).toEqual(['scripts/git-policy.ts', 'setup', '--plan-only', '--preset', 'continuous', '--strategy', 'main-integration', '--write-policy']);
    expect(args).not.toContain('--push');
    expect(args).not.toContain('--yes');
  });

  test('four questions are read only with the preset first', () => {
    const q = { id: 'strategy', title: 't', default: 'solo-main', choices: [{ value: 'solo-main', label: 'l', day: 'd' }] };
    const preset = { ...q, id: 'preset', default: 'continuous', note: 'Coming later', collaborators: 3, choices: [{ value: 'continuous', label: 'c', day: 'd', rec: true }, { value: 'custom', label: 'x', day: 'd' }] };
    expect(parseGitPolicyQuestions(JSON.stringify([preset, q, { ...q, id: 'push' }, { ...q, id: 'merge' }]))?.map(x => x.id)).toEqual(['preset', 'strategy', 'push', 'merge']);
    expect(parseGitPolicyQuestions(JSON.stringify([q, preset, { ...q, id: 'push' }, { ...q, id: 'merge' }]))).toBeNull();
    expect(parseGitPolicyQuestions(JSON.stringify([preset, q, { ...q, id: 'push' }]))).toBeNull();
  });

  test('the installer reads what setup prints for a fresh project', async () => {
    const run = Bun.spawnSync(['bun', 'scripts/git-policy.ts', 'setup', '--questions-json'], { cwd: `${import.meta.dir}/..`, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
    expect(run.exitCode).toBe(0);
    expect(parseGitPolicyQuestions(run.stdout.toString())).not.toBeNull();
  });
});
