import type { Graph, Scenario } from './graph.ts';
import { evRef, SCENARIOS, visibleEdges, visibleNodes, ZONE_LABEL } from './view.ts';
import type { Zone } from './graph.ts';

function q(s: string): string {
  return s.replace(/"/g, '#quot;').replace(/</g, '#lt;').replace(/>/g, '#gt;');
}

function cell(s: string): string {
  return s.replace(/\|/g, '\\|');
}

export function mermaid(g: Graph, scenario: Scenario, includeInferred: boolean): string {
  const index = new Map(g.nodes.map((n, i) => [n.id, `n${i}`]));
  const nodes = visibleNodes(g, scenario);
  const out = ['flowchart LR'];
  const zones = [...new Set(nodes.map(n => n.zone))].sort() as Zone[];
  for (const z of zones) {
    out.push(`  subgraph z_${z}["${q(ZONE_LABEL[z])}"]`);
    for (const n of nodes.filter(x => x.zone === z)) {
      const tag = n.connection === 'disconnected' ? ' (disconnected)' : '';
      out.push(`    ${index.get(n.id)}["${q(n.label + tag)}"]`);
    }
    out.push('  end');
  }
  const edges = visibleEdges(g, scenario, includeInferred);
  const styles: string[] = [];
  edges.forEach((e, i) => {
    const arrow = e.status === 'configured' ? '-->' : '-.->';
    out.push(`  ${index.get(e.from)} ${arrow}|${q(e.verb)}| ${index.get(e.to)}`);
    if (e.status === 'inferred') styles.push(`  linkStyle ${i} stroke-dasharray: 2 4`);
  });
  out.push(...styles);
  const dis = nodes.filter(n => n.connection === 'disconnected').map(n => index.get(n.id));
  if (dis.length > 0) {
    out.push('  classDef disconnected stroke-dasharray: 4 3');
    out.push(`  class ${dis.join(',')} disconnected`);
  }
  return `${out.join('\n')}\n`;
}

export function sourceTable(g: Graph, includeInferred: boolean): string {
  const rows = ['| Arrow | Scenario | Status | Condition | Source | Rule |', '|---|---|---|---|---|---|'];
  const hidden = g.edges.filter(e => e.status === 'inferred' && !includeInferred).length;
  for (const e of g.edges) {
    if (e.status === 'inferred' && !includeInferred) continue;
    rows.push(`| ${cell(`${e.from} ${e.verb} ${e.to}`)} | ${e.scenarios.join(', ')} | ${e.status} | ${cell(e.condition)} | ${e.evidence.map(x => `\`${evRef(x)}\``).join('<br>')} | ${[...new Set(e.evidence.map(x => x.rule))].join(', ')} |`);
  }
  const nodeRows = ['| Node | Kind | Status | Connection | Source |', '|---|---|---|---|---|'];
  for (const n of g.nodes) nodeRows.push(`| ${cell(n.id)} | ${n.kind} | ${n.status} | ${n.connection ?? ''} | ${n.evidence.map(x => `\`${evRef(x)}\``).join('<br>')} |`);
  const gaps = g.gaps.length === 0 ? ['None.'] : g.gaps.map(x => `- \`${x.id}\`: ${x.note}`);
  return [`## Arrows (${hidden} inferred hidden)`, '', ...rows, '', '## Nodes', '', ...nodeRows, '', '## Gaps', '', ...gaps, ''].join('\n');
}

export function diagramMarkdown(g: Graph, includeInferred: boolean): string {
  const parts = [`# Harness map: ${g.repo} @ ${g.revision.slice(0, 12)}`, '', `Revision \`${g.revision}\`, parser \`${g.parser}\`.`, ''];
  for (const s of SCENARIOS) parts.push(`## ${s === 'pr' ? 'Pull request' : 'Push to a protected branch'}`, '', '```mermaid', mermaid(g, s, includeInferred).trimEnd(), '```', '');
  parts.push(sourceTable(g, includeInferred));
  return parts.join('\n');
}

export function illustrateFlow(g: Graph, scenario: Scenario, includeInferred: boolean): unknown {
  return {
    label: `Harness map of ${g.repo}: ${scenario === 'pr' ? 'pull request' : 'push'}`,
    nodes: visibleNodes(g, scenario).map(n => ({ id: n.id, text: n.label, sub: n.zone, accent: n.zone === 'verdict' })),
    edges: visibleEdges(g, scenario, includeInferred).map(e => [e.from, e.to]),
  };
}
