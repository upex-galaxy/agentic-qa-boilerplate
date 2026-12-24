/**
 * @fileoverview Runs the external scanners and turns their reports into findings.
 *
 * A native report can hold the matched value (Semgrep's snippet and interpolated
 * message, Nuclei's curl command), so reports go to a temporary folder that is
 * deleted, the parsers read only rule ids and locations, and a tool's output is
 * never printed.
 */

import type { EngineId, Finding, Severity } from './finding.ts';
import type { Target } from './guard.ts';
import type { Policy } from './policy.ts';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAllDocuments } from 'yaml';
import { relativePosix, toPosix } from '../../../scripts/lib/posix-path.ts';
import { isSeverity, makeFinding, severityFromScore } from './finding.ts';
import { isLoopbackHost } from './guard.ts';
import { HttpProbe, ProbeError } from './http-probe.ts';
import { engineEntry } from './manifest.ts';

export const SECURITY_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const PROJECT_ROOT = join(SECURITY_ROOT, 'project');

export interface ExecResult { code: number | null, stdout: string, stderr: string, timedOut: boolean }
export interface ExecOptions { cwd?: string, env?: Record<string, string>, timeoutMs: number }
export type Exec = (command: string[], options: ExecOptions) => Promise<ExecResult>;
export type Which = (binary: string) => string | null;

