import type { GitStrategy } from '../git-policy.ts';

import { describe, expect, test } from 'bun:test';

import { parseSetupFlags, setupEdits, setupQuestions, STRATEGIES } from './git-policy-setup.ts';

const GS: GitStrategy = {
  strategy: 'solo-main',
  branches: { production: 'main', integration: null, ephemeral_pattern: null },
  protected: ['main'],
  decisions: { promote_method: 'n/a', feature_merge: 'n/a', hotfix_policy: 'n/a' },
  policy: { direct_push_to_protected: 'evidence', merge_mode: 'auto', admin_bypass: false, require_pr_reviews: 1 },
  meta: { strategy_source: 'inherited' },
};

describe('this repository adds the sdet strategy to the shared setup', () => {
  test('setup offers sdet after the shared strategies', () => {
    expect(STRATEGIES.at(-1)).toBe('sdet');
    expect(setupQuestions(GS, 'en', true)[0].choices.map(c => c.value)).toContain('sdet');
    expect(parseSetupFlags(['--strategy', 'sdet'])).toEqual({ strategy: 'sdet', planOnly: false, writePolicy: false });
  });

  test('sdet records its ephemeral trunk', () => {
    const edits = setupEdits(GS, { strategy: 'sdet', push: 'confirm', merge: 'auto' });
    expect(edits.find(e => e.path.at(-1) === 'ephemeral_pattern')?.value).toBe('"test/<module>-suite"');
  });
});
