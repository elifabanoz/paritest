// node:sqlite is available without a flag from Node 22.13 on.
export const MIN_NODE_VERSION = '22.13.0';

function parse(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  return [major, minor, patch];
}

export function isSupportedNodeVersion(version: string, min: string = MIN_NODE_VERSION): boolean {
  const a = parse(version);
  const b = parse(min);
  for (let i = 0; i < 3; i++) {
    if (a[i]! > b[i]!) return true;
    if (a[i]! < b[i]!) return false;
  }
  return true;
}

export function nodeVersionError(version: string): string {
  return [
    `paritest qa-core requires Node.js >= ${MIN_NODE_VERSION} (found ${version}).`,
    'Upgrade Node.js, for example:',
    '  Windows:     winget upgrade OpenJS.NodeJS.LTS',
    '  macOS:       brew upgrade node',
    '  nvm / fnm:   nvm install --lts   |   fnm install --lts',
  ].join('\n');
}
