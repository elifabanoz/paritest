// Display formatting helpers.

// Deliberate cross-platform bug for the paritest demo (see README, "Deliberate
// bugs"): the backend's "2026-12-06 09:00:00 UTC" format is not ISO 8601, so
// `new Date()` parsing is engine-specific. Chromium accepts it; WebKit returns
// an Invalid Date and the paywall renders "Trial ends Invalid Date".
export function formatTrialEnd(timestamp: string): string {
  const endsAt = new Date(timestamp);
  const label = endsAt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `Trial ends ${label}`;
}
