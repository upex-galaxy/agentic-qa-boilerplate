import type { Graph, GraphEdge, GraphNode, Scenario, Zone } from './graph.ts';
import { visibleEdges, visibleNodes } from './view.ts';

export type Effect = 'guides' | 'stops' | 'runs' | 'reports' | 'none';

export interface Stage {
  id: string;
  title: string;
  text: string;
  effect: Effect;
  effectLabel: string;
  items: string[];
  links: { zone: Zone; text: string }[];
}

export interface Story {
  question: string;
  answer: string;
  caveat: string;
  stages: Stage[];
  route: { nodes: string[]; edges: string[] };
}

export interface Moment {
  id: string;
  title: string;
  text: string;
  effect: Effect;
  effectLabel: string;
  rows: { script: string | null; hooks: string[] }[];
}

interface MomentSpec { id: string; events: string[]; title: string; text: string; effect: Effect; effectLabel: string }

const MOMENTS: MomentSpec[] = [
  { id: 'loaded', events: ['extension'], title: 'The harness loads its extension', text: 'The extension stays active for the whole session and decides for itself when to act.', effect: 'guides', effectLabel: 'Always on' },
  { id: 'session', events: ['sessionstart', 'setup'], title: 'A session starts', text: 'Adds context before the first message.', effect: 'guides', effectLabel: 'Adds context' },
  { id: 'prompt', events: ['userpromptsubmit', 'preinvocation', 'beforesubmitprompt', 'beforeagent', 'beforemodel'], title: 'You send a message', text: 'Runs before the model answers.', effect: 'guides', effectLabel: 'Adds context' },
  { id: 'before-tool', events: ['pretooluse', 'beforetool', 'beforeshellexecution', 'beforemcpexecution', 'beforereadfile', 'permissionrequest'], title: 'Before the agent uses a tool', text: 'Runs before a command, a read or an edit, and may refuse it.', effect: 'stops', effectLabel: 'Can refuse' },
  { id: 'after-tool', events: ['posttooluse', 'posttoolusefailure', 'aftertool', 'afterfileedit', 'aftershellexecution', 'aftermcpexecution'], title: 'After the agent uses a tool', text: 'The action already happened. The hook sends feedback to the agent.', effect: 'guides', effectLabel: 'Gives feedback' },
  { id: 'turn-end', events: ['stop', 'subagentstop', 'postinvocation', 'afteragent', 'afteragentresponse', 'sessionend', 'precompact', 'notification'], title: 'A turn or session ends', text: 'Runs once the agent stops, or before its memory is compacted.', effect: 'guides', effectLabel: 'Follows up' },
  { id: 'commit', events: ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'pre-merge-commit'], title: 'You commit', text: 'A failing command cancels the commit.', effect: 'stops', effectLabel: 'Can stop' },
  { id: 'push', events: ['pre-push', 'pre-rebase'], title: 'You push', text: 'A failing command cancels the push.', effect: 'stops', effectLabel: 'Can stop' },
  { id: 'after-git', events: ['post-commit', 'post-merge', 'post-checkout', 'post-rewrite'], title: 'After a git action', text: 'The git action already happened.', effect: 'guides', effectLabel: 'Follows up' },
];
const OTHER: MomentSpec = { id: 'other', events: [], title: 'Other events', text: 'Events this tool has no plain description for.', effect: 'guides', effectLabel: 'Runs' };

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const list = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const some = (names: string[], max = 3): string => (names.length <= max ? list(names) : `${names.slice(0, max).join(', ')} and ${names.length - max} more`);

export function moments(g: Graph): Moment[] {
  const hooks = g.nodes.filter(n => n.zone === 'feedback' && n.event);
  const known = new Set(MOMENTS.flatMap(m => m.events));
  const targets = (id: string) => g.edges.filter(e => e.from === id && e.verb === 'invokes').map(e => e.to);
  return [...MOMENTS, OTHER].map((m) => {
    const own = hooks.filter(n => (m === OTHER ? !known.has((n.event ?? '').toLowerCase()) : m.events.includes((n.event ?? '').toLowerCase())));
    const rows = new Map<string, string[]>();
    for (const n of own) for (const t of targets(n.id).length ? targets(n.id) : [`own:${n.id}`]) rows.set(t, [...(rows.get(t) ?? []), n.id]);
    return { id: m.id, title: m.title, text: m.text, effect: m.effect, effectLabel: m.effectLabel, rows: [...rows].sort(([a, x], [b, y]) => Number(a.startsWith('own:')) - Number(b.startsWith('own:')) || y.length - x.length || a.localeCompare(b)).map(([script, by]) => ({ script: script.startsWith('own:') ? null : script, hooks: by })) };
  }).filter(m => m.rows.length > 0);
}

