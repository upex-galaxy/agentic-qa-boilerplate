import type { LoadedContract } from './contract.ts';
import type { ParsedTestCmd } from './test-discovery.ts';

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { isAbsolute, join, normalize, resolve } from 'node:path';

import { parse as parseYaml } from 'yaml';

import {
  claudeSkillsAliasPlan,
  POSIX_CLAUDE_SKILLS_TARGET,
  repairClaudeSkillsAlias,
  SKILLS_ALIAS_DEFERRED_MARKER,
  SKILLS_ALIAS_MISSING_ERROR,
} from '../../../cli/lib/agent-compatibility.ts';
import { declaredHarnesses } from '../../../cli/lib/harness-selection.ts';
import { pullRequestTargetFix, pullRequestTargetVerdict, readActionsPolicies } from '../../git-policy.ts';
import { canonical, contractDigest, ContractError, inStage, loadContract, PROJECT_YAML, refReader } from './contract.ts';
import { deployedEnvs, githubEnv } from './deployment.ts';
import { depthRank, fileDepth, globMatch, routedTestFiles } from './depth.ts';
import { changedFiles, cleanEnv, git, rangeCount, remoteSlug, resolveCommit } from './git.ts';
import { evidenceDir } from './record.ts';
import {
  BOILERPLATE_REPOS,
  listsOnlyMaintainer,
  signerKeys,
  signersAt,
  signersEntry,
  signingKey,
  SYMLINK_REFUSED,
} from './signers.ts';
import { bunTestFilePattern, covered, parseTestSegments, readPackageScripts, testFiles } from './test-discovery.ts';
import { reachedScripts, untouchedCopy } from './verify.ts';

export const DOCTOR_SCHEMA = 'edd-doctor/1';

export type Severity = 'error' | 'warn' | 'info';

export interface DoctorFinding {
  id: string
  severity: Severity
  message: string
  fix: string | null
  network: boolean
  skipped: boolean
}

export interface DoctorCounts {
  error: number
  warn: number
  info: number
}

export interface DoctorReport {
  schema: string
  findings: DoctorFinding[]
  counts: DoctorCounts
}

export interface DoctorHost {
  read: (path: string, args?: string[]) => unknown | null
}

export interface DoctorInput {
  cwd: string
  primary: string
  loaded: LoadedContract
  host: DoctorHost | null
  listTests: boolean
  listPlaywright?: (cmd: string, cwd: string) => number | null
}

function finding(
  id: string,
  severity: Severity,
  message: string,
  fix: string | null = null,
  opts: { network?: boolean, skipped?: boolean } = {},
): DoctorFinding {
  return {
    id,
    severity,
    message,
    fix,
    network: opts.network ?? false,
    skipped: opts.skipped ?? false,
  };
}

function defaultListPlaywright(cmd: string, cwd: string): number | null {
  const cleaned = cmd
    .replaceAll(/--reporter(?:-[\w-]+)?(?:=\S+|\s+\S+)/g, '')
    .trim();
  const p = Bun.spawnSync(['sh', '-c', `${cleaned} --list`], {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: cleanEnv(),
    timeout: 20_000,
  });
  const combined = `${p.stdout.toString()}\n${p.stderr.toString()}`;
  if (/no tests found/i.test(combined)) { return 0; }
  if (p.exitCode !== 0) { return null; }
  const total = /Total:\s*(\d+)\s+test/i.exec(combined);
  if (total) { return Number(total[1]); }
  return null;
}

