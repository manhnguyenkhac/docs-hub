---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "e2e/**"
  - "vitest.config.ts"
  - "playwright.config.ts"
---

# Tests

- Vitest: unit tests next to the code (`*.test.ts`); Worker tests run inside workerd through `@cloudflare/vitest-plugin` and call the app via `exports.default.fetch()`.
- Playwright: user flows in `e2e/*.spec.ts`, run on the `pixel` and `iphone` projects; select elements by role and accessible name, not CSS classes.
- Write the failing test first for bug fixes; a test must fail without the change.
- No real network calls: mock GitHub and Cloudflare APIs; no sleeps — wait for visible state.
- Fixtures use invented data only (no customer names, real URLs, IPs or personal data).
- Never weaken or delete an existing assertion to make a test pass; fix the code or explain why the expectation changed.
