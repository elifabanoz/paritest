// Ids sort by creation time: run_20261129-191530_a1b2c3
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function timestampSlug(d: Date): string {
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  );
}

export function newRunId(now: Date, randomHex: string): string {
  return `run_${timestampSlug(now)}_${randomHex}`;
}

export const RUN_ID_PATTERN = /^run_\d{8}-\d{6}_[0-9a-f]{6}$/;
