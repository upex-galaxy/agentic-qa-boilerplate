/**
 * @fileoverview Consumer script: a flow, a profile and the objectives, bound together.
 * Run it through `core/cli.ts`, which prepares `PERF_INPUT` and the guard check.
 * Tokens are created once in `setup()` and passed to every iteration; a login per
 * iteration would test the auth provider's rate limiter, not the app.
 */

import { iteration } from '../../core/flow-base.ts';
import { buildOptions, loadInput } from '../../core/perf-context.ts';
import { HomeFlow } from '../flows/home.flow.ts';

const input = loadInput();

export const options = buildOptions(input);

export function setup(): { token?: string } {
  return {};
}

export default function (data: { token?: string }): void {
  iteration(() => new HomeFlow(input, data.token).run());
}
