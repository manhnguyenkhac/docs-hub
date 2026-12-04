---
paths:
  - "apps/gate/**"
---

# Gate (Pages Functions in front of every page) — security critical

- Default deny: a request gets a file only after the middleware has decided it is allowed for that page's visibility (`private | password | link | public`, default `private`). Any error or missing data → refuse, never serve.
- The page slug comes from the deployment bundle (`/__hub/page.json`), never from the Host header alone, so old hash URLs are protected too.
- Cookies: `__Host-dh`, `Secure; HttpOnly; SameSite=Lax; Path=/`, no `Domain`; HMAC-signed with slug, kind, `cred_version` and expiry; compare signatures in constant time.
- Hub grants: verify HS256, `aud` = slug, `exp` ≤ 60 s, single-use `jti` stored in D1.
- Password attempts are rate-limited in D1 (5 per 15 min per slug+IP); passwords are hashed `PBKDF2(HMAC(pepper, pw))`, never logged.
- Non-public responses send `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`; never add CSP `sandbox` (breaks localStorage and print).
- Do not rewrite page HTML at request time (CPU); injection happens in the deploy-time build step.
- Every change here gets the access-matrix tests updated and a `security-auditor` review.
