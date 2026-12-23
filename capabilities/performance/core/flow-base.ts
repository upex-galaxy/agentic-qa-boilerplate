/**
 * @fileoverview L2, runs inside k6: the base every flow extends.
 *
 * A flow is a reusable sequence of requests (one class per resource). The base
 * tags every request with a stable `name` so a URL with an id in it does not
 * create one metric series per id, runs checks, and applies think time.
 *
 * `iteration()` wraps the body of a script. k6 exits 0 when an iteration throws,
 * so the error is counted in `iteration_errors`, which `profiles.ts` binds to the
 * threshold `rate==0`: a broken script is a `violation`, never a green run.
 */

import type { RefinedResponse, ResponseType } from 'k6/http';
import type { PerfInput } from './perf-context.ts';
import { check, sleep } from 'k6';
import http from 'k6/http';
import { Rate } from 'k6/metrics';

export const iterationErrors = new Rate('iteration_errors');

export type Response = RefinedResponse<ResponseType | undefined>;

export abstract class FlowBase {
  constructor(protected readonly input: PerfInput, protected readonly token?: string) {}

  protected headers(extra: Record<string, string> = {}): Record<string, string> {
    return this.token === undefined ? extra : { Authorization: `Bearer ${this.token}`, ...extra };
  }

  /** `name` is the stable label of the request in the results, e.g. `GET /bookings/{id}`. */
  protected get(path: string, name: string): Response {
    return http.get(`${this.input.baseUrl}${path}`, { headers: this.headers(), tags: { name } });
  }

  protected post(path: string, name: string, body: unknown): Response {
    return http.post(`${this.input.baseUrl}${path}`, JSON.stringify(body), {
      headers: this.headers({ 'Content-Type': 'application/json' }),
      tags: { name },
    });
  }

  /** Records a named check; returns whether every condition held. */
  protected expect(response: Response, label: string, conditions: Record<string, (r: Response) => boolean>): boolean {
    const named: Record<string, (r: Response) => boolean> = {};
    for (const [key, fn] of Object.entries(conditions)) { named[`${label}: ${key}`] = fn; }
    return check(response, named);
  }

  protected think(): void {
    if (this.input.thinkTime > 0) { sleep(this.input.thinkTime * (0.5 + Math.random())); }
  }

  abstract run(): void;
}

/** Runs one iteration and counts an exception instead of letting it pass silently. */
export function iteration(body: () => void): void {
  try {
    body();
    iterationErrors.add(false);
  }
  catch (error) {
    iterationErrors.add(true);
    console.error(`iteration failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
