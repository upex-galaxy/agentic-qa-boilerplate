/** `bun capabilities/security/selftest/serve.ts <vulnerable|clean> [port]`: a loopback server to try the CLI on. */
import { cleanServer, vulnerableServer } from './fixtures.ts';

const [kind = 'vulnerable', port = '3000'] = process.argv.slice(2);
if (kind !== 'vulnerable' && kind !== 'clean') {
  console.error('usage: serve.ts <vulnerable|clean> [port]');
  process.exit(64);
}
const server = (kind === 'clean' ? cleanServer : vulnerableServer)(Number(port));
console.log(`${kind} fixture on http://localhost:${server.port}`);
