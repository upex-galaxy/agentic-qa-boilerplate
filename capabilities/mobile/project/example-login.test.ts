import { describe, expect, test } from 'bun:test';
import { exampleLoginSkipReason } from './example-login.ts';

describe('example login gate', () => {
  test('a build alone does not run the example', () => {
    expect(exampleLoginSkipReason({ MOBILE_APP: 'app.apk' })).toContain('MOBILE_RUN_EXAMPLE_LOGIN');
    expect(exampleLoginSkipReason({ MOBILE_APP: 'app.apk', MOBILE_RUN_EXAMPLE_LOGIN: 'false' })).toBeDefined();
  });

  test('the opt-in still needs a build', () => {
    expect(exampleLoginSkipReason({ MOBILE_RUN_EXAMPLE_LOGIN: 'true' })).toContain('MOBILE_APP');
    expect(exampleLoginSkipReason({ MOBILE_RUN_EXAMPLE_LOGIN: 'true', MOBILE_APP: 'app.apk' })).toBeUndefined();
  });
});
