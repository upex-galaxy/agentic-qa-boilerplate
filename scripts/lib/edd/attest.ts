import type { AgenticCheck, Depth } from './contract.ts';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';

import { dirname, join, relative } from 'node:path';

import { sha256 } from './contract.ts';

export const AGENTIC_SCHEMA = 'edd-agentic/1';
export const EVIDENCE_SUBJECT_PREFIX = 'test(evidence): attest ';
export const VERDICT_FILE = 'verdict.json';

export interface ArtifactRef { path: string, sha256: string, bytes: number }
export interface AttestedCheck { id: string, verdict: string, verdict_by: string, env: string, artifacts: ArtifactRef[], claim?: string }
export interface AgenticPayload { schema: string, subject: string, patch_id: string, depth: Depth, contract_digest: string, checks: AttestedCheck[] }
export interface ParsedEvidence { payload: AgenticPayload, line: string, subject: string | null, patchId: string | null, digest: string | null }

const IMAGE = /\.(?:png|jpe?g|webp)$/i;
const KIND_FILES: Record<string, RegExp> = {
  'screenshots': IMAGE,
  'test-run': /\.(?:zip|xml|json)$/i,
  'api-calls': /\.(?:har|json)$/i,
};
const TIMED = /\.(?:png|jpe?g|webp|zip|har)$/i;
const REPORT = /\.(?:xml|json)$/i;

export function testRunProblems(files: string[], allowEmpty = false): string[] {
  let tests = 0;
  let failing = 0;
  let read = 0;
  for (const f of files.filter(x => REPORT.test(x))) {
    const text = readFileSync(f, 'utf8');
    if (f.toLowerCase().endsWith('.xml')) {
      const suites = [...text.matchAll(/<testsuite\b[^>]*>/g)].map(m => m[0]);
      if (suites.length === 0) {
        if (allowEmpty && /<testsuites\b/.test(text)) { read++; }
        continue;
      }
      read++;
      for (const s of suites) {
        const n = (k: string): number => Number(s.match(new RegExp(`\\b${k}="(\\d+)"`))?.[1] ?? 0);
        tests += n('tests') - n('skipped');
        failing += n('failures') + n('errors');
      }
      continue;
    }
    let stats: { expected?: unknown, unexpected?: unknown, flaky?: unknown } | undefined;
    try { stats = (JSON.parse(text) as { stats?: typeof stats }).stats; }
    catch { stats = undefined; }
    if (!stats || typeof stats.expected !== 'number') { continue; }
    read++;
    const unexpected = typeof stats.unexpected === 'number' ? stats.unexpected : 0;
    tests += stats.expected + unexpected + (typeof stats.flaky === 'number' ? stats.flaky : 0);
    failing += unexpected;
  }
  if (read === 0) { return ['no JUnit XML or Playwright JSON report of the run (a testsuite element, or stats in the JSON)']; }
  if (tests === 0 && !allowEmpty) { return ['the test-run report ran no test']; }
  return failing > 0 ? [`the test-run report has ${failing} failing test(s)`] : [];
}
const TRACE = /\.zip$/i;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) { out.push(...walk(p)); }
    else if (st.isFile()) { out.push(p); }
  }
  return out;
}

export type TraceHosts = (file: string) => string[] | null;

export function traceHosts(file: string): string[] | null {
  const list = Bun.spawnSync(['unzip', '-Z1', file], { stdout: 'pipe', stderr: 'pipe' });
  if (list.exitCode !== 0) { return null; }
  const members = list.stdout.toString().split('\n').map(s => s.trim()).filter(m => m.endsWith('.network'));
  const hosts = new Set<string>();
  for (const m of members) {
    const p = Bun.spawnSync(['unzip', '-p', file, m], { stdout: 'pipe', stderr: 'pipe' });
    if (p.exitCode !== 0) { return null; }
    for (const match of p.stdout.toString().matchAll(/"url":"(https?:\/\/[^"]+)"/g)) {
      try { hosts.add(new URL(match[1]).host); }
      catch {}
    }
  }
  return [...hosts];
}

export interface CollectInput {
  root: string
  required: AgenticCheck[]
  depth: Depth
  subjectTime: number
  environments: Record<string, { web_url: string | null }>
  hosts?: TraceHosts
  tester?: string | null
  verdicts?: Map<string, VerdictFile>
}

