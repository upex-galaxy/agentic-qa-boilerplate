/** Why the shipped example login does not run, or undefined when a person opted in and gave a build. */
export function exampleLoginSkipReason(env: Record<string, string | undefined> = process.env): string | undefined {
  if (env.MOBILE_RUN_EXAMPLE_LOGIN !== 'true') { return 'MOBILE_RUN_EXAMPLE_LOGIN is not true: the example login needs the example app, API and password'; }
  if ((env.MOBILE_APP ?? '') === '') { return 'MOBILE_APP is not set: no build to test'; }
  return undefined;
}