function checkTestsFound(cwd: string, loaded: LoadedContract, files: string[], scripts: Record<string, string>, listTests: boolean, listPlaywright: (cmd: string, cwd: string) => number | null): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  for (const c of loaded.contract.agentic) {
    if (c.kind !== 'test-run' || !c.cmd) { continue; }
    const parsed = parseTestSegments(c.cmd, scripts, cwd);
    if (parsed === null || parsed.length === 0) {
      out.push(finding('tests-found', 'info', `${c.id} command could not be parsed: not counted`));
      continue;
    }
    if (parsed.some(p => p.changed)) {
      const matched = c.paths ? files.filter(f => c.paths!.some(p => globMatch(p, f))) : files;
      if (matched.length === 0) {
        out.push(finding(
          'tests-found',
          'warn',
          `${c.id} uses {changed}, but its paths match 0 test files`,
          'check paths on this agentic check or add matching test files',
        ));
      }
      continue;
    }
    if (parsed.some(p => p.runner === 'playwright')) {
      if (!listTests) {
        out.push(finding('tests-found', 'info', `${c.id} uses playwright: not counted (pass --list-tests to query playwright)`));
        continue;
      }
      const n = listPlaywright(c.cmd, cwd);
      if (n === null) {
        out.push(finding('tests-found', 'info', `${c.id} playwright --list failed: not counted`));
      }
      else if (n === 0) {
        if (c.allow_empty) {
          out.push(finding('tests-found', 'info', `${c.id} finds 0 tests (allow_empty is true)`));
        }
        else {
          out.push(finding(
            'tests-found',
            'error',
            `${c.id} finds 0 tests: attest will refuse it, and --pass-with-no-tests hides it`,
            'point the check cmd at a directory that holds tests, or set allow_empty: true if 0 tests is right',
          ));
        }
      }
      continue;
    }
    if (parsed.some(p => p.runner !== 'bun')) {
      out.push(finding('tests-found', 'info', `${c.id} uses a non-bun runner: not counted`));
      continue;
    }
    const hits = covered(files, parsed, cwd);
    if (hits.length === 0) {
      if (c.allow_empty) {
        out.push(finding('tests-found', 'info', `${c.id} finds 0 tests (allow_empty is true)`));
      }
      else {
        out.push(finding(
          'tests-found',
          'error',
          `${c.id} finds 0 tests: attest will refuse it, and --pass-with-no-tests hides it`,
          'point the check cmd at a directory that holds tests, or set allow_empty: true if 0 tests is right',
        ));
      }
    }
  }
  return out;
}

function suggestedTestPath(file: string): string {
  const slash = file.lastIndexOf('/');
  const suffix = bunTestFilePattern.exec(file)?.[0] ?? '.test.ts';
  return `${slash < 0 ? '' : `${file.slice(0, slash)}/**/`}*${suffix}`;
}

function checkTestFilesUncovered(loaded: LoadedContract, files: string[]): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  const change = loaded.contract.agentic.filter(c => inStage(c, ['change']));
  const routed = new Set(routedTestFiles(files, change));
  const reaches = (c: typeof change[number], f: string): boolean => depthRank(fileDepth(f, loaded.contract.depth).depth) >= depthRank(c.min_depth);
  for (const c of change) {
    if (c.kind === 'test-run') { continue; }
    const pathless = !c.paths || c.paths.length === 0;
    const matched = files.filter(f => !routed.has(f) && (pathless || c.paths!.some(p => globMatch(p, f))) && reaches(c, f));
    if (matched.length === 0) { continue; }
    const where = pathless ? 'any path' : c.paths!.filter(p => matched.some(f => globMatch(p, f))).join(', ');
    const listed = matched.slice(0, 5).join(', ') + (matched.length > 5 ? ` (+${matched.length - 5} more)` : '');
    const add = [...new Set(matched.map(suggestedTestPath))];
    out.push(finding(
      'test-files-uncovered',
      'warn',
      `test files under ${where} match ${c.id} (${c.kind}${pathless ? ', no paths' : ''}) and no test-run check routes them, so a test-only change still asks ${c.id} (${listed})`,
      `add these paths to a test-run check (or declare one): ${add.join(', ')}; never add !glob exclusions to ${c.id}, they loosen required evidence`,
    ));
  }
  return out;
}

const SHAPE_LABEL: Record<LoadedContract['shape'], string> = {
  core: 'core (evidence.tests)',
  depth: 'depth preset (evidence.agentic, depth, human)',
  undeclared: 'undeclared (no evidence block: the defaults apply)',
};

function checkContractShape(loaded: LoadedContract): DoctorFinding[] {
  const extras = loaded.extras.length > 0 ? loaded.extras.join(', ') : 'none';
  const shape = SHAPE_LABEL[loaded.shape];
  return [finding('contract-shape', 'info', `contract shape: ${shape}; extras on: ${extras}`)];
}

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|go|rs|rb|java|kt|swift|php|cs|sql)$/;

