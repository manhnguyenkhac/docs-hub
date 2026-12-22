# docs-hub — guide for AI coding agents

docs-hub is a personal, mobile-first PWA (Vietnamese UI) where one owner manages AI-generated HTML pages: client runbooks, personal handbooks and small data apps. GitHub is the source of truth for page content and history; each page is served on its own origin (`<slug>.<pages-project>.pages.dev`) behind an access gate; the hub runs on Cloudflare Workers Free. Total cost must stay $0 and the owner has no payment method: never propose paid plans or features.

Docs (read the relevant one before changing behaviour): `docs/PRD.md` (scope), `docs/ARCHITECTURE.md` (components, flows, data model), `docs/DECISIONS.md` (why; D-01…), `docs/PLAN.md` (tasks).

## Stack

Hono 4 API + React 19 SPA (Vite 8, TanStack Router/Query) on one Worker (`apps/hub`); Cloudflare Pages Functions gate (`apps/gate`); D1 + Drizzle 0.45 (`packages/db`); zod 4; Tailwind 4 + shadcn/ui (Base UI, style base-maia, lucide icons); Better Auth (GitHub login); TypeScript 7 strict; Biome; Vitest 5 (+ `@cloudflare/vitest-plugin`); Playwright. npm workspaces, Node ≥ 22.22.

## Commands

| Command                             | Use                                                                    |
| ----------------------------------- | ---------------------------------------------------------------------- |
| `npm run dev`                       | hub at http://localhost:5173 (SPA + `/api/*`)                          |
| `npm run demo`                      | whole product at http://localhost:5186 with fake GitHub and invented data (D-63) |
| `npm run db:migrate:local`          | apply D1 migrations to the local database (`apps/hub/.wrangler/state`) |
| `npm run lint` / `npm run lint:fix` | Biome check / apply fixes                                              |
| `npm run typecheck`                 | `wrangler types` + `tsc` in every workspace                            |
| `npm test`                          | Vitest (packages in Node, hub Worker in workerd)                       |
| `npm run test:e2e`                  | Playwright, Pixel 7 + iPhone 15 viewports                              |
| `npm run verify`                    | lint + typecheck + test + build — must be green before every commit    |
| `npm run measure:cpu -w @docs-hub/hub` | CPU per operation of the GitHub App client under `wrangler dev` (D-44) |

## Layout

- `apps/hub/worker/` Hono routes (tests next to code as `*.test.ts`); `apps/hub/src/` SPA (`routes/` file routes, `components/ui/` shadcn, `lib/`).
- `apps/gate/functions/` Pages middleware and `/__hub/*` endpoints.
- `apps/gate/src/client/` page script `sync.js` (built by Vite to `dist/client/sync.js`); `apps/gate/src/sync-protocol.ts` contract with the `/__hub/sync/*` endpoints.
- `apps/gate/src/build/` prepare-site: turns `pages/<slug>/` of the content repo into a Pages deploy folder at deploy time (TypeScript run directly by Node; `npm run prepare-site -w @docs-hub/gate`).
- `packages/shared` shared constants, schemas, types; `packages/db` Drizzle schema + SQL migrations.
- `tools/migrate` one-off migration CLI (snapshot live pages, check them against the Vercel deployment, import older Vercel deployments as dated commits, serve and compare them; TypeScript run directly by Node). Its output goes to the private content repo, never into this repo.
- `e2e/` Playwright specs; `docs/` product docs (Vietnamese).

## Conventions

- Code, identifiers, comments and commit messages in English; UI text and docs in Vietnamese.
- Validate every external input with zod at the boundary (HTTP body, webhook, `page.json`).
- Worker request paths have a 10 ms CPU budget: stream bodies, never parse or hash large payloads in a request; unzip, diff and HTML formatting happen in the browser or at deploy time.
- Every behaviour change ships with a test: Vitest for logic and Worker routes, Playwright for user flows on mobile viewports.
- New dependencies need the owner's approval; check the current stable version with `npm view <pkg> version` first.
- Secrets live in `wrangler secret`, `.dev.vars` and `.env` (all gitignored); only `*.example` files are committed.

## Public repository rules

This repository is public. Never put customer names, old page URLs, IP addresses, credentials or personal data in code, tests, fixtures, docs or commit messages. Refer to existing pages as P1–P8; the real inventory is `INVENTORY.md` in the private `docs-hub-content` repo (cloned next to this one as `../docs-hub-content`).

## Workflow

- Work from `docs/PLAN.md`: statuses `- [ ]` todo, `- [~]` in progress (with `#issue`), `- [x]` done only after its "Xong khi" check passed.
- One GitHub issue per task, labels `status:todo|doing|review|blocked`; branch `feat|fix|chore/<issue>-<slug>`; Conventional Commits; draft PR with `Closes #n`, squash merge.
- Append new decisions to `docs/DECISIONS.md` (never rewrite old ones; mark them "Thay thế bởi D-xx"); keep `docs/ARCHITECTURE.md` in sync with the code.

## Never

Push to `main`, force-push, merge pull requests, deploy, apply remote D1 migrations, delete data or cloud resources, edit lockfiles by hand, or read/edit `.env` / `.dev.vars` — the owner does these or approves them explicitly.
