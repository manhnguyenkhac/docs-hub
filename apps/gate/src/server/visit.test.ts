import { expect, it } from 'vitest'
import type { Session, SessionKind } from './cookie.ts'
import { HUB, SUBRESOURCE } from './test/harness.ts'
import { requireOwner, type Visit } from './visit.ts'

const visitOf = (kind: SessionKind | null) =>
  ({
    request: new Request('https://trang-mau.pages.test/__hub/sync/state', { headers: SUBRESOURCE }),
    config: { hubOrigin: HUB },
    session: kind && ({ kind, credVersion: 1, expiresAt: 0, linkId: 0 } satisfies Session),
  }) as Visit

it('requireOwner lets only the owner pass: password and link visitors get 401 without CORS headers', () => {
  expect(requireOwner(visitOf('owner'))).toBeNull()
  for (const kind of ['password', 'link', null] as const) {
    const refusal = requireOwner(visitOf(kind))
    expect(refusal?.status, String(kind)).toBe(401)
    expect([...(refusal?.headers.keys() ?? [])].filter((name) => name.startsWith('access-control-'))).toEqual([])
  }
})
