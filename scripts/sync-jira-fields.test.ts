import type { JiraField, JiraFieldOption } from './sync-jira-fields';

import { describe, expect, it } from 'bun:test';

import {
  buildCascadingOptionMap,
  canonicalFieldName,
  isNonFatalContextError,
  shouldSkipProjectScopedField,
} from './sync-jira-fields';

describe('canonicalFieldName', () => {
  it('prefers untranslatedName over localized display name', () => {
    expect(
      canonicalFieldName({ name: 'Issue colour', untranslatedName: 'Issue color' }),
    ).toBe('Issue color');
  });

  it('falls back to name when untranslatedName is missing or blank', () => {
    expect(canonicalFieldName({ name: 'Severity 🚩' })).toBe('Severity 🚩');
    expect(canonicalFieldName({ name: 'Severity 🚩', untranslatedName: '   ' })).toBe('Severity 🚩');
  });
});

describe('shouldSkipProjectScopedField', () => {
  const declared = new Set(['acceptance_criteria', 'severity']);

  it('skips undeclared team-managed project-scoped fields', () => {
    const field: Pick<JiraField, 'scope'> = {
      scope: { type: 'PROJECT', project: { id: '10005' } },
    };
    expect(shouldSkipProjectScopedField(field, 'criterios_de_aceptacion', declared)).toBe(true);
  });

  it('keeps project-scoped fields that are explicitly declared in jira-required.yaml', () => {
    const field: Pick<JiraField, 'scope'> = {
      scope: { type: 'PROJECT', project: { id: '10005' } },
    };
    expect(shouldSkipProjectScopedField(field, 'acceptance_criteria', declared)).toBe(false);
  });

  it('keeps global fields without a PROJECT scope', () => {
    expect(shouldSkipProjectScopedField({}, 'category', declared)).toBe(false);
  });
});

describe('isNonFatalContextError', () => {
  it('treats 400, 403, and 404 as non-fatal context/option errors', () => {
    expect(isNonFatalContextError(400)).toBe(true);
    expect(isNonFatalContextError(403)).toBe(true);
    expect(isNonFatalContextError(404)).toBe(true);
  });

  it('keeps 401 and 500 as fatal errors', () => {
    expect(isNonFatalContextError(401)).toBe(false);
    expect(isNonFatalContextError(500)).toBe(false);
    expect(isNonFatalContextError(undefined)).toBe(false);
  });
});

describe('buildCascadingOptionMap', () => {
  it('partitions flat Jira Cloud cascading options into parent -> children maps', () => {
    const raw: JiraFieldOption[] = [
      { id: '10022', value: 'Hardware' },
      { id: '10023', value: 'Software' },
      { id: '10028', value: 'Process Equipment', optionId: '10022' },
      { id: '10029', value: 'Virtual', optionId: '10022' },
      { id: '10035', value: 'OS', optionId: '10023' },
    ];

    const result = buildCascadingOptionMap(raw);

    expect(result.parentCount).toBe(2);
    expect(result.childCount).toBe(3);
    expect(result.nested).toEqual({
      hardware: {
        id: '10022',
        children: {
          process_equipment: '10028',
          virtual: '10029',
        },
      },
      software: {
        id: '10023',
        children: {
          os: '10035',
        },
      },
    });
  });
});
