import { describe, expect, it, vi } from 'vitest'
import { GateConfigError, grantUrl, parseGateEnv, readGateEnv, shareUrl, startPath } from './gate-env.ts'

const ENV = {
  GRANT_SECRET: 'g'.repeat(32),
  PASSWORD_PEPPER: 'p'.repeat(32),
  PAGES_HOST: 'pages.test',
}

describe('parseGateEnv', () => {
  it('reads the three settings', () => {
    expect(parseGateEnv({ ...ENV, OTHER: 1 })).toEqual({
      grantSecret: ENV.GRANT_SECRET,
      passwordPepper: ENV.PASSWORD_PEPPER,
      pagesHost: 'pages.test',
    })
  })

  it.each([
    ['GRANT_SECRET', undefined],
    ['GRANT_SECRET', 'short-secret-value'],
    ['PASSWORD_PEPPER', ''],
    ['PAGES_HOST', undefined],
    ['PAGES_HOST', 'localhost'],
    ['PAGES_HOST', 'https://pages.test'],
    ['PAGES_HOST', 'pages.test/path'],
    ['PAGES_HOST', 'pages.test:8443'],
    ['PAGES_HOST', 'user@pages.test'],
    ['PAGES_HOST', '.pages.test'],
  ])('refuses %s = %j, naming the variable and never its value', (name, value) => {
    let message = ''
    try {
      parseGateEnv({ ...ENV, [name]: value })
    } catch (error) {
      expect(error).toBeInstanceOf(GateConfigError)
      message = (error as Error).message
    }
    expect(message).toBe(`The gate is not configured: ${name}`)
  })

  it('logs what is missing and answers null for the routes', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(readGateEnv({ PAGES_HOST: 'pages.test' })).toBeNull()
    expect(errors.mock.calls).toEqual([['The gate is not configured: GRANT_SECRET, PASSWORD_PEPPER']])
    errors.mockRestore()
  })
})

describe('page addresses', () => {
  it('start at the entry file of the page', () => {
    expect(startPath('index.html')).toBe('/')
    expect(startPath('tài liệu/bản 1.html')).toBe('/t%C3%A0i%20li%E1%BB%87u/b%E1%BA%A3n%201.html')
    expect(shareUrl('pages.test', 'cai-dat', 'index.html', 'abc')).toBe('https://cai-dat.pages.test/?k=abc')
    expect(shareUrl('pages.test', 'cai-dat', 'app.html', 'abc')).toBe('https://cai-dat.pages.test/app.html?k=abc')
  })

  it('carry the return path as one escaped value', () => {
    expect(grantUrl('pages.test', 'cai-dat', 'a.b.c', '/x&t=2')).toBe(
      'https://cai-dat.pages.test/__hub/grant?t=a.b.c&to=%2Fx%26t%3D2',
    )
  })
})
