// The password form and its limits (docs/PLAN.md T3.4).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGate } from './gate.ts'
import {
  accessLog,
  CONTENT,
  clearDatabase,
  cookiePair,
  env,
  failingDatabase,
  HOST,
  NAVIGATION,
  PASSWORD,
  send,
  sendLogin,
  setRule,
} from './test/harness.ts'

const NOW = 1_900_000_000_000
const MINUTE = 60_000
const WRONG = 'wxyz-wxyz-wxyz'

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  await clearDatabase()
  await setRule('password', 1, PASSWORD)
})
afterEach(() => {
  vi.restoreAllMocks()
})

const at = (ms: number) => vi.mocked(Date.now).mockReturnValue(NOW + ms)
const from = (ip: string) => ({ headers: { 'CF-Connecting-IP': ip } })
const counters = async () =>
  (await env.DB.prepare('SELECT key, count FROM rate_limits').all<{ key: string; count: number }>()).results

describe('the password form', () => {
  it('asks for the password with a label and sends the visitor back to the same path', async () => {
    const response = await send('/sub/chi-tiet?xem=1')
    expect(response.status).toBe(401)
    // no-referrer would make browsers send `Origin: null` with the form.
    expect(response.headers.get('Referrer-Policy')).toBe('same-origin')
    const html = await response.text()
    expect(html).toContain('<form method="post" action="/__hub/login">')
    expect(html).toContain('<label for="password">Mật khẩu</label>')
    expect(html).toContain('name="to" value="/sub/chi-tiet"')
    expect(html).not.toContain('role="alert"')
  })
})

describe('POST /__hub/login', () => {
  it('opens the page for 30 days with the right password', async () => {
    const response = await sendLogin(PASSWORD, { to: '/sub/chi-tiet' })
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe('/sub/chi-tiet')
    const setCookie = response.headers.get('Set-Cookie') ?? ''
    expect(setCookie).toContain('__Host-dh=1.password.1.')
    expect(setCookie).toContain(`Max-Age=${30 * 24 * 60 * 60}`)
    const page = await send('/sub/chi-tiet', { cookie: cookiePair(setCookie) })
    expect(await page.text()).toContain(CONTENT)
    expect(await accessLog()).toMatchObject([{ kind: 'password', path: '/sub/chi-tiet' }])
  })

  it('accepts the password with spaces or a line break pasted around it', async () => {
    expect((await sendLogin(` ${PASSWORD}\r\n`)).status).toBe(303)
  })

  it('answers a wrong password with the form and an announced error, and logs it', async () => {
    const response = await sendLogin(WRONG, { to: '/sub/chi-tiet' })
    expect(response.status).toBe(401)
    expect(response.headers.get('Set-Cookie')).toBeNull()
    const html = await response.text()
    expect(html).toContain('role="alert">Mật khẩu không đúng')
    expect(html).toContain('name="to" value="/sub/chi-tiet"')
    expect(html).not.toContain(WRONG)
    expect(await accessLog()).toMatchObject([{ kind: 'denied', path: '/__hub/login' }])
  })

  it('never leaves the page', async () => {
    for (const to of ['https://evil.example/', '//evil.example', '/__hub/login']) {
      expect((await sendLogin(PASSWORD, { to })).headers.get('Location')).toBe('/')
    }
  })

  it('stops the old password and the old cookies at once when the password changes', async () => {
    const gate = createGate()
    const cookie = cookiePair((await sendLogin(PASSWORD, { gate })).headers.get('Set-Cookie'))
    await setRule('password', 2, 'new-pass-word')
    expect((await sendLogin(PASSWORD, { gate })).status).toBe(401)
    // The login above has loaded the new rule into this isolate.
    expect((await send('/', { gate, cookie })).status).toBe(401)
    expect((await send('/', { cookie })).status).toBe(401)
    expect((await sendLogin('new-pass-word', { gate })).status).toBe(303)
  })

  it('never matches while the page has no password', async () => {
    await setRule('password')
    expect((await sendLogin(PASSWORD)).status).toBe(401)
    expect((await sendLogin('')).status).toBe(401)
  })
})

