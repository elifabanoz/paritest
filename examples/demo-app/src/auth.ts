// Purely local credential check. The demo app never makes network calls.
export const DEMO_EMAIL = 'qa@example.com';
export const DEMO_PASSWORD = 'paritest123';

export const ERROR_REQUIRED = 'Email and password are required';
export const ERROR_INVALID = 'Invalid email or password';

export type LoginResult = { ok: true; email: string } | { ok: false; error: string };

export function checkCredentials(email: string, password: string): LoginResult {
  const normalizedEmail = email.trim();
  if (normalizedEmail.length === 0 || password.length === 0) {
    return { ok: false, error: ERROR_REQUIRED };
  }
  if (normalizedEmail !== DEMO_EMAIL || password !== DEMO_PASSWORD) {
    return { ok: false, error: ERROR_INVALID };
  }
  return { ok: true, email: normalizedEmail };
}
