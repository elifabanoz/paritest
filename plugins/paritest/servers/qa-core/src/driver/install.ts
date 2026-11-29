// Installs pinned driver MCP packages once under ${CLAUDE_PLUGIN_DATA}/drivers and resolves their
// entry point from package.json "bin", so qa-core can start them with `node` directly (fast start,
// clean shutdown) instead of through npx.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface PackageSpec {
  name: string;
  version: string;
}

export interface InstalledPackage extends PackageSpec {
  spec: string;
  /** Folder of the installed package (…/node_modules/<name>). */
  packageDir: string;
  /** Absolute path of the bin entry point. */
  binPath: string;
}

export type NpmRunner = (args: string[], cwd: string) => Promise<void>;

export function parseSpec(spec: string): PackageSpec {
  const m = spec.match(/^((?:@[^/@]+\/)?[^/@]+)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
  if (!m) throw new Error(`"${spec}" is not an exactly pinned package spec`);
  return { name: m[1]!, version: m[2]! };
}

/** drivers/<scope>__<name>@<version>: one folder per pinned version, so pins never share files. */
export function installDirFor(dataDir: string, spec: string): string {
  const { name, version } = parseSpec(spec);
  return path.join(dataDir, 'drivers', `${name.replace(/^@/, '').replace('/', '__')}@${version}`);
}

/**
 * Picks the entry point from package.json "bin": a string, the only entry, or the entry named
 * after the package (without scope).
 */
export function resolveBin(pkg: { name?: string; bin?: string | Record<string, string> }): string {
  const { bin } = pkg;
  if (typeof bin === 'string' && bin) return bin;
  if (bin && typeof bin === 'object') {
    const entries = Object.entries(bin);
    if (entries.length === 1) return entries[0]![1];
    const unscoped = pkg.name?.replace(/^@[^/]+\//, '');
    const named = entries.find(([k]) => k === unscoped || k === pkg.name);
    if (named) return named[1];
    if (entries.length > 0) throw new Error(`package ${pkg.name} has several bin entries (${entries.map(([k]) => k).join(', ')}); cannot pick one`);
  }
  throw new Error(`package ${pkg.name ?? '?'} has no "bin" entry`);
}

/** Returns the installed package if it is present at exactly the pinned version. */
export function readInstalled(installDir: string, spec: string): InstalledPackage | undefined {
  const { name, version } = parseSpec(spec);
  const packageDir = path.join(installDir, 'node_modules', ...name.split('/'));
  try {
    const pkg = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as { name?: string; version?: string; bin?: string | Record<string, string> };
    if (pkg.version !== version || pkg.name !== name) return undefined;
    const binPath = path.resolve(packageDir, resolveBin(pkg));
    if (!existsSync(binPath)) return undefined;
    return { name, version, spec, packageDir, binPath };
  } catch {
    return undefined;
  }
}

// ---------- npm ----------

export function npmInstallArgs(spec: string): string[] {
  parseSpec(spec); // refuses anything that is not an exact pin before it reaches a shell
  return ['install', spec, '--save-exact', '--no-audit', '--no-fund', '--no-update-notifier', '--loglevel=error'];
}

export const defaultNpmRunner: NpmRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    // npm is a .cmd shim on Windows, which Node only starts through a shell. The arguments are
    // built by npmInstallArgs from a validated pin, so nothing user-controlled reaches the shell.
    const child =
      process.platform === 'win32'
        ? spawn(`npm.cmd ${args.join(' ')}`, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
        : spawn('npm', args, { cwd, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
    const timer = setTimeout(() => child.kill(), 10 * 60_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`npm ${args.join(' ')} exited with ${code}${stderr ? `: ${stderr.trim()}` : ''}`));
    });
  });

// ---------- locking ----------

export interface LockOptions {
  /** A lock older than this is considered abandoned (its process died). */
  staleMs?: number;
  timeoutMs?: number;
  pollMs?: number;
}

/**
 * Cross-process lock using an atomic mkdir. Two qa-core processes (two Claude Code sessions)
 * installing the same driver will not run npm on the same folder at once.
 */
export async function withFileLock<T>(lockDir: string, fn: () => Promise<T>, options: LockOptions = {}): Promise<T> {
  const staleMs = options.staleMs ?? 15 * 60_000;
  const deadline = Date.now() + (options.timeoutMs ?? 20 * 60_000);
  const pollMs = options.pollMs ?? 250;
  mkdirSync(path.dirname(lockDir), { recursive: true });
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > staleMs) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue; // released between mkdir and stat
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for lock ${lockDir}`);
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

// ---------- installer ----------

export interface DriverInstallerOptions {
  dataDir: string;
  log?: (message: string) => void;
  npm?: NpmRunner;
  lock?: LockOptions;
}

export class DriverInstaller {
  private readonly inflight = new Map<string, Promise<InstalledPackage>>();
  private readonly log: (message: string) => void;
  private readonly npm: NpmRunner;

  constructor(private readonly options: DriverInstallerOptions) {
    this.log = options.log ?? (() => {});
    this.npm = options.npm ?? defaultNpmRunner;
  }

  /** Installs the pin on first use; concurrent callers share one installation. */
  ensure(spec: string): Promise<InstalledPackage> {
    const existing = this.inflight.get(spec);
    if (existing) return existing;
    const p = this.ensureLocked(spec).finally(() => this.inflight.delete(spec));
    this.inflight.set(spec, p);
    return p;
  }

  private async ensureLocked(spec: string): Promise<InstalledPackage> {
    const dir = installDirFor(this.options.dataDir, spec);
    const ready = readInstalled(dir, spec);
    if (ready) return ready;

    return withFileLock(`${dir}.lock`, async () => {
      // Another process may have finished the installation while we waited for the lock.
      const done = readInstalled(dir, spec);
      if (done) return done;

      const started = Date.now();
      this.log(`installing ${spec} into ${dir}`);
      // Install into a fresh staging folder and swap it in, so a failed or interrupted install
      // never leaves a half-written driver behind (also replaces a folder with a different version).
      const staging = `${dir}.staging`;
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });
      writeFileSync(path.join(staging, 'package.json'), `${JSON.stringify({ name: 'paritest-driver', private: true }, null, 2)}\n`);
      try {
        await this.npm(npmInstallArgs(spec), staging);
      } catch (err) {
        rmSync(staging, { recursive: true, force: true });
        throw err;
      }
      const installed = readInstalled(staging, spec);
      if (!installed) {
        rmSync(staging, { recursive: true, force: true });
        throw new Error(`npm finished but ${spec} is not installed correctly in ${staging}`);
      }
      rmSync(dir, { recursive: true, force: true });
      renameSync(staging, dir);
      this.log(`installed ${spec} in ${Date.now() - started} ms`);
      const final = readInstalled(dir, spec);
      if (!final) throw new Error(`${spec} disappeared after installation`);
      return final;
    }, this.options.lock);
  }
}
