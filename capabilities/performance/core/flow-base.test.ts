import type { PerfInput } from './perf-context.ts';
import { beforeEach, describe, expect, mock, test } from 'bun:test';

interface Sent { method: string, url: string, body?: string, params: { headers: Record<string, string>, tags: Record<string, string> } }

const sent: Sent[] = [];

void mock.module('k6', () => ({ check: () => true, sleep: () => {} }));
void mock.module('k6/metrics', () => ({ Rate: class { add() {} } }));
void mock.module('k6/http', () => ({
  default: {
    get: (url: string, params: Sent['params']) => { sent.push({ method: 'GET', url, params }); return { status: 200 }; },
    post: (url: string, body: string, params: Sent['params']) => { sent.push({ method: 'POST', url, body, params }); return { status: 200 }; },
  },
}));

const { FlowBase } = await import('./flow-base.ts');

class McpFlow extends FlowBase {
  run(): void {
    this.post('/mcp', 'POST /mcp', { jsonrpc: '2.0' }, { headers: { 'Mcp-Method': 'tools/list', 'Mcp-Name': 'search' } });
  }

  list(): void { this.get('/items', 'GET /items', { headers: { 'X-Tenant': 'a' } }); }
  plain(): void { this.post('/items', 'POST /items', { a: 1 }); }
  override(): void { this.post('/items', 'POST /items', {}, { headers: { 'content-type': 'application/vnd.api+json', 'authorization': 'Basic x' } }); }
}

const flow = (token?: string) => new McpFlow({ baseUrl: 'http://localhost:1', thinkTime: 0 } as PerfInput, token);

describe('FlowBase headers', () => {
  beforeEach(() => { sent.length = 0; });

  test('post sends the extra headers next to the token and the content type', () => {
    flow('t0').run();
    expect(sent[0]).toEqual({
      method: 'POST',
      url: 'http://localhost:1/mcp',
      body: '{"jsonrpc":"2.0"}',
      params: {
        headers: { 'Authorization': 'Bearer t0', 'Content-Type': 'application/json', 'Mcp-Method': 'tools/list', 'Mcp-Name': 'search' },
        tags: { name: 'POST /mcp' },
      },
    });
  });

  test('get sends the extra headers too', () => {
    flow().list();
    expect(sent[0].params.headers).toEqual({ 'X-Tenant': 'a' });
  });

  test('a call without extra headers is unchanged', () => {
    flow().plain();
    expect(sent[0].params.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  test('an extra header replaces a default one whatever its case', () => {
    flow('t0').override();
    expect(sent[0].params.headers).toEqual({ 'content-type': 'application/vnd.api+json', 'authorization': 'Basic x' });
  });
});
