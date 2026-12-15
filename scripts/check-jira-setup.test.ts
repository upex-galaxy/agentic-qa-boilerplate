import type { JiraFieldEntry, LiveJiraField } from './check-jira-setup';

import { describe, expect, it } from 'bun:test';

import {
  compareLiveFields,
  fieldNamesMatch,
  normalizeFieldName,
} from './check-jira-setup';

describe('normalizeFieldName & fieldNamesMatch', () => {
  it('matches Issue color against Issue colour regardless of untranslatedName', () => {
    expect(normalizeFieldName('Issue colour')).toBe('issue color');
    expect(normalizeFieldName('Issue color')).toBe('issue color');

    const liveUkNoUntranslated: LiveJiraField = {
      id: 'customfield_10017',
      name: 'Issue colour',
    };
    expect(fieldNamesMatch('Issue color', liveUkNoUntranslated)).toBe(true);
  });

  it('matches localized system field names via untranslatedName', () => {
    const liveLocalized: LiveJiraField = {
      id: 'customfield_10017',
      name: 'Color de la incidencia',
      untranslatedName: 'Issue color',
    };
    expect(fieldNamesMatch('Issue color', liveLocalized)).toBe(true);
  });

  it('flags genuinely renamed fields when neither name nor untranslatedName matches', () => {
    const liveRenamed: LiveJiraField = {
      id: 'customfield_10109',
      name: 'Bug Impact',
      untranslatedName: 'Bug Impact',
    };
    expect(fieldNamesMatch('Severity 🚩', liveRenamed)).toBe(false);
  });
});

describe('compareLiveFields', () => {
  const declaredSlugs = new Set(['acceptance_criteria', 'severity']);

  it('treats undeclared project-scoped fields missing from non-admin GET /rest/api/3/field as non-blocking scopedHidden', () => {
    const catalog: Record<string, JiraFieldEntry> = {
      acceptance_criteria: {
        id: 'customfield_10196',
        type: 'string',
        name: '✅ Acceptance Criteria (Gherkin)',
      },
      criterios_de_aceptacion: {
        id: 'customfield_10203',
        type: 'string',
        name: '✅ Criterios de Aceptación',
      },
      precondition: {
        id: 'customfield_10201',
        type: 'string',
        name: 'Precondition',
      },
      repro_steps: {
        id: 'customfield_10204',
        type: 'string',
        name: 'Repro Steps (Input)',
      },
      url_de_web: {
        id: 'customfield_10202',
        type: 'string',
        name: 'URL de Web (Weblink)',
      },
    };

    const nonAdminLiveFields: LiveJiraField[] = [
      {
        id: 'customfield_10196',
        name: '✅ Acceptance Criteria (Gherkin)',
        untranslatedName: '✅ Acceptance Criteria (Gherkin)',
        custom: true,
      },
    ];

    const outcome = compareLiveFields(catalog, nonAdminLiveFields, declaredSlugs);

    expect(outcome.ran).toBe(true);
    expect(outcome.findings).toEqual([]);
    expect(outcome.scopedHidden.map(h => h.slug)).toEqual([
      'criterios_de_aceptacion',
      'precondition',
      'repro_steps',
      'url_de_web',
    ]);
  });

  it('flags a declared required field missing from live Jira as field_absent drift', () => {
    const catalog: Record<string, JiraFieldEntry> = {
      acceptance_criteria: {
        id: 'customfield_10196',
        type: 'string',
        name: '✅ Acceptance Criteria (Gherkin)',
      },
    };

    const outcome = compareLiveFields(catalog, [], declaredSlugs);

    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]?.kind).toBe('field_absent');
    expect(outcome.findings[0]?.slug).toBe('acceptance_criteria');
    expect(outcome.scopedHidden).toEqual([]);
  });

  it('treats an explicitly project-scoped field as scopedHidden even if declared', () => {
    const catalog: Record<string, JiraFieldEntry> = {
      acceptance_criteria: {
        id: 'customfield_10203',
        type: 'string',
        name: '✅ Criterios de Aceptación',
        scope: { type: 'PROJECT', project_id: '10005' },
      },
    };

    const outcome = compareLiveFields(catalog, [], declaredSlugs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.scopedHidden).toHaveLength(1);
    expect(outcome.scopedHidden[0]?.slug).toBe('acceptance_criteria');
  });

  it('tolerates Issue colour vs Issue color on customfield_10017 with zero drift', () => {
    const catalog: Record<string, JiraFieldEntry> = {
      issue_color: {
        id: 'customfield_10017',
        type: 'string',
        name: 'Issue color',
        system: true,
        provider: 'com.pyxis.greenhopper.jira',
      },
    };

    const liveFields: LiveJiraField[] = [
      {
        id: 'customfield_10017',
        name: 'Issue colour',
        untranslatedName: 'Issue color',
        custom: true,
      },
    ];

    const outcome = compareLiveFields(catalog, liveFields, declaredSlugs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.scopedHidden).toEqual([]);
  });

  it('reports catalog fields with empty option maps without raising drift findings', () => {
    const catalog: Record<string, JiraFieldEntry> = {
      category: {
        id: 'customfield_10078',
        type: 'option',
        name: 'Category',
        options: {},
      },
      operational_categorization: {
        id: 'customfield_10081',
        type: 'option-with-child',
        name: 'Operational categorization',
        options: {},
      },
      product_categorization: {
        id: 'customfield_10166',
        type: 'option-with-child',
        name: 'Product categorization',
        options: {},
      },
    };

    const liveFields: LiveJiraField[] = [
      { id: 'customfield_10078', name: 'Category', custom: true },
      { id: 'customfield_10081', name: 'Operational categorization', custom: true },
      { id: 'customfield_10166', name: 'Product categorization', custom: true },
    ];

    const outcome = compareLiveFields(catalog, liveFields, declaredSlugs);

    expect(outcome.findings).toEqual([]);
    expect(outcome.emptyOptionFields).toEqual([
      'category',
      'operational_categorization',
      'product_categorization',
    ]);
  });
});
