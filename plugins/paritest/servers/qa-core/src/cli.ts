// paritest CLI for CI: validate specs and export replays without the MCP server or a database.
//   node dist/cli.js validate <spec.yaml>...
//   node dist/cli.js export-maestro --platform ios|android --app-id <id> --out <dir> <spec.yaml>...
//   node dist/cli.js export-playwright --base-url <url> --out <dir> <spec.yaml>...
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { compileMaestro } from './compile/maestro.js';
import { compilePlaywright } from './compile/playwright.js';
import { playwrightConfig } from './replay/export.js';
import { validateSpecYaml } from './spec/validate.js';

export interface CliResult {
  code: number;
  out: string[];
  err: string[];
}

function parse(argv: string[]): { command: string | undefined; flags: Record<string, string>; files: string[] } {
  const [command, ...rest] = argv;
  const flags: Record<string, string> = {};
  const files: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a.startsWith('--')) flags[a.slice(2)] = rest[++i] ?? '';
    else files.push(a);
  }
  return { command, flags, files };
}

const USAGE = [
  'usage:',
  '  paritest validate <spec.yaml>...',
  '  paritest export-maestro --platform ios|android --app-id <id> --out <dir> <spec.yaml>...',
  '  paritest export-playwright --base-url <url> --out <dir> <spec.yaml>...',
];

export function runCli(argv: string[]): CliResult {
  const out: string[] = [];
  const err: string[] = [];
  const { command, flags, files } = parse(argv);
  if (!command || !['validate', 'export-maestro', 'export-playwright'].includes(command) || files.length === 0) {
    return { code: 2, out, err: USAGE };
  }

  const specs = [];
  for (const file of files) {
    const r = validateSpecYaml(readFileSync(file, 'utf8'));
    if (!r.valid || !r.spec) {
      err.push(`${file}: invalid`);
      for (const e of r.errors) err.push(`  ${e.path || '/'} ${e.message}`);
      continue;
    }
    for (const w of r.warnings) err.push(`${file}: warning ${w.path} ${w.message}`);
    specs.push({ file, spec: r.spec, hash: r.hash! });
  }
  if (err.some((e) => e.endsWith(': invalid'))) return { code: 1, out, err };
  if (command === 'validate') {
    out.push(...specs.map((s) => `${s.file}: valid (${s.spec.id} v${s.spec.version})`));
    return { code: 0, out, err };
  }

  const dir = flags.out;
  if (!dir) return { code: 2, out, err: ['--out is required', ...USAGE] };
  mkdirSync(dir, { recursive: true });
  if (command === 'export-maestro') {
    const platform = flags.platform;
    if (platform !== 'ios' && platform !== 'android') return { code: 2, out, err: ['--platform must be ios or android', ...USAGE] };
    if (!flags['app-id']) return { code: 2, out, err: ['--app-id is required', ...USAGE] };
    for (const { spec, hash } of specs) {
      const file = path.join(dir, `${spec.id}.yaml`);
      writeFileSync(file, compileMaestro(spec, { appId: flags['app-id'], platform, source: { hash } }));
      out.push(file);
    }
  } else {
    if (!flags['base-url']) return { code: 2, out, err: ['--base-url is required', ...USAGE] };
    for (const { spec, hash } of specs) {
      const file = path.join(dir, `${spec.id}.spec.ts`);
      writeFileSync(file, compilePlaywright(spec, { baseUrl: flags['base-url'], source: { hash } }));
      out.push(file);
    }
    writeFileSync(path.join(dir, 'playwright.config.ts'), playwrightConfig());
    out.push(path.join(dir, 'playwright.config.ts'));
  }
  return { code: 0, out, err };
}

// Run when executed directly (not when imported by tests).
const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invoked.endsWith(`${path.sep}cli.js`) || invoked.endsWith(`${path.sep}cli.ts`)) {
  const r = runCli(process.argv.slice(2));
  for (const l of r.out) process.stdout.write(`${l}\n`);
  for (const l of r.err) process.stderr.write(`${l}\n`);
  process.exitCode = r.code;
}
