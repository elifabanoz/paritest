---
type: llm
focus: { source: file, path: specs/signup.yaml }
---

The file is a paritest spec (YAML). PASS if all of these hold:
- top-level `id`, `title`, `version` and `platforms` listing web, android and ios;
- a `steps` list where every step has a kebab-case `id`, a plain-language `intent` and an `action` (for example launch, type, tap, read);
- the email, password and submit steps target elements with `testId` (signup-email, signup-password, signup-submit), not CSS selectors, XPath or screen coordinates;
- an expectation that `welcome-screen` becomes visible after submitting, and a check that `welcome-title` reads "Welcome aboard" (an `expect` text match or an `observe` key);
- an `assertions` entry with a `check` sentence and `evidence_from` naming step ids of the spec.

FAIL if the file is not a paritest spec in this shape (for example a Playwright or Maestro script, or prose), if a required part above is missing, or if it targets elements by CSS, XPath or coordinates.
