#!/usr/bin/env bun
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  buildEddWorkflowVersions,
  checkEddWorkflowVersions,
  EDD_WORKFLOW_FILES,
  EDD_WORKFLOW_VERSIONS_FILE,
  readEddWorkflowVersions,
  serializeEddWorkflowVersions,
} from '../cli/lib/edd-workflow-versions.ts';
import { contractsEnforced } from './lib/doc-contracts.ts';

const ROOT = resolve(import.meta.dir, '..');

function main(argv: string[]): number {
  if (!contractsEnforced(ROOT)) {
    console.log('edd:workflows:check: not the boilerplate checkout, nothing to check.');
    return 0;
  }
  const prior = readEddWorkflowVersions(ROOT);
  if (argv.includes('--write')) {
    const next = buildEddWorkflowVersions(ROOT, EDD_WORKFLOW_FILES, prior);
    writeFileSync(join(ROOT, EDD_WORKFLOW_VERSIONS_FILE), serializeEddWorkflowVersions(next));
    const total = Object.values(next.files).reduce((n, versions) => n + Object.keys(versions).length, 0);
    console.log(`${EDD_WORKFLOW_VERSIONS_FILE}: ${total} known version(s) of ${EDD_WORKFLOW_FILES.length} workflow(s).`);
    return 0;
  }
  const problems = checkEddWorkflowVersions(ROOT, EDD_WORKFLOW_FILES, prior);
  if (problems.length > 0) {
    for (const problem of problems) { console.error(`edd:workflows:check: ${problem}`); }
    console.error('Fix: bun scripts/edd-workflow-versions.ts --write, then commit the manifest with the workflow change.');
    return 1;
  }
  console.log(`edd:workflows:check: the current version of ${EDD_WORKFLOW_FILES.length} EDD workflow(s) is listed in ${EDD_WORKFLOW_VERSIONS_FILE}.`);
  return 0;
}

process.exit(main(process.argv.slice(2)));