export function routeOf(g: Graph, s: Scenario): { nodes: string[]; edges: string[] } {
  const end = s === 'pr' ? 'gate:merge' : 'report:post-push';
  const links = visibleEdges(g, s, false).filter(e => ['triggers', 'writes', 'gates', 'returns'].includes(e.verb));
  const next = new Map<string, GraphEdge>();
  const queue = [end];
  const seen = new Set(queue);
  while (queue.length) {
    const at = queue.shift() as string;
    if (at.startsWith('event:')) {
      const nodes = [at];
      const edges: string[] = [];
      for (let e = next.get(at); e; e = next.get(e.to)) {
        edges.push(e.id);
        nodes.push(e.to);
      }
      return { nodes, edges };
    }
    for (const e of links.filter(x => x.to === at && !seen.has(x.from))) {
      seen.add(e.from);
      next.set(e.from, e);
      queue.push(e.from);
    }
  }
  return { nodes: [], edges: [] };
}

function answerOf(s: Scenario, route: GraphNode[], flows: GraphNode[], gits: GraphNode[]): string {
  const check = route.find(n => n.kind === 'check');
  const jobs = route.filter(n => n.kind === 'ci-job');
  if (check && jobs.length) {
    const judge = jobs[jobs.length - 1].label;
    const first = jobs.length > 1 ? ` once ${jobs[0].label} finishes` : '';
    return s === 'pr'
      ? `One check decides: ${check.label}. ${judge} posts it${first}. While it is red or missing, the merge waits.`
      : `After it lands, nothing does. ${judge} posts ${check.label}${first}, and a red result means a new commit with the fix.`;
  }
  const names = some(flows.map(n => n.label));
  const local = gits.length ? ` Before that, ${list(gits.map(n => n.label))} can stop it on your machine.` : '';
  if (s === 'pr') return flows.length ? `${plural(flows.length, 'workflow')} ${flows.length === 1 ? 'runs' : 'run'} on it: ${names}. The repo does not say ${flows.length === 1 ? 'whether it' : 'which one'} must pass.${local}` : `Nothing tracked in this repo runs on a pull request.${local}`;
  return flows.length ? `${plural(flows.length, 'workflow')} ${flows.length === 1 ? 'runs' : 'run'} after the push: ${names}. The code has already landed by then.${local}` : `Nothing tracked in this repo runs after a push.${local}`;
}

