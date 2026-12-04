---
name: verify
description: Build, test and check docs-hub end to end. Run before every commit and before reporting any task as done. Replaces the bundled /verify on purpose with this project's recipe.
argument-hint: "[quick]"
---

# Verify docs-hub

Changed files right now:

!`git status --short`

Run every step in order. A step that cannot run is reported as **skipped with the reason**, never as passed. With the argument `quick`, run only steps 1–2 (for intermediate checks); before a commit always run everything.

1. **Static checks + unit tests + build:** `npm run verify` (Biome lint, `wrangler types` + TypeScript, Vitest in Node and workerd, build). Fix every failure; use `npm run lint:fix` for formatting.
2. **Public-repo hygiene:** `git diff HEAD | grep -nE "([0-9]{1,3}\.){3}[0-9]{1,3}"` must show no real IP addresses, and the diff must contain no customer names, old page URLs, personal data or secrets. Fixtures use invented data.
3. **End-to-end:** `npm run test:e2e` (Pixel 7 + iPhone 15 viewports; starts the dev server itself).
4. **Changed-area checks** (only the areas touched):
   - Worker API (`apps/hub/worker`): run `npm run dev` in the background and `curl -s http://localhost:5173/api/health` plus every endpoint you changed, including one error case.
   - UI (`apps/hub/src`): with Playwright MCP at 390×844, open each changed screen, screenshot it, confirm Vietnamese text with diacritics and no console errors.
   - Database (`packages/db`): the migration applies cleanly with `npx wrangler d1 migrations apply docs-hub-db --local` (once the D1 binding exists, task T2.1) and tests read the new columns.
   - Gate (`apps/gate`): the access-matrix tests cover the change and pass.
5. **Docs:** `docs/PLAN.md` status matches what was verified; DECISIONS/ARCHITECTURE updated if behaviour or a decision changed.

## Report

Reply to the owner in Vietnamese with a table:

| Bước | Kết quả | Bằng chứng |
|---|---|---|
| verify | ✓ / ✗ / bỏ qua (lý do) | số test pass, lỗi đầu tiên… |

Only say the work is done when every executed step is ✓.
