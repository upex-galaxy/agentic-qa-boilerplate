import type { Graph, GraphEdge, GraphNode, Scenario, Zone } from './graph.ts';

export const ZONE_ORDER: Zone[] = ['instructions', 'skills', 'tools', 'delegation', 'feedback', 'policy', 'verdict', 'automation'];

export const ZONE_LABEL: Record<Zone, string> = {
  instructions: 'Instructions',
  skills: 'Skills',
  tools: 'MCP servers',
  delegation: 'Agents',
  feedback: 'Hooks',
  policy: 'Checks',
  verdict: 'CI',
  automation: 'Manual runs',
};

export const ZONE_TEXT: Record<Zone, string> = {
  instructions: 'The rule files a coding agent reads. They shape what it does, and nothing here can stop a change.',
  skills: 'Step by step guides an agent loads when a request matches one. Open a card to see which other skills it loads.',
  tools: 'Outside tools the repo connects for its agents. A declared server is available; that does not mean something calls it.',
  delegation: 'The helpers a main agent can hand work to.',
  feedback: 'Commands that run by themselves at set moments of a session or a git action. Read it from top to bottom.',
  policy: 'What the evidence contract asks of a change, and where each check runs.',
  verdict: 'The workflows a change starts, in order.',
  automation: 'Workflows a person or a schedule starts. Dashed cards run in CI too.',
};

export const SCENARIOS: Scenario[] = ['pr', 'push'];

export function visibleNodes(g: Graph, s: Scenario): GraphNode[] {
  return g.nodes.filter(n => n.scenarios.includes(s));
}

export function visibleEdges(g: Graph, s: Scenario, includeInferred: boolean): GraphEdge[] {
  const ids = new Set(visibleNodes(g, s).map(n => n.id));
  return g.edges.filter(e => e.scenarios.includes(s) && (includeInferred || e.status !== 'inferred') && ids.has(e.from) && ids.has(e.to));
}

export function drawn(g: Graph, zone: Zone): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const home = new Map(g.nodes.map(n => [n.id, n.zone]));
  const other: Zone | null = zone === 'verdict' ? 'automation' : null;
  const edges = g.edges.filter(e => e.status !== 'inferred' && [home.get(e.from), home.get(e.to)].includes(zone) && ![home.get(e.from), home.get(e.to)].includes(other as Zone));
  const ids = new Set([...g.nodes.filter(n => n.zone === zone).map(n => n.id), ...edges.flatMap(e => [e.from, e.to])]);
  return { nodes: g.nodes.filter(n => ids.has(n.id)), edges };
}

export function evRef(e: { path: string; lines: [number, number] }): string {
  return e.lines[0] === e.lines[1] ? `${e.path}:${e.lines[0]}` : `${e.path}:${e.lines[0]}-${e.lines[1]}`;
}
