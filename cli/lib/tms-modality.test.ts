import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';

import { modalityFromTmsCli } from './sprint-source/config.ts';
import { applyTmsCli, catalogHasXray, modalityOfTmsCli, preselectModality, readTmsCli, TMS_MODALITIES, tmsContradictions, tmsSettings } from './tms-modality.ts';

const XRAY_FIELDS = { test_plan: { id: 'customfield_10101', name: 'Test Plan', provider: 'com.xpandit.plugins.xray' }, epic_link: { id: 'customfield_10014', provider: 'com.pyxis.greenhopper.jira' } };
const PLAIN_FIELDS = { epic_link: { id: 'customfield_10014', provider: 'com.pyxis.greenhopper.jira' }, acceptance_criteria: { id: 'customfield_10196' } };

const YAML = `project:
  project_name: Acme

testing:
  default_env: staging
  tms_cli: null # TODO: Test management CLI command (e.g. bun xray)
  tc_creation_stage: auto

board:
  source: auto
`;

describe('one answer, every setting', () => {
  test('each modality implies one tms_cli, one TMS_PROVIDER and one AUTO_SYNC', () => {
    expect(tmsSettings('jira-xray', { xrayKeys: true })).toEqual({ tmsCli: 'bun xray', provider: 'xray', autoSync: 'true' });
    expect(tmsSettings('jira-xray')).toEqual({ tmsCli: 'bun xray', provider: 'xray', autoSync: 'false' });
    expect(tmsSettings('jira-native')).toEqual({ tmsCli: 'acli', provider: 'jira', autoSync: 'false' });
    expect(tmsSettings('none')).toEqual({ tmsCli: 'none', provider: 'none', autoSync: 'false' });
  });

  test('keys never turn write-back on for a modality that does not write to Xray', () => {
    expect(tmsSettings('jira-native', { xrayKeys: true }).autoSync).toBe('false');
    expect(tmsSettings('none', { xrayKeys: true }).autoSync).toBe('false');
  });

  test('the tms_cli written reads back as the same modality, and the Sprint Board follows it', () => {
    for (const m of TMS_MODALITIES) {
      const { tmsCli } = tmsSettings(m);
      expect(modalityOfTmsCli(tmsCli)).toBe(m);
      expect(modalityFromTmsCli(tmsCli)).toBe(m === 'jira-xray' ? 'jira-xray' : 'jira-native');
    }
  });

  test('a tms_cli the installer does not write reads as unset', () => {
    expect(modalityOfTmsCli(null)).toBeNull();
    expect(modalityOfTmsCli('zephyr')).toBeNull();
    expect(modalityOfTmsCli('  bun   xray ')).toBe('jira-xray');
  });
});

describe('detecting Xray', () => {
  test('a field owned by the Xray plugin means the Jira site has Xray', () => {
    expect(catalogHasXray(XRAY_FIELDS)).toBe(true);
    expect(catalogHasXray(PLAIN_FIELDS)).toBe(false);
    expect(catalogHasXray(null)).toBe(false);
  });

  test('Xray fields in the person\'s own catalog preselect Jira + Xray over what the yaml says', () => {
    expect(preselectModality({ fields: XRAY_FIELDS, ownCatalog: true, currentTmsCli: 'acli' })).toEqual({ modality: 'jira-xray', xrayDetected: true });
  });

  test('an own catalog without Xray keeps the yaml\'s choice, else Jira native', () => {
    expect(preselectModality({ fields: PLAIN_FIELDS, ownCatalog: true, currentTmsCli: 'none' })).toEqual({ modality: 'none', xrayDetected: false });
    expect(preselectModality({ fields: PLAIN_FIELDS, ownCatalog: true, currentTmsCli: null })).toEqual({ modality: 'jira-native', xrayDetected: false });
  });

  test('the reference catalog describes another site, so it never preselects Xray', () => {
    expect(preselectModality({ fields: XRAY_FIELDS, ownCatalog: false, currentTmsCli: null })).toEqual({ modality: 'jira-native', xrayDetected: null });
    expect(preselectModality({ fields: null, ownCatalog: true, currentTmsCli: 'bun xray' })).toEqual({ modality: 'jira-xray', xrayDetected: null });
  });
});