function checkCoreCoverage(cwd: string, loaded: LoadedContract): DoctorFinding[] {
  if (loaded.shape !== 'core') { return []; }
  const r = git(cwd, ['ls-files', '-co', '--exclude-standard']);
  if (r.code !== 0) { return []; }
  const globs = loaded.contract.agentic.flatMap(c => c.paths ?? []);
  const uncovered = r.out
    .split('\n')
    .map(f => f.trim().replace(/\\/g, '/'))
    .filter(f => f !== '' && SOURCE_FILE.test(f))
    .filter(f => !loaded.contract.human.paths.some(p => globMatch(p, f)) && !globs.some(p => globMatch(p, f)));
  if (uncovered.length === 0) { return []; }
  const dirs = [...new Set(uncovered.map(f => (f.includes('/') ? `${f.split('/')[0]}/` : '.')))].sort();
  return [finding(
    'core-coverage',
    'warn',
    `${uncovered.length} tracked source files under ${dirs.join(', ')} match no evidence.tests or evidence.app paths, so a change there needs the static checks only`,
    'add those paths to a test in evidence.tests (or to evidence.gate_paths if every test should run on them)',
  )];
}

function workflowTriggersCi(onField: unknown): boolean {
  if (typeof onField === 'string') { return onField === 'push' || onField === 'pull_request'; }
  if (Array.isArray(onField)) { return onField.some(e => e === 'push' || e === 'pull_request'); }
  if (onField !== null && typeof onField === 'object') {
    return Object.hasOwn(onField, 'push') || Object.hasOwn(onField, 'pull_request');
  }
  return false;
}

