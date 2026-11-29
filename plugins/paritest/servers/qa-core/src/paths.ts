import { realpathSync } from 'node:fs';
import path from 'node:path';

const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

/** True when `child` is `parent` or inside it (case-insensitive on Windows). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(norm(path.resolve(parent)), norm(path.resolve(child)));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolves `p` (absolute, or relative to `base`) and checks that the real path, after following
 * symlinks, lies inside one of `roots`. Throws with a clear message otherwise.
 */
export function resolveInsideRoots(p: string, base: string, roots: readonly string[]): string {
  const resolved = path.resolve(base, p);
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch {
    throw new Error(`file not found: ${resolved}`);
  }
  const realRoots = roots.map((r) => {
    try {
      return realpathSync(r);
    } catch {
      return path.resolve(r);
    }
  });
  if (!realRoots.some((r) => isInside(r, real))) {
    throw new Error(`path ${resolved} is outside the allowed folders (${roots.join(', ')})`);
  }
  return real;
}

/** Forward-slash relative path, for links inside reports. */
export function toPosixRelative(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join('/');
}