describe('writing testing.tms_cli', () => {
  test('replaces the null in place and keeps the comment and every other line', () => {
    const r = applyTmsCli(YAML, 'bun xray');
    expect(r.ok).toBe(true);
    if (!r.ok) { return; }
    expect(r.text).toContain('  tms_cli: bun xray # TODO: Test management CLI command (e.g. bun xray)');
    expect(r.text.replace(/ {2}tms_cli:.*\n/, '')).toBe(YAML.replace(/ {2}tms_cli:.*\n/, ''));
    expect((parseYaml(r.text) as { testing: { tms_cli: string } }).testing.tms_cli).toBe('bun xray');
    expect(readTmsCli(r.text)).toBe('bun xray');
  });

  test('writing it twice, or over another value, leaves one line', () => {
    const once = applyTmsCli(YAML, 'acli');
    expect(once.ok && applyTmsCli(once.text, 'none')).toMatchObject({ ok: true });
    const twice = applyTmsCli((once as { text: string }).text, 'none') as { text: string };
    expect(twice.text.match(/tms_cli:/g)).toHaveLength(1);
    expect(readTmsCli(twice.text)).toBe('none');
  });

  test('refuses a yaml with no testing block or no tms_cli key', () => {
    expect(applyTmsCli('project:\n  a: 1\n', 'acli')).toMatchObject({ ok: false });
    expect(applyTmsCli('testing:\n  default_env: staging\n', 'acli')).toMatchObject({ ok: false });
  });

  test('readTmsCli: null for unset, the value for a set one, quotes stripped', () => {
    expect(readTmsCli(YAML)).toBeNull();
    expect(readTmsCli('testing:\n  tms_cli: "bun xray"\n')).toBe('bun xray');
    expect(readTmsCli('')).toBeNull();
  });
});

describe('the yaml and .env can never contradict each other', () => {
  test('whatever modality the installer writes, its own settings raise no contradiction', () => {
    for (const m of TMS_MODALITIES) {
      for (const xrayKeys of [true, false]) {
        const s = tmsSettings(m, { xrayKeys });
        const env = { TMS_PROVIDER: s.provider, AUTO_SYNC: s.autoSync, XRAY_CLIENT_ID: xrayKeys ? 'id' : '', XRAY_CLIENT_SECRET: xrayKeys ? 'secret' : '' };
        expect(tmsContradictions(s.tmsCli, env), `${m} keys=${xrayKeys}`).toEqual([]);
      }
    }
  });

  test('a provider that disagrees with tms_cli is named, with what it should be', () => {
    const out = tmsContradictions('acli', { TMS_PROVIDER: 'xray', AUTO_SYNC: 'false' });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('should be jira');
  });

  test('an unset TMS_PROVIDER reads as xray, so it contradicts every other modality', () => {
    expect(tmsContradictions('acli', {})[0]).toContain('unset, which means xray');
    expect(tmsContradictions('bun xray', {})).toEqual([]);
  });

  test('AUTO_SYNC=true without Xray, or without both keys, is a contradiction', () => {
    expect(tmsContradictions('none', { TMS_PROVIDER: 'none', AUTO_SYNC: 'true' })[0]).toContain('nothing is written back');
    expect(tmsContradictions('bun xray', { TMS_PROVIDER: 'xray', AUTO_SYNC: 'true', XRAY_CLIENT_ID: 'id' })[0]).toContain('XRAY_CLIENT_SECRET');
  });

  test('nothing is checked while tms_cli is unset', () => {
    expect(tmsContradictions(null, { TMS_PROVIDER: 'jira', AUTO_SYNC: 'true' })).toEqual([]);
  });
});
