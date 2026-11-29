// Simulated store lookup for "Restore purchases". No network call: the latency of a real store
// lookup varies, and so does this one (300 ms to 2.5 s).
//
// Deliberate flaky behaviour for the paritest demo (see README, "Deliberate flaky step"): a test
// that waits only 1.5 s for the result passes on some runs and fails on others, with no change
// in code. paritest's replay retry classifies it as flaky instead of broken.
export const NO_PURCHASES = 'No previous purchases found';

export function lookupPreviousPurchases(): Promise<string> {
  const latencyMs = 300 + Math.random() * 2200;
  return new Promise((resolve) => setTimeout(() => resolve(NO_PURCHASES), latencyMs));
}
