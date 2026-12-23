/**
 * @fileoverview The one place that says how to install a command-line tool on
 * the machine in front of us. Every install hint the installer, the preflight
 * and `setup:doctor` print comes from `installHint`, so a Windows user is never
 * shown `brew install` and a Mac user never `winget install`.
 *
 * Pure: the platform, the CPU and the "is this binary on PATH" probe are
 * arguments, so a test covers `darwin`, `win32` and `linux` on any machine.
 * Built-ins only (the preflight runs before `bun install`), proven by
 * `cli/lib/ui/imports.test.ts`.
 *
 * Sources, one line each:
 *   bun       bun.sh/docs/installation
 *   engram    github.com/Gentleman-Programming/engram/blob/main/docs/INSTALLATION.md
 *   acli      developer.atlassian.com/cloud/acli/guides/install-acli
 *   op        developer.1password.com/docs/cli/get-started
 *   varlock   varlock.dev/getting-started/installation
 *
 * Shared file: byte-identical in agentic-qa-boilerplate and agentic-dev-boilerplate.
 */

export type Os = 'darwin' | 'win32' | 'linux';

export type HintTool = 'bun' | 'node' | 'git' | 'gh' | 'acli' | 'engram' | 'op' | 'jq' | 'rg' | 'varlock' | 'orca' | 'python';

export interface InstallHint {
  /** A command the person can paste, or null when the official route is a download page. */
  cmd: string | null
  /** The official page: always present, the fallback when `cmd` is null or does not fit. */
  docs: string
  /** A second command that follows `cmd` (`pip install` after Python), when there is one. */
  then?: string
  /** A sentence that goes with the command, in both languages of the installer. */
  note?: { en: string, es: string }
}

export interface HintOptions {
  platform?: string
  arch?: string
  /** Whether a binary is on PATH; unknown binaries read as absent. */
  has?: (bin: string) => boolean
}

export function osOf(platform: string): Os {
  return platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'win32' : 'linux';
}

const GO_ENGRAM = 'go install github.com/Gentleman-Programming/engram/v3/cmd/engram@latest';
const ENGRAM_RELEASES = 'https://github.com/Gentleman-Programming/engram/releases';

/** The distro package manager the Linux hints use: apt unless only dnf or pacman is present. */
function linuxPackage(pkg: string, has: (bin: string) => boolean): string {
  if (!has('apt') && !has('apt-get')) {
    if (has('dnf')) { return `sudo dnf install ${pkg}`; }
    if (has('pacman')) { return `sudo pacman -S ${pkg}`; }
  }
  return `sudo apt install ${pkg}`;
}

