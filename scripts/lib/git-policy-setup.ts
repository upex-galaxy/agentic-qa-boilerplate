import type { ActionsWorkflowPermissions, GitStrategy, PullRequestTargetVerdict, RefPlan, Rule, YamlEdit } from '../git-policy.ts';
import type { AgenticCheck, Extra, StaticCheck } from './edd/contract.ts';

import process from 'node:process';

import * as clack from '@clack/prompts';
import { parse as parseYaml } from 'yaml';

import {
  actionsSettingsPatch,
  allowedMergeMethods,
  branchPolicyDeclared,
  branchStrategy,
  buildRules,
  describeRules,
  detectLoosening,
  DIRECT_PUSH_VALUES,
  directPushOpen,
  directPushPolicy,
  EDD_CHECK,
  effectiveForApply,
  expectedApprovals,
  firstPullRequestNeeded,
  isManagedRuleset,
  judgeAppId,
  lineDiff,
  MERGE_MODES,
  mergeMethodWidening,
  mergesOnChecks,
  missingCheckRuns,
  missingRequiredChecks,
  planRefInclude,
  policyGroups,
  prChecksUnread,
  prHeadCheckRuns,
  protectedBranches,
  pullRequestTargetFix,
  pullRequestTargetVerdict,
  readActionsPolicies,
  refLoosening,
  repoSettingsPatch,
  requiredCheckContexts,
  resolveIntegrationId,
  RULESET_NAME,
  rulesetBody,
  rulesetIncludeOf,
  spliceKeys,
  spliceListItems,
  statusChecksManaged,
  tipCheckRuns,
} from '../git-policy.ts';
import { validateBranchPolicy } from './edd/branch-policy.ts';
import { canonical, contractShape, CORE_GATE_PATHS, defaultStatic, loadContract, PROJECT_YAML, SOURCE_FILE } from './edd/contract.ts';
import { globMatch } from './edd/depth.ts';
import { LOCAL_STRATEGIES } from './git-policy-local.ts';

export type Lang = 'es' | 'en';

export const STRATEGIES = ['solo-main', 'github-flow', 'trunk-based', 'main-integration', 'enterprise', 'gitflow', 'gitlab-flow', ...LOCAL_STRATEGIES.map(s => s.slug)];

const INTEGRATION_DEFAULT: Record<string, string> = { 'main-integration': 'staging', 'enterprise': 'staging', 'gitflow': 'develop' };
const LOCAL_EPHEMERAL = new Map(LOCAL_STRATEGIES.map(s => [s.slug, s.ephemeral_pattern]));

type Copy = Record<Lang, [label: string, day: string]>;

const STRATEGY_COPY: Record<string, Copy> = {
  'solo-main': {
    en: ['Only main', 'Everything lands straight on main. The simplest option, for one person.'],
    es: ['Solo main', 'Todo llega directo a main. La opción más simple, para una sola persona.'],
  },
  'github-flow': {
    en: ['Branch and pull request (GitHub flow)', 'Each change gets its own short branch and enters main through a pull request.'],
    es: ['Rama y pull request (GitHub flow)', 'Cada cambio va en su propia rama corta y entra a main con un pull request.'],
  },
  'trunk-based': {
    en: ['Tiny daily branches (trunk-based)', 'Very small branches that merge into main several times a day.'],
    es: ['Ramas mínimas y diarias (trunk-based)', 'Ramas muy pequeñas que se fusionan en main varias veces al día.'],
  },
  'main-integration': {
    en: ['Staging first, then main', 'Work is tried on an integration branch (staging by default) and a pull request then publishes it to main.'],
    es: ['Primero staging, después main', 'El trabajo se prueba en una rama de integración (staging por defecto) y luego un pull request lo publica en main.'],
  },
  'enterprise': {
    en: ['Staging with release branches (enterprise)', 'Daily work goes to staging, a release branch freezes each version, and urgent fixes start from main.'],
    es: ['Staging con ramas de versión (enterprise)', 'El trabajo diario va a staging, una rama release congela cada versión y los arreglos urgentes salen de main.'],
  },
  'gitflow': {
    en: ['Develop with numbered versions (Gitflow)', 'The classic model: daily work on develop, each version reaches main through a release branch and is merged back into develop.'],
    es: ['Develop con versiones numeradas (Gitflow)', 'El modelo clásico: el trabajo diario va a develop, cada versión llega a main por una rama release y vuelve a develop.'],
  },
  'gitlab-flow': {
    en: ['One branch per environment (GitLab flow)', 'Changes move from main to pre-production and then to production; each environment is a branch.'],
    es: ['Una rama por entorno (GitLab flow)', 'Los cambios pasan de main a pre-production y luego a production; cada entorno es una rama.'],
  },
  ...Object.fromEntries(LOCAL_STRATEGIES.map(s => [s.slug, s.copy])),
};

const PUSH_COPY: Record<string, Copy> = {
  evidence: {
    en: ['When the checks pass (evidence)', 'The agent pushes by itself only after the project\'s checks pass on your machine. When they fail nothing is pushed and it fixes them first. You are never asked.'],
    es: ['Cuando pasan los checks (evidence)', 'El agente sube los cambios solo cuando pasan los checks del proyecto en tu máquina. Si fallan, no sube nada y primero los arregla. Nunca te pregunta.'],
  },
  confirm: {
    en: ['Ask me every time (confirm)', 'The agent asks you before every push to a protected branch and waits for your yes.'],
    es: ['Preguntarme siempre (confirm)', 'El agente te pregunta antes de cada push a una rama protegida y espera tu sí.'],
  },
  allowed: {
    en: ['Push without asking (allowed)', 'The agent pushes straight away, with no question and no evidence gate. The fastest option, with no safety net.'],
    es: ['Subir sin preguntar (allowed)', 'El agente sube directo, sin preguntar y sin la puerta de evidencia. Lo más rápido, sin red de seguridad.'],
  },
  forbidden: {
    en: ['Never push directly (forbidden)', 'Nothing goes straight to a protected branch: every change travels through a pull request.'],
    es: ['Nunca directo (forbidden)', 'Nada va directo a una rama protegida: cada cambio viaja por un pull request.'],
  },
};

const MERGE_COPY: Record<string, Copy> = {
  'auto': {
    en: ['Automatic (auto-merge)', 'With push forbidden (the PR-flow default), GitHub requires the checks and merges the pull request by itself once they pass, edd/evidence included. With the declared evidence solo-main exception nothing on GitHub requires a check: the agent merges its own pull request once every contract check is green on it, and nobody on GitHub enforces that. Nobody approves; you read the evidence afterwards.'],
    es: ['Automático (auto-merge)', 'Con push forbidden (el flujo por defecto por PR), GitHub exige los checks y fusiona el pull request solo cuando pasan, edd/evidence incluido. Con la excepción declarada evidence en solo-main GitHub no exige ningún check: el agente fusiona su propio pull request cuando todos los checks del contrato están en verde, y nadie en GitHub lo hace cumplir. Nadie aprueba; tú lees la evidencia después.'],
  },
  'human-approves': {
    en: ['A person approves (human-approves)', 'Same as automatic, but GitHub also waits for a person\'s approval. The approver cannot be the pull request\'s author, so a one-person repository needs a second account.'],
    es: ['Una persona aprueba (human-approves)', 'Igual que automático, pero GitHub también espera la aprobación de una persona. Quien aprueba no puede ser el autor del pull request, así que un repositorio de una sola persona necesita una segunda cuenta.'],
  },
  'manual': {
    en: ['I merge by hand (manual)', 'The agent stops once the pull request is open. A person presses merge.'],
    es: ['Fusiono a mano (manual)', 'El agente se detiene al abrir el pull request. Una persona aprieta merge.'],
  },
};

export const PRESETS = ['continuous', 'semi-continuous', 'team-review'];
export const COMING_PRESETS: string[] = [];
const PRESET_CHOICES = [...PRESETS, 'custom'];

const PRESET_COPY: Record<string, Copy> = {
  'continuous': {
    en: ['Continuous (continuous)', 'Changes reach production on evidence alone: PR + Branch Ruleset with auto-merge on green, zero admin-bypass, and automatic promotion to production. Nobody approves in between.'],
    es: ['Continuo (continuous)', 'Los cambios llegan a producción solo con evidencia: PR + Branch Ruleset con auto-merge en verde, cero admin-bypass y promoción automática hasta producción. Nadie aprueba en el medio.'],
  },
  'semi-continuous': {
    en: ['Semi-Continuous (semi-continuous)', 'PRs into integration branches auto-merge on green with zero admin-bypass; promotion to production waits for 1 human approval.'],
    es: ['Semi-Continuo (semi-continuous)', 'Los PRs a ramas de integración hacen auto-merge en verde sin admin-bypass; la promoción a producción espera 1 aprobación humana.'],
  },
  'team-review': {
    en: ['Team Review (team-review)', 'Every pull request requires green checks plus 1 human approval in the Branch Ruleset, with zero admin-bypass.'],
    es: ['Revisión en Equipo (team-review)', 'Cada pull request exige checks verdes más 1 aprobación humana en el Branch Ruleset, sin admin-bypass.'],
  },
  'custom': {
    en: ['Custom: answer each question (custom)', 'The three questions below: you choose who confirms a push and how a pull request is merged. No preset is recorded.'],
    es: ['Personalizado: respondo cada pregunta (custom)', 'Las tres preguntas de abajo: eliges quién confirma un push y cómo se fusiona un pull request. No se registra ningún preset.'],
  },
};

const PRESET_NOTE: Record<Lang, string> = {
  en: 'All three presets run on PR + Branch Ruleset with zero admin-bypass.',
  es: 'Los tres presets corren con PR + Branch Ruleset y cero admin-bypass.',
};