export const realExec: Exec = async (command, options) => {
  const child = Bun.spawn(command, { cwd: options.cwd, env: { ...process.env, ...options.env }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, options.timeoutMs);
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  return { code, stdout, stderr, timedOut };
};

export type ScanStatus = 'ok' | 'missing' | 'not-applicable' | 'error' | 'timeout' | 'connection';

export interface ScanResult {
  engine: EngineId
  tool: string
  version: string
  status: ScanStatus
  findings: Finding[]
  note?: string
  limitations: string[]
  durationMs: number
}

export interface ScanContext {
  policy: Policy
  /** Repository the code scanners read. */
  root: string
  target?: Target
  active?: boolean
  exec?: Exec
  which?: Which
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  timeoutMs?: number
}

type Report = Pick<ScanResult, 'status' | 'findings'> & { note?: string, limitations?: string[] };

export function findBinary(engine: EngineId, which: Which, env: Record<string, string | undefined>): string | null {
  const entry = engineEntry(engine);
  const override = entry.binEnv === null ? undefined : env[entry.binEnv];
  if (override !== undefined && override !== '') { return which(override); }
  for (const binary of entry.binaries) {
    const path = which(binary);
    if (path !== null) { return path; }
  }
  return null;
}

export async function versionOf(engine: EngineId, binary: string, exec: Exec): Promise<string> {
  if (engine === 'zap') { return engineEntry('zap').testedVersion; }
  const args: Partial<Record<EngineId, string[]>> = { gitleaks: ['version'], nuclei: ['-version', '-disable-update-check'] };
  const result = await exec([binary, ...(args[engine] ?? ['--version'])], { timeoutMs: 60_000 });
  return /(\d+\.\d+\.\d+)/.exec(`${result.stdout}\n${result.stderr}`)?.[1] ?? 'unknown';
}

function repoPath(uri: string, root: string): string {
  const path = uri.startsWith('file://') ? fileURLToPath(uri) : uri;
  return isAbsolute(path) ? relativePosix(root, path) : toPosix(path).replace(/^\.\//, '');
}

interface SarifRule { id?: string, defaultConfiguration?: { level?: string }, fullDescription?: { text?: string }, properties?: { 'tags'?: string[], 'security-severity'?: string } }
interface SarifResult { ruleId?: string, level?: string, locations?: Array<{ physicalLocation?: { artifactLocation?: { uri?: string }, region?: { startLine?: number } } }> }
interface SarifRun { tool?: { driver?: { rules?: SarifRule[] } }, results?: SarifResult[], invocations?: Array<{ executionSuccessful?: boolean, toolExecutionNotifications?: unknown[] }> }

const LEVELS: Record<string, Severity> = { error: 'high', warning: 'medium', note: 'low', none: 'info' };

/** The result's own message is skipped: Semgrep writes the matched code into it. The rule's text is static. */
export function parseSemgrep(text: string, root: string): Report {
  const run = (JSON.parse(text) as { runs?: SarifRun[] }).runs?.[0];
  if (run === undefined || !Array.isArray(run.results)) { throw new Error('the SARIF report has no run'); }
  const rules = new Map((run.tool?.driver?.rules ?? []).map(rule => [rule.id, rule]));
  const findings = run.results.map((result) => {
    const rule = rules.get(result.ruleId);
    const place = result.locations?.[0]?.physicalLocation;
    const score = Number(rule?.properties?.['security-severity']);
    const id = result.ruleId ?? 'unknown';
    return makeFinding({
      engine: 'semgrep',
      ruleId: id.slice(id.lastIndexOf('.') + 1),
      severity: score > 0 ? severityFromScore(score) : LEVELS[result.level ?? rule?.defaultConfiguration?.level ?? 'warning'] ?? 'medium',
      title: rule?.fullDescription?.text ?? id,
      file: repoPath(place?.artifactLocation?.uri ?? 'unknown', root),
      line: place?.region?.startLine,
      tags: rule?.properties?.tags,
    });
  });
  if (run.invocations?.some(i => i.executionSuccessful === false) === true) { return { status: 'error', findings, note: 'the scanner reported an unsuccessful run' }; }
  const notices = run.invocations?.flatMap(i => i.toolExecutionNotifications ?? []).length ?? 0;
  return { status: 'ok', findings, limitations: notices > 0 ? [`semgrep could not fully read ${notices} file(s) or rule(s).`] : [] };
}

export function parseGitleaks(text: string, root: string): Report {
  const leaks = JSON.parse(text) as Array<{ RuleID: string, Description?: string, File: string, StartLine?: number }>;
  return {
    status: 'ok',
    findings: leaks.map(leak => makeFinding({
      engine: 'gitleaks',
      ruleId: leak.RuleID,
      severity: 'critical',
      title: leak.Description ?? `A credential matched ${leak.RuleID}`,
      file: repoPath(leak.File, root),
      line: leak.StartLine,
      tags: ['OWASP-A07:2021', 'CWE-798'],
    })),
  };
}

interface OsvReport { results?: Array<{ source: { path: string }, packages?: Array<{ package: { name: string, version: string }, groups?: Array<{ ids: string[], aliases?: string[], max_severity?: string }> }> }> }

export function parseOsv(text: string, root: string): Report {
  const findings: Finding[] = [];
  let unscored = 0;
  for (const result of (JSON.parse(text) as OsvReport).results ?? []) {
    for (const { package: pkg, groups = [] } of result.packages ?? []) {
      for (const group of groups) {
        const malware = group.ids.some(id => id.startsWith('MAL-'));
        const score = Number(group.max_severity);
        if (!malware && !(score > 0)) { unscored += 1; }
        const cves = (group.aliases ?? []).filter(id => id.startsWith('CVE-'));
        findings.push(makeFinding({
          engine: 'osv-scanner',
          ruleId: group.ids[0],
          severity: malware ? 'critical' : score > 0 ? severityFromScore(score) : 'medium',
          title: `${pkg.name} ${pkg.version} has a known ${malware ? 'malware report' : 'vulnerability'}${cves.length > 0 ? ` (${cves.join(', ')})` : ''}`,
          file: repoPath(result.source.path, root),
          tags: ['OWASP-A06:2021', 'CWE-1395'],
        }));
      }
    }
  }
  return { status: 'ok', findings, limitations: unscored > 0 ? [`${unscored} advisory(ies) carry no CVSS score and are reported as medium.`] : [] };
}

interface ZapReport { site?: Array<{ alerts?: Array<{ pluginid: string, name?: string, alert?: string, riskcode: string, confidence?: string, cweid?: string, instances?: Array<{ uri: string, method: string }> }> }> }

const ZAP_RISK: Severity[] = ['info', 'low', 'medium', 'high'];

export function parseZap(text: string, baseUrl: string): Report {
  const origin = new URL(baseUrl).origin;
  const findings: Finding[] = [];
  for (const alert of (JSON.parse(text) as ZapReport).site?.flatMap(site => site.alerts ?? []) ?? []) {
    if (alert.confidence === '0') { continue; }
    const cwe = Number(alert.cweid) > 0 ? [`CWE-${alert.cweid}`] : [];
    for (const instance of alert.instances ?? []) {
      const uri = instance.uri.replace(/^(https?:\/\/)host\.docker\.internal/, '$1localhost');
      findings.push(makeFinding({
        engine: 'zap',
        ruleId: `zap-${alert.pluginid}`,
        severity: ZAP_RISK[Number(alert.riskcode)] ?? 'medium',
        title: alert.name ?? alert.alert ?? `ZAP alert ${alert.pluginid}`,
        url: URL.canParse(uri) ? uri : origin,
        method: instance.method,
        tags: cwe,
      }));
    }
  }
  return { status: 'ok', findings };
}

export function parseNuclei(text: string): Report {
  const lines = text.split('\n').filter(line => line.trim() !== '');
  return {
    status: 'ok',
    findings: lines.map((line) => {
      const hit = JSON.parse(line) as { 'template-id': string, 'info': { name: string, severity?: string, tags?: string[] }, 'matched-at'?: string, 'url'?: string };
      return makeFinding({
        engine: 'nuclei',
        ruleId: hit['template-id'],
        severity: isSeverity(hit.info.severity) ? hit.info.severity : 'medium',
        title: hit.info.name,
        url: hit['matched-at'] ?? hit.url ?? '',
        tags: hit.info.tags,
      });
    }),
  };
}

function yamlFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) { return [path]; }
  return readdirSync(path, { recursive: true, encoding: 'utf8' }).filter(f => /\.ya?ml$/.test(f)).map(f => join(path, f));
}

