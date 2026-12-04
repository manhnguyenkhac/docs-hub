---
name: db-migration
description: Change the D1 schema safely — edit the Drizzle schema, generate the SQL migration, review it, apply it locally and test. Use for any table, column or index change (e.g. /db-migration "add verified_at to pages").
argument-hint: "<schema change>"
---

# D1 migration: $ARGUMENTS

1. **Edit the schema** in `packages/db/src/schema.ts` only. Prefer additive changes (new table, nullable column, index).
2. **Generate SQL:** `npm run db:generate -w @docs-hub/db -- --name <snake_case_summary>`. The file appears in `packages/db/migrations/`.
3. **Review the SQL** before applying. Stop and ask the owner if it drops or renames a table or column, rewrites a table, or needs a data backfill — explain the data plan.
4. **Apply locally:** from `apps/hub`, `npx wrangler d1 migrations apply docs-hub-db --local`. If `wrangler.jsonc` has no `d1_databases` binding yet, stop here: task T2.1 adds it (binding `DB`, `migrations_dir: "../../packages/db/migrations"`).
5. **Update code and tests** that read or write the changed tables; Worker tests run against the local D1 in workerd.
6. **Run `/verify`.**
7. **Never** run `--remote`, `drizzle-kit migrate` or `drizzle-kit push`, and never edit a migration that was already applied anywhere. Remote apply happens in the deploy workflow after the owner merges, after a Time Travel bookmark is recorded.
8. Note in the PR which migration file it adds and whether it is backward compatible with the currently deployed Worker.
