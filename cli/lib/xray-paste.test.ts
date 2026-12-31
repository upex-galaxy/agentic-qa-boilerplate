import { describe, expect, test } from 'bun:test';
import { parseXrayPaste } from './xray-paste.ts';

const BOTH = { XRAY_CLIENT_ID: 'abc123', XRAY_CLIENT_SECRET: 'def456' };

describe('parseXrayPaste', () => {
  test('a single value goes to the variable being asked', () => {
    expect(parseXrayPaste('  abc123 ', 'XRAY_CLIENT_ID')).toEqual({ XRAY_CLIENT_ID: 'abc123' });
    expect(parseXrayPaste('', 'XRAY_CLIENT_ID')).toEqual({});
  });

  test('a two-line KEY=value block fills both', () => {
    expect(parseXrayPaste('XRAY_CLIENT_ID=abc123\r\nXRAY_CLIENT_SECRET=def456\n', 'XRAY_CLIENT_ID')).toEqual(BOTH);
  });

  test('the same block with its newlines stripped by a password input fills both', () => {
    expect(parseXrayPaste('XRAY_CLIENT_ID=abc123XRAY_CLIENT_SECRET=def456', 'XRAY_CLIENT_ID')).toEqual(BOTH);
    expect(parseXrayPaste('export XRAY_CLIENT_ID="abc123"export XRAY_CLIENT_SECRET="def456"', 'XRAY_CLIENT_ID')).toEqual(BOTH);
  });

  test('one KEY=value line keeps its own name, not the asked one', () => {
    expect(parseXrayPaste('XRAY_CLIENT_SECRET = def456', 'XRAY_CLIENT_ID')).toEqual({ XRAY_CLIENT_SECRET: 'def456' });
  });

  test('a name with an empty value fills nothing', () => {
    expect(parseXrayPaste('XRAY_CLIENT_ID=', 'XRAY_CLIENT_ID')).toEqual({});
  });
});