const PASSIVE_HTTP_KEYS = new Set(['method', 'path', 'headers', 'matchers', 'matchers-condition', 'extractors', 'stop-at-first-match']);

/** Templates a passive run must not send: only plain GET, HEAD and OPTIONS requests pass. */
export function activeTemplates(files: readonly string[]): string[] {
  return files.filter((file) => {
    const docs = parseAllDocuments(readFileSync(file, 'utf8')).map(doc => doc.toJS() as Record<string, unknown> | null);
    return docs.some((doc) => {
      if (doc === null || !Array.isArray(doc.http) || Object.keys(doc).some(key => !['id', 'info', 'http'].includes(key))) { return true; }
      return (doc.http as Array<Record<string, unknown>>).some(request =>
        !['GET', 'HEAD', 'OPTIONS'].includes(String(request.method)) || Object.keys(request).some(key => !PASSIVE_HTTP_KEYS.has(key)));
    });
  });
}

interface RunInput { binary: string, context: ScanContext, exec: Exec, scratch: string, timeoutMs: number }

function report(path: string): string {
  if (!existsSync(path)) { throw new Error('the scanner wrote no report'); }
  return readFileSync(path, 'utf8');
}

function failed(result: ExecResult, accepted: readonly number[]): Report | null {
  if (result.timedOut) { return { status: 'timeout', findings: [], note: 'the scanner did not finish in time' }; }
  if (result.code === null || !accepted.includes(result.code)) { return { status: 'error', findings: [], note: `the scanner exited with code ${result.code}` }; }
  return null;
}