export function installHint(tool: HintTool, opts: HintOptions = {}): InstallHint {
  const os = osOf(opts.platform ?? process.platform);
  const has = opts.has ?? (() => false);
  const cpu = (opts.arch ?? process.arch) === 'arm64' ? 'arm64' : 'amd64';
  switch (tool) {
    case 'bun':
      return { cmd: os === 'win32' ? 'powershell -c "irm bun.sh/install.ps1 | iex"' : 'curl -fsSL https://bun.sh/install | bash', docs: 'https://bun.sh/docs/installation' };
    case 'node':
      return { cmd: os === 'darwin' ? 'brew install node' : os === 'win32' ? 'winget install OpenJS.NodeJS.LTS' : null, docs: 'https://nodejs.org/en/download' };
    case 'git':
      return { cmd: os === 'darwin' ? 'brew install git' : os === 'win32' ? 'winget install Git.Git' : linuxPackage('git', has), docs: 'https://git-scm.com/downloads' };
    case 'gh':
      return { cmd: os === 'darwin' ? 'brew install gh' : os === 'win32' ? 'winget install GitHub.cli' : null, docs: os === 'linux' ? 'https://github.com/cli/cli/blob/trunk/docs/install_linux.md' : 'https://cli.github.com' };
    case 'acli':
      if (os === 'darwin') { return { cmd: 'brew tap atlassian/homebrew-acli && brew install acli', docs: 'https://developer.atlassian.com/cloud/acli/guides/install-acli/' }; }
      if (os === 'win32') {
        return {
          cmd: `Invoke-WebRequest -Uri https://acli.atlassian.com/windows/latest/acli_windows_${cpu}/acli.exe -OutFile acli.exe`,
          note: { en: 'then put acli.exe in a folder on your PATH', es: 'luego deja acli.exe en una carpeta de tu PATH' },
          docs: 'https://developer.atlassian.com/cloud/acli/guides/install-acli/',
        };
      }
      return {
        cmd: `curl -LO "https://acli.atlassian.com/linux/latest/acli_linux_${cpu}/acli" && chmod +x acli && sudo install -o root -g root -m 0755 acli /usr/local/bin/acli`,
        docs: 'https://developer.atlassian.com/cloud/acli/guides/install-acli/',
      };
    case 'engram':
      if (os === 'darwin') { return has('brew') || !has('go') ? { cmd: 'brew install gentleman-programming/tap/engram', docs: ENGRAM_RELEASES } : { cmd: GO_ENGRAM, docs: ENGRAM_RELEASES }; }
      if (os === 'win32') { return { cmd: has('go') ? GO_ENGRAM : null, docs: ENGRAM_RELEASES }; }
      return { cmd: has('brew') ? 'brew install gentleman-programming/tap/engram' : has('go') ? GO_ENGRAM : null, docs: ENGRAM_RELEASES };
    case 'op':
      return { cmd: os === 'darwin' ? 'brew install 1password-cli' : os === 'win32' ? 'winget install AgileBits.1Password.CLI' : null, docs: 'https://developer.1password.com/docs/cli/get-started/' };
    case 'jq':
      return { cmd: os === 'darwin' ? 'brew install jq' : os === 'win32' ? 'winget install jqlang.jq' : linuxPackage('jq', has), docs: 'https://jqlang.org/download/' };
    case 'rg':
      return { cmd: os === 'darwin' ? 'brew install ripgrep' : os === 'win32' ? 'winget install BurntSushi.ripgrep.MSVC' : linuxPackage('ripgrep', has), docs: 'https://github.com/BurntSushi/ripgrep#installation' };
    case 'varlock':
      return {
        cmd: os === 'darwin' ? 'brew install dmno-dev/tap/varlock' : os === 'win32' ? 'npm i -g varlock' : 'curl -sSfL https://varlock.dev/install.sh | sh -s',
        docs: 'https://varlock.dev/getting-started/installation',
      };
    case 'orca':
      return { cmd: os === 'darwin' ? 'brew install --cask stablyai/orca/orca' : null, docs: 'https://www.onorca.dev/docs/install' };
    case 'python':
      if (os === 'win32') { return { cmd: 'winget install Python.Python.3.12', then: 'py -m pip install pillow', docs: 'https://www.python.org/downloads/' }; }
      if (os === 'darwin') { return { cmd: 'brew install python pillow', docs: 'https://www.python.org/downloads/' }; }
      return { cmd: linuxPackage('python3 python3-pil', has), note: { en: 'or a venv: python3 -m venv .venv && .venv/bin/pip install pillow', es: 'o un venv: python3 -m venv .venv && .venv/bin/pip install pillow' }, docs: 'https://www.python.org/downloads/' };
  }
}

/** The upgrade command for the tools the preflight asks to upgrade; null when the route is a download. */
export function upgradeHint(tool: 'git' | 'engram', opts: HintOptions = {}): string | null {
  const os = osOf(opts.platform ?? process.platform);
  const has = opts.has ?? (() => false);
  if (tool === 'git') { return os === 'darwin' ? 'brew upgrade git' : os === 'win32' ? 'winget upgrade Git.Git' : 'sudo apt install --only-upgrade git'; }
  if (os === 'darwin') { return 'brew update && brew upgrade engram'; }
  if (os === 'win32') { return has('go') ? GO_ENGRAM : null; }
  return has('brew') ? 'brew update && brew upgrade engram' : has('go') ? GO_ENGRAM : null;
}

/** The text a message shows for a hint: the command (with its follow-up and note), or the official page when there is no command. */
export function hintText(hint: InstallHint, lang: 'en' | 'es' = 'en'): string {
  if (hint.cmd === null) { return hint.docs; }
  const then = hint.then ? `${hint.cmd}, ${lang === 'es' ? 'luego' : 'then'}: ${hint.then}` : hint.cmd;
  return hint.note ? `${then} (${hint.note[lang]})` : then;
}
