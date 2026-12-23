import type { HintTool } from './os-hints.ts';

import { describe, expect, test } from 'bun:test';

import { hintText, installHint, osOf, upgradeHint } from './os-hints.ts';

const TOOLS: HintTool[] = ['bun', 'node', 'git', 'gh', 'acli', 'engram', 'op', 'jq', 'rg', 'varlock', 'orca', 'python'];
const PLATFORMS = ['darwin', 'win32', 'linux'] as const;

/** Package managers that belong to one OS: showing one on another OS is the bug this file guards. */
const FOREIGN: Record<(typeof PLATFORMS)[number], RegExp> = {
  darwin: /\b(?:winget|apt|apt-get|dnf|pacman|Invoke-WebRequest)\b/,
  win32: /\b(?:brew|apt|apt-get|dnf|pacman|sudo)\b|\bcurl\b/,
  linux: /\b(?:brew install --cask|winget|Invoke-WebRequest)\b/,
};

describe('osOf', () => {
  test('darwin and win32 are themselves; every other platform is treated as linux', () => {
    expect([osOf('darwin'), osOf('win32'), osOf('linux'), osOf('freebsd')]).toEqual(['darwin', 'win32', 'linux', 'linux']);
  });
});

describe('installHint, the whole matrix', () => {
  for (const platform of PLATFORMS) {
    for (const tool of TOOLS) {
      test(`${tool} on ${platform} names an official page and never another OS's package manager`, () => {
        const hint = installHint(tool, { platform, has: () => false });
        expect(hint.docs).toMatch(/^https:\/\//);
        const text = hintText(hint);
        if (platform === 'win32') { expect(text, text).not.toMatch(FOREIGN.win32); }
        else { expect(text, text).not.toMatch(FOREIGN[platform]); }
      });
    }
  }

  test('Windows never sees brew, apt, curl or sudo, for any tool, even when brew is on PATH', () => {
    for (const tool of TOOLS) {
      const text = hintText(installHint(tool, { platform: 'win32', has: () => true }));
      expect(text, `${tool}: ${text}`).not.toMatch(/\bbrew\b|\bapt\b|\bsudo\b/);
    }
  });

  test('bun: the PowerShell one-liner on Windows, the shell installer elsewhere', () => {
    expect(installHint('bun', { platform: 'win32' }).cmd).toBe('powershell -c "irm bun.sh/install.ps1 | iex"');
    expect(installHint('bun', { platform: 'darwin' }).cmd).toBe('curl -fsSL https://bun.sh/install | bash');
    expect(installHint('bun', { platform: 'linux' }).cmd).toBe('curl -fsSL https://bun.sh/install | bash');
  });

  test('Engram follows its own installation guide: Homebrew on macOS, go install or the release binary on Windows', () => {
    expect(installHint('engram', { platform: 'darwin' }).cmd).toBe('brew install gentleman-programming/tap/engram');
    const win = installHint('engram', { platform: 'win32', has: bin => bin === 'go' });
    expect(win.cmd).toBe('go install github.com/Gentleman-Programming/engram/v3/cmd/engram@latest');
    expect(installHint('engram', { platform: 'win32', has: () => false })).toMatchObject({ cmd: null, docs: 'https://github.com/Gentleman-Programming/engram/releases' });
    expect(hintText(installHint('engram', { platform: 'win32', has: () => false }))).toBe('https://github.com/Gentleman-Programming/engram/releases');
  });

  test('Engram on Linux uses Homebrew only when it is there, then go, then the release page', () => {
    expect(installHint('engram', { platform: 'linux', has: bin => bin === 'brew' }).cmd).toBe('brew install gentleman-programming/tap/engram');
    expect(installHint('engram', { platform: 'linux', has: bin => bin === 'go' }).cmd).toContain('go install');
    expect(installHint('engram', { platform: 'linux', has: () => false }).cmd).toBeNull();
  });

  test('acli: Homebrew on macOS, the signed binary of the right CPU on Windows and Linux', () => {
    expect(installHint('acli', { platform: 'darwin' }).cmd).toBe('brew tap atlassian/homebrew-acli && brew install acli');
    expect(installHint('acli', { platform: 'win32', arch: 'x64' }).cmd).toContain('acli_windows_amd64/acli.exe');
    expect(installHint('acli', { platform: 'win32', arch: 'arm64' }).cmd).toContain('acli_windows_arm64/acli.exe');
    expect(installHint('acli', { platform: 'linux', arch: 'arm64' }).cmd).toContain('acli_linux_arm64/acli');
    expect(installHint('acli', { platform: 'win32' }).note?.en).toContain('PATH');
    expect(hintText(installHint('acli', { platform: 'win32', arch: 'x64' }), 'es')).toContain('luego deja acli.exe');
  });

  test('the Linux package line follows the distro manager that exists', () => {
    expect(installHint('jq', { platform: 'linux', has: () => false }).cmd).toBe('sudo apt install jq');
    expect(installHint('jq', { platform: 'linux', has: bin => bin === 'dnf' }).cmd).toBe('sudo dnf install jq');
    expect(installHint('jq', { platform: 'linux', has: bin => bin === 'pacman' }).cmd).toBe('sudo pacman -S jq');
    expect(installHint('jq', { platform: 'linux', has: bin => bin === 'dnf' || bin === 'apt' }).cmd).toBe('sudo apt install jq');
  });

  test('a tool with no command on an OS points at its official page instead of inventing one', () => {
    expect(installHint('op', { platform: 'linux' }).cmd).toBeNull();
    expect(hintText(installHint('op', { platform: 'linux' }))).toBe('https://developer.1password.com/docs/cli/get-started/');
    expect(installHint('orca', { platform: 'win32' }).cmd).toBeNull();
    expect(installHint('node', { platform: 'linux' }).cmd).toBeNull();
  });

  test('python names its follow-up step', () => {
    expect(hintText(installHint('python', { platform: 'win32' }))).toBe('winget install Python.Python.3.12, then: py -m pip install pillow');
    expect(hintText(installHint('python', { platform: 'win32' }), 'es')).toBe('winget install Python.Python.3.12, luego: py -m pip install pillow');
    expect(installHint('python', { platform: 'darwin' }).cmd).toBe('brew install python pillow');
  });
});

describe('upgradeHint', () => {
  test('git and Engram upgrade with the OS-native command', () => {
    expect(upgradeHint('git', { platform: 'darwin' })).toBe('brew upgrade git');
    expect(upgradeHint('git', { platform: 'win32' })).toBe('winget upgrade Git.Git');
    expect(upgradeHint('git', { platform: 'linux' })).toBe('sudo apt install --only-upgrade git');
    expect(upgradeHint('engram', { platform: 'darwin' })).toBe('brew update && brew upgrade engram');
    expect(upgradeHint('engram', { platform: 'win32', has: () => false })).toBeNull();
    expect(upgradeHint('engram', { platform: 'win32', has: bin => bin === 'go' })).toContain('go install');
  });
});