export interface VerdictFile { verdict: string, verdict_by: string, claim: string }
export interface JunitCounts { tests: number, failures: number, errors: number, skipped: number }
export const JUNIT_FILE = 'junit.xml';

function wantedEnvs(root: string, c: AgenticCheck, depth: Depth): string[] {
  const dir = join(root, c.id);
  const envs = existsSync(dir) ? readdirSync(dir).filter(e => statSync(join(dir, e)).isDirectory()) : [];
  return depth === 'deep' ? c.envs : c.envs.filter(e => envs.includes(e)).slice(0, 1);
}

export function junitCounts(text: string): JunitCounts | null {
  if (!/<testsuites?\b/.test(text)) { return null; }
  const n = (re: RegExp): number => [...text.matchAll(re)].length;
  return { tests: n(/<testcase\b/g), failures: n(/<failure\b/g), errors: n(/<error\b/g), skipped: n(/<skipped\b/g) };
}

export type Planned = { claim: string } | { problem: string };

function testRunClaim(c: AgenticCheck, envDir: string): Planned {
  const junit = join(envDir, JUNIT_FILE);
  if (!existsSync(junit)) { return { problem: `no ${JUNIT_FILE}, so --verdict has no test run to read` }; }
  const k = junitCounts(readFileSync(junit, 'utf8'));
  if (k === null) { return { problem: `${JUNIT_FILE} cannot be parsed as JUnit XML (no testsuite element)` }; }
  const cmd = c.cmd ?? 'none declared in the contract';
  if (k.tests - k.skipped <= 0) {
    if (c.allow_empty === true && k.tests === 0 && k.failures + k.errors === 0) { return { claim: `no tests found by ${cmd}` }; }
    return { problem: `${JUNIT_FILE} reports no test run` };
  }
  if (k.failures + k.errors > 0) { return { problem: `${JUNIT_FILE} reports ${k.failures} failure(s) and ${k.errors} error(s)` }; }
  return { claim: `${JUNIT_FILE}: ${k.tests} tests, ${k.failures} failures, ${k.errors} errors, ${k.skipped} skipped; cmd: ${cmd}` };
}

function screenshotsClaim(c: AgenticCheck, env: string, envDir: string): Planned {
  const images: string[] = [];
  const links: string[] = [];
  const scan = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) { links.push(relative(envDir, p)); }
      else if (st.isDirectory()) { scan(p); }
      else if (st.isFile() && IMAGE.test(name)) { images.push(p); }
    }
  };
  if ([dirname(envDir), envDir].some(d => lstatSync(d).isSymbolicLink())) { return { problem: 'the folder is a symbolic link; --verdict reads only files the tool wrote' }; }
  scan(envDir);
  if (links.length > 0) { return { problem: `${links.join(', ')}: symbolic link, never followed; --verdict reads only files the tool wrote` }; }
  if (images.length === 0) { return { problem: 'no image file (png, jpg, jpeg, webp), so --verdict has no screenshot to read' }; }
  const manifest = images.map(p => `${relative(envDir, p)} sha256:${sha256(readFileSync(p))}`).join(', ');
  return { claim: `screenshots of ${c.id} in ${env}: ${manifest}` };
}

export function claimFor(c: AgenticCheck, env: string, envDir: string): Planned {
  if (c.kind === 'test-run') { return testRunClaim(c, envDir); }
  if (c.kind === 'screenshots') { return screenshotsClaim(c, env, envDir); }
  return { problem: `--verdict covers test-run and screenshots checks only; this ${c.kind} check needs its own ${VERDICT_FILE}` };
}

export function plannedVerdicts(input: { root: string, required: AgenticCheck[], depth: Depth, tester: string }): { verdicts: Map<string, VerdictFile>, problems: string[] } {
  const verdicts = new Map<string, VerdictFile>();
  const problems: string[] = [];
  for (const c of input.required) {
    for (const env of wantedEnvs(input.root, c, input.depth)) {
      const envDir = join(input.root, c.id, env);
      if (!existsSync(envDir) || existsSync(join(envDir, VERDICT_FILE))) { continue; }
      const p = claimFor(c, env, envDir);
      if ('problem' in p) { problems.push(`${c.id}/${env}: ${p.problem}`); continue; }
      verdicts.set(join(envDir, VERDICT_FILE), { verdict: 'pass', verdict_by: input.tester, claim: p.claim });
    }
  }
  return { verdicts, problems };
}

