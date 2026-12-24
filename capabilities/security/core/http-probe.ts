import type { IncomingHttpHeaders } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isSafePath } from './guard.ts';

export const READ_METHODS = ['GET', 'HEAD', 'OPTIONS', 'TRACE'] as const;
export const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof READ_METHODS)[number] | (typeof WRITE_METHODS)[number];

export interface ProbeResponse {
  method: HttpMethod
  url: string
  status: number
  headers: IncomingHttpHeaders
  setCookie: string[]
  body: string
}

export type ProbeFailure = 'connection' | 'timeout';

export class ProbeError extends Error {
  constructor(readonly reason: ProbeFailure, message: string) { super(message); }
}

export interface ProbeOptions {
  baseUrl: string
  active?: boolean
  timeoutMs?: number
  maxBodyBytes?: number
}

/**
 * One request at a time, on the target's own host. It uses `node:http` because
 * `fetch` forbids TRACE, and it never follows a redirect, so a target cannot send
 * the run to a host the guard did not approve.
 */
export class HttpProbe {
  readonly active: boolean;
  private readonly base: URL;
  private readonly timeoutMs: number;
  private readonly maxBodyBytes: number;

  constructor(options: ProbeOptions) {
    this.base = new URL(options.baseUrl);
    this.active = options.active === true;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxBodyBytes = options.maxBodyBytes ?? 262_144;
  }

  get secure(): boolean { return this.base.protocol === 'https:'; }

  urlFor(path: string): URL {
    const refusal = `"${path}" is not a path on the target's host`;
    if (!isSafePath(path)) { throw new Error(refusal); }
    const url = new URL(`${this.base.origin}${this.base.pathname.replace(/\/+$/, '')}${path}`);
    if (url.origin !== this.base.origin) { throw new Error(refusal); }
    return url;
  }

  async send(method: HttpMethod, path: string, headers: Record<string, string> = {}): Promise<ProbeResponse> {
    if (!this.active && !(READ_METHODS as readonly string[]).includes(method)) {
      throw new Error(`${method} is an active check: it needs --active and allow_active: true`);
    }
    const url = this.urlFor(path);
    const open = this.secure ? httpsRequest : httpRequest;
    const signal = AbortSignal.timeout(this.timeoutMs);
    return new Promise((resolve, reject) => {
      const fail = (): void => {
        reject(signal.aborted
          ? new ProbeError('timeout', `${method} ${url.pathname}: no answer in ${this.timeoutMs} ms`)
          : new ProbeError('connection', `${method} ${url.pathname}: connection failed`));
      };
      const req = open(url, { method, headers: { 'user-agent': 'kata-security-probe', 'accept': '*/*', ...headers }, agent: false, signal }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const done = (): void => {
          resolve({ method, url: url.href, status: res.statusCode ?? 0, headers: res.headers, setCookie: res.headers['set-cookie'] ?? [], body: Buffer.concat(chunks).toString('utf8') });
        };
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk.subarray(0, this.maxBodyBytes - size));
          size += chunk.length;
          if (size >= this.maxBodyBytes) { done(); res.destroy(); }
        });
        res.on('end', done);
        res.on('error', fail);
      });
      req.on('error', fail);
      req.end();
    });
  }
}