export type ExtraPreset = Extra | 'host-rulesets';

export const EXTRA_PRESETS: Record<ExtraPreset, string> = {
  'depth': 'declare evidence.agentic, depth and human by hand (the depth preset); setup never rewrites an existing contract',
  'app-evidence': 'declare evidence.app (core) or a non-test agentic check (depth preset) by hand',
  'promote-tiers': 'setup writes a starter evidence.promote block with --extras promote-tiers (depth preset only, on a repository with an integration branch)',
  'deployments': 'with --extras deployments setup prints how to map evidence.github_environments; the names are the host\'s, so it writes none',
  'review-bot': 'set evidence.review.bot to the bot login by hand',
  'branch-policy': 'a delivery preset writes git_strategy.branch_policy when the repository has an integration branch',
  'delivery': 'a delivery preset writes git_strategy.delivery',
  'host-divergences': 'list git_strategy.policy.accepted_divergences (or admin_bypass) by hand',
  'host-rulesets': 'setup asks before it applies the plan to GitHub; bun run git:policy apply does it on its own',
};

export const SETUP_EXTRAS: ExtraPreset[] = ['promote-tiers', 'deployments'];

const PRESET_DELIVERY: Record<string, { preset: string, migrations: string, incidents: string, notify_on: string[] }> = {
  'continuous': { preset: 'continuous', migrations: 'evidence', incidents: 'agentic', notify_on: ['release', 'incident'] },
  'semi-continuous': { preset: 'semi-continuous', migrations: 'review', incidents: 'restore-only', notify_on: ['release', 'incident'] },
  'team-review': { preset: 'team-review', migrations: 'confirm', incidents: 'team', notify_on: ['release', 'incident'] },
};

const TITLES: Record<string, Record<Lang, string>> = {
  preset: { en: 'How do changes reach production? (delivery preset; {count})', es: 'Cómo llegan los cambios a producción? (preset de entrega; {count})' },
  strategy: { en: 'Which branching strategy does this repository use?', es: 'Qué estrategia de ramas usa este repositorio?' },
  push: { en: 'Who confirms a push to a protected branch?', es: 'Quién confirma un push a una rama protegida?' },
  merge: { en: 'How is a pull request merged?', es: 'Cómo se fusiona un pull request?' },
  codeowner: { en: 'Who reviews changes to the evidence gate files (their CODEOWNERS owner)?', es: 'Quién revisa los cambios a los archivos de la puerta de evidencia (su dueño en CODEOWNERS)?' },
  write: { en: 'Write these answers to .agents/project.yaml?', es: 'Escribimos estas respuestas en .agents/project.yaml?' },
  codeownersFile: { en: 'Create .github/CODEOWNERS with the lines above?', es: 'Creamos .github/CODEOWNERS con las líneas de arriba?' },
  apply: { en: 'Write this configuration to GitHub now?', es: 'Escribimos esta configuración en GitHub ahora?' },
};

export interface Choice { value: string, label: string, day: string, rec?: boolean }

export interface SetupQuestion { id: 'preset' | 'strategy' | 'push' | 'merge', title: string, choices: Choice[], default: string, collaborators?: number | null, note?: string }

export interface SetupAnswers { strategy: string, push: string, merge: string, featureMerge?: string, preset?: string, integration?: string }

export const FEATURE_MERGES = ['merge-commit', 'squash', 'rebase-merge'];

export type AskQuestion
  = | { kind: 'select', id: string, title: string, choices: Choice[], default: string }
    | { kind: 'confirm', id: string, title: string, default: boolean }
    | { kind: 'text', id: string, title: string, default: string };

export interface SetupFlags {
  strategy?: string
  push?: string
  merge?: string
  codeowner?: string
  featureMerge?: string
  preset?: string
  integration?: string
  extras?: ExtraPreset[]
  planOnly: boolean
  writePolicy: boolean
  questionsJson?: boolean
}

export interface SetupDeps {
  interactive: boolean
  lang: Lang
  ask: (q: AskQuestion) => Promise<string | boolean>
  print: (line: string) => void
  readProject: () => string | null
  writeProject: (text: string) => void
  slug: string | null
  gh: (path: string, args?: string[]) => unknown | null
  ghError?: (path: string) => string | null
  scopes: () => string[] | null
  gateReady: boolean
  codeowners: () => string | null
  writeCodeowners: (text: string) => void
  applyHost: (write: boolean) => number
  readFile?: (path: string) => string | null
  exists?: (path: string) => boolean
  listFiles?: () => string[] | null
}

function choices(copy: Record<string, Copy>, values: string[], lang: Lang, rec: string): Choice[] {
  return values.map((value) => {
    const [label, day] = copy[value]?.[lang] ?? [value, ''];
    return { value, label, day, ...(value === rec ? { rec: true } : {}) };
  });
}

export function pushValues(gateReady: boolean): string[] {
  return ['evidence', 'confirm', 'allowed', 'forbidden'].filter(v => gateReady || v !== 'evidence');
}

export function setupDefaults(gs: GitStrategy, gateReady: boolean): SetupAnswers {
  const chosen = gs.meta?.strategy_source === 'chosen';
  const push = gs.policy?.direct_push_to_protected;
  const merge = gs.policy?.merge_mode;
  return {
    strategy: STRATEGIES.includes(gs.strategy) ? gs.strategy : 'solo-main',
    push: chosen && typeof push === 'string' && pushValues(gateReady).includes(push) ? push : 'forbidden',
    merge: chosen && typeof merge === 'string' && MERGE_MODES.includes(merge) ? merge : 'auto',
  };
}

export function setupQuestions(gs: GitStrategy, lang: Lang, gateReady: boolean): SetupQuestion[] {
  const d = setupDefaults(gs, gateReady);
  return [
    { id: 'strategy', title: TITLES.strategy[lang], choices: choices(STRATEGY_COPY, STRATEGIES, lang, 'solo-main'), default: d.strategy },
    { id: 'push', title: TITLES.push[lang], choices: choices(PUSH_COPY, pushValues(gateReady), lang, 'forbidden'), default: d.push },
    { id: 'merge', title: TITLES.merge[lang], choices: choices(MERGE_COPY, MERGE_MODES, lang, 'auto'), default: d.merge },
  ];
}

function collaboratorText(lang: Lang, slug: string | null, n: number | null): string {
  if (n === null || slug === null) { return lang === 'es' ? 'colaboradores en GitHub: no legibles' : 'GitHub collaborators: not readable'; }
  const count = n >= 100 ? (lang === 'es' ? '100 o más' : '100 or more') : String(n);
  return lang === 'es' ? `colaboradores en GitHub de ${slug}: ${count}` : `GitHub collaborators on ${slug}: ${count}`;
}

export function collaboratorCount(deps: Pick<SetupDeps, 'gh' | 'slug'>): number | null {
  if (deps.slug === null) { return null; }
  const list = deps.gh(`repos/${deps.slug}/collaborators?per_page=100`);
  return Array.isArray(list) ? list.length : null;
}

export function presetOffered(gs: GitStrategy): boolean {
  const delivery = (gs as { delivery?: unknown }).delivery;
  return gs.meta?.strategy_source !== 'chosen' && (delivery === null || delivery === undefined);
}

export function presetQuestion(lang: Lang, slug: string | null, collaborators: number | null): SetupQuestion {
  const count = collaboratorText(lang, slug, collaborators);
  return {
    id: 'preset',
    title: TITLES.preset[lang].replace('{count}', count),
    choices: choices(PRESET_COPY, PRESET_CHOICES, lang, 'continuous'),
    default: 'continuous',
    collaborators: slug === null ? null : collaborators,
    note: `${PRESET_NOTE[lang]} ${count.charAt(0).toUpperCase()}${count.slice(1)}.`,
  };
}

export function presetChain(gs: GitStrategy): string[] {
  const all = protectedBranches(gs);
  const prod = typeof gs.branches?.production === 'string' && gs.branches.production.length > 0 ? gs.branches.production : 'main';
  const integ = gs.branches?.integration;
  const start = typeof integ === 'string' && integ !== prod && all.includes(integ) ? [integ] : [];
  return [...start, ...all.filter(b => b !== prod && !start.includes(b)), prod];
}

function presetShape(gs: GitStrategy, strategy: string): string[] {
  return presetChain(withAnswers(gs, { strategy, push: 'forbidden', merge: 'auto' }));
}

export function presetPolicy(_gs: GitStrategy, _strategy: string, preset: string = 'continuous'): { push: string, merge: string } {
  if (preset === 'semi-continuous' || preset === 'team-review') {
    return { push: 'forbidden', merge: 'human-approves' };
  }
  return { push: 'forbidden', merge: 'auto' };
}

function presetBranchMap(gs: GitStrategy, preset: string): Record<string, Record<string, unknown>> | null {
  const chain = presetChain(gs);
  if (chain.length < 2) { return null; }
  const ffOnly = gs.decisions?.promote_method === 'ff-only';
  const prod = chain[chain.length - 1];
  return Object.fromEntries(chain.map((b, i) => {
    const feeds = chain[i + 1] ?? null;
    const isProd = feeds === null;
    const needsApproval = preset === 'team-review' || (preset === 'semi-continuous' && isProd);
    const base = {
      direct_push_to_protected: 'forbidden',
      merge_mode: needsApproval ? 'human-approves' : 'auto',
      require_pr_reviews: needsApproval ? 1 : 0,
    };
    if (feeds === null) { return [b, { ...base, feeds: null }]; }
    const promote = preset === 'continuous' || (preset === 'semi-continuous' && feeds !== prod) ? 'continuous' : 'on-demand';
    return [b, { ...base, feeds, promote, ...(ffOnly && feeds === prod ? { promote_method: 'merge-commit' } : {}) }];
  }));
}

