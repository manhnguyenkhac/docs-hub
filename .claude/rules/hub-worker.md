---
paths:
  - "apps/hub/worker/**"
---

# Hub Worker (Hono on Cloudflare Workers Free)

- One Hono app exported from `worker/index.ts`; group routes by feature in `worker/routes/<feature>.ts` and mount them under `/api`.
- Read bindings and secrets from `c.env` (typed by `wrangler types`); never import `process.env` or hard-code secrets. After editing `wrangler.jsonc`, run `npx wrangler types`.
- Validate params, query and JSON bodies with zod (`@hono/zod-validator` once approved) and return errors as `{ error: { code, message } }` with the right status.
- CPU budget is 10 ms per request: no PBKDF2/bcrypt on hot paths, no `JSON.parse` of large bodies, no unzip or diff. Forward large bodies to GitHub as streams (`fetch(url, { body: c.req.raw.body })`).
- Max 50 external `fetch` calls per request; batch D1 queries with `db.batch()`; keep cron work small and resumable.
- Every `/api/*` route needs the owner session by default (`requireOwner` in `worker/auth/middleware.ts`, D-47), which also checks `Origin` on state-changing methods; a route that uses its own auth (webhook, scoped API token) is added to `isPublicApiPath` with a test. Only the sign-in endpoints listed in `worker/routes/auth.ts` reach Better Auth.
- Test routes with `exports.default.fetch()` from `cloudflare:workers` in `worker/**/*.test.ts`.