function workflowTestSegments(cwd: string, scripts: Record<string, string>): ParsedTestCmd[] {
  const dir = join(cwd, '.github', 'workflows');
  if (!existsSync(dir)) { return []; }
  let entries: string[];
  try { entries = readdirSync(dir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml')).sort(); }
  catch { return []; }
  const out: ParsedTestCmd[] = [];
  for (const name of entries) {
    let doc: unknown;
    try { doc = parseYaml(readFileSync(join(dir, name), 'utf8')); }
    catch { continue; }
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) { continue; }
    const record = doc as Record<string, unknown>;
    if (!workflowTriggersCi(record.on)) { continue; }
    const jobs = record.jobs;
    if (jobs === null || typeof jobs !== 'object' || Array.isArray(jobs)) { continue; }
    for (const job of Object.values(jobs as Record<string, unknown>)) {
      if (job === null || typeof job !== 'object' || Array.isArray(job)) { continue; }
      const jobObj = job as Record<string, unknown>;
      const defaults = jobObj.defaults as { run?: { 'working-directory'?: unknown } } | undefined;
      const jobDir = typeof defaults?.run?.['working-directory'] === 'string' ? defaults.run['working-directory'].trim() : null;
      const steps = Array.isArray(jobObj.steps) ? jobObj.steps : [];
      for (const step of steps) {
        if (step === null || typeof step !== 'object' || Array.isArray(step)) { continue; }
        const stepObj = step as Record<string, unknown>;
        if (typeof stepObj.run !== 'string') { continue; }
        const stepDir = typeof stepObj['working-directory'] === 'string' ? stepObj['working-directory'].trim() : jobDir;
        const runCwd = stepDir ? join(cwd, stepDir) : cwd;
        const runScripts = stepDir ? readPackageScripts(runCwd) : scripts;
        for (const rawLine of stepObj.run.split('\n')) {
          const line = rawLine.trim();
          if (line === '' || line.startsWith('#')) { continue; }
          const parsed = parseTestSegments(line, runScripts, runCwd);
          if (parsed === null) { continue; }
          for (const seg of parsed) {
            if (seg.runner !== 'bun' || seg.changed) { continue; }
            out.push(stepDir ? { ...seg, cwd: seg.cwd ? join(stepDir, seg.cwd).replace(/\\/g, '/') : stepDir.replace(/\\/g, '/') } : seg);
          }
        }
      }
    }
  }
  return out;
}

function checkTestsOutsideCi(cwd: string, loaded: LoadedContract, files: string[], scripts: Record<string, string>): DoctorFinding[] {
  if (files.length === 0) { return []; }
  const ciChecks = loaded.contract.static.filter(s => s.where.includes('ci'));
  const bunSegments: ParsedTestCmd[] = [];
  for (const s of ciChecks) {
    const reach = reachedScripts([s.cmd], scripts);
    const parsed = parseTestSegments(s.cmd, scripts, cwd);
    if (reach.opaque || parsed === null || parsed.some(p => p.runner !== 'bun')) {
      return [finding('tests-outside-ci', 'info', `CI static check ${s.id} could not be parsed as bun test: skipping coverage check to avoid false positives`)];
    }
    bunSegments.push(...parsed);
  }
  bunSegments.push(...workflowTestSegments(cwd, scripts));
  const hit = new Set(covered(files, bunSegments, cwd));
  const uncovered = files.filter(f => !hit.has(f));
  if (uncovered.length === 0) { return []; }
  const dirs = [...new Set(uncovered.map(f => (f.includes('/') ? `${f.split('/')[0]}/` : '.')))].sort();
  return [finding(
    'tests-outside-ci',
    'warn',
    `${uncovered.length} test files under ${dirs.join(', ')} never run in CI`,
    'add those paths to a static check with where: [ci] in .agents/project.yaml',
  )];
}

function isContractFile(path: string): boolean {
  return path === PROJECT_YAML || /^\.agents\/skills\/[^/]+\/evidence\.yaml$/.test(path);
}

function diffContractKeys(a: LoadedContract, b: LoadedContract): string[] {
  const left = a.contract as unknown as Record<string, unknown>;
  const right = b.contract as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter(k => canonical(left[k]) !== canonical(right[k]))
    .sort();
}

function checkContractDrift(cwd: string, loaded: LoadedContract): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  const present: { branch: string, sha: string, loaded: LoadedContract }[] = [];
  for (const b of loaded.facts.protected) {
    const sha = resolveCommit(cwd, `refs/remotes/origin/${b}`);
    if (sha === null) {
      out.push(finding('contract-drift', 'info', `origin/${b} is missing locally: fetch ${b}`, `git fetch origin ${b}`));
      continue;
    }
    try {
      present.push({ branch: b, sha, loaded: loadContract(refReader(cwd, sha), `origin/${b}`) });
    }
    catch (e) {
      if (e instanceof ContractError) {
        out.push(finding('contract-drift', 'warn', `origin/${b} (${sha.slice(0, 12)}) contract failed to load: ${e.message}`));
        continue;
      }
      throw e;
    }
  }
  if (present.length < 2) { return out; }
  const anchor = present.find(p => p.branch === loaded.facts.production) ?? present[0];
  const anchorDigest = contractDigest(anchor.loaded.contract);
  for (const other of present) {
    if (other.branch === anchor.branch) { continue; }
    if (contractDigest(other.loaded.contract) === anchorDigest) { continue; }
    const keys = diffContractKeys(anchor.loaded, other.loaded);
    const isIntegToProd = anchor.branch === loaded.facts.production && other.branch === loaded.facts.integration;
    if (isIntegToProd) {
      const integChanged = changedFiles(cwd, anchor.sha, other.sha).some(isContractFile);
      const prodChanged = changedFiles(cwd, other.sha, anchor.sha).some(isContractFile);
      if (integChanged && !prodChanged) {
        out.push(finding(
          'contract-drift',
          'info',
          `origin/${other.branch} (${other.sha.slice(0, 12)}) and origin/${anchor.branch} (${anchor.sha.slice(0, 12)}) differ on [${keys.join(', ')}] (pending promotion)`,
        ));
        continue;
      }
    }
    out.push(finding(
      'contract-drift',
      'warn',
      `PRs into ${other.branch} (${other.sha.slice(0, 12)}) and promotions into ${anchor.branch} (${anchor.sha.slice(0, 12)}) are judged by different contracts: [${keys.join(', ')}]`,
      'reconcile .agents/project.yaml and skill evidence.yaml across protected branches',
    ));
  }
  return out;
}