function flowValue(v: unknown): string {
  if (Array.isArray(v)) { return `[${v.map(flowValue).join(', ')}]`; }
  if (v !== null && typeof v === 'object') { return `{ ${Object.entries(v).map(([k, x]) => `${k}: ${flowValue(x)}`).join(', ')} }`; }
  return v === null ? 'null' : String(v);
}

export const CONTINUOUS_DEPLOYMENT_WARNING = 'Continuous promotes on a deployment: the starter check promote-regression runs against staging, so edd promote stays blocked until the candidate has a successful GitHub deployment in staging (or in the GitHub environment evidence.github_environments maps staging to). Vercel names its GitHub environments Preview and Production: map them in .agents/project.yaml with evidence.github_environments: { staging: Preview, production: Production }.';

export const DEPLOYMENTS_NOTE = 'deployments: a promotion or post-deploy check of an env looks for a GitHub deployment in the GitHub environment of the same name. When the host names them differently, map them by hand in .agents/project.yaml, e.g. evidence.github_environments: { staging: Preview, production: Production } for Vercel. Setup writes no mapping.';

export const PROMOTE_NEEDS_CHAIN = 'promote-tiers needs an integration branch that feeds production, and this repository has one protected branch, so no starter evidence.promote block was written.';

export function defaultExtras(preset: string | undefined, next: GitStrategy): ExtraPreset[] {
  if (!preset || !PRESETS.includes(preset)) { return []; }
  return presetChain(next).length > 1 ? ['delivery', 'branch-policy'] : ['delivery'];
}

export const SCHEMA_YAML = '.agents/project.schema.yaml';
export const APP_DIRS = ['app', 'src', 'components', 'lib', 'pages', 'server', 'tests'];
export const CORE_TEST_CMD = 'bun test --reporter=junit --reporter-outfile={out}/junit.xml';

export function evidenceUnchosen(doc: Record<string, unknown> | null, schemaText: string | null): boolean {
  const ev = doc?.evidence;
  if (ev === undefined || ev === null) { return true; }
  if (schemaText === null) { return false; }
  let schema: unknown;
  try { schema = parseYaml(schemaText); }
  catch { return false; }
  const shipped = (schema as { evidence?: unknown } | null)?.evidence;
  return shipped !== undefined && shipped !== null && canonical(ev) === canonical(shipped);
}

/**
 * Paths the starter test evidence always covers when the project chose
 * Supabase (`stack.database.provider: supabase`): the session middleware and the
 * migration files. Opt-in, never a default: a project on another database or
 * none has no `supabase/` folder to watch (owner decision D4, 2026-12-17).
 */
export const CORE_ALWAYS_PATHS = ['middleware.ts', 'supabase/migrations/**'];

export function supabaseChosen(projectYaml: string | null): boolean {
  if (projectYaml === null) { return false; }
  try {
    const doc = parseYaml(projectYaml) as { stack?: { database?: { provider?: unknown } } } | null;
    return doc?.stack?.database?.provider === 'supabase';
  }
  catch { return false; }
}

export const ROOT_SOURCE_GLOB = '*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}';

export function coreTestPaths(files: string[] | null, supabase = false): string[] {
  const keys = new Set<string>([ROOT_SOURCE_GLOB, ...APP_DIRS.map(d => `${d}/**`)]);
  for (const f of files ?? []) {
    if (!SOURCE_FILE.test(f) || CORE_GATE_PATHS.some(g => globMatch(g, f)) || globMatch(ROOT_SOURCE_GLOB, f)) { continue; }
    const parts = f.split('/');
    if (parts.length === 1) { keys.add(f); }
    else if (parts[0]?.startsWith('.') && parts.length > 2) { keys.add(`${parts[0]}/${parts[1]}/**`); }
    else { keys.add(`${parts[0]}/**`); }
  }
  const derived = [...keys].sort();
  const probe = (p: string): string => p.replace(/\*\*$/, 'x.sql');
  return supabase ? [...derived, ...CORE_ALWAYS_PATHS.filter(p => !derived.some(k => globMatch(k, probe(p))))] : derived;
}

function yamlScalar(s: string): string {
  return /^[\w./][\w .:/@=+-]*$/.test(s) && !s.includes(': ') && !s.endsWith(':') ? s : `'${s.replaceAll('\'', '\'\'')}'`;
}

function declaredStatic(text: string | null): StaticCheck[] | null {
  let doc: unknown;
  try { doc = text === null ? null : parseYaml(text); }
  catch { return null; }
  const list = (doc as { evidence?: { static?: unknown } } | null)?.evidence?.static;
  if (!Array.isArray(list)) { return null; }
  return list.flatMap((e) => {
    const c = e as { id?: unknown, cmd?: unknown, where?: unknown } | null;
    if (typeof c?.id !== 'string' || typeof c.cmd !== 'string') { return []; }
    return [{ id: c.id, cmd: c.cmd, where: Array.isArray(c.where) ? c.where.filter((w): w is string => typeof w === 'string') : [] }];
  });
}

export function coreEvidenceBlock(deps: Pick<SetupDeps, 'readFile' | 'listFiles'>, text: string | null = null): string {
  const read = (path: string): string | null => (path === PROJECT_YAML && text !== null ? text : deps.readFile?.(path) ?? null);
  let current: { static: StaticCheck[], agentic: AgenticCheck[] } | null = null;
  try { current = loadContract(read, PROJECT_YAML).contract; }
  catch { current = null; }
  const statics = (current?.static ?? declaredStatic(text) ?? defaultStatic(read)).map(c => `    - { id: ${yamlScalar(c.id)}, cmd: ${yamlScalar(c.cmd)}, where: [${c.where.join(', ')}] }`);
  const paths = coreTestPaths(deps.listFiles?.() ?? null, supabaseChosen(read(PROJECT_YAML)));
  const pathLines = (list: string[]): string[] => ['      paths:', ...list.map(p => `        - ${yamlScalar(p)}`)];
  const playwright = (current?.agentic ?? []).filter(c => c.kind === 'test-run' && c.tool === 'playwright' && typeof c.cmd === 'string' && c.id !== 'app-tests');
  return [
    'evidence:',
    ...(statics.length > 0 ? ['  static:', ...statics] : ['  static: []']),
    '  tests:',
    '    - id: app-tests',
    '      tool: bun',
    `      cmd: ${CORE_TEST_CMD}`,
    ...pathLines(paths),
    ...playwright.flatMap(c => [
      `    - id: ${yamlScalar(c.id)}`,
      '      tool: playwright',
      `      cmd: ${yamlScalar(c.cmd ?? '')}`,
      `      envs: [${c.envs.join(', ')}]`,
      ...(c.ci_env !== undefined ? [`      ci_env: ${yamlScalar(c.ci_env)}`] : []),
      ...(c.allow_empty === true ? ['      allow_empty: true'] : []),
      ...pathLines(c.paths !== undefined && c.paths.length > 0 ? c.paths : paths),
    ]),
  ].join('\n');
}

export function replaceEvidenceBlock(text: string, block: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex(l => l.startsWith('evidence:'));
  let out: string;
  if (start === -1) {
    out = `${text.replace(/\n*$/, '')}\n\n${block}\n`;
  }
  else {
    let end = start + 1;
    while (end < lines.length && !/^\S/.test(lines[end] ?? '')) { end++; }
    while (end > start + 1 && (lines[end - 1] ?? '').trim() === '') { end--; }
    out = [...lines.slice(0, start), ...block.split('\n'), ...lines.slice(end)].join('\n');
  }
  const before = parseYaml(text) as Record<string, unknown> | null;
  const after = parseYaml(out) as Record<string, unknown> | null;
  const rest = (d: Record<string, unknown> | null): string => canonical(Object.fromEntries(Object.entries(d ?? {}).filter(([k]) => k !== 'evidence')));
  if (rest(before) !== rest(after) || canonical(after?.evidence) !== canonical((parseYaml(block) as { evidence?: unknown }).evidence)) {
    throw new Error('the core evidence block does not parse back in place');
  }
  return out;
}

export interface PresetStarter { edits: YamlEdit[], items: string[], note: string | null }

export function starterPromote(doc: unknown): PresetStarter {
  const ev = (doc as { evidence?: unknown } | null)?.evidence;
  if (ev === null || typeof ev !== 'object' || Array.isArray(ev)) {
    return { edits: [], items: [], note: 'No evidence: block in .agents/project.yaml, so no starter evidence.promote block was written: edd promote then waits only for the required checks.' };
  }
  if (isCore(ev)) {
    return { edits: [], items: [], note: 'promote-tiers is read by the depth preset only, and this evidence contract is core (evidence.tests), so no starter evidence.promote block was written.' };
  }
  const block = ev as { promote?: unknown, agentic?: unknown, static?: unknown };
  if (block.promote !== undefined && block.promote !== null) { return { edits: [], items: [], note: null }; }
  const have = new Set((Array.isArray(block.agentic) ? block.agentic : []).map(a => (a as { id?: unknown } | null)?.id));
  const unit = (Array.isArray(block.static) ? block.static : []).find(c => (c as { id?: unknown } | null)?.id === 'unit') as { cmd?: unknown } | undefined;
  const quoted = (s: string): string => (s.includes('\'') && !s.includes('"') ? JSON.stringify(s) : `'${s.replaceAll('\'', '\'\'')}'`);
  const cmd = typeof unit?.cmd === 'string' && unit.cmd.trim().length > 0 ? `, cmd: ${quoted(unit.cmd)}` : '';
  const items = [
    ['promote-regression', `{ id: promote-regression, kind: test-run, tool: bun, envs: [staging], min_depth: deep, stage: [promote]${cmd} }`],
    ['promote-smoke', '{ id: promote-smoke, kind: smoke, envs: [production], min_depth: light, stage: [post-deploy] }'],
  ].filter(([id]) => !have.has(id)).map(([, item]) => item ?? '');
  return {
    edits: [{ path: ['evidence', 'promote'], value: '{ regression_at: deep, unmatched: regression, labels: [\'edd:regression\'], regression: [promote-regression], smoke: [promote-smoke] }' }],
    items,
    note: null,
  };
}

