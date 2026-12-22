// DEMO ONLY. Settings of the fake hub, gate and GitHub. They are written here and never read from the environment, so
// the demo cannot pick up a real secret, and nothing here opens anything outside this computer.

export const OWNER = { id: 1001, login: 'chu-so-huu', name: 'Chủ sở hữu', avatar_url: null }

const GRANT_SECRET = 'demo-only-grant-secret-0123456789abcdef'
export const PASSWORD_PEPPER = 'demo-only-pepper-0123456789abcdefghijkl'
export const WEBHOOK_SECRET = 'demo-only-webhook-secret-0123456789abcdef'
export const OAUTH_CLIENT = { clientId: 'Iv-demo-client', clientSecret: 'demo-only-client-secret' }

/** The hub builds `https://<slug>.<PAGES_HOST>` addresses; index.ts turns them into `http://<slug>.localhost:<port>`. */
export const PAGES_HOST = 'pages.localhost'

/** Everything the hub reads besides its database; `origin` is `http://localhost:<port>`. */
export const hubSettings = (origin: string) => ({
  BETTER_AUTH_SECRET: 'demo-only-auth-secret-0123456789abcdefgh',
  BETTER_AUTH_URL: origin,
  GITHUB_APP_CLIENT_ID: OAUTH_CLIENT.clientId,
  GITHUB_APP_CLIENT_SECRET: OAUTH_CLIENT.clientSecret,
  OWNER_GITHUB_ID: String(OWNER.id),
  GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
  GITHUB_CONTENT_REPO: 'demo/docs-hub-content',
  GRANT_SECRET,
  PASSWORD_PEPPER,
  PAGES_HOST,
})

/** Everything the gate reads besides its database and files. */
export const gateSettings = (origin: string) => ({
  GRANT_SECRET,
  PASSWORD_PEPPER,
  COOKIE_SECRET: 'demo-only-cookie-secret-0123456789abcdef',
  HUB_URL: origin,
})
