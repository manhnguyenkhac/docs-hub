// Test double of the gate sync endpoints for e2e/sync-client.spec.ts (until T5.2 builds the real ones).
export const SYNC_E2E_PORT = 5180
/** 127.0.0.1 is a secure context, so crypto.subtle and crypto.randomUUID work over plain HTTP. */
export const SYNC_E2E_ORIGIN = `http://127.0.0.1:${SYNC_E2E_PORT}`
/** Cookie `<role>.<testId>`: the role picks the double's behaviour, the test id isolates its state. */
export const TEST_COOKIE = 'dhtest'
export const TEST_ROLES = ['owner', 'viewer', 'missing', 'broken'] as const
export type TestRole = (typeof TEST_ROLES)[number]
/** Extra exclusions of the `/?exclude=1` variant of the sample app, as prepare-site would write them from page.json. */
export const E2E_PAGE_EXCLUDE = { localStorage: ['sample:settings'], indexedDB: ['sample-cache'] }
