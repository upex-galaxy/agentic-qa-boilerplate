import type { GraphEdge, GraphNode } from './graph.ts';

export const CARD = { w: 208, h: 64 };
const GAP_X = 72;
const GAP_Y = 22;
const LANE = 18;
const PAD = 24;

export interface Box { id: string; x: number; y: number }
export interface Route { id: string; points: [number, number][] }
export interface Drawing { w: number; h: number; boxes: Box[]; routes: Route[] }

interface Slot { key: string; rank: number; h: number; y: number; ids: string[] }

function ends(e: GraphEdge): [string, string] {
  return e.verb === 'reads' ? [e.to, e.from] : [e.from, e.to];
}

function ranksOf(nodes: GraphNode[], edges: GraphEdge[]): Map<string, number> {
  const rank = new Map(nodes.map(n => [n.id, 0]));
  for (let i = 0; i < nodes.length; i++) {
    let moved = false;
    for (const [a, b] of edges.map(ends)) {
      const next = (rank.get(a) ?? 0) + 1;
      if (next > (rank.get(b) ?? 0) && next < nodes.length) {
        rank.set(b, next);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return rank;
}

function settle(slots: Slot[], want: number[]): void {
  const offset: number[] = [];
  let at = 0;
  slots.forEach((s, i) => {
    offset[i] = at;
    at += s.h + GAP_Y;
  });
  const blocks: { sum: number; n: number }[] = [];
  slots.forEach((_, i) => {
    let block = { sum: want[i] - offset[i], n: 1 };
    while (blocks.length && blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n > block.sum / block.n) {
      const last = blocks.pop() as { sum: number; n: number };
      block = { sum: last.sum + block.sum, n: last.n + block.n };
    }
    blocks.push(block);
  });
  let i = 0;
  for (const b of blocks) for (let k = 0; k < b.n; k++, i++) slots[i].y = b.sum / b.n + offset[i];
}

export function draw(nodes: GraphNode[], edges: GraphEdge[]): Drawing {
  if (nodes.length === 0) return { w: 0, h: 0, boxes: [], routes: [] };
  const ids = new Set(nodes.map(n => n.id));
  const links = edges.filter(e => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const rank = ranksOf(nodes, links);
  const slotOf = new Map<string, Slot>();
  const slots: Slot[] = [];
  const shared = new Map<string, Slot[]>();
  const one = (n: GraphNode) => (n.scenarios.length === 1 ? n.scenarios[0] : null);
  for (const n of [...nodes].sort((a, b) => Number(one(a) === 'push') - Number(one(b) === 'push') || a.id.localeCompare(b.id))) {
    const r = rank.get(n.id) ?? 0;
    const pool = `${r}|${n.kind}`;
    const free = one(n) === 'push' ? shared.get(pool)?.shift() : undefined;
    const slot = free ?? { key: n.id, rank: r, h: CARD.h, y: 0, ids: [] };
    slot.ids.push(n.id);
    slotOf.set(n.id, slot);
    if (!free) slots.push(slot);
    if (one(n) === 'pr') shared.set(pool, [...(shared.get(pool) ?? []), slot]);
  }
  const chains = new Map<string, Slot[]>();
  for (const e of links) {
    const [a, b] = ends(e).map(id => slotOf.get(id) as Slot);
    const key = `${a.key}>${b.key}`;
    if (chains.has(key)) continue;
    const chain = [a];
    for (let r = a.rank + 1; r < b.rank; r++) {
      const lane = { key: `${key}@${r}`, rank: r, h: LANE, y: 0, ids: [] };
      slots.push(lane);
      chain.push(lane);
    }
    chains.set(key, [...chain, b]);
  }
  const near = new Map<Slot, { before: Slot[]; after: Slot[] }>(slots.map(s => [s, { before: [], after: [] }]));
  for (const c of chains.values()) {
    for (let i = 1; i < c.length; i++) {
      near.get(c[i])?.before.push(c[i - 1]);
      near.get(c[i - 1])?.after.push(c[i]);
    }
  }
  const last = Math.max(...slots.map(s => s.rank));
  const columns = Array.from({ length: last + 1 }, (_, r) => slots.filter(s => s.rank === r));
  const mid = (s: Slot) => s.y + s.h / 2;
  const mean = (list: Slot[], own: Slot) => (list.length ? list.reduce((t, s) => t + mid(s), 0) / list.length : mid(own));
  for (const c of columns) settle(c, c.map(() => 0));
  for (let pass = 0; pass < 24; pass++) {
    const down = pass % 2 === 0;
    for (const c of down ? columns : [...columns].reverse()) {
      const want = new Map(c.map(s => [s, mean(near.get(s)?.[down ? 'before' : 'after'] ?? [], s)]));
      const order = new Map(c.map((s, i) => [s, i]));
      c.sort((a, b) => (want.get(a) ?? 0) - (want.get(b) ?? 0) || (order.get(a) ?? 0) - (order.get(b) ?? 0));
      settle(c, c.map(s => (want.get(s) ?? 0) - s.h / 2));
    }
  }
  const top = Math.min(...slots.map(s => s.y));
  const x = (r: number) => PAD + r * (CARD.w + GAP_X);
  for (const s of slots) s.y = Math.round(s.y - top + PAD);
  const boxes = nodes.map(n => ({ id: n.id, x: x(rank.get(n.id) ?? 0), y: (slotOf.get(n.id) as Slot).y }));
  const routes = links.map((e) => {
    const [a, b] = ends(e).map(id => slotOf.get(id) as Slot);
    const chain = chains.get(`${a.key}>${b.key}`) as Slot[];
    const points = chain.flatMap((s, i): [number, number][] => {
      const y = Math.round(mid(s));
      if (i === 0) return [[x(s.rank) + CARD.w, y]];
      if (i === chain.length - 1) return [[x(s.rank), y]];
      return [[x(s.rank), y], [x(s.rank) + CARD.w, y]];
    });
    return { id: e.id, points: e.verb === 'reads' ? points.reverse() : points };
  });
  return { w: x(last) + CARD.w + PAD, h: Math.max(...slots.map(s => s.y + s.h)) + PAD, boxes, routes };
}
