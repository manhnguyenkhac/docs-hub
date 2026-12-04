---
paths:
  - "packages/db/**"
---

# D1 schema and migrations (Drizzle 0.45, pinned)

- Change tables only in `packages/db/src/schema.ts`, then generate SQL with the `/db-migration` skill; never hand-write or edit a migration that has been applied anywhere.
- Migrations are applied with `wrangler d1 migrations apply` only. Never run `drizzle-kit migrate` or `drizzle-kit push` against D1 (separate history tables).
- Local apply is fine; remote apply happens only in the deploy workflow after the owner merges.
- Prefer additive changes (new nullable columns, new tables). Renames or drops need a data plan in the PR and the owner's approval.
- Rows are limited to 2 MB and 50 queries per Worker invocation: chunk large values, batch writes.
- Access rules, passwords, sessions and snapshots stay in D1 and must never be exported into Git.