const PUSH_RANK: Record<string, number> = { allowed: 0, evidence: 1, confirm: 2, forbidden: 3 };

export function presetLoosening(before: GitStrategy, after: GitStrategy): string[] {
  const why = '(the preset lowers what .agents/project.yaml declared)';
  const rank = (p: string): number => (Object.hasOwn(PUSH_RANK, p) ? PUSH_RANK[p] : 3);
  const approvals = (g: GitStrategy): number => (directPushOpen(directPushPolicy(g)) ? 0 : expectedApprovals(g));
  const had = protectedBranches(before);
  const out: string[] = [];
  for (const b of protectedBranches(after).filter(x => had.includes(x))) {
    const was = effectiveForApply(branchStrategy(before, b));
    const now = effectiveForApply(branchStrategy(after, b));
    if (rank(directPushPolicy(now)) < rank(directPushPolicy(was))) { out.push(`${b}: direct push ${directPushPolicy(was)} -> ${directPushPolicy(now)} ${why}`); }
    else if (approvals(now) < approvals(was)) { out.push(`${b}: approvals ${approvals(was)} -> ${approvals(now)} ${why}`); }
    if (statusChecksManaged(was) && !statusChecksManaged(now)) { out.push(`${b}: required checks managed -> not managed ${why}`); }
  }
  return out;
}

function contractProblem(text: string, deps: SetupDeps): string | null {
  try {
    loadContract(p => (p === PROJECT_YAML ? text : deps.readFile?.(p) ?? null), PROJECT_YAML);
    return null;
  }
  catch (e) { return (e as Error).message; }
}

export function parseSetupFlags(argv: string[]): SetupFlags | { error: string } {
  const flags: SetupFlags = { planOnly: false, writePolicy: false };
  const valued = { '--strategy': 'strategy', '--push': 'push', '--merge': 'merge', '--codeowner': 'codeowner', '--feature-merge': 'featureMerge', '--preset': 'preset', '--integration': 'integration' } as const;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--plan-only') { flags.planOnly = true; }
    else if (arg === '--write-policy') { flags.writePolicy = true; }
    else if (arg === '--questions-json') { flags.questionsJson = true; }
    else if (arg === '--extras') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) { return { error: '--extras needs a value: a comma list such as promote-tiers,deployments' }; }
      const extras = parseExtras(value);
      if ('error' in extras) { return extras; }
      flags.extras = extras.list;
      i++;
    }
    else if (arg in valued) {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) { return { error: `${arg} needs a value` }; }
      flags[valued[arg as keyof typeof valued]] = value;
      i++;
    }
    else { return { error: `unknown setup flag: ${arg}` }; }
  }
  if (flags.strategy !== undefined && !STRATEGIES.includes(flags.strategy)) {
    return { error: `--strategy must be one of ${STRATEGIES.join(', ')}` };
  }
  if (flags.push !== undefined && !DIRECT_PUSH_VALUES.includes(flags.push)) {
    return { error: `--push must be one of ${DIRECT_PUSH_VALUES.join(', ')}` };
  }
  if (flags.merge !== undefined && !MERGE_MODES.includes(flags.merge)) {
    return { error: `--merge must be one of ${MERGE_MODES.join(', ')}` };
  }
  if (flags.featureMerge !== undefined && !FEATURE_MERGES.includes(flags.featureMerge)) {
    return { error: `--feature-merge must be one of ${FEATURE_MERGES.join(', ')}` };
  }
  if (flags.integration !== undefined && !isBranchName(flags.integration)) {
    return { error: `--integration ${flags.integration} is not a branch name git accepts` };
  }
  if (flags.codeowner !== undefined && normalizeOwner(flags.codeowner) === null) {
    return { error: '--codeowner must be a GitHub login, @org/team or an email' };
  }
  if (flags.preset !== undefined) {
    if (COMING_PRESETS.includes(flags.preset)) { return { error: `--preset ${flags.preset} is coming in a later version and is not selectable yet; available: ${PRESETS.join(', ')}` }; }
    if (!PRESETS.includes(flags.preset)) { return { error: `--preset must be one of ${PRESETS.join(', ')}` }; }
    if (flags.push !== undefined || flags.merge !== undefined) { return { error: '--preset sets the push and merge answers itself: drop --push and --merge, or leave --preset out' }; }
  }
  return flags;
}

export function parseExtras(value: string): { list: ExtraPreset[] } | { error: string } {
  const names = [...new Set(value.split(',').map(n => n.trim()).filter(n => n.length > 0))];
  if (names.length === 0) { return { error: '--extras needs at least one extra name' }; }
  for (const name of names) {
    if (!Object.hasOwn(EXTRA_PRESETS, name)) { return { error: `--extras: ${name} is not an extra; extras: ${Object.keys(EXTRA_PRESETS).join(', ')}` }; }
    if (!SETUP_EXTRAS.includes(name as ExtraPreset)) { return { error: `--extras ${name}: setup does not write it; ${EXTRA_PRESETS[name as ExtraPreset]}. Setup writes: ${SETUP_EXTRAS.join(', ')}` }; }
  }
  return { list: names as ExtraPreset[] };
}

function isBranchName(name: string): boolean {
  return name !== 'HEAD' && /^[\w./-]+$/.test(name)
    && !/^[-/.]|[/.]$|\.\.|\/\/|\/\.|\.lock$|\.lock\//.test(name);
}

const NO_INTEGRATION = new Set(['solo-main', 'github-flow', 'trunk-based']);

export function integrationProblem(gs: GitStrategy, a: SetupAnswers): string | null {
  if (a.integration === undefined) { return null; }
  if (NO_INTEGRATION.has(a.strategy)) { return `--integration: strategy ${a.strategy} has no integration branch; choose a strategy that has one, or drop --integration.`; }
  const production = withAnswers(gs, { ...a, integration: undefined }).branches.production;
  if (a.integration === production) { return `--integration ${a.integration} is the production branch; name a different branch.`; }
  const old = gs.branches?.integration ?? null;
  const map = (gs as GitStrategy & { branch_policy?: unknown }).branch_policy;
  if (old !== null && old !== a.integration && map !== null && typeof map === 'object') {
    const named = Object.entries(map as Record<string, unknown>).some(([b, entry]) => b === old || (entry as { feeds?: unknown } | null)?.feeds === old);
    if (named) { return `--integration ${a.integration}: git_strategy.branch_policy still names ${old}; rename it to ${a.integration} there (keys and feeds), then re-run.`; }
  }
  return null;
}

export function normalizeOwner(raw: string): string | null {
  const v = raw.trim();
  if (/^[^\s@]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(v)) { return v; }
  const m = /^@?([A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\/[\w.-]+)?)$/i.exec(v);
  return m ? `@${m[1]}` : null;
}

export function withAnswers(gs: GitStrategy, a: SetupAnswers): GitStrategy {
  const integration = a.integration ?? gs.branches?.integration ?? INTEGRATION_DEFAULT[a.strategy] ?? null;
  const ephemeral = gs.branches?.ephemeral_pattern ?? LOCAL_EPHEMERAL.get(a.strategy) ?? null;
  const reviews = gs.policy?.require_pr_reviews ?? null;
  const declaredProd = gs.branches?.production ?? null;
  const prodChosen = gs.meta?.strategy_source === 'chosen' && gs.strategy === 'gitlab-flow';
  const production = a.strategy === 'gitlab-flow' && !prodChosen && (declaredProd === null || declaredProd === 'main') ? 'production' : declaredProd ?? 'main';
  const ownMerge = gs.decisions?.feature_merge;
  const featureMerge = a.featureMerge ?? (FEATURE_MERGES.includes(ownMerge ?? '') ? ownMerge : 'merge-commit');
  const next: GitStrategy = {
    ...gs,
    strategy: a.strategy,
    branches: { production, integration, ephemeral_pattern: ephemeral },
    decisions: { ...gs.decisions, feature_merge: featureMerge ?? 'merge-commit' },
    policy: {
      ...gs.policy,
      direct_push_to_protected: a.push,
      merge_mode: a.merge,
      require_pr_reviews: a.merge === 'human-approves' ? Math.max(1, reviews ?? 1) : reviews,
    },
    meta: { ...gs.meta, strategy_source: 'chosen' },
  };
  const shaped = { ...next, protected: protectedBranches(next) };
  if (!a.preset || !PRESETS.includes(a.preset)) { return shaped; }
  const map = presetBranchMap(shaped, a.preset);
  const delivery = PRESET_DELIVERY[a.preset];
  const reviewsForPreset = a.preset === 'continuous' ? 0 : 1;
  return {
    ...shaped,
    policy: { ...shaped.policy, admin_bypass: false, require_pr_reviews: reviewsForPreset },
    delivery: { ...delivery },
    ...(map ? { branch_policy: map } : {}),
  } as GitStrategy;
}

function sameList(a: unknown, b: string[]): boolean {
  return Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);
}

const SHIPPED_NOTES = [
  'DEFAULT, not a decision',
  'The template ships `forbidden`: meta.strategy_source is `inherited`',
  'The template ships `evidence`: meta.strategy_source is `inherited`',
  'Ships `confirm` because meta.strategy_source is `inherited`',
];
const SHIPPED_NOTE = new RegExp(SHIPPED_NOTES.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));

