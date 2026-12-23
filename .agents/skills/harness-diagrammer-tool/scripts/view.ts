import type { Graph, GraphEdge, GraphNode, Scenario, Zone } from './graph.ts';

export const ZONE_LABEL: Record<Zone, string> = {
  instructions: 'Instructions',
  skills: 'Skills',
  delegation: 'Delegation',
  feedback: 'Hooks and extensions',
  tools: 'MCP tools',
  policy: 'Policy',
  verdict: 'Verdict (CI)',
};

export const SCENARIOS: Scenario[] = ['pr', 'push'];

export function visibleNodes(g: Graph, s: Scenario): GraphNode[] {
  return g.nodes.filter(n => n.scenarios.includes(s));
}

export function visibleEdges(g: Graph, s: Scenario, includeInferred: boolean): GraphEdge[] {
  const ids = new Set(visibleNodes(g, s).map(n => n.id));
  return g.edges.filter(e => e.scenarios.includes(s) && (includeInferred || e.status !== 'inferred') && ids.has(e.from) && ids.has(e.to));
}

export function evRef(e: { path: string; lines: [number, number] }): string {
  return e.lines[0] === e.lines[1] ? `${e.path}:${e.lines[0]}` : `${e.path}:${e.lines[0]}-${e.lines[1]}`;
}
