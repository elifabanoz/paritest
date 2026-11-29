// TypeScript view of schema/spec.schema.json. The JSON Schema is the source of truth.

export interface Locator {
  testId?: string;
  accessibilityLabel?: string;
  role?: string;
  name?: string;
  text?: string;
}

export type ObservationType = 'text' | 'price' | 'date' | 'number' | 'presence' | 'visibility' | 'count';

export interface Observation extends Locator {
  type: ObservationType;
}

export interface TextMatch {
  equals?: string;
  contains?: string;
  matches?: string;
}

export interface Expectation {
  visible?: Locator;
  hidden?: Locator;
  text?: { target: Locator; match: TextMatch };
  url?: TextMatch;
  timeout_ms?: number;
}

export interface PlatformOverride {
  note?: string;
  intent?: string;
  target?: Locator;
  skip?: boolean;
}

export interface Step {
  id: string;
  intent: string;
  action?: 'launch' | 'navigate' | 'tap' | 'type' | 'scroll' | 'swipe' | 'back' | 'wait' | 'read';
  value?: string;
  target?: Locator;
  observe?: Record<string, Observation>;
  expect?: Expectation[];
  platform_overrides?: Record<string, PlatformOverride>;
  on_fail?: 'stop' | 'continue';
}

export interface Assertion {
  id: string;
  check: string;
  evidence_from: string[];
}

export type DifferenceRule =
  | 'may_differ'
  | 'may_be_absent'
  | 'same_currency'
  | 'same_currency_and_tier'
  | 'case_insensitive'
  | 'whitespace_insensitive';

export interface ExpectedDifference {
  key: string;
  platforms?: string[];
  rule: DifferenceRule;
  reason: string;
}

export interface Spec {
  id: string;
  title: string;
  description?: string;
  version: number;
  platforms: string[];
  tags?: string[];
  preconditions?: {
    fresh_install?: boolean;
    user?: { kind: 'new' | 'existing' | 'anonymous'; email?: string; password_ref?: string };
    setup_api?: { method: string; url: string; headers?: Record<string, string>; body?: unknown }[];
  };
  steps: Step[];
  assertions?: Assertion[];
  parity?: { compare: string[]; expected_differences?: ExpectedDifference[] };
}

/** Reserved parity key that compares step statuses rather than an observation. */
export const STATUS_KEY = 'status';
