import type { GraphEdge, GraphNode, Zone } from './graph.ts';

const ZONE_ORDER: Zone[] = ['verdict', 'policy', 'instructions', 'feedback', 'delegation', 'tools', 'skills'];
const GRID_COLS: Partial<Record<Zone, number>> = { skills: 6, tools: 4, instructions: 4 };
const MAX_RANK_ROWS = 5;

function ranks(nodes: GraphNode[], edges: GraphEdge[]): Map<string, number> {
  const ids = new Set(nodes.map(n => n.id));
  const rank = new Map(nodes.map(n => [n.id, 0]));
  const intra = edges.filter(e => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  for (let i = 0; i < nodes.length; i++) {
    let changed = false;
    for (const e of intra) {
      const next = (rank.get(e.from) ?? 0) + 1;
      if (next > (rank.get(e.to) ?? 0) && next <= nodes.length) {
        rank.set(e.to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return rank;
}

function place(nodes: GraphNode[], edges: GraphEdge[], zone: Zone): { cols: number; rows: number; at: Map<string, [number, number]> } {
  const at = new Map<string, [number, number]>();
  const gridCols = GRID_COLS[zone];
  if (gridCols) {
    nodes.forEach((n, i) => at.set(n.id, [i % gridCols, Math.floor(i / gridCols)]));
    return { cols: Math.min(gridCols, nodes.length), rows: Math.ceil(nodes.length / gridCols), at };
  }
  const rank = ranks(nodes, edges);
  const maxRank = Math.max(0, ...rank.values());
  const rowOf = new Map<string, number>();
  let col = 0;
  let rows = 0;
  for (let r = 0; r <= maxRank; r++) {
    const inRank = nodes.filter(n => rank.get(n.id) === r);
    if (inRank.length === 0) continue;
    inRank.sort((a, b) => {
      const pa = edges.filter(e => e.to === a.id).map(e => rowOf.get(e.from) ?? 0);
      const pb = edges.filter(e => e.to === b.id).map(e => rowOf.get(e.from) ?? 0);
      const ba = pa.length ? pa.reduce((x, y) => x + y, 0) / pa.length : 1e9;
      const bb = pb.length ? pb.reduce((x, y) => x + y, 0) / pb.length : 1e9;
      return ba - bb || a.id.localeCompare(b.id);
    });
    inRank.forEach((n, i) => {
      const sub = Math.floor(i / MAX_RANK_ROWS);
      const row = i % MAX_RANK_ROWS;
      rowOf.set(n.id, row);
      at.set(n.id, [col + sub, row]);
      rows = Math.max(rows, row + 1);
    });
    col += Math.ceil(inRank.length / MAX_RANK_ROWS);
  }
  return { cols: col, rows, at };
}

export function layout(nodes: GraphNode[], edges: GraphEdge[]): void {
  const blocks = ZONE_ORDER.map((zone) => {
    const zn = nodes.filter(n => n.zone === zone).sort((a, b) => a.id.localeCompare(b.id));
    return { zn, p: zn.length ? place(zn, edges, zone) : null };
  }).filter(b => b.p !== null) as { zn: GraphNode[]; p: ReturnType<typeof place> }[];
  const heights = [0, 0];
  const widths = [0, 0];
  const side: number[] = [];
  blocks.forEach((b, i) => {
    const c = heights[1] < heights[0] ? 1 : 0;
    side[i] = c;
    heights[c] += b.p.rows + 1;
    widths[c] = Math.max(widths[c], b.p.cols);
  });
  const offset = [0, widths[0] + 1];
  const y = [0, 0];
  blocks.forEach((b, i) => {
    const c = side[i];
    for (const n of b.zn) {
      const [col, row] = b.p.at.get(n.id) ?? [0, 0];
      n.pos = { col: offset[c] + col, row: y[c] + row };
    }
    y[c] += b.p.rows + 1;
  });
}