function checkEnvMapping(loaded: LoadedContract, host: DoctorHost | null, slug: string | null): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  const byEnv = new Map<string, string[]>();
  for (const c of loaded.contract.agentic) {
    for (const env of deployedEnvs(c)) {
      byEnv.set(env, [...(byEnv.get(env) ?? []), c.id]);
    }
  }
  const envs = [...byEnv.keys()];
  for (const env of envs) {
    if (!Object.hasOwn(loaded.facts.environments, env)) {
      out.push(finding(
        'env-mapping',
        'warn',
        `agentic check env "${env}" is not a key of environments in .agents/project.yaml`,
        `add ${env} under environments in .agents/project.yaml`,
      ));
    }
  }
  if (envs.length === 0) { return out; }
  if (host === null || slug === null) {
    out.push(finding(
      'env-mapping',
      'info',
      `skipped GitHub environment check (${slug === null ? 'origin is not a GitHub remote' : 'offline'})`,
      null,
      { network: true, skipped: true },
    ));
    return out;
  }
  const body = host.read(`repos/${slug}/environments`) as { environments?: { name?: unknown }[] } | null;
  if (body === null || !Array.isArray(body.environments)) {
    out.push(finding(
      'env-mapping',
      'info',
      `could not read GitHub environments for ${slug}: skipped`,
      null,
      { network: true, skipped: true },
    ));
    return out;
  }
  const names = new Set(body.environments.map(e => e?.name).filter((n): n is string => typeof n === 'string'));
  for (const env of envs) {
    const mapped = githubEnv(env, loaded.contract.github_environments);
    if (!names.has(mapped)) {
      const checkIds = (byEnv.get(env) ?? []).join(', ');
      out.push(finding(
        'env-mapping',
        'warn',
        `edd deployment ${checkIds} will find no deployment in ${mapped}: map it in evidence.github_environments`,
        `map ${env} in evidence.github_environments to an existing GitHub environment, or create ${mapped} on GitHub`,
        { network: true },
      ));
    }
  }
  return out;
}

function checkPrTarget(cwd: string, host: DoctorHost | null, slug: string | null): DoctorFinding[] {
  if (!existsSync(join(cwd, '.github', 'workflows', 'evidence.yml'))) { return []; }
  if (host === null || slug === null) {
    return [finding(
      'pr-target',
      'info',
      `skipped pull_request_target check (${slug === null ? 'origin is not a GitHub remote' : 'offline'})`,
      null,
      { network: true, skipped: true },
    )];
  }
  const repo = host.read(`repos/${slug}`) as { visibility?: unknown } | null;
  if (repo === null) {
    return [finding(
      'pr-target',
      'info',
      `could not read repository metadata for ${slug}: skipped`,
      null,
      { network: true, skipped: true },
    )];
  }
  const policies = repo.visibility === 'public' ? readActionsPolicies((p, a) => host.read(p, a), slug) : null;
  const verdict = pullRequestTargetVerdict(repo.visibility, policies);
  if (verdict.allowed === true) { return []; }
  if (verdict.allowed === null) {
    return [finding('pr-target', 'info', verdict.reason, null, { network: true, skipped: true })];
  }
  return [finding(
    'pr-target',
    'error',
    verdict.reason,
    `${pullRequestTargetFix(verdict, true)} Run bun run git:policy verify to check ruleset parity.`,
    { network: true },
  )];
}

function defaultBaseRef(cwd: string, production: string): { ref: string, sha: string } | null {
  const sym = git(cwd, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const symRef = sym.code === 0 ? sym.out.trim() : '';
  if (symRef.startsWith('refs/remotes/origin/')) {
    const sha = resolveCommit(cwd, symRef);
    if (sha) { return { ref: `origin/${symRef.slice('refs/remotes/origin/'.length)}`, sha }; }
  }
  const prodSha = resolveCommit(cwd, `refs/remotes/origin/${production}`);
  return prodSha ? { ref: `origin/${production}`, sha: prodSha } : null;
}

function checkSigning(cwd: string, loaded: LoadedContract, slug: string | null): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  const key = signingKey(cwd);
  if (key === null) {
    out.push(finding(
      'signing',
      'error',
      'no ssh signing key (gpg.format ssh + user.signingkey): attest cannot sign',
      'configure git config --global gpg.format ssh and user.signingkey, then run bun run edd signers',
    ));
  }
  const headSha = resolveCommit(cwd, 'HEAD');
  const entry = headSha ? signersEntry(cwd, 'HEAD') : 'absent';
  if (entry === 'symlink') {
    out.push(finding('signing', 'error', SYMLINK_REFUSED, 'git rm .agents/edd/allowed_signers && bun run edd signers'));
    return out;
  }
  if (entry === 'absent') {
    out.push(finding('signing', 'error', '.agents/edd/allowed_signers is absent at HEAD', 'run bun run edd signers and commit .agents/edd/allowed_signers on its own'));
    return out;
  }
  const headText = signersAt(cwd, 'HEAD') ?? '';
  const headKeys = signerKeys(headText);
  if (key !== null && !headKeys.includes(key.key)) {
    out.push(finding(
      'signing',
      'warn',
      `commits from this machine verify invalid (${headSha?.slice(0, 12) ?? 'HEAD'}): local signing key is not in .agents/edd/allowed_signers`,
      'bun run edd signers',
    ));
  }
  const base = defaultBaseRef(cwd, loaded.facts.production);
  const isBoilerplate = slug !== null && BOILERPLATE_REPOS.includes(slug.toLowerCase());
  const copy = base ? untouchedCopy(cwd, base.sha, slug) : untouchedCopy(cwd, 'HEAD', slug);
  if (!isBoilerplate && listsOnlyMaintainer(headText) && !copy) {
    out.push(finding(
      'signing',
      'warn',
      '.agents/edd/allowed_signers lists only the boilerplate maintainer key: seat the project signer',
      'bun run edd signers --replace',
    ));
  }
  if (base !== null && key !== null && headKeys.includes(key.key)) {
    const baseText = signersAt(cwd, base.sha);
    const baseKeys = baseText === null ? [] : signerKeys(baseText);
    if (!baseKeys.includes(key.key)) {
      out.push(finding(
        'signing',
        'info',
        `local signing key is in HEAD but not in ${base.ref} (${base.sha.slice(0, 12)}): CI reads the base, so this lands with the signers commit`,
      ));
    }
  }
  return out;
}

