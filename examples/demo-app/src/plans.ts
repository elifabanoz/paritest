// Plan catalogue shown on the paywall. Prices are static display strings;
// there is no payment SDK and no store connection.
export type PlanId = 'monthly' | 'yearly';

export type Plan = {
  id: PlanId;
  title: string;
  price: string;
  trial?: string;
  badge?: string;
};

export const PLANS: readonly Plan[] = [
  { id: 'monthly', title: 'Monthly', price: '$4.99 / month', trial: '7-day free trial' },
  { id: 'yearly', title: 'Yearly', price: '$39.99 / year', badge: 'Best value' },
];

// Trial offer as the subscription backend would return it. The backend
// serializes timestamps with Ruby's default Time#to_s ("YYYY-MM-DD HH:MM:SS UTC").
// The value is hard-coded so the demo stays offline and deterministic.
export const TRIAL_OFFER = {
  trial_ends_at: '2026-12-06 09:00:00 UTC',
} as const;
