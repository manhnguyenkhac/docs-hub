---
paths:
  - "apps/hub/src/**"
  - "apps/hub/index.html"
  - "apps/hub/public/**"
---

# Hub SPA (React 19, TanStack Router/Query, Tailwind 4, shadcn/ui)

- Mobile first: design at 390×844, touch targets ≥ 44 px, no hover-only actions; then check ≥ 1024 px.
- All UI text is Vietnamese with full diacritics; dates `dd/MM/yyyy`, times 24 h.
- Routes are files in `src/routes/` (`createFileRoute`); never edit `src/routeTree.gen.ts` by hand. Keep list filters in URL search params validated with zod.
- Server data only through TanStack Query with keys `['pages', …]`, `['versions', slug, …]`; call the API through the shared typed client, never raw `fetch` scattered in components.
- Use shadcn components from `src/components/ui` and lucide icons; add new shadcn components with `npx shadcn@latest add <name>` (needs owner approval: it may install packages). Do not change `components.json` style or base color.
- Accessibility: labelled inputs, visible focus, icons with `aria-label`, contrast AA in light and dark.
- Search uses `viFold` from `@docs-hub/shared` so "cai dat" matches "Cài đặt".
- No secrets, tokens or customer data in client code or fixtures.