function checkBackMerge(cwd: string, loaded: LoadedContract): DoctorFinding[] {
  const integ = loaded.facts.integration;
  if (integ === null) { return []; }
  const prod = loaded.facts.production;
  const prodSha = resolveCommit(cwd, `refs/remotes/origin/${prod}`);
  const integSha = resolveCommit(cwd, `refs/remotes/origin/${integ}`);
  if (prodSha === null || integSha === null) { return []; }
  if (git(cwd, ['merge-base', '--is-ancestor', prodSha, integSha]).code === 0) { return []; }
  const count = rangeCount(cwd, integSha, prodSha);
  return [finding(
    'back-merge',
    'warn',
    `${prod} (${prodSha.slice(0, 12)}) has ${count} commits ${integ} (${integSha.slice(0, 12)}) lacks: back-merge before the next promotion, or edd promote refuses`,
    `git checkout ${integ} && git merge origin/${prod}`,
  )];
}

function checkEvidenceDir(cwd: string, primary: string): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  if (git(cwd, ['check-ignore', '-q', '.session/evidence/x']).code !== 0) {
    out.push(finding(
      'evidence-dir',
      'error',
      '.session/evidence/ is not gitignored: artifacts would be committed',
      'add .session/ to .gitignore',
    ));
  }
  const artifacts = join(evidenceDir(primary), 'artifacts');
  if (!existsSync(artifacts)) {
    out.push(finding(
      'evidence-dir',
      'info',
      `${artifacts} is absent`,
      'bun run edd doctor --fix',
    ));
  }
  return out;
}

function aliasMatchesTarget(linkPath: string, actualTarget: string, canonicalSkills: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') { return actualTarget === POSIX_CLAUDE_SKILLS_TARGET; }
  const resolved = isAbsolute(actualTarget) ? resolve(actualTarget) : resolve(join(linkPath, '..'), actualTarget);
  return normalize(resolved) === normalize(resolve(canonicalSkills));
}

function checkSkillsAlias(cwd: string): DoctorFinding[] {
  if (!declaredHarnesses(cwd).harnesses.includes('claude')) { return []; }
  const plan = claudeSkillsAliasPlan(cwd);
  let stats;
  try { stats = lstatSync(plan.path); }
  catch (e) {
    const code = e instanceof Error && 'code' in e ? (e as NodeJS.ErrnoException).code : undefined;
    if (code === 'ENOENT') {
      if (existsSync(join(cwd, SKILLS_ALIAS_DEFERRED_MARKER))) { return []; }
      return [finding(
        'skills-alias',
        'warn',
        `${SKILLS_ALIAS_MISSING_ERROR}: the pre-push hook refuses the push`,
        'bun run edd doctor --fix',
      )];
    }
    throw e;
  }
  const canonicalSkills = join(cwd, '.agents', 'skills');
  if (!stats.isSymbolicLink() || !aliasMatchesTarget(plan.path, readlinkSync(plan.path), canonicalSkills, process.platform)) {
    return [finding(
      'skills-alias',
      'warn',
      `${SKILLS_ALIAS_MISSING_ERROR} (invalid link at .claude/skills): the pre-push hook refuses the push`,
      'bun run edd doctor --fix',
    )];
  }
  return [];
}

