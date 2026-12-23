/**
 * @fileoverview Self-test fixture: every iteration throws. k6 exits 0 on that,
 * so the run is red only because `iteration_errors` has the threshold `rate==0`.
 */

import { iteration } from '../core/flow-base.ts';
import { buildOptions, loadInput } from '../core/perf-context.ts';

const input = loadInput();

export const options = buildOptions(input);

export default function (): void {
  iteration(() => { throw new Error('selftest: this iteration fails on purpose'); });
}