export function collectChecks(input: CollectInput): { checks: AttestedCheck[], problems: string[] } {
  const checks: AttestedCheck[] = [];
  const problems: string[] = [];
  const hostsOf = input.hosts ?? traceHosts;
  for (const c of input.required) {
    const dir = join(input.root, c.id);
    const wanted = wantedEnvs(input.root, c, input.depth);
    if (wanted.length === 0) {
      problems.push(`${c.id}: no artifacts under ${relative(input.root, dir) || dir}/<env>/ for any of ${c.envs.join(', ')}`);
      continue;
    }
    for (const env of wanted) {
      const envDir = join(dir, env);
      if (!existsSync(envDir)) {
        problems.push(`${c.id}: depth deep needs every env; nothing under ${c.id}/${env}/`);
        continue;
      }
      const verdictPath = join(envDir, VERDICT_FILE);
      const planned = input.verdicts?.get(verdictPath);
      if (!planned && !existsSync(verdictPath)) {
        problems.push(`${c.id}/${env}: ${VERDICT_FILE} is missing (verdict, verdict_by, optional claim)`);
        continue;
      }
      let v: { verdict?: unknown, verdict_by?: unknown, claim?: unknown };
      try { v = planned ?? JSON.parse(readFileSync(verdictPath, 'utf8')) as typeof v; }
      catch { problems.push(`${c.id}/${env}: ${VERDICT_FILE} is not JSON`); continue; }
      const tester = input.tester?.trim() || null;
      const fileBy = typeof v.verdict_by === 'string' && v.verdict_by.trim() ? v.verdict_by.trim() : null;
      if (typeof v.verdict !== 'string' || (fileBy === null && tester === null)) {
        problems.push(`${c.id}/${env}: ${VERDICT_FILE} needs a string verdict, and verdict_by unless attest gets --tester`);
        continue;
      }
      if (fileBy !== null && tester !== null && fileBy !== tester) {
        problems.push(`${c.id}/${env}: ${VERDICT_FILE} says verdict_by "${fileBy}", --tester says "${tester}"`);
        continue;
      }
      const verdictBy = (fileBy ?? tester) as string;
      if (v.verdict !== 'pass') { problems.push(`${c.id}/${env}: verdict is ${v.verdict}, not pass`); }
      const files = walk(envDir).filter(f => f !== verdictPath);
      const re = KIND_FILES[c.kind];
      if (files.length === 0) { problems.push(`${c.id}/${env}: no artifact files`); }
      else if (re && !files.some(f => re.test(f))) { problems.push(`${c.id}/${env}: no artifact of kind ${c.kind} (${re.source})`); }
      if (c.kind === 'test-run' && files.length > 0) {
        for (const p of testRunProblems(files, c.allow_empty === true)) { problems.push(`${c.id}/${env}: ${p}`); }
      }
      for (const f of files.filter(f => TIMED.test(f) || (c.kind === 'test-run' && REPORT.test(f)))) {
        if (statSync(f).mtimeMs / 1000 < input.subjectTime) { problems.push(`${c.id}/${env}: ${relative(envDir, f)} is older than the subject commit`); }
      }
      const traces = files.filter(f => TRACE.test(f));
      if (traces.length > 0) {
        const url = input.environments[env]?.web_url ?? null;
        const want = url ? new URL(url).host : null;
        if (want === null) { problems.push(`${c.id}/${env}: environments.${env}.web_url is not set, so the trace host cannot be checked`); }
        for (const t of traces) {
          const hosts = hostsOf(t);
          if (hosts === null) { problems.push(`${c.id}/${env}: ${relative(envDir, t)} could not be read as a trace (unzip)`); }
          else if (want !== null && !hosts.includes(want)) { problems.push(`${c.id}/${env}: ${relative(envDir, t)} never calls ${want} (saw ${hosts.join(', ') || 'no URL'})`); }
        }
      }
      checks.push({
        id: c.id,
        verdict: v.verdict,
        verdict_by: verdictBy,
        env,
        artifacts: files.map((f) => {
          const bytes = readFileSync(f);
          return { path: relative(envDir, f), sha256: sha256(bytes), bytes: bytes.length };
        }),
        ...(typeof v.claim === 'string' && v.claim ? { claim: v.claim } : {}),
      });
    }
  }
  return { checks, problems };
}

