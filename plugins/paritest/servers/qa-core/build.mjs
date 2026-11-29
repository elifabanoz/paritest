// Bundles qa-core into a single ESM file. dist/ is committed so plugin users never build.
// Also writes dist/THIRD_PARTY_LICENSES.txt for every npm package that ends up in the bundle.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const result = await build({
  // index.js: the MCP server. cli.js: validate specs and export replays in CI, without MCP or a database.
  entryPoints: { index: 'src/index.ts', cli: 'src/cli.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22.13',
  minify: true,
  keepNames: true,
  legalComments: 'none',
  sourcemap: false,
  metafile: true,
  // Some bundled CommonJS dependencies (ajv) call require() at runtime.
  banner: {
    js: "import { createRequire as __paritestCreateRequire } from 'node:module';\nconst require = __paritestCreateRequire(import.meta.url);",
  },
  logLevel: 'info',
});

const packageDirs = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const m = input.replace(/\\/g, '/').match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
  if (m) packageDirs.add(m[1]);
}

const sections = [...packageDirs].sort().map((dir) => {
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const licenseFile = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
  const text = licenseFile ? readFileSync(path.join(dir, licenseFile), 'utf8').trim() : `License: ${pkg.license ?? 'UNKNOWN'} (no license file shipped)`;
  return `${pkg.name}@${pkg.version} (${pkg.license ?? 'UNKNOWN'})\n${'-'.repeat(72)}\n${text}\n`;
});

if (!existsSync('dist')) throw new Error('dist/ missing after build');
writeFileSync(
  'dist/THIRD_PARTY_LICENSES.txt',
  `Third-party software bundled into dist/index.js and dist/cli.js\n${'='.repeat(72)}\n\n${sections.join('\n')}`,
);
console.log(`  dist/THIRD_PARTY_LICENSES.txt  ${packageDirs.size} packages`);
