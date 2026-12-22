import { describe, expect, it } from 'vitest'
import { GitHubApiError, GitHubBusyError, gitHubError } from './errors.ts'

const NOW = Date.parse('2026-12-13T08:00:00Z')
const answer = (status: number, headers: Record<string, string> = {}) =>
  gitHubError(Response.json({ message: 'secret detail' }, { status, headers }), 'GET /x', NOW)

describe('gitHubError', () => {
  it.each([
    ['429 without headers', 429, {}, 60],
    ['429 with Retry-After', 429, { 'retry-after': '17' }, 17],
    ['a secondary limit', 403, { 'retry-after': '30' }, 30],
    ['the primary limit', 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(NOW / 1000 + 90) }, 90],
    ['a reset in the past', 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' }, 60],
    ['a limit that resets far ahead', 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9999999999' }, 3600],
    ['a Retry-After that is not a number', 403, { 'retry-after': 'soon' }, 60],
  ])('is busy on %s', async (_case, status, headers, retryAfter) => {
    const error = await answer(status, headers as Record<string, string>)
    expect(error).toBeInstanceOf(GitHubBusyError)
    expect(error).toMatchObject({ status, retryAfter })
  })

  it.each([
    [403, { 'x-ratelimit-remaining': '42' }],
    [404, { 'retry-after': '5' }],
    [500, {}],
  ])('is a plain error on %i %j, without quoting the body', async (status, headers) => {
    const error = await answer(status, headers as Record<string, string>)
    expect(error).not.toBeInstanceOf(GitHubBusyError)
    expect(error).toBeInstanceOf(GitHubApiError)
    expect(error.message).toBe(`GitHub GET /x returned ${status}`)
  })
})