async function runSemgrep({ binary, context, exec, scratch, timeoutMs }: RunInput): Promise<Report> {
  const out = join(scratch, 'semgrep.sarif');
  const configs = context.policy.semgrep.configs.flatMap((config) => {
    const local = resolve(PROJECT_ROOT, config);
    return ['--config', existsSync(local) ? local : config];
  });
  const excludes = context.policy.exclude.flatMap(path => ['--exclude', path]);
  const result = await exec([binary, 'scan', ...configs, ...excludes, '--sarif', `--output=${out}`, '--quiet', '.'], { cwd: context.root, env: { SEMGREP_SEND_METRICS: 'off' }, timeoutMs });
  return failed(result, [0, 1]) ?? parseSemgrep(report(out), context.root);
}

async function runGitleaks({ binary, context, exec, scratch, timeoutMs }: RunInput): Promise<Report> {
  const out = join(scratch, 'gitleaks.json');
  const history = existsSync(join(context.root, '.git'));
  const result = await exec([binary, history ? 'git' : 'dir', '.', '--redact=100', '--report-format', 'json', '--report-path', out, '--exit-code', '10', '--no-banner', '--log-level', 'error'], { cwd: context.root, timeoutMs });
  const problem = failed(result, [0, 10]);
  if (problem !== null) { return problem; }
  const parsed = parseGitleaks(report(out), context.root);
  if (!history) { return parsed; }
  const shallow = (await exec(['git', 'rev-parse', '--is-shallow-repository'], { cwd: context.root, timeoutMs: 10_000 })).stdout.trim() === 'true';
  return { ...parsed, limitations: [shallow ? 'gitleaks read a shallow clone: older commits were not scanned.' : 'gitleaks read the commit history: uncommitted changes were not scanned.'] };
}

async function runOsv({ binary, context, exec, scratch, timeoutMs }: RunInput): Promise<Report> {
  const out = join(scratch, 'osv.json');
  const result = await exec([binary, 'scan', 'source', '--recursive', '--format', 'json', '--output-file', out, '.'], { cwd: context.root, timeoutMs });
  if (result.code === 128) { return { status: 'not-applicable', findings: [], note: 'no lockfile or package manifest was found' }; }
  return failed(result, [0, 1]) ?? parseOsv(report(out), context.root);
}

async function runZap({ binary, context, exec, scratch, timeoutMs }: RunInput): Promise<Report> {
  const target = context.target as Target;
  const url = new URL(target.base_url);
  const loopback = isLoopbackHost(url.hostname);
  const hostNetwork = loopback && (context.platform ?? process.platform) === 'linux';
  if (loopback && !hostNetwork) { url.hostname = 'host.docker.internal'; }
  const base = url.href.replace(/\/+$/, '');
  const openapi = target.openapi_path ?? null;
  const mode = context.active !== true
    ? ['zap-baseline.py', '-t', base, '-m', '1', '-z', '-config spider.processform=false -config spider.postform=false']
    : openapi === null ? ['zap-full-scan.py', '-t', base, '-m', '2'] : ['zap-api-scan.py', '-t', `${base}${openapi}`, '-f', 'openapi'];
  const name = `kata-zap-${basename(scratch)}`;
  chmodSync(scratch, 0o777);
  const result = await exec([binary, 'run', '--rm', '--name', name, ...(hostNetwork ? ['--network', 'host'] : []), '-v', `${scratch}:/zap/wrk:rw`, engineEntry('zap').image ?? '', ...mode, '-J', 'zap.json', '-I', '-T', '10'], { timeoutMs });
  if (result.timedOut) { await exec([binary, 'rm', '-f', name], { timeoutMs: 30_000 }); }
  const limitations = context.active !== true && openapi !== null ? ['The OpenAPI document was not used: ZAP calls every operation in it, which needs --active.'] : [];
  return failed(result, [0, 1, 2]) ?? { ...parseZap(report(join(scratch, 'zap.json')), target.base_url), limitations };
}

