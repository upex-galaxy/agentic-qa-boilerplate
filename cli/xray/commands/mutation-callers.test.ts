import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as client from '../lib/graphql.ts';
import { removeTests as removeFromExecution } from './exec.ts';
import { removeTests as removeFromSet } from './set.ts';
import { removeStep, updateStep } from './test.ts';

describe('commands whose mutation returns no entity', () => {
  let lines: string[];
  let graphqlSpy: ReturnType<typeof spyOn>;
  let logSpy: ReturnType<typeof spyOn>;

  const answer = (data: unknown): void => {
    graphqlSpy.mockImplementation((async () => data) as typeof client.graphql);
  };

  beforeEach(() => {
    lines = [];
    graphqlSpy = spyOn(client, 'graphql');
    logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    graphqlSpy.mockRestore();
    logSpy.mockRestore();
  });

  test('update-step prints the values sent and the warnings', async () => {
    answer({ updateTestStep: { warnings: ['attachment skipped'] } });

    await updateStep({ step: 'step-1', action: 'Open the page' }, []);

    expect(graphqlSpy).toHaveBeenCalledWith(client.MUTATIONS.updateTestStep, {
      stepId: 'step-1',
      step: { action: 'Open the page' },
    });
    const output = lines.join('\n');
    expect(output).toContain('step-1');
    expect(output).toContain('Action: Open the page');
    expect(output).toContain('attachment skipped');
    expect(output).not.toContain('undefined');
  });

  test('remove-step sends the step id alone', async () => {
    answer({ removeTestStep: null });

    await removeStep({ test: '10001', step: 'step-1' });

    expect(graphqlSpy).toHaveBeenCalledWith(client.MUTATIONS.removeTestStep, { stepId: 'step-1' });
  });

  test.each([
    ['exec remove-tests', async () => removeFromExecution({ execution: '10001', tests: '10002,10003' })],
    ['set remove-tests', async () => removeFromSet({ set: '10001', tests: '10002,10003' })],
  ])('%s reports the number of tests requested', async (_command, run) => {
    answer({});

    await run();

    expect(lines.join('\n')).toContain('Removed 2 tests');
  });
});