describe('requests that are not the form', () => {
  it.each([
    ['another page', { Origin: 'https://trang-khac.pages.test', 'Sec-Fetch-Site': 'same-site' }],
    ['another site', { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }],
    ['an unknown origin', { Origin: 'null' }],
    ['a page that fakes nothing but the origin', { Origin: HOST, 'Sec-Fetch-Site': 'same-site' }],
  ])('refuses a form sent by %s', async (_name, headers) => {
    const response = await sendLogin(PASSWORD, { headers })
    expect(response.status).toBe(403)
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect(await counters()).toEqual([])
  })

  it('refuses a request without Origin', async () => {
    const body = new URLSearchParams({ password: PASSWORD }).toString()
    const headers = { ...NAVIGATION, 'Content-Type': 'application/x-www-form-urlencoded' }
    expect((await send('/__hub/login', { method: 'POST', headers, body })).status).toBe(403)
  })

  it('accepts a browser without Sec-Fetch-Site', async () => {
    const body = new URLSearchParams({ password: PASSWORD }).toString()
    const headers = { Origin: HOST, 'Content-Type': 'application/x-www-form-urlencoded' }
    expect((await send('/__hub/login', { method: 'POST', headers, body })).status).toBe(303)
  })

  it('refuses other methods, other content types and large bodies', async () => {
    const get = await send('/__hub/login')
    expect([get.status, get.headers.get('Allow')]).toEqual([405, 'POST'])
    expect((await sendLogin(PASSWORD, { headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(
      400,
    )
    expect((await sendLogin(PASSWORD, { to: 'a'.repeat(9000) })).status).toBe(400)
    const stream = new Blob([`password=${PASSWORD}&to=${'a'.repeat(9000)}`]).stream()
    expect((await sendLogin('', { body: stream })).status).toBe(400)
    expect(await counters()).toEqual([])
  })

  it.each(['private', 'link', 'public'])('does not exist on a %s page', async (visibility) => {
    await setRule(visibility, 1, PASSWORD)
    const response = await sendLogin(PASSWORD)
    expect(response.status).toBe(404)
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })
})

describe('attempt limits', () => {
  const failTimes = async (times: number, visitor = {}) => {
    for (let index = 0; index < times; index++) expect((await sendLogin(WRONG, visitor)).status).toBe(401)
  }

  it('blocks a network at its 6th attempt in 15 minutes, right password or not', async () => {
    await failTimes(5)
    at(5 * MINUTE)
    const blocked = await sendLogin(WRONG, { to: '/sub/chi-tiet' })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBe(String(10 * 60))
    const html = await blocked.text()
    expect(html).toContain('thử lại sau 10 phút')
    expect(html).toContain('href="/sub/chi-tiet"')
    expect((await sendLogin(PASSWORD)).status).toBe(429)
    // Another network is not blocked, nor is this one after its window.
    expect((await sendLogin(WRONG, from('203.0.113.8'))).status).toBe(401)
    at(15 * MINUTE)
    expect((await sendLogin(PASSWORD)).status).toBe(303)
  })

  it('counts parallel attempts one by one', async () => {
    const responses = await Promise.all(Array.from({ length: 8 }, () => sendLogin(WRONG)))
    expect(responses.filter((response) => response.status === 401)).toHaveLength(5)
    expect(responses.filter((response) => response.status === 429)).toHaveLength(3)
  })

  it('counts a whole IPv6 /64 as one network', async () => {
    for (let index = 0; index < 5; index++) await failTimes(1, from(`2001:db8:1:2::${index}`))
    expect((await sendLogin(WRONG, from('2001:db8:1:2:ffff::1'))).status).toBe(429)
    expect((await sendLogin(WRONG, from('2001:db8:1:3::1'))).status).toBe(401)
  })

  it('forgets the attempts of a network that enters the right password', async () => {
    await failTimes(4)
    expect((await sendLogin(PASSWORD)).status).toBe(303)
    await failTimes(5)
    expect((await sendLogin(WRONG)).status).toBe(429)
  })

  // 50 password hashes take seconds on a busy machine.
  it('blocks everybody after 50 wrong attempts in an hour, which one network cannot cause', {
    timeout: 30_000,
  }, async () => {
    await failTimes(5)
    for (let index = 0; index < 20; index++) await sendLogin(WRONG)
    const page = async () => (await counters()).find(({ key }) => key === 'login:trang-mau')?.count
    expect(await page()).toBe(5)

    for (let network = 0; network < 9; network++) await failTimes(5, from(`198.51.100.${network}`))
    expect(await page()).toBe(50)
    const blocked = await sendLogin(PASSWORD, from('198.51.100.200'))
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBe('3600')
    // Nor does a locked page let new networks add rows: the page's counter, the first network's and the 9 others'.
    expect(await counters()).toHaveLength(11)
    at(60 * MINUTE)
    expect((await sendLogin(PASSWORD, from('198.51.100.200'))).status).toBe(303)
  })

  it('stores networks only as keyed hashes', async () => {
    await failTimes(1)
    const keys = (await counters()).map(({ key }) => key)
    expect(keys).toEqual([expect.stringMatching(/^login:trang-mau:[0-9a-f]{64}$/), 'login:trang-mau'])
  })

  it('refuses instead of hashing without a count when the counters fail', async () => {
    const response = await sendLogin(PASSWORD, { env: { DB: failingDatabase(/INSERT INTO rate_limits/) } })
    expect(response.status).toBe(503)
    expect(response.headers.get('Set-Cookie')).toBeNull()
  })

  it('still opens the page when the attempts cannot be returned', async () => {
    const response = await sendLogin(PASSWORD, { env: { DB: failingDatabase(/DELETE FROM rate_limits/) } })
    expect(response.status).toBe(303)
  })
})
