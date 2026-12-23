import { describe, expect, test } from 'bun:test';

import { EXTERNAL_CLIS, installHintForOS } from './install.ts';

const PLATFORMS = ['darwin', 'win32', 'linux'] as const;

describe('bun setup names the right install command for every missing CLI', () => {
  for (const platform of PLATFORMS) {
    test(`on ${platform} no hint carries another OS's package manager, and none is a guess from the tool's name`, () => {
      for (const cli of EXTERNAL_CLIS) {
        const hint = installHintForOS(cli, platform, () => false);
        if (platform !== 'darwin') { expect(hint, `${cli.name}: ${hint}`).not.toMatch(/\bbrew\b/); }
        if (platform !== 'win32') { expect(hint, `${cli.name}: ${hint}`).not.toMatch(/\bwinget\b|Invoke-WebRequest/); }
        if (platform === 'win32') { expect(hint, `${cli.name}: ${hint}`).not.toMatch(/\bapt\b|\bsudo\b/); }
        expect(hint, cli.name).not.toBe(`winget install ${cli.name}`);
        expect(hint, cli.name).not.toBe(`apt install ${cli.name}`);
      }
    });
  }

  test('a tool with no command of its own gets its official page, never a made-up winget line', () => {
    const resend = EXTERNAL_CLIS.find(c => c.name === 'resend')!;
    for (const platform of PLATFORMS) { expect(installHintForOS(resend, platform, () => false)).toBe(resend.docs); }
  });

  test('the catalog keeps no static install string of its own that names a package manager', () => {
    for (const cli of EXTERNAL_CLIS) {
      if (cli.install !== undefined) { expect(cli.install, cli.name).not.toMatch(/\bbrew\b|\bwinget\b|\bapt\b/); }
    }
  });

  test('Windows gets Python through winget and the py launcher, and Linux the distro package', () => {
    const python = EXTERNAL_CLIS.find(c => c.name === 'python3')!;
    expect(installHintForOS(python, 'win32', () => false)).toMatch(/^winget install Python\.Python\.3\.12, (?:then|luego): py -m pip install pillow$/);
    expect(installHintForOS(python, 'linux', () => false)).toContain('sudo apt install python3 python3-pil');
    expect(installHintForOS(python, 'darwin', () => false)).toBe('brew install python pillow');
  });
});
