---
type: regex
pattern: 'testId:\s*["'']?signup-submit[\s\S]*\bintent:|\bintent:[\s\S]*testId:\s*["'']?signup-submit'
target: { source: file, path: specs/signup.yaml }
---