function refreshShippedNote(comment: string): string {
  if (!SHIPPED_NOTE.test(comment)) { return comment; }
  const choices = /One of: [^.]*/.exec(comment)?.[0] ?? /^\s*#\s?([^.]*\|[^.]*)/.exec(comment)?.[1];
  return choices ? ` # ${choices.trim()}` : '';
}

export function setupEdits(gs: GitStrategy, a: SetupAnswers): YamlEdit[] {
  const next = withAnswers(gs, a);
  const edits: YamlEdit[] = [];
  const at = (path: string[], value: string): void => { edits.push({ path: ['git_strategy', ...path], value }); };
  const becomesChosen = gs.meta?.strategy_source !== 'chosen';
  if (gs.strategy !== next.strategy || becomesChosen) { edits.push({ path: ['git_strategy', 'strategy'], value: next.strategy, refreshComment: refreshShippedNote }); }
  if ((gs.branches?.production ?? null) !== next.branches.production) { at(['branches', 'production'], String(next.branches.production)); }
  if (gs.decisions && typeof gs.decisions === 'object' && gs.decisions.feature_merge !== next.decisions.feature_merge) { at(['decisions', 'feature_merge'], next.decisions.feature_merge); }
  if ((gs.branches?.integration ?? null) !== next.branches.integration) { at(['branches', 'integration'], String(next.branches.integration)); }
  if ((gs.branches?.ephemeral_pattern ?? null) !== next.branches.ephemeral_pattern) { at(['branches', 'ephemeral_pattern'], JSON.stringify(next.branches.ephemeral_pattern)); }
  if (!sameList(gs.protected, next.protected)) { at(['protected'], `[${next.protected.join(', ')}]`); }
  if (gs.policy?.direct_push_to_protected !== a.push || (becomesChosen && typeof gs.policy?.direct_push_to_protected === 'string')) {
    edits.push({ path: ['git_strategy', 'policy', 'direct_push_to_protected'], value: a.push, refreshComment: refreshShippedNote });
  }
  if (gs.policy?.merge_mode !== a.merge) { at(['policy', 'merge_mode'], a.merge); }
  if (gs.policy?.admin_bypass !== next.policy.admin_bypass) { at(['policy', 'admin_bypass'], String(next.policy.admin_bypass)); }
  if ((gs.policy?.require_pr_reviews ?? null) !== next.policy.require_pr_reviews) { at(['policy', 'require_pr_reviews'], String(next.policy.require_pr_reviews)); }
  if (gs.meta?.strategy_source !== 'chosen') { at(['meta', 'strategy_source'], 'chosen'); }
  if (a.preset) {
    const wanted = next as GitStrategy & { delivery?: unknown, branch_policy?: Record<string, unknown> };
    const had = gs as GitStrategy & { delivery?: unknown, branch_policy?: unknown };
    if (!Bun.deepEquals(had.delivery, wanted.delivery)) { edits.push({ path: ['git_strategy', 'delivery'], value: flowValue(wanted.delivery), create: true }); }
    const map = had.branch_policy !== null && typeof had.branch_policy === 'object' ? had.branch_policy as Record<string, unknown> : {};
    for (const [b, entry] of Object.entries(wanted.branch_policy ?? {})) {
      if (!Bun.deepEquals(map[b], entry)) { edits.push({ path: ['git_strategy', 'branch_policy', b], value: flowValue(entry), create: true }); }
    }
  }
  return edits;
}

function globList(v: unknown): string[] | null {
  return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && p.length > 0) : null;
}

function isCore(ev: unknown): boolean {
  try { return contractShape(ev) === 'core'; }
  catch { return false; }
}

export function gatePaths(doc: unknown): string[] {
  const ev = (doc as { evidence?: { gate_paths?: unknown, human?: { paths?: unknown } } } | null)?.evidence;
  if (ev === null || typeof ev !== 'object') { return []; }
  return globList(ev.gate_paths) ?? globList(ev.human?.paths) ?? (isCore(ev) ? [...CORE_GATE_PATHS] : []);
}

export function codeownersLines(paths: string[], owner: string): string[] {
  return paths.map(p => `${p.startsWith('/') ? p : `/${p}`} ${owner}`);
}

export function missingCodeownersLines(existing: string | null, lines: string[]): string[] {
  const have = new Set((existing ?? '').split('\n').map(l => l.trim().split(/\s+/)[0]).filter(Boolean));
  return lines.filter(l => !have.has(l.split(' ')[0]));
}

interface RepoView {
  permissions?: { admin?: boolean, push?: boolean }
  owner?: { login?: string, type?: string }
  visibility?: string
  allow_auto_merge?: boolean
  allow_merge_commit?: boolean
  allow_squash_merge?: boolean
  allow_rebase_merge?: boolean
}

export interface HostState {
  repo: RepoView | null
  login: string | null
  scopes: string[] | null
  checkRuns: unknown | null
  prCheckRuns?: unknown | null
  pullRequestTarget?: { allowed: boolean | null, reason: string, kind?: PullRequestTargetVerdict['kind'] } | null
  actions: ActionsWorkflowPermissions | null
  orgActionsReadable: boolean | null
  rulesetId: number | null
  rulesetIds?: Record<string, number>
  rulesetRules: Rule[]
  rulesetInclude: string[] | null
  branchRules: Record<string, Rule[]>
  orgRulesets?: number
  rulesetsGated?: boolean
  judgeAppId?: number | null
}

export interface Preflight {
  reachable: boolean
  admin: boolean
  permission: string
  blockers: string[]
  token: string[]
  notes: string[]
  integrationId: number | null
  judgeAppId: number | null
}

export const RULESETS_GATED = 'this GitHub plan does not allow rulesets on this repository (HTTP 403): a private repository needs GitHub Pro, Team or Enterprise. Make the repository public or upgrade the plan; auto-merge is not available either';

export function isPlanGate(error: string | null): boolean {
  return error !== null && /HTTP 403/.test(error) && /upgrade to github|make this repository public/i.test(error);
}

export function assessPreflight(gs: GitStrategy, contexts: string[], host: HostState): Preflight {
  const blockers: string[] = [];
  const token: string[] = [];
  const notes: string[] = [];
  if (host.repo === null) {
    return { reachable: false, admin: false, permission: 'unknown', blockers: ['the repository could not be read with gh api (no gh binary, no auth, or no network)'], token, notes, integrationId: null, judgeAppId: null };
  }
  const admin = host.repo.permissions?.admin === true;
  const permission = admin ? 'admin' : host.repo.permissions?.push === true ? 'write' : host.repo.permissions ? 'read' : 'unknown';

  if (host.scopes === null) {
    notes.push('token scopes are not readable (a fine-grained or app token): it needs "Administration: write" on this repository to change rulesets and settings');
  }
  else if (!host.scopes.includes('repo') && !(host.repo.visibility === 'public' && host.scopes.includes('public_repo'))) {
    token.push(`the gh token lacks the repo scope (has: ${host.scopes.join(', ') || 'none'}); run: gh auth refresh -s repo`);
  }

  if (host.rulesetsGated) { blockers.push(RULESETS_GATED); }

  let integrationId: number | null = null;
  if (statusChecksManaged(gs)) {
    const tips = protectedBranches(gs).join(' or ');
    integrationId = resolveIntegrationId(host.checkRuns);
    if (integrationId === null) {
      blockers.push(`no GitHub Actions check run exists on ${tips} yet, so the GitHub Actions app id (integration_id) cannot be read; run any GitHub Actions workflow on ${tips} once`);
    }
    const missing = missingRequiredChecks(contexts, host.checkRuns, host.prCheckRuns ?? null, host.judgeAppId ?? null);
    if (missing.tip.length > 0) {
      blockers.push(`these required checks have never reported on ${tips}: ${missing.tip.join(', ')}; a required check that never reports blocks every merge, so run those CI jobs on ${tips} first`);
    }
    if (missing.pr.length > 0) {
      blockers.push(missing.prUnread ? prChecksUnread(protectedBranches(gs)) : firstPullRequestNeeded(protectedBranches(gs)));
    }
    if (host.pullRequestTarget?.allowed === false) {
      blockers.push(host.pullRequestTarget.kind === undefined || host.pullRequestTarget.kind === 'missing'
        ? `${EDD_CHECK} would never report: ${host.pullRequestTarget.reason}; bun run git:policy apply --yes creates the Actions policy that allows it (an active policy for .github/workflows/evidence.yml that restricts events to pull_request_target)`
        : `${EDD_CHECK} would never report: ${host.pullRequestTarget.reason}; ${pullRequestTargetFix(host.pullRequestTarget as PullRequestTargetVerdict)}`);
    }
    if (host.repo.owner?.type === 'User' && directPushOpen(gs.policy?.direct_push_to_protected ?? 'forbidden')) {
      blockers.push('a user-owned repository has no ruleset bypass list, so a required check on a branch that takes direct pushes would refuse every direct push; move the repository to an organization, or choose forbidden or manual');
    }
  }

  if (host.pullRequestTarget && host.pullRequestTarget.allowed !== true && !(statusChecksManaged(gs) && host.pullRequestTarget.allowed === false)) {
    notes.push(`pull_request_target for .github/workflows/evidence.yml: ${host.pullRequestTarget.reason}`);
  }

  if (actionsSettingsPatch(gs)) {
    if (host.actions === null) {
      notes.push('"Allow GitHub Actions to create and approve pull requests" is not readable by this account (an admin reads it)');
    }
    else if (host.actions.can_approve_pull_request_reviews === true) {
      notes.push('"Allow GitHub Actions to create and approve pull requests" is ON today; the plan turns it off');
    }
    if (host.repo.owner?.type === 'Organization' && host.orgActionsReadable === false) {
      notes.push('the organization\'s Actions setting is not readable (needs admin:org); if the organization locks it, turning the switch off fails with 409 and an organization owner must change it');
    }
  }
  if ((host.orgRulesets ?? 0) > 0) {
    notes.push(`${host.orgRulesets} organization-level ruleset(s) also apply to this repository; they stack on top of this plan and cannot be changed from here`);
  }
  return { reachable: true, admin, permission, blockers, token, notes, integrationId, judgeAppId: host.judgeAppId ?? null };
}

