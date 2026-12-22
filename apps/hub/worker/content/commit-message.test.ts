import { versionText } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { commitOrigin, hubCommitMessage, hubCommitSlug } from './commit-message.ts'

describe('hubCommitMessage', () => {
  it('writes the action, the page, the text and the source trailer', () => {
    const message = hubCommitMessage('publish', 'cai-dat', 'Cài đặt máy chủ')
    expect(message).toBe('publish(cai-dat): Cài đặt máy chủ\n\nDocs-Hub-Source: hub\n')
    expect(hubCommitSlug(message)).toBe('cai-dat')
  })

  it.each([
    ['publish', 'Cài đặt máy chủ', 'Cài đặt máy chủ'],
    ['meta', 'Cài đặt máy chủ', 'Sửa thông tin: Cài đặt máy chủ'],
    ['restore', 'về bản 1a2b3c4', 'Khôi phục về bản 1a2b3c4'],
  ] as const)('is read back by the version list: %s', (action, text, name) => {
    const [message = ''] = hubCommitMessage(action, 'cai-dat', text).split('\n')
    expect(versionText('cai-dat', { message })).toMatchObject({ action, name })
  })

  it.each([
    ['a trailer', 'Ghi chú\n\nVercel-Deployment: dpl_1\nDeployed-At: 2020-01-01T00:00:00Z'],
    ['a carriage return', 'Ghi chú\r\rVercel-Deployment: dpl_1'],
    ['Unicode line separators', 'Ghi chú\u2028\u2029Vercel-Deployment: dpl_1\u0085x'],
  ])('keeps %s in user text on the first line', (_case, text) => {
    const message = hubCommitMessage('publish', 'cai-dat', text)
    expect(message.split(/[\n\r\u0085\u2028\u2029]/)).toHaveLength(4)
    expect(commitOrigin('cai-dat', message)).toEqual({ source: 'hub', deployedAt: null })
  })

  it.each(['[skip ci]', '[CI skip]', '[no ci]', '[skip actions]', '[actions skip]'])(
    'never lets %s in a title stop the deploy',
    (marker) => {
      const message = hubCommitMessage('publish', 'cai-dat', `Bản ${marker} nháp [1]`)
      expect(message).toContain(`Bản (${marker.slice(1, -1)}) nháp [1]`)
    },
  )
})

describe('commitOrigin', () => {
  it('reads the deploy time of an imported Vercel version (D-46)', () => {
    const message = [
      'feat(pages): import cai-dat as deployed on 2026-11-24 03:00 UTC',
      '',
      'Older Vercel production deployment, imported with its deploy date (T6.1).',
      '',
      'Vercel-Deployment: dpl_abc',
      'Deployed-At: 2026-11-24T03:00:00.000Z',
      'Vercel-Source: cli',
    ].join('\n')
    expect(commitOrigin('cai-dat', message)).toEqual({
      source: 'import',
      deployedAt: Date.parse('2026-11-24T03:00:00Z'),
    })
  })

  it.each([
    ['a plain push', 'Sửa trang'],
    ['a trailer line that is not in the last paragraph', 'Sửa\n\nDocs-Hub-Source: hub\n\nHết.'],
    ['the trailer as the whole message', 'Docs-Hub-Source: hub'],
    ['the trailer without a hub subject', 'Sửa trang\n\nDocs-Hub-Source: hub'],
    ['a hub commit of another page', 'publish(so-tay): Sổ tay\n\nDocs-Hub-Source: hub'],
  ])('knows nothing about %s', (_case, message) => {
    expect(commitOrigin('cai-dat', message)).toEqual({ source: null, deployedAt: null })
  })

  it('keeps an import whose date is broken', () => {
    const message = 'import\n\nVercel-Deployment: dpl_abc\nDeployed-At: hôm qua'
    expect(commitOrigin('cai-dat', message)).toEqual({ source: 'import', deployedAt: null })
  })
})
