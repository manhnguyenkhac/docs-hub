// Test double of the gate sync endpoints (e2e/sync/server.ts) for e2e/sync-*.spec.ts.
export const SYNC_E2E_PORT = Number(process.env.E2E_SYNC_PORT ?? 5180)
/** 127.0.0.1 is a secure context, so crypto.subtle and crypto.randomUUID work over plain HTTP. */
export const SYNC_E2E_ORIGIN = `http://127.0.0.1:${SYNC_E2E_PORT}`
/** Cookie `<role>.<testId>`: the role picks the double's behaviour, the test id isolates its state. */
export const TEST_COOKIE = 'dhtest'
export const TEST_ROLES = ['owner', 'viewer', 'missing', 'broken'] as const
export type TestRole = (typeof TEST_ROLES)[number]
/** What the double answers as the page's slug and the hub's address (never opened by a test). */
export const E2E_SLUG = 'ghi-chu-mau'
export const E2E_HUB_URL = 'https://hub.example'
/** `syncExclude` in page.json of the `/?exclude=1` variant of the sample app; the double writes it as prepare-site does. */
export const E2E_PAGE_EXCLUDE = {
  localStorage: ['sample:settings', 'nháp:*', `"mã" <b>&amp;'pin'`],
  indexedDB: ['sample-cache', 'Khoá & "mã"'],
}