export interface SetupGroup { name: string, branches: string[], rules: Rule[], id: number | null }

export interface SetupPlan {
  groups?: SetupGroup[]
  branches: string[]
  refs: RefPlan
  contexts: string[]
  rules: Rule[]
  body: Record<string, unknown>
  repoPatch: Record<string, boolean>
  actionsPatch: { can_approve_pull_request_reviews: false } | null
  loosenings: string[]
  codeowners: string[]
  judgeApp?: number | null
}

export function derivePlan(gs: GitStrategy, slug: string | null, contexts: string[], codeowners: boolean, host: HostState | null, integrationId: number | null, codeownerLines: string[], judgeApp: number | null = null): SetupPlan {
  const branches = protectedBranches(gs);
  const existing = host?.rulesetId !== null && host?.rulesetId !== undefined;
  const grouped = branchPolicyDeclared(gs)
    ? policyGroups(gs).map((g) => {
        const own = g.name === RULESET_NAME;
        const eff = effectiveForApply(g.gs);
        const rules = buildRules(eff, codeowners, own ? host?.rulesetRules ?? [] : [], contexts, integrationId, judgeApp);
        return { name: g.name, branches: g.branches, rules, eff, id: own ? host?.rulesetId ?? null : host?.rulesetIds?.[g.name] ?? null };
      })
    : null;
  const main = grouped?.find(g => g.name === RULESET_NAME) ?? null;
  const rules = main ? main.rules : buildRules(gs, codeowners, host?.rulesetRules ?? [], contexts, integrationId, judgeApp);
  const repoPatch = (grouped ? Object.assign({}, ...grouped.map(g => repoSettingsPatch(g.eff, g.rules))) : repoSettingsPatch(gs, rules)) as Record<string, boolean>;
  const loosenings: string[] = [];
  const moved = main ? branches.filter(b => !main.branches.includes(b)).map(b => `refs/heads/${b}`) : [];
  const hostInclude = existing ? host.rulesetInclude : [];
  const refs = planRefInclude(main ? main.branches : branches, (hostInclude ?? []).filter(r => !moved.includes(r)), false);
  const rulesOf = (b: string): Rule[] => grouped?.find(g => g.branches.includes(b))?.rules ?? rules;
  if (host) {
    for (const b of branches) { loosenings.push(...detectLoosening(host.branchRules[b] ?? [], rulesOf(b), slug ?? '', b)); }
    if (hostInclude === null) { loosenings.push(`ruleset ${RULESET_NAME}: its branch list (conditions.ref_name.include) could not be read, so writing it could drop a ref the host protects`); }
    loosenings.push(...refLoosening(refs));
    loosenings.push(...mergeMethodWidening(repoPatch, host.repo));
  }
  return {
    ...(grouped ? { groups: grouped.map(g => ({ name: g.name, branches: g.branches, rules: g.rules, id: g.id })) } : {}),
    branches,
    refs,
    contexts,
    rules,
    body: rulesetBody(main ? main.eff : gs, refs.include, rules, existing),
    repoPatch,
    actionsPatch: actionsSettingsPatch(gs),
    loosenings,
    codeowners: codeownerLines,
    ...(judgeApp === null ? {} : { judgeApp }),
  };
}

export function renderPlan(gs: GitStrategy, plan: SetupPlan, host: HostState | null): string[] {
  const out = [
    '',
    'Plan',
    `  strategy ${gs.strategy}; push ${gs.policy.direct_push_to_protected}; merge ${gs.policy.merge_mode}`,
    `  protected branches: ${plan.branches.join(', ')}`,
  ];
  if (plan.groups) {
    out.push(`  one ruleset per policy group (git_strategy.branch_policy); ${RULESET_NAME} branch list: ${plan.refs.include.join(', ')}`);
    if (plan.refs.carried.length > 0) { out.push(`  kept from the host ruleset (git_strategy.protected does not list them): ${plan.refs.carried.join(', ')}`); }
    for (const g of plan.groups) {
      out.push(`  ruleset ${g.name}: ${g.id ? `UPDATE (id ${g.id})` : 'CREATE'}; branches ${g.branches.join(', ')}`, ...describeRules(g.rules).map(l => `    ${l}`));
    }
  }
  else {
    out.push(
      `  ruleset branch list: ${plan.refs.include.join(', ')}`,
      ...(plan.refs.carried.length > 0 ? [`  kept from the host ruleset (git_strategy.protected does not list them): ${plan.refs.carried.join(', ')}`] : []),
      `  ruleset ${RULESET_NAME}: ${host?.rulesetId ? `UPDATE (id ${host.rulesetId})` : 'CREATE'}`,
      ...describeRules(plan.rules).map(l => `    ${l}`),
    );
  }
  const checks = plan.rules.find(r => r.type === 'required_status_checks');
  out.push(checks && statusChecksManaged(gs)
    ? `  required checks: ${plan.contexts.join(', ')} (from .agents/project.yaml: ${EDD_CHECK} plus every evidence.static entry whose where includes ci), ${typeof plan.judgeApp === 'number' ? `${EDD_CHECK} pinned to the judge's GitHub App, the others to the GitHub Actions app` : 'pinned to the GitHub Actions app'}`
    : mergesOnChecks(gs)
      ? '  required checks: not managed: the push policy keeps direct pushes open and admin_bypass is false, so a required check would refuse every direct push; auto-merge stays off too, and the agent merges its own pull request once git:policy verify --merge reads every contract check green on its head'
      : '  required checks: not managed under merge_mode manual (the host rule, if any, is kept)');
  const methods = allowedMergeMethods(gs);
  out.push(methods
    ? `  merge method: ${methods.join(', ')} (decisions.feature_merge: ${gs.decisions.feature_merge}); the ruleset allows only that method and the repo merge buttons match`
    : '  merge method: not decided (decisions.feature_merge n/a); the host keeps its current methods');
  out.push(`  repo settings: ${Object.keys(plan.repoPatch).length === 0 ? 'no change' : JSON.stringify(plan.repoPatch)}`);
  if (plan.actionsPatch) {
    const now = host?.actions?.can_approve_pull_request_reviews;
    out.push(`  Actions: can_approve_pull_request_reviews -> false (now: ${typeof now === 'boolean' ? String(now) : 'unknown'})`);
  }
  if (plan.codeowners.length > 0) {
    out.push('  CODEOWNERS (gate paths need a person\'s review under human-approves):', ...plan.codeowners.map(l => `    ${l}`));
  }
  if (plan.loosenings.length > 0) {
    out.push('  this would LOOSEN protection (setup never does; apply --allow-loosening is a separate, explicit step):', ...plan.loosenings.map(l => `    - ${l}`));
  }
  return out;
}

function ghFlag(key: string, value: boolean | string): string {
  return `-F ${key}=${String(value)}`;
}

export function renderHandoff(slug: string, gs: GitStrategy, plan: SetupPlan, pre: Preflight, host: HostState): string[] {
  const writable = pre.blockers.length === 0 && plan.loosenings.length === 0;
  const prod = gs.branches?.production ?? 'main';
  const out = [
    '',
    `Hand-off: ${host.login ?? 'this account'} has ${pre.permission} access to ${slug}; changing rulesets and repository settings needs an admin.`,
    'Send one of these two to someone who administers the repository.',
  ];
  if (!writable) {
    out.push('', 'Not ready to apply yet, so only the read commands are included:', ...pre.blockers.map(b => `  - ${b}`), ...plan.loosenings.map(l => `  - loosening: ${l}`));
  }
  out.push(
    '',
    'A) Prompt for the admin\'s AI agent',
    '---',
    `You are helping an admin configure GitHub for ${slug}. Use only \`gh api\`. Merge preset: ${gs.policy.merge_mode}; merge method: ${allowedMergeMethods(gs)?.join(', ') ?? 'unchanged'}; push policy: ${gs.policy.direct_push_to_protected}; strategy: ${gs.strategy}; protected branches: ${plan.branches.join(', ')}.`,
    `1. Confirm you are an admin: \`gh repo view ${slug} --json viewerPermission\` must print ADMIN. If not, stop.`,
    `2. Read the current state first, GET only: \`gh api repos/${slug}\`, \`gh api repos/${slug}/rulesets\`, \`gh api repos/${slug}/actions/permissions/workflow\`. Show me the difference with the commands below.`,
    '3. Run the commands below in order, one at a time, after I say yes to each. Never widen bypass actors and never touch another ruleset.',
    '4. Read each result back from GitHub and report it. Stop at the first error (any answer that is not 2xx) and tell me the exact message; never turn on auto-merge unless the ruleset with the required checks was written and reads back.',
    `The required checks come from .agents/project.yaml: ${plan.contexts.join(', ')}.`,
    '---',
    '',
    'B) The same as gh api commands (the writes are chained with &&, so the first failure stops the rest)',
    `gh repo view ${slug} --json viewerPermission,viewerCanAdminister`,
  );
  if (plan.groups && plan.groups.length > 1) {
    out.push(
      `# ${plan.groups.length} rulesets, one per policy group (${plan.groups.map(g => g.name).join('; ')}): written by the tool, which moves each branch to its group's ruleset`,
      'bun run git:policy apply',
      ...(writable ? ['bun run git:policy apply --yes'] : []),
    );
  }
  else if (writable) {
    const method = host.rulesetId ? `-X PUT repos/${slug}/rulesets/${host.rulesetId}` : `-X POST repos/${slug}/rulesets`;
    const after: string[] = [];
    if (plan.repoPatch.allow_auto_merge === true) {
      after.push(`gh api repos/${slug}/rules/branches/${prod} --jq '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context] | index("${EDD_CHECK}") != null' | grep -qx true`);
    }
    const flags = Object.entries(plan.repoPatch).map(([k, v]) => ghFlag(k, v));
    if (flags.length > 0) { after.push(`gh api -X PATCH repos/${slug} ${flags.join(' ')}`); }
    if (plan.actionsPatch && host.actions?.can_approve_pull_request_reviews !== false) {
      after.push(`gh api -X PUT repos/${slug}/actions/permissions/workflow ${ghFlag('can_approve_pull_request_reviews', false)}`);
    }
    out.push(`gh api ${method} --input - <<'JSON'${after.length > 0 ? ' &&' : ''}`, JSON.stringify(plan.body, null, 2), 'JSON');
    out.push(...after.map((c, i) => (i < after.length - 1 ? `${c} &&` : c)));
  }
  out.push(
    `gh api repos/${slug} --jq '{allow_auto_merge,allow_merge_commit,allow_squash_merge,allow_rebase_merge}'`,
    `gh api repos/${slug}/rules/branches/${prod} --jq '[.[].type]'`,
    `gh api repos/${slug}/actions/permissions/workflow`,
  );
  if (plan.codeowners.length > 0) {
    out.push('', `Also commit .github/CODEOWNERS on ${prod} with:`, ...plan.codeowners.map(l => `  ${l}`));
  }
  return out;
}

