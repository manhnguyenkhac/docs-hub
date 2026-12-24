import { describe, expect, it } from 'vitest'
import app from './github-cpu.ts'

// Smoke test so the measurement Worker behind `npm run measure:cpu` does not break unnoticed.
// The cases run in order: the first one needs the Worker before setup.
describe('measurement Worker', () => {
  it('answers 409 to a scenario before setup', async () => {
    const res = await app.request('/scenario/jwt-warm', { method: 'POST' })
    expect(res.status).toBe(409)
  })

  it('answers /health', async () => {
    const res = await app.request('/health')
    expect(await res.text()).toBe('ok')
  })

  it('answers 404 to an unknown scenario and 400 to a bad repeat', async () => {
    expect((await app.request('/setup', { method: 'POST' })).status).toBe(200)
    expect((await app.request('/scenario/nope', { method: 'POST' })).status).toBe(404)
    expect((await app.request('/prepare/nope', { method: 'POST' })).status).toBe(404)
    expect((await app.request('/scenario/jwt-warm?repeat=0', { method: 'POST' })).status).toBe(400)
    expect((await app.request('/scenario/jwt-warm?repeat=201', { method: 'POST' })).status).toBe(400)
  })

  // Over thirty scenarios, some with megabytes of app data: over 5 s on a busy machine.
  it('runs every scenario with repeat=2 after setup', { timeout: 30_000 }, async () => {
    const names = (await (await app.request('/scenarios')).json()) as string[]
    expect(names).toEqual([
      'jwt-cold',
      'jwt-warm',
      'token-cold',
      'token-kv-hit',
      'token-d1-hit',
      'token-memory-hit',
      'request-warm',
      'request-401-retry',
      'api-me',
      'access-log',
      'auth-get-session',
      'auth-cold',
      'auth-sign-in-start',
      'auth-callback',
      'webhook-noop',
      'webhook-noop-max-body',
      'webhook-1-page',
      'webhook-max-pages',
      'backup-idle',
      'backup-chunk-plain',
      'backup-chunk-vietnamese',
      'backup-last-chunk',
      'cron-idle',
      'backup-download-plain',
      'backup-download-vietnamese',
      'backup-import',
      'backup-import-full',
      'backup-import-middle',
      'backup-import-middle-full',
      'publish-commit-60',
      'publish-commit-250',
      'publish-commit-500',
      'versions-30',
      'meta-sync-500',
    ])
    for (const name of names) {
      const prepared = await app.request(`/prepare/${name}?repeat=2`, { method: 'POST' })
      expect(prepared.status, name).toBe(200)
      expect(await prepared.json()).toStrictEqual({
        scenario: name,
        prepared: ['access-log', 'auth-callback'].includes(name) || /^(webhook|backup|cron)-/.test(name),
      })
      const res = await app.request(`/scenario/${name}?repeat=2`, { method: 'POST' })
      expect(res.status, name).toBe(200)
      expect(await res.json()).toStrictEqual({ scenario: name, repeat: 2, ok: true })
    }
  })
})
