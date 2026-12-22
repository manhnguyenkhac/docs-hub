// The real gate under `wrangler pages dev`, one deployment per page, for e2e/gate.spec.ts. Invented data only.

/** Answers once every page is up; the pages use the ports after it. */
export const GATE_E2E_PORT = Number(process.env.E2E_GATE_PORT ?? 5182)

/** Chromium keeps `Secure` and `__Host-` cookies of 127.0.0.1 over plain http, so the gate runs unchanged. */
export const GATE_PAGES = {
  private: { slug: 'trang-rieng', origin: `http://127.0.0.1:${GATE_E2E_PORT + 1}` },
  password: { slug: 'trang-mat-khau', origin: `http://127.0.0.1:${GATE_E2E_PORT + 2}` },
  link: { slug: 'trang-chia-se', origin: `http://127.0.0.1:${GATE_E2E_PORT + 3}` },
  /** Private, with data sync. */
  sync: { slug: 'trang-dong-bo', origin: `http://127.0.0.1:${GATE_E2E_PORT + 4}` },
} as const

/** Nothing listens there: the tests only look at the redirect. */
export const GATE_HUB_URL = 'https://hub.test'

export const GATE_SECRETS = {
  GRANT_SECRET: 'test-only-grant-secret-0123456789abcdef',
  COOKIE_SECRET: 'test-only-cookie-secret-0123456789abcdef',
  PASSWORD_PEPPER: 'test-only-pepper-0123456789abcdefghijkl',
}

export const GATE_PASSWORD = 'abcd-efgh-jkmn'

/** Share tokens of the `link` page; the database only gets their hashes. */
export const GATE_TOKENS = {
  active: 'e2e-active-token-0123456789-0123456789-0123',
  revoked: 'e2e-revoked-token-0123456789-0123456789-012',
  expired: 'e2e-expired-token-0123456789-0123456789-012',
}