function trailerValue(v: string): string {
  return v.split(/[\r\n\p{Zl}\p{Zp}]/u)[0].replace(/\p{Cc}/gu, '').trim() || 'unknown';
}

export function evidenceMessage(payload: AgenticPayload, worktree: string, session: string): string {
  const line = JSON.stringify(payload);
  return [
    `${EVIDENCE_SUBJECT_PREFIX}${payload.subject.slice(0, 7)} ${payload.depth}`,
    '',
    line,
    '',
    `Evidence-Subject: ${payload.subject}`,
    `Evidence-Patch-Id: ${payload.patch_id}`,
    `Evidence-Digest: sha256:${sha256(line)}`,
    `Worktree: ${trailerValue(worktree)}`,
    `Session: ${trailerValue(session)}`,
    '',
  ].join('\n');
}

function trailer(msg: string, key: string): string | null {
  const m = msg.match(new RegExp(`^${key}: *(\\S+) *$`, 'm'));
  return m ? m[1] : null;
}

export const MAX_MESSAGE_BYTES = 256 * 1024;
export const MAX_LINE_BYTES = 64 * 1024;

export function looksLikeEvidence(subjectLine: string): boolean {
  return subjectLine.startsWith(EVIDENCE_SUBJECT_PREFIX);
}

const str = (v: unknown): v is string => typeof v === 'string';

export function payloadProblem(p: unknown): string | null {
  if (p === null || typeof p !== 'object' || Array.isArray(p)) { return 'the evidence line is not a JSON object'; }
  const o = p as Record<string, unknown>;
  if (o.schema !== AGENTIC_SCHEMA) { return `schema is not ${AGENTIC_SCHEMA}`; }
  for (const k of ['subject', 'patch_id', 'depth', 'contract_digest']) {
    if (!str(o[k])) { return `${k} is not a string`; }
  }
  if (!Array.isArray(o.checks)) { return 'checks is not a list'; }
  for (const [i, c] of o.checks.entries()) {
    if (c === null || typeof c !== 'object' || Array.isArray(c)) { return `checks[${i}] is not an object`; }
    const e = c as Record<string, unknown>;
    for (const k of ['id', 'verdict', 'verdict_by', 'env']) {
      if (!str(e[k])) { return `checks[${i}].${k} is not a string`; }
    }
    if (e.claim !== undefined && !str(e.claim)) { return `checks[${i}].claim is not a string`; }
    if (!Array.isArray(e.artifacts)) { return `checks[${i}].artifacts is not a list`; }
    for (const [j, a] of e.artifacts.entries()) {
      const r = a as Record<string, unknown> | null;
      if (r === null || typeof r !== 'object' || !str(r.path) || !str(r.sha256) || typeof r.bytes !== 'number') { return `checks[${i}].artifacts[${j}] needs string path and sha256 and a number bytes`; }
    }
  }
  return null;
}

export type EvidenceParse = { ok: true, evidence: ParsedEvidence } | { ok: false, problem: string };

export function readEvidenceMessage(msg: string): EvidenceParse {
  if (!looksLikeEvidence(msg)) { return { ok: false, problem: 'not an evidence commit' }; }
  if (Buffer.byteLength(msg) > MAX_MESSAGE_BYTES) { return { ok: false, problem: `the evidence message is over ${MAX_MESSAGE_BYTES} bytes` }; }
  const line = msg.split('\n').find(l => l.startsWith('{'));
  if (!line) { return { ok: false, problem: 'the evidence message has no JSON line' }; }
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) { return { ok: false, problem: `the evidence line is over ${MAX_LINE_BYTES} bytes` }; }
  let payload: unknown;
  try { payload = JSON.parse(line); }
  catch { return { ok: false, problem: 'the evidence line is not valid JSON' }; }
  const bad = payloadProblem(payload);
  if (bad !== null) { return { ok: false, problem: `the evidence line is malformed: ${bad}` }; }
  return { ok: true, evidence: { payload: payload as AgenticPayload, line, subject: trailer(msg, 'Evidence-Subject'), patchId: trailer(msg, 'Evidence-Patch-Id'), digest: trailer(msg, 'Evidence-Digest') } };
}

export function parseEvidenceMessage(msg: string): ParsedEvidence | null {
  const r = readEvidenceMessage(msg);
  return r.ok ? r.evidence : null;
}