export function readHostState(gs: GitStrategy, slug: string, deps: Pick<SetupDeps, 'gh' | 'ghError' | 'scopes'>): HostState {
  const repo = deps.gh(`repos/${slug}`) as RepoView | null;
  const login = (deps.gh('user') as { login?: unknown } | null)?.login;
  const rulesets = deps.gh(`repos/${slug}/rulesets`);
  const existing = Array.isArray(rulesets) ? (rulesets as { id?: unknown, name?: unknown }[]).find(r => r?.name === RULESET_NAME) : undefined;
  const rulesetId = typeof existing?.id === 'number' ? existing.id : null;
  const orgRulesets = Array.isArray(rulesets) ? (rulesets as { source_type?: unknown }[]).filter(r => r?.source_type === 'Organization').length : 0;
  const rulesetIds = Object.fromEntries((Array.isArray(rulesets) ? rulesets as { id?: unknown, name?: unknown }[] : [])
    .filter(r => isManagedRuleset(r?.name) && typeof r?.id === 'number')
    .map(r => [r.name as string, r.id as number]));
  const detail = rulesetId === null ? null : deps.gh(`repos/${slug}/rulesets/${rulesetId}`) as { rules?: unknown } | null;
  const branchRules: Record<string, Rule[]> = {};
  for (const b of protectedBranches(gs)) {
    const rules = deps.gh(`repos/${slug}/rules/branches/${b}`);
    branchRules[b] = Array.isArray(rules) ? rules as Rule[] : [];
  }
  const org = repo?.owner?.type === 'Organization' ? repo.owner.login : null;
  const checkRuns = statusChecksManaged(gs) ? tipCheckRuns(deps.gh, slug, protectedBranches(gs)) : null;
  const judgeApp = statusChecksManaged(gs) ? judgeAppId(deps.gh, slug) : null;
  const eddOnTip = missingCheckRuns([EDD_CHECK], checkRuns, judgeApp).length === 0;
  return {
    repo,
    login: typeof login === 'string' ? login : null,
    scopes: deps.scopes(),
    checkRuns,
    prCheckRuns: statusChecksManaged(gs) && !eddOnTip ? prHeadCheckRuns(deps.gh, slug, protectedBranches(gs), judgeApp) : null,
    judgeAppId: judgeApp,
    pullRequestTarget: repo === null ? null : pullRequestTargetVerdict(repo.visibility, readActionsPolicies(deps.gh, slug)),
    actions: deps.gh(`repos/${slug}/actions/permissions/workflow`) as ActionsWorkflowPermissions | null,
    orgActionsReadable: org ? deps.gh(`orgs/${org}/actions/permissions/workflow`) !== null : null,
    rulesetId,
    rulesetIds,
    rulesetRules: Array.isArray(detail?.rules) ? detail.rules as Rule[] : [],
    rulesetInclude: rulesetIncludeOf(detail),
    branchRules,
    orgRulesets,
    rulesetsGated: rulesets === null && repo !== null && isPlanGate(deps.ghError?.(`repos/${slug}/rulesets`) ?? null),
  };
}

export function conflict(a: SetupAnswers): string | null {
  if (a.merge === 'human-approves' && directPushOpen(a.push)) {
    return `human-approves needs push forbidden or confirm: with push ${a.push} the branch takes direct pushes, so no pull_request rule exists and no approval would ever be required.`;
  }
  return null;
}

async function answer(deps: SetupDeps, q: SetupQuestion, given: string | undefined): Promise<string> {
  if (given !== undefined) { return given; }
  if (!deps.interactive) { return q.default; }
  return String(await deps.ask({ kind: 'select', id: q.id, title: q.title, choices: q.choices, default: q.default }));
}

export function unappliedNote(a: SetupAnswers): string[] {
  return [
    '',
    `.agents/project.yaml now declares push ${a.push} and merge_mode ${a.merge}, and GitHub does not enforce that yet.`,
    'Until the plan is applied, bun run git:policy verify reports every difference, and with strategy_source chosen a difference makes it exit 1 (and blocks any hook that runs it).',
    'Apply the plan (bun run git:policy setup at a terminal, as an admin), or list the difference in git_strategy.policy.accepted_divergences with a reason.',
  ];
}

