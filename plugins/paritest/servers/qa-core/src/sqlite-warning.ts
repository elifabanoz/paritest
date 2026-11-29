// Node 22 prints "ExperimentalWarning: SQLite is an experimental feature..." when node:sqlite
// is loaded. We silence exactly that warning and leave every other warning untouched.
// Must be installed before node:sqlite is first loaded (see db/driver.ts).

type EmitWarning = typeof process.emitWarning;

let installed = false;

function warningType(warning: string | Error, typeOrOptions: unknown): string | undefined {
  if (typeof typeOrOptions === 'string') return typeOrOptions;
  if (typeOrOptions && typeof typeOrOptions === 'object' && 'type' in typeOrOptions) {
    const t = (typeOrOptions as { type?: unknown }).type;
    if (typeof t === 'string') return t;
  }
  if (warning instanceof Error) return warning.name;
  return undefined;
}

export function isSqliteExperimentalWarning(warning: string | Error, typeOrOptions?: unknown): boolean {
  if (warningType(warning, typeOrOptions) !== 'ExperimentalWarning') return false;
  const message = typeof warning === 'string' ? warning : warning.message;
  return /^SQLite is an experimental feature/.test(message);
}

export function installSqliteWarningFilter(): void {
  if (installed) return;
  installed = true;
  const original: EmitWarning = process.emitWarning.bind(process);
  const filtered = ((warning: string | Error, ...rest: unknown[]) => {
    if (isSqliteExperimentalWarning(warning, rest[0])) return;
    return (original as (w: string | Error, ...r: unknown[]) => void)(warning, ...rest);
  }) as EmitWarning;
  process.emitWarning = filtered;
}