function checkPrFlow(loaded: LoadedContract): DoctorFinding[] {
  const out: DoctorFinding[] = [];
  const entries = Object.entries(loaded.facts.policies);
  const allowedBranches = entries.filter(([, p]) => p.direct_push_to_protected === 'allowed').map(([b]) => b);
  const evidenceBranches = entries.filter(([, p]) => p.direct_push_to_protected === 'evidence').map(([b]) => b);
  if (allowedBranches.length > 0 || loaded.facts.policy === 'allowed') {
    out.push(finding(
      'pr-flow',
      'error',
      'EDD does not support direct push without evidence to a protected branch: use a PR flow (forbidden) or declare the solo-main exception (evidence)',
      'set git_strategy.policy.direct_push_to_protected to forbidden (PR flow) or evidence (declared solo-main exception)',
    ));
  }
  if (evidenceBranches.length > 0 || loaded.facts.policy === 'evidence') {
    const where = evidenceBranches.length > 0 ? ` (${evidenceBranches.join(', ')})` : '';
    out.push(finding(
      'pr-flow',
      'info',
      `declared solo-main exception${where}: direct push is allowed only after bun run edd gate passes`,
    ));
  }
  return out;
}

export function runDoctor(input: DoctorInput): DoctorFinding[] {
  const { cwd, primary, loaded, host, listTests } = input;
  const listPlaywright = input.listPlaywright ?? defaultListPlaywright;
  const files = testFiles(cwd);
  const scripts = readPackageScripts(cwd);
  const slug = remoteSlug(cwd);
  return [
    ...checkTestsFound(cwd, loaded, files, scripts, listTests, listPlaywright),
    ...checkTestFilesUncovered(loaded, files),
    ...checkContractShape(loaded),
    ...checkCoreCoverage(cwd, loaded),
    ...checkTestsOutsideCi(cwd, loaded, files, scripts),
    ...checkContractDrift(cwd, loaded),
    ...checkEnvMapping(loaded, host, slug),
    ...checkPrTarget(cwd, host, slug),
    ...checkSigning(cwd, loaded, slug),
    ...checkBackMerge(cwd, loaded),
    ...checkEvidenceDir(cwd, primary),
    ...checkSkillsAlias(cwd),
    ...checkPrFlow(loaded),
  ];
}

export function applyFixes(findings: DoctorFinding[], target: { cwd: string, primary: string }): { fixed: string[], failed: string[] } {
  const fixed: string[] = [];
  const failed: string[] = [];
  if (findings.some(f => f.id === 'evidence-dir' && f.severity === 'info')) {
    const artifacts = join(evidenceDir(target.primary), 'artifacts');
    mkdirSync(artifacts, { recursive: true });
    fixed.push(`created ${artifacts}`);
  }
  if (findings.some(f => f.id === 'skills-alias' && f.severity === 'warn')) {
    try {
      const alias = repairClaudeSkillsAlias(target.cwd);
      fixed.push(`Claude skills alias ${alias.status}: ${alias.path}`);
    }
    catch (e) {
      failed.push(`skills-alias: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { fixed, failed };
}

export function countFindings(findings: DoctorFinding[]): DoctorCounts {
  return {
    error: findings.filter(f => f.severity === 'error').length,
    warn: findings.filter(f => f.severity === 'warn').length,
    info: findings.filter(f => f.severity === 'info').length,
  };
}

export function doctorReport(findings: DoctorFinding[]): DoctorReport {
  return {
    schema: DOCTOR_SCHEMA,
    findings,
    counts: countFindings(findings),
  };
}

export function doctorExitCode(findings: DoctorFinding[]): number {
  const counts = countFindings(findings);
  return counts.error > 0 || counts.warn > 0 ? 1 : 0;
}

export function formatDoctor(findings: DoctorFinding[]): string {
  const lines: string[] = [];
  for (const f of findings) {
    lines.push(`${f.severity} ${f.id}: ${f.message}`);
    if (f.fix !== null) { lines.push(`  fix: ${f.fix}`); }
  }
  const c = countFindings(findings);
  lines.push(`edd doctor: ${c.error} error(s), ${c.warn} warning(s), ${c.info} info`);
  return lines.join('\n');
}