export async function runSetup(deps: SetupDeps, flags: SetupFlags): Promise<number> {
  const out = deps.print;
  let wrote = false;
  let pending: SetupAnswers | null = null;
  const p = (line: string): void => { out(line); };
  const stop = (code: number): number => {
    if (wrote && pending) { for (const l of unappliedNote(pending)) { out(l); } }
    return code;
  };
  const text = deps.readProject();
  if (text === null) {
    p('.agents/project.yaml not found: run bun setup (or bun run agents:setup) first.');
    return 1;
  }
  const doc = parseYaml(text) as Record<string, unknown> | null;
  const gs = doc?.git_strategy as GitStrategy | undefined;
  if (!gs || typeof gs !== 'object') {
    p('.agents/project.yaml has no git_strategy block to write into: restore it from .agents/project.schema.yaml, then re-run.');
    return 1;
  }
  if (flags.questionsJson) {
    const qs = setupQuestions(gs, deps.lang, deps.gateReady);
    p(JSON.stringify(presetOffered(gs) ? [presetQuestion(deps.lang, deps.slug, collaboratorCount(deps)), ...qs] : qs));
    return 0;
  }
  if (flags.push === 'evidence' && !deps.gateReady) {
    p('--push evidence needs the evidence gate (scripts/edd.ts and the edd package.json script), which this repository does not have.');
    return 1;
  }
  if (flags.writePolicy && !deps.interactive && flags.preset !== undefined && !flags.strategy) {
    p('--write-policy with --preset without a terminal needs --strategy. Defaults nobody chose are never written.');
    return 1;
  }
  if (flags.writePolicy && !deps.interactive && flags.preset === undefined && (!flags.strategy || !flags.push || !flags.merge)) {
    p('--write-policy without a terminal needs all three answers: --strategy, --push and --merge. Defaults nobody chose are never written.');
    return 1;
  }

  const questions = setupQuestions(gs, deps.lang, deps.gateReady);
  let preset = flags.preset;
  if (preset === undefined && flags.push === undefined && flags.merge === undefined && deps.interactive && presetOffered(gs)) {
    const q = presetQuestion(deps.lang, deps.slug, collaboratorCount(deps));
    if (q.note) { p(q.note); }
    const picked = String(await deps.ask({ kind: 'select', id: q.id, title: q.title, choices: q.choices, default: q.default }));
    preset = PRESETS.includes(picked) ? picked : undefined;
  }
  const strategy = await answer(deps, questions[0], flags.strategy);
  const shaped = preset ? presetPolicy(gs, strategy, preset) : null;
  const answers: SetupAnswers = {
    strategy,
    push: shaped ? shaped.push : await answer(deps, questions[1], flags.push),
    merge: shaped ? shaped.merge : await answer(deps, questions[2], flags.merge),
    ...(flags.featureMerge ? { featureMerge: flags.featureMerge } : {}),
    ...(preset ? { preset } : {}),
    ...(flags.integration ? { integration: flags.integration } : {}),
  };
  const badIntegration = integrationProblem(gs, answers);
  if (badIntegration !== null) {
    p(badIntegration);
    return 1;
  }
  if (preset && presetShape(gs, strategy).length === 1 && branchPolicyDeclared(gs)) {
    p(`Preset ${preset} writes no branch_policy on a one-branch repository, and .agents/project.yaml declares one: remove git_strategy.branch_policy, then re-run.`);
    return 1;
  }
  while (conflict(answers) !== null) {
    p(conflict(answers) ?? '');
    if (!deps.interactive || flags.merge || flags.push) { return 1; }
    answers.merge = String(await deps.ask({ kind: 'select', id: 'merge', title: questions[2].title, choices: questions[2].choices, default: 'auto' }));
  }
  const next = withAnswers(gs, answers);

  let owner: string | null = null;
  const existingCodeowners = deps.codeowners();
  if (answers.merge === 'human-approves' || gs.policy?.merge_mode === 'human-approves') {
    const login = deps.slug ? (deps.gh('user') as { login?: unknown } | null)?.login : null;
    const fallback = typeof login === 'string' ? `@${login}` : '@<owner>';
    owner = flags.codeowner ? normalizeOwner(flags.codeowner) : null;
    while (owner === null && deps.interactive && !flags.codeowner && answers.merge === 'human-approves') {
      owner = normalizeOwner(String(await deps.ask({ kind: 'text', id: 'codeowner', title: TITLES.codeowner[deps.lang], default: fallback })));
    }
    owner ??= fallback;
  }

  p('');
  p(`Answers: strategy ${answers.strategy}, push ${answers.push}, merge ${answers.merge}${answers.preset ? `, preset ${answers.preset}` : ''}`);
  const extras = flags.extras ?? [];
  const chained = presetChain(next).length > 1;
  const coreBlock = gs.meta?.strategy_source !== 'chosen' && !extras.includes('promote-tiers') && evidenceUnchosen(doc, deps.readFile?.(SCHEMA_YAML) ?? null)
    ? coreEvidenceBlock(deps, text)
    : null;
  const shown = [...defaultExtras(answers.preset, next), ...extras];
  if (answers.preset || extras.length > 0 || coreBlock) {
    p(`Contract: ${coreBlock ? 'core (a new evidence block: nobody chose the one in .agents/project.yaml)' : 'kept as declared'}; extras: ${shown.length > 0 ? shown.join(', ') : 'none'}`);
  }
  if (extras.includes('promote-tiers') && !chained) { p(PROMOTE_NEEDS_CHAIN); }
  const starter = chained && extras.includes('promote-tiers') ? starterPromote(doc) : null;
  if (starter?.note) { p(starter.note); }
  if (starter && starter.edits.length > 0) { p(CONTINUOUS_DEPLOYMENT_WARNING); }
  if (extras.includes('deployments')) { p(DEPLOYMENTS_NOTE); }
  const edits = [...setupEdits(gs, answers), ...(starter?.edits ?? [])];
  let nextText = text;
  let current = true;
  if (edits.length === 0 && (starter?.items.length ?? 0) === 0 && coreBlock === null) {
    p('.agents/project.yaml already holds these answers.');
  }
  else {
    try {
      nextText = edits.length > 0 ? spliceKeys(text, edits) : text;
      if (starter && starter.items.length > 0) { nextText = spliceListItems(nextText, ['evidence', 'agentic'], starter.items); }
      if (coreBlock) { nextText = replaceEvidenceBlock(nextText, coreBlock); }
    }
    catch (e) {
      p(`Cannot write the answers into .agents/project.yaml in place: ${(e as Error).message}`);
      return 1;
    }
    if (answers.preset || starter || coreBlock) {
      const errors = validateBranchPolicy((parseYaml(nextText) as { git_strategy?: unknown } | null)?.git_strategy);
      if (errors.length > 0) {
        p('The preset would leave git_strategy.branch_policy invalid, so nothing was written:');
        for (const e of errors) { p(`  - ${e}`); }
        return 1;
      }
      const broken = contractProblem(nextText, deps);
      if (broken !== null && broken !== contractProblem(text, deps)) {
        p(`The preset would leave the evidence contract invalid, so nothing was written: ${broken}`);
        return 1;
      }
    }
    p('Change to .agents/project.yaml:');
    for (const l of lineDiff(text, nextText)) { p(`  ${l}`); }
    const write = flags.writePolicy || (deps.interactive && await deps.ask({ kind: 'confirm', id: 'write', title: TITLES.write[deps.lang], default: true }) === true);
    if (write) {
      deps.writeProject(nextText);
      const reread = deps.readProject();
      let after: GitStrategy | undefined;
      try { after = (parseYaml(reread ?? '') as { git_strategy?: GitStrategy } | null)?.git_strategy; }
      catch { after = undefined; }
      const presetLost = answers.preset !== undefined && !Bun.deepEquals((after as { delivery?: unknown } | undefined)?.delivery, (next as { delivery?: unknown }).delivery);
      if (presetLost || after?.strategy !== answers.strategy || after?.policy?.direct_push_to_protected !== answers.push || after?.policy?.merge_mode !== answers.merge || (gs.decisions && after?.decisions?.feature_merge !== next.decisions.feature_merge)) {
        p('Wrote .agents/project.yaml but it does not read back with the answers.');
        return 1;
      }
      p('Wrote .agents/project.yaml (read back).');
      wrote = true;
      pending = answers;
    }
    else if (deps.interactive) {
      p('Nothing written.');
      return 0;
    }
    else {
      current = false;
      p('Not written: non-interactive run. The plan below is for .agents/project.yaml as it is now. Re-run in a terminal, or pass --write-policy with all three answers.');
    }
  }

  const planned = effectiveForApply(current ? next : gs);
  const planDoc = current && nextText !== text ? parseYaml(nextText) as Record<string, unknown> | null : doc;
  const codeownerLines = planned.policy?.merge_mode === 'human-approves' && owner !== null
    ? missingCodeownersLines(existingCodeowners, codeownersLines(gatePaths(planDoc), owner))
    : [];
  const contexts = requiredCheckContexts(planDoc?.evidence as never);
  const codeownersAfter = existingCodeowners !== null || codeownerLines.length > 0;
  const declaredLoosening = current && answers.preset ? presetLoosening(gs, next) : [];
  if (deps.slug === null) {
    const local = derivePlan(planned, null, contexts, codeownersAfter, null, null, codeownerLines);
    local.loosenings.push(...declaredLoosening);
    for (const l of renderPlan(planned, local, null)) { p(l); }
    p('');
    p('No GitHub origin: there is no repository to configure yet. Nothing was written to GitHub.');
    return stop(0);
  }

  const host = readHostState(planned, deps.slug, deps);
  const pre = assessPreflight(planned, contexts, host);
  const plan = derivePlan(planned, deps.slug, contexts, codeownersAfter, host, pre.integrationId, codeownerLines, pre.judgeAppId);
  plan.loosenings.push(...declaredLoosening);
  for (const l of renderPlan(planned, plan, host)) { p(l); }
  p('');
  p('Preflight (read-only)');
  p(`  repository: ${deps.slug}; account: ${host.login ?? 'unknown'}; access: ${pre.permission}`);
  for (const b of [...pre.blockers, ...pre.token]) { p(`  BLOCKER: ${b}`); }
  for (const n of pre.notes) { p(`  note: ${n}`); }

  if (!pre.reachable) {
    p('');
    p('Stopped: the plan above comes from .agents/project.yaml alone. Nothing was written to GitHub.');
    return stop(0);
  }
  if (!pre.admin) {
    for (const l of renderHandoff(deps.slug, planned, plan, pre, host)) { p(l); }
    p('');
    p(`Stopped: ${host.login ?? 'this account'} is not an admin of ${deps.slug}. Nothing was written to GitHub.`);
    return stop(0);
  }
  if (pre.blockers.length + pre.token.length > 0) {
    p('');
    p('Stopped before any GitHub write: clear the blockers above, then re-run bun run git:policy setup.');
    return stop(0);
  }
  if (plan.loosenings.length > 0) {
    p('');
    p('Stopped: this would loosen protection, which setup never does. If it is intended, run bun run git:policy apply --allow-loosening yourself.');
    return stop(0);
  }
  if (flags.planOnly || !deps.interactive) {
    p('');
    p('Plan only: nothing was written to GitHub. To apply it, run bun run git:policy setup in a terminal.');
    return stop(0);
  }
  if (codeownerLines.length > 0 && existingCodeowners === null) {
    if (await deps.ask({ kind: 'confirm', id: 'codeowners', title: TITLES.codeownersFile[deps.lang], default: true }) === true) {
      deps.writeCodeowners(`${codeownerLines.join('\n')}\n`);
      p('Wrote .github/CODEOWNERS: commit and push it so GitHub enforces it.');
    }
    else {
      const without = derivePlan(planned, deps.slug, contexts, false, host, pre.integrationId, [], pre.judgeAppId);
      p('No CODEOWNERS file: require_code_owner_review stays off.');
      if (without.loosenings.length > 0) {
        for (const l of without.loosenings) { p(`  - ${l}`); }
        p('Stopped: without the file this would loosen protection, which setup never does.');
        return stop(0);
      }
    }
  }
  else if (codeownerLines.length > 0) {
    p('Add the CODEOWNERS lines above to your existing CODEOWNERS file and commit it.');
  }
  const dry = deps.applyHost(false);
  if (dry !== 0) { return stop(dry); }
  if (await deps.ask({ kind: 'confirm', id: 'apply', title: TITLES.apply[deps.lang], default: false }) !== true) {
    p('Nothing written to GitHub.');
    return stop(0);
  }
  const applied = deps.applyHost(true);
  return applied === 0 ? applied : stop(applied);
}

export async function promptAsk(q: AskQuestion): Promise<string | boolean> {
  const value = q.kind === 'select'
    ? await clack.select({
        message: q.title,
        options: q.choices.map(c => ({ value: c.value, label: c.rec ? `${c.label} *` : c.label, hint: c.day })),
        initialValue: q.default,
      })
    : q.kind === 'confirm'
      ? await clack.confirm({ message: q.title, initialValue: q.default })
      : await clack.text({ message: q.title, placeholder: q.default, defaultValue: q.default });
  if (clack.isCancel(value)) {
    clack.cancel('Cancelled: nothing more was written.');
    process.exit(1);
  }
  return value;
}
