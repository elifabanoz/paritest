#!/usr/bin/env node
// Builds the demo app's static web export and copies it, with the demo specs, into the plugin
// (plugins/paritest/demo), so /paritest:demo works without Expo. Run after changing examples/.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = path.join(repo, 'examples', 'demo-app');
const target = path.join(repo, 'plugins', 'paritest', 'demo');
const win = process.platform === 'win32';
const run = (cmd) => {
  const r = spawnSync(cmd, { cwd: app, stdio: 'inherit', shell: true });
  if (r.status !== 0) throw new Error(`${cmd} failed with ${r.status}`);
};

if (!existsSync(path.join(app, 'node_modules'))) run(win ? 'npm.cmd ci' : 'npm ci');
run(win ? 'npm.cmd run export:web' : 'npm run export:web');

rmSync(path.join(target, 'web'), { recursive: true, force: true });
mkdirSync(path.join(target, 'specs'), { recursive: true });
cpSync(path.join(app, 'dist'), path.join(target, 'web'), { recursive: true });
for (const spec of readdirSync(path.join(repo, 'examples', 'specs')).filter((f) => f.endsWith('.yaml'))) {
  cpSync(path.join(repo, 'examples', 'specs', spec), path.join(target, 'specs', spec));
}
console.log(`demo copied to ${path.relative(repo, target)}`);
