import type { Finding, Severity } from './finding.ts';
import { placeOf } from './finding.ts';

export const SARIF_VERSION = '2.1.0';

const LEVEL: Record<Severity, 'error' | 'warning' | 'note'> = { critical: 'error', high: 'error', medium: 'warning', low: 'note', info: 'note' };
/** GitHub code scanning reads this number to rank a security result. */
const SCORE: Record<Severity, string> = { critical: '9.5', high: '8.0', medium: '5.5', low: '3.0', info: '0.0' };

export interface SarifSection {
  tool: string
  version: string
  findings: readonly Finding[]
  /** Fingerprints an unexpired acceptance covers; they are written as suppressed. */
  accepted: ReadonlySet<string>
  successful: boolean
}

export interface SarifLog {
  $schema: string
  version: typeof SARIF_VERSION
  runs: Array<Record<string, unknown>>
}

function location(finding: Finding, urlAnchor: string): Record<string, unknown> {
  return {
    physicalLocation: {
      artifactLocation: { uri: encodeURI(finding.file ?? urlAnchor) },
      region: { startLine: Math.max(1, finding.line ?? 1) },
    },
    ...(finding.url === undefined ? {} : { logicalLocations: [{ fullyQualifiedName: placeOf(finding), kind: 'resource' }] }),
  };
}

/** `urlAnchor` is the file an HTTP finding points at, because code scanning needs a file for every result. */
export function buildSarif(sections: readonly SarifSection[], urlAnchor: string): SarifLog {
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: SARIF_VERSION,
    runs: sections.map((section) => {
      const ids = [...new Set(section.findings.map(f => f.ruleId))];
      const rules = ids.map((id) => {
        const sample = section.findings.find(f => f.ruleId === id) as Finding;
        return {
          id,
          shortDescription: { text: sample.title },
          defaultConfiguration: { level: LEVEL[sample.severity] },
          properties: { 'tags': ['security', ...(sample.tags ?? [])], 'security-severity': SCORE[sample.severity] },
        };
      });
      return {
        tool: { driver: { name: section.tool, version: section.version, rules } },
        automationDetails: { id: `kata-security/${section.tool}/` },
        invocations: [{ executionSuccessful: section.successful }],
        results: section.findings.map(finding => ({
          ruleId: finding.ruleId,
          ruleIndex: ids.indexOf(finding.ruleId),
          level: LEVEL[finding.severity],
          message: { text: finding.url === undefined ? finding.title : `${finding.title} (${placeOf(finding)})` },
          locations: [location(finding, urlAnchor)],
          partialFingerprints: { 'kataSecurity/v1': finding.fingerprint },
          ...(section.accepted.has(finding.fingerprint) ? { suppressions: [{ kind: 'external', justification: 'accepted in policy.yaml' }] } : {}),
        })),
      };
    }),
  };
}