async function runNuclei({ binary, context, exec, scratch, timeoutMs }: RunInput): Promise<Report> {
  const target = context.target as Target;
  const { templates, rate_limit: rate } = context.policy.nuclei;
  const paths = templates.map(template => resolve(PROJECT_ROOT, template));
  const absent = templates.filter((_, index) => !existsSync(paths[index]));
  if (absent.length > 0) { return { status: 'error', findings: [], note: `templates not found: ${absent.join(', ')}` }; }
  const files = paths.flatMap(yamlFiles);
  if (files.length === 0) { return { status: 'error', findings: [], note: 'no template to run' }; }
  const refused = context.active === true ? [] : activeTemplates(files);
  if (refused.length > 0) { return { status: 'error', findings: [], note: `${refused.length} template(s) send more than a plain read and need --active: ${refused.slice(0, 3).map(f => basename(f)).join(', ')}` }; }
  const out = join(scratch, 'nuclei.jsonl');
  const result = await exec([binary, '-u', target.base_url, '-t', paths.join(','), '-jsonl-export', out, '-omit-raw', '-omit-template', '-no-interactsh', '-disable-update-check', '-disable-redirects', '-no-stdin', '-rate-limit', String(rate), '-silent', '-no-color'], { timeoutMs });
  return failed(result, [0]) ?? parseNuclei(existsSync(out) ? readFileSync(out, 'utf8') : '');
}

const RUNNERS: Partial<Record<EngineId, (input: RunInput) => Promise<Report>>> = {
  'semgrep': runSemgrep,
  'gitleaks': runGitleaks,
  'osv-scanner': runOsv,
  'zap': runZap,
  'nuclei': runNuclei,
};

/** ZAP and Nuclei can finish green against a server that is down, so the target is asked first. */
async function unreachable(target: Target): Promise<Report | null> {
  try { await new HttpProbe({ baseUrl: target.base_url }).send('GET', '/'); return null; }
  catch (error) {
    if (error instanceof ProbeError) { return { status: error.reason, findings: [], note: `the target did not answer (${error.reason})` }; }
    throw error;
  }
}

function dropExcluded(findings: Finding[], exclude: readonly string[]): Finding[] {
  return findings.filter(f => f.file === undefined || !exclude.some(prefix => f.file === prefix || f.file?.startsWith(`${prefix}/`) === true));
}

export async function scan(engine: EngineId, options: ScanContext): Promise<ScanResult> {
  const context = { ...options, root: realpathSync(options.root) };
  const started = Date.now();
  const exec = context.exec ?? realExec;
  const which = context.which ?? (binary => Bun.which(binary));
  const run = RUNNERS[engine];
  if (run === undefined) { throw new Error(`"${engine}" is not an external scanner`); }
  const binary = findBinary(engine, which, context.env ?? process.env);
  const entry = engineEntry(engine);
  const base = { engine, tool: engine === 'semgrep' && binary !== null ? basename(binary) : engine, limitations: [] as string[] };
  if (binary === null) {
    return { ...base, version: 'unknown', status: 'missing', findings: [], note: `${entry.tool} is not installed: ${entry.install}`, durationMs: 0 };
  }
  const scratch = mkdtempSync(join(tmpdir(), 'kata-security-'));
  try {
    const version = await versionOf(engine, binary, exec);
    let result: Report;
    try {
      const down = entry.kind === 'dast' ? await unreachable(context.target as Target) : null;
      result = down ?? await run({ binary, context, exec, scratch, timeoutMs: context.timeoutMs ?? 900_000 });
    }
    catch { result = { status: 'error', findings: [], note: 'the scanner\'s report could not be read' }; }
    const kept = dropExcluded(result.findings, context.policy.exclude);
    const dropped = result.findings.length - kept.length;
    const limitations = [...(result.limitations ?? []), ...(dropped > 0 ? [`${engine}: ${dropped} finding(s) in excluded paths.`] : [])];
    return { ...base, version, status: result.status, findings: kept, note: result.note, limitations, durationMs: Date.now() - started };
  }
  finally { rmSync(scratch, { recursive: true, force: true }); }
}
