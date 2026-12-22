import { describe, expect, it } from 'vitest'
import { appBuildText, parseHubMessage, runningCommit, versionDeployLabel, versionText } from './version-text.ts'
import type { PageVersion } from './versions.ts'

describe('versionText', () => {
  const text = (message: string) => versionText('cai-dat', { message })

  it('drops the prefix of the hub and says what was done', () => {
    expect(text('publish(cai-dat): Thêm mục sao lưu')).toEqual({
      action: 'publish',
      title: 'Thêm mục sao lưu',
      name: 'Thêm mục sao lưu',
    })
    expect(text('meta(cai-dat): Cài đặt máy chủ')).toEqual({
      action: 'meta',
      title: 'Cài đặt máy chủ',
      name: 'Sửa thông tin: Cài đặt máy chủ',
    })
    expect(text('restore(cai-dat): về bản 1a2b3c4')).toEqual({
      action: 'restore',
      title: 'Khôi phục về bản 1a2b3c4',
      name: 'Khôi phục về bản 1a2b3c4',
    })
  })

  it.each([
    ['a message written by hand', 'Sửa lỗi chính tả'],
    ['a conventional commit', 'feat(pages): import cai-dat as deployed on 2026-11-24 03:00 UTC'],
    ['the prefix of another page', 'publish(so-tay): Sổ tay'],
    ['the prefix later in the line', 'Revert "publish(cai-dat): Bản hai"'],
    ['a prefix without its space', 'publish(cai-dat):Bản hai'],
    ['no message', ''],
  ])('keeps %s as it is', (_case, message) => {
    expect(text(message)).toEqual({ action: null, title: message, name: message })
  })

  it('has no title when the hub wrote only its prefix', () => {
    expect(text('publish(cai-dat): ')).toEqual({ action: 'publish', title: '', name: '' })
    expect(text('meta(cai-dat): ')).toMatchObject({ title: '', name: 'Sửa thông tin' })
  })
})

it('parseHubMessage reads the first line only', () => {
  expect(parseHubMessage('publish(cai-dat): Bản (2): mới\n\nDocs-Hub-Source: hub\n')).toEqual({
    action: 'publish',
    slug: 'cai-dat',
    text: 'Bản (2): mới',
  })
  expect(parseHubMessage('Sửa trang\npublish(cai-dat): Bản hai')).toBeNull()
})

it('appBuildText always names the commit of the app', () => {
  const commit = '1a2b3c4d'.repeat(5)
  expect(appBuildText(commit)).toBe('Build từ commit 1a2b3c4')
  expect(appBuildText(commit, 'Sửa lịch')).toBe('Sửa lịch (commit 1a2b3c4)')
})

it('versionDeployLabel tells the running version from one that ran before', () => {
  expect(versionDeployLabel('live', true)).toBe('Đang chạy')
  expect(versionDeployLabel('live', false)).toBe('Đã từng chạy')
  expect(versionDeployLabel('pending', false)).toBe('Đang đưa lên mạng')
  expect(versionDeployLabel('failed', false)).toBe('Đưa lên mạng bị lỗi')
})

describe('runningCommit', () => {
  const version = (letter: string, deployStatus: PageVersion['deployStatus']): PageVersion => ({
    commit: letter.repeat(40),
    message: `Bản ${letter}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    source: 'push',
    deployStatus,
    current: false,
  })
  const running = (...versions: PageVersion[]) => runningCommit(versions)?.[0] ?? null

  it('is the newest version only when its deploy is live', () => {
    expect(running(version('a', 'live'), version('b', 'live'))).toBe('a')
    expect(running(version('a', 'pending'), version('b', 'live'))).toBe('b')
    expect(running(version('a', 'pending'), version('b', 'failed'), version('c', 'live'))).toBe('c')
  })

  it('is unknown without a live deploy or when a newer version has no deploy record', () => {
    expect(running(version('a', 'pending'))).toBeNull()
    expect(running(version('a', null), version('b', 'live'))).toBeNull()
    expect(running(version('a', 'pending'), version('b', null), version('c', 'live'))).toBeNull()
    expect(running()).toBeNull()
  })
})
