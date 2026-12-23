import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { extract } from './extract.ts';
import { stable, validate } from './graph.ts';
import type { Graph } from './graph.ts';
import { html } from './html.ts';
import { diagramMarkdown, illustrateFlow, mermaid } from './mermaid.ts';
import { Source } from './source.ts';

export interface ScanOptions {
  repo: string;
  rev?: string;
  home?: string;
  includeInferred?: boolean;
}

export interface ScanResult {
  dir: string;
  graph: Graph;
  files: string[];
}

function realAncestor(path: string): string {
  let p = path;
  while (!existsSync(p)) p = dirname(p);
  return join(realpathSync(p), relative(p, path));
}

export function outputDir(src: Source, home: string): string {
  const dir = join(resolve(home), src.name, src.revision);
  const rel = relative(realpathSync(src.root), realAncestor(dir));
  if (rel === '' || (!rel.startsWith('..') && !rel.startsWith('/'))) throw new Error(`refusing to write inside the scanned checkout: ${dir}`);
  return dir;
}

export function scan(opts: ScanOptions): ScanResult {
  const src = Source.open(opts.repo, opts.rev ?? 'HEAD');
  const home = opts.home ?? process.env.HARNESS_MAP_HOME ?? join(homedir(), '.harness-map');
  const dir = outputDir(src, home);
  const graph = extract(src);
  const errors = validate(graph, src);
  if (errors.length > 0) throw new Error(`graph failed evidence validation:\n${errors.join('\n')}`);
  const inf = opts.includeInferred ?? false;
  mkdirSync(dir, { recursive: true });
  const outputs: Record<string, string> = {
    'graph.json': stable(graph),
    'graph.pr.mmd': mermaid(graph, 'pr', inf),
    'graph.push.mmd': mermaid(graph, 'push', inf),
    'diagram.md': diagramMarkdown(graph, inf),
    'view.html': html(graph, src),
    'illustrate-flow.pr.json': stable(illustrateFlow(graph, 'pr', inf)),
    'illustrate-flow.push.json': stable(illustrateFlow(graph, 'push', inf)),
  };
  for (const [name, text] of Object.entries(outputs)) writeFileSync(join(dir, name), text);
  return { dir, graph, files: Object.keys(outputs).sort() };
}

export function verify(graphPath: string, repo: string): string[] {
  const g = JSON.parse(readFileSync(graphPath, 'utf8')) as Graph;
  const src = Source.open(repo, g.revision);
  return validate(g, src);
}

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export function main(args: string[]): number {
  const cmd = args[0];
  const repo = arg(args, '--repo') ?? process.cwd();
  if (cmd === 'scan') {
    const r = scan({ repo, rev: arg(args, '--rev'), home: arg(args, '--out'), includeInferred: args.includes('--include-inferred') });
    const shown = r.graph.edges.filter(e => e.status !== 'inferred').length;
    process.stdout.write(`${r.dir}\n${r.graph.nodes.length} nodes, ${shown} arrows (${r.graph.edges.length - shown} inferred hidden), ${r.graph.gaps.length} gaps\n`);
    return 0;
  }
  if (cmd === 'verify') {
    const path = args[1];
    if (!path) {
      process.stderr.write('usage: verify <graph.json> [--repo <dir>]\n');
      return 2;
    }
    const errors = verify(path, repo);
    process.stdout.write(errors.length === 0 ? 'every arrow resolves to pinned evidence\n' : `${errors.join('\n')}\n`);
    return errors.length === 0 ? 0 : 1;
  }
  process.stderr.write('usage: cli.ts scan [--repo <dir>] [--rev <rev>] [--out <home>] [--include-inferred]\n       cli.ts verify <graph.json> [--repo <dir>]\n');
  return 2;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(1);
  }
}
