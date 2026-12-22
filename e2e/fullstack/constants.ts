// The real hub and the real gate with a fake GitHub (apps/hub/scripts/demo.mjs), for e2e/fullstack.spec.ts.

/** 5180 to 5185 belong to the other test servers. */
export const FULLSTACK_E2E_PORT = Number(process.env.E2E_FULLSTACK_PORT ?? 5187)
export const FULLSTACK_ORIGIN = `http://localhost:${FULLSTACK_E2E_PORT}`
/** Pages are on `<slug>.localhost`, which Chromium resolves to this computer by itself. */
export const pageOrigin = (slug: string) => `http://${slug}.localhost:${FULLSTACK_E2E_PORT}`
/** Long enough to see a deploy pending on a busy machine, and shorter than the 10 s between two looks of the hub. */
export const DEPLOY_DELAY_MS = 8_000
