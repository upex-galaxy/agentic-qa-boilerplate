import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { buildSchema, parse, validate } from 'graphql';
import { MUTATIONS } from './graphql.ts';

const schema = buildSchema(readFileSync(join(import.meta.dir, 'xray-schema.graphql'), 'utf8'));

describe('MUTATIONS against the Xray schema snapshot', () => {
  test.each(Object.entries(MUTATIONS))('%s is a valid operation', (_name, document) => {
    expect(validate(schema, parse(document)).map(error => error.message)).toEqual([]);
  });
});
