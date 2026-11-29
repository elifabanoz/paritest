// Plan catalogue shown on the paywall. Prices are static display strings;
// there is no payment SDK and no store connection.
export type PlanId = 'monthly' | 'yearly';

export type Plan = {
  id: PlanId;
  title: string;
  price: string;
  trial?: string;
};

export const PLANS: readonly Plan[] = [
  { id: 'monthly', title: 'Monthly', price: '$4.99 / month', trial: '7-day free trial' },
  { id: 'yearly', title: 'Yearly', price: '$39.99 / year' },
];