export function story(g: Graph, s: Scenario): Story {
  const nodes = visibleNodes(g, s);
  const zone = (z: Zone) => nodes.filter(n => n.zone === z);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const route = routeOf(g, s);
  const on = route.nodes.map(id => byId.get(id) as GraphNode);
  const all = moments(g);
  const hooksIn = (ids: string[]) => all.filter(m => ids.includes(m.id)).flatMap(m => m.rows);
  const main = zone('instructions').filter(n => n.group === 'Read first');
  const demand = zone('instructions').filter(n => n.group === 'Loaded when the task needs it');
  const skills = zone('skills').filter(n => n.kind === 'skill');
  const commands = zone('skills').filter(n => n.kind === 'command');
  const tools = zone('tools');
  const agents = zone('delegation').filter(n => n.kind === 'agent');
  const guards = hooksIn(['before-tool']);
  const agentHooks = zone('feedback').filter(n => n.event && n.harness !== 'Git');
  const gits = zone('feedback').filter(n => n.harness === 'Git' && hooksIn(['commit', 'push']).some(r => r.hooks.includes(n.id)));
  const checks = zone('policy').filter(n => n.group);
  const early = checks.filter(n => n.where?.some(w => w !== 'ci'));
  const always = checks.filter(n => n.where?.includes('ci'));
  const flows = zone('verdict').filter(n => n.kind === 'ci-job');
  const place = (n: GraphNode) => (route.nodes.includes(n.id) ? route.nodes.indexOf(n.id) : 99);
  const uniq = (ids: (string | null)[], max = 3) => [...new Set(ids.filter((x): x is string => x !== null))].slice(0, max);
  const guardIds = uniq(guards.flatMap(r => [r.script ?? r.hooks[0]]), 2);
  const otherIds = uniq(hooksIn(['after-tool', 'prompt', 'session']).flatMap(r => [r.script ?? r.hooks[0]]), 4).filter(id => !guardIds.includes(id)).slice(0, 2);
  const reads = [demand.length ? `opens ${plural(demand.length, 'more rule file')} when the task needs them` : '', skills.length ? `picks from ${plural(skills.length, 'skill')}` : ''].filter(Boolean);
  const check = on.find(n => n.kind === 'check');
  const links = (pairs: [Zone, string, number][]) => pairs.filter(([, , n]) => n > 0).map(([z, text]) => ({ zone: z, text }));
  const stages: Stage[] = [
    {
      id: 'read',
      title: 'The agent reads the rules',
      text: main.length ? `It starts with ${some(main.map(n => n.label))}${reads.length ? `, then ${list(reads)}` : ''}.` : reads.length ? `No first-read file is tracked. It ${list(reads)}.` : 'No instruction file or skill is tracked.',
      effect: main.length || reads.length ? 'guides' : 'none',
      effectLabel: main.length || reads.length ? 'Guides' : 'Nothing tracked',
      items: main.slice(0, 2).map(n => n.id),
      links: links([['instructions', plural(main.length + demand.length, 'instruction file'), main.length + demand.length], ['skills', [skills.length ? plural(skills.length, 'skill') : '', commands.length ? plural(commands.length, 'command') : ''].filter(Boolean).join(', '), skills.length + commands.length], ['tools', plural(tools.length, 'MCP server'), tools.length]]),
    },
    {
      id: 'work',
      title: 'The agent works',
      text: agentHooks.length ? `${guards.length ? 'Hooks can refuse a tool call before it runs' : 'Hooks add context and feedback'}${guards.length && otherIds.length ? '. Others add context or feedback' : ''}.` : 'No agent hook is tracked, so nothing checks the agent while it works.',
      effect: guards.length ? 'stops' : agentHooks.length ? 'guides' : 'none',
      effectLabel: guards.length ? 'Can refuse' : agentHooks.length ? 'Guides' : 'Nothing tracked',
      items: [...guardIds, ...otherIds],
      links: links([['feedback', plural(agentHooks.length, 'agent hook'), agentHooks.length], ['delegation', agents.length ? plural(agents.length, 'subagent') : 'Workers', zone('delegation').length]]),
    },
    {
      id: 'commit',
      title: 'You commit and push',
      text: gits.length ? `Git hooks run on your machine. A failure cancels the commit or push${early.length ? `. The contract asks for ${some(early.map(n => n.label))} here` : ''}.` : 'No git hook is tracked, so nothing runs on your machine.',
      effect: gits.length ? 'stops' : 'none',
      effectLabel: gits.length ? 'Can stop' : 'Nothing tracked',
      items: gits.slice(0, 4).map(n => n.id),
      links: links([['policy', plural(early.length, 'local check'), early.length]]),
    },
    {
      id: 'ci',
      title: s === 'pr' ? 'CI runs on the pull request' : 'CI runs after the push',
      text: flows.length ? `${plural(flows.length, 'workflow')} ${flows.length === 1 ? 'starts' : 'start'}${always.length ? `. The contract asks for ${some(always.map(n => n.label), 5)}` : ''}.` : `No tracked workflow starts on a ${s === 'pr' ? 'pull request' : 'push'}.`,
      effect: flows.length ? 'runs' : 'none',
      effectLabel: flows.length ? 'Collects proof' : 'Nothing tracked',
      items: [...flows].sort((a, b) => place(a) - place(b)).slice(0, 3).map(n => n.id),
      links: links([['verdict', plural(flows.length, 'workflow'), flows.length], ['policy', plural(checks.length, 'check'), checks.length]]),
    },
    {
      id: 'verdict',
      title: s === 'pr' ? 'The merge opens or waits' : 'The result comes back',
      text: check ? (s === 'pr' ? `${check.label} must be green.` : `${check.label} reports. The code is already on the branch.`) : flows.length ? (s === 'pr' ? 'The repo does not name a required check.' : 'Each workflow reports its own result.') : 'There is no result to wait for.',
      effect: check ? (s === 'pr' ? 'stops' : 'reports') : flows.length ? 'reports' : 'none',
      effectLabel: check ? (s === 'pr' ? 'Can block the merge' : 'Reports only') : flows.length ? (s === 'pr' ? 'Unknown' : 'Reports only') : 'Nothing tracked',
      items: check ? [check.id] : [],
      links: [],
    },
  ];
  const unsure = g.gaps.find(x => x.id === 'not-inspected:host-ruleset');
  return {
    question: s === 'pr' ? 'What can block a pull request here?' : 'What can block a push here?',
    answer: s === 'push' && check && gits.length ? `${list(gits.map(n => n.label))} can stop it on your machine. ${answerOf(s, on, flows, gits)}` : answerOf(s, on, flows, gits),
    caveat: s === 'pr' && unsure ? unsure.note : '',
    stages,
    route,
  };
}
