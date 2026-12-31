const AGENT_COMMANDS = [
  { id: 'claude-code', label: 'Claude Code', cmd: 'claude' },
  { id: 'codex', label: 'Codex', cmd: 'codex' },
  { id: 'opencode', label: 'OpenCode', cmd: 'opencode' },
  { id: 'pi', label: 'Pi', cmd: 'pi' },
  { id: 'antigravity', label: 'Antigravity', cmd: 'agy' },
  { id: 'copilot', label: 'Copilot CLI', cmd: 'copilot' },
] as const;

export function agentOpeners(agents: readonly string[]): Array<{ label: string, cmd: string }> {
  return AGENT_COMMANDS.filter(a => agents.includes(a.id)).map(({ label, cmd }) => ({ label, cmd }));
}

const MCP_PURPOSE: Record<string, { es: string, en: string }> = {
  context7: { es: 'documentación de librerías', en: 'library documentation' },
  dbhub: { es: 'consultas a la base de datos', en: 'database queries' },
  openapi: { es: 'leer el esquema de tu API', en: 'reading your API schema' },
};

export interface PendingMcp {
  id: string
  missing: string[]
  purpose: { es: string, en: string } | undefined
}

export function pendingMcps(
  servers: readonly string[],
  statuses: Readonly<Record<string, string | undefined>>,
  required: Readonly<Record<string, readonly string[]>>,
  has: (name: string) => boolean,
): PendingMcp[] {
  return servers
    .filter(id => statuses[id] !== 'configured-with-key' && statuses[id] !== 'configured-no-key')
    .map(id => ({ id, missing: (required[id] ?? []).filter(name => !has(name)), purpose: MCP_PURPOSE[id] }));
}
