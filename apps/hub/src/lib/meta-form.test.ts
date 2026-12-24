import { type CatalogPage, type PageMeta, PageMetaSchema } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import {
  customerNames,
  draftOf,
  EMPTY_DRAFT,
  type MetaDraft,
  parseDraft,
  rebaseDraft,
  sameDraft,
  slugProblem,
  suggestSlug,
  withMeta,
} from './meta-form'

const META: PageMeta = {
  $schema: '../../schema/page.schema.json',
  title: 'Cài đặt máy chủ',
  type: 'runbook',
  project: 'Dự án A',
  customer: 'Khách hàng B',
  status: 'active',
  summary: 'Từng bước',
  tags: ['máy chủ', 'cài đặt'],
  appliesTo: 'Hệ thống X',
  verifiedAt: '2026-11-05',
  entry: 'index.html',
  spa: false,
  sync: true,
  syncExclude: { localStorage: ['nháp:*'], indexedDB: ['khoá'] },
}
const PAGE: CatalogPage = {
  slug: 'cai-dat',
  title: 'Cài đặt máy chủ',
  type: 'runbook',
  project: 'Dự án A',
  customer: 'Khách hàng B',
  status: 'active',
  summary: null,
  tags: [],
  appliesTo: null,
  verifiedAt: null,
  searchText: 'cai dat',
  visibility: 'link',
  deployStatus: 'live',
  updatedAt: '2026-12-01T00:00:00.000Z',
}
const draft = (patch: Partial<MetaDraft>): MetaDraft => ({
  ...EMPTY_DRAFT,
  title: 'Trang',
  type: 'guide',
  project: 'Dự án A',
  ...patch,
})

describe('parseDraft', () => {
  it('gives back the same metadata for an untouched form, hidden fields included', () => {
    expect(parseDraft(draftOf(META), META)).toEqual({ meta: META, errors: null })
    // META has every field, so that one added to page.json later cannot get lost here either.
    expect(Object.keys(META).sort()).toEqual(Object.keys(PageMetaSchema.shape).sort())
  })

  it('keeps the exclusions of the saved version when other fields change, also after sync is turned off', () => {
    const edited = (meta: PageMeta) => ({ ...draftOf(meta), title: 'Tên mới', sync: false })
    expect(parseDraft(edited(META), META).meta).toEqual({ ...META, title: 'Tên mới', sync: false })
    const { syncExclude: _none, ...without } = META
    expect(parseDraft(edited(without), without).meta).not.toHaveProperty('syncExclude')
  })

  it('writes the list of the form, without losing a saved name while the page syncs', () => {
    const list = (names: string[], sync: boolean) => ({
      ...draftOf(META),
      sync,
      syncExclude: { names, typed: '', kind: 'localStorage' as const },
    })
    expect(parseDraft(list(['localStorage:pin'], true), META).meta?.syncExclude).toEqual({
      localStorage: ['nháp:*', 'pin'],
      indexedDB: ['khoá'],
    })
    expect(parseDraft(list(['localStorage:pin'], false), META).meta?.syncExclude).toEqual({ localStorage: ['pin'] })
    expect(parseDraft(list([], false), META).meta).not.toHaveProperty('syncExclude')
    const tooMany = Array.from({ length: 50 }, (_, index) => `localStorage:k${index}`)
    expect(parseDraft(list(tooMany, true), META).errors).toEqual({
      syncExclude: 'Mỗi loại tối đa 50 tên, mỗi tên tối đa 200 ký tự.',
    })
  })

  it('keeps names that page.json has lost, unless the owner takes them off with sync turned off', () => {
    const lost = ['localStorage:pin']
    const start = draftOf(META, lost)
    expect(start.syncExclude.names).toEqual([...draftOf(META).syncExclude.names, 'localStorage:pin'])
    // With sync off the hub would drop them otherwise, and get the data once the page syncs again.
    for (const sync of [true, false]) {
      expect(parseDraft({ ...start, sync }, META, lost).meta).toEqual({
        ...META,
        sync,
        syncExclude: { localStorage: ['nháp:*', 'pin'], indexedDB: ['khoá'] },
      })
    }
    const taken = { ...start, sync: false, syncExclude: draftOf(META).syncExclude }
    expect(parseDraft(taken, META, lost).meta).toEqual({ ...META, sync: false })
  })

  it('does not save a page that syncs, or did, while a name is typed but not on the list', () => {
    const typed = (text: string, sync: boolean) =>
      draft({ sync, syncExclude: { names: [], typed: text, kind: 'localStorage' } })
    expect(parseDraft(typed('pin', true), null).errors).toEqual({
      syncExclude: 'Tên này chưa vào danh sách. Bấm “Thêm tên”, hoặc xoá chữ trong ô.',
    })
    expect(parseDraft(typed(' ', true), null).errors).toBeNull()
    expect(parseDraft(typed('pin', false), null).errors).toBeNull()
    // The owner turns sync off and adds what must go from the hub: without the name its copies would stay.
    expect(parseDraft(typed('pin', false), META).errors).toHaveProperty('syncExclude')
    expect(parseDraft(typed('pin', false), { ...META, sync: false }).errors).toBeNull()
  })

  it('leaves blank optional fields out and cleans the tags', () => {
    expect(parseDraft(draft({ title: '  Trang ', tags: ' #a, b,, a ,', summary: '   ' }), null).meta).toEqual({
      title: 'Trang',
      type: 'guide',
      project: 'Dự án A',
      status: 'active',
      tags: ['a', 'b'],
      entry: 'index.html',
      spa: false,
      sync: false,
    })
  })

  it('names every field that needs work, in Vietnamese', () => {
    expect(Object.keys(parseDraft(EMPTY_DRAFT, null).errors ?? {})).toEqual(['title', 'type', 'project'])
    expect(
      parseDraft(
        draft({ title: 'x'.repeat(201), summary: 'x'.repeat(501), tags: 'y'.repeat(41), entry: 'a.txt' }),
        null,
      ).errors,
    ).toEqual({
      title: 'Dài quá: tối đa 200 ký tự.',
      summary: 'Dài quá: tối đa 500 ký tự.',
      tags: 'Tối đa 20 thẻ, mỗi thẻ tối đa 40 ký tự; cách nhau bằng dấu phẩy.',
      entry: 'Chọn một file .html; tên file không được có các ký tự \\ : ? #',
    })
    expect(parseDraft(draft({ verifiedAt: '2026-13-40' }), null).errors).toEqual({ verifiedAt: 'Ngày không hợp lệ.' })
  })
})

describe('rebaseDraft', () => {
  it('keeps typed fields, takes the others from the new version and names real conflicts', () => {
    const saved = draftOf(META)
    const typed = { ...saved, title: 'Tiêu đề gõ', summary: 'Mô tả gõ', project: 'Dự án C' }
    const current = { ...saved, summary: 'Mô tả từ máy tính', appliesTo: 'Hệ thống Y', project: 'Dự án C' }
    expect(rebaseDraft(typed, saved, current)).toEqual({
      draft: { ...saved, title: 'Tiêu đề gõ', summary: 'Mô tả gõ', project: 'Dự án C', appliesTo: 'Hệ thống Y' },
      conflicts: ['summary'],
    })
    expect(sameDraft(rebaseDraft(saved, saved, current).draft, current)).toBe(true)
  })

  it('merges the list of what stays on the device name by name', () => {
    // Without sync: only then can the owner have taken a name off.
    const saved = draftOf({ ...META, sync: false })
    const list = (...names: string[]) => ({ ...saved.syncExclude, names })
    const typed = { ...saved, syncExclude: { ...list('indexedDB:khoá', 'localStorage:pin'), typed: 'dở' } }
    const current = { ...saved, syncExclude: list(...saved.syncExclude.names, 'localStorage:token') }
    const { draft: rebased, conflicts } = rebaseDraft(typed, saved, current)
    expect(rebased.syncExclude).toEqual({
      names: ['indexedDB:khoá', 'localStorage:token', 'localStorage:pin'],
      typed: 'dở',
      kind: 'localStorage',
    })
    expect(conflicts).toEqual([])
    // Another version turned sync on meanwhile: no name goes off its list, so it is in the draft again.
    expect(rebaseDraft(typed, saved, { ...current, sync: true }).draft.syncExclude.names).toEqual([
      'indexedDB:khoá',
      'localStorage:nháp:*',
      'localStorage:token',
      'localStorage:pin',
    ])
  })

  it('keeps a name that another version took off when the owner is turning sync on', () => {
    const saved = draftOf({ ...META, sync: false })
    const current = { ...saved, syncExclude: { ...saved.syncExclude, names: ['indexedDB:khoá'] } }
    expect(rebaseDraft({ ...saved, sync: true }, saved, current).draft.syncExclude.names).toEqual([
      'indexedDB:khoá',
      'localStorage:nháp:*',
    ])
    expect(rebaseDraft({ ...saved, title: 'x' }, saved, current).draft.syncExclude.names).toEqual(['indexedDB:khoá'])
  })
})

describe('sameDraft', () => {
  it('sees a name and a typed text, but not the order or the kind chosen for the next name', () => {
    const saved = draftOf(META)
    const change = (patch: Partial<MetaDraft['syncExclude']>) => ({
      ...saved,
      syncExclude: { ...saved.syncExclude, ...patch },
    })
    expect(sameDraft(change({ names: saved.syncExclude.names.toReversed(), kind: 'indexedDB' }), saved)).toBe(true)
    expect(sameDraft(change({ names: [] }), saved)).toBe(false)
    expect(sameDraft(change({ typed: 'p' }), saved)).toBe(false)
  })
})

describe('suggestSlug', () => {
  it('folds Vietnamese and joins words', () => {
    expect(suggestSlug('Cài đặt máy chủ (bản 2)')).toBe('cai-dat-may-chu-ban-2')
    expect(suggestSlug('  Đơn hàng & Ưu đãi — 2026/12 ')).toBe('don-hang-uu-dai-2026-12')
  })

  it('stops at a whole word within the longest slug', () => {
    const slug = suggestSlug('Hướng dẫn cài đặt và kiểm tra hệ thống máy chủ dự phòng')
    expect(slug).toBe('huong-dan-cai-dat-va-kiem')
    expect(suggestSlug('x'.repeat(60))).toBe('x'.repeat(28))
  })

  it('avoids reserved addresses and gives up on text without letters', () => {
    expect(suggestSlug('API')).toBe('trang-api')
    expect(suggestSlug('???')).toBe('')
  })
})

it('explains why an address cannot be used', () => {
  expect(slugProblem('trang-moi', [PAGE])).toBeNull()
  expect(slugProblem('', [PAGE])?.message).toBe('Nhập địa chỉ của trang.')
  for (const slug of ['Trang', 'trang_moi', '-a', 'api', 'x'.repeat(29)]) {
    expect(slugProblem(slug, [])?.message).toMatch(/^Chỉ dùng chữ thường/)
  }
  expect(slugProblem('cai-dat', [PAGE])).toEqual({
    message: 'Địa chỉ này đã là của trang "Cài đặt máy chủ".',
    taken: PAGE,
  })
})

it('names the customer before and after when the draft names another one', () => {
  expect(customerNames(draftOf(META), META)).toBeNull()
  expect(customerNames({ ...draftOf(META), customer: ' Khách hàng B ' }, META)).toBeNull()
  expect(customerNames({ ...draftOf(META), customer: ' Khách hàng D ' }, META)).toEqual({
    from: 'Khách hàng B',
    to: 'Khách hàng D',
  })
  // Removing the customer, or adding one where there was none, is a change too.
  expect(customerNames({ ...draftOf(META), customer: '  ' }, META)).toEqual({ from: 'Khách hàng B', to: null })
  const { customer: _, ...without } = META
  expect(customerNames(draftOf(without), without)).toBeNull()
  expect(customerNames({ ...draftOf(without), customer: 'Khách hàng D' }, without)).toEqual({
    from: null,
    to: 'Khách hàng D',
  })
  // A new page has nobody to take it from.
  expect(customerNames({ ...EMPTY_DRAFT, customer: 'Khách hàng D' }, null)).toBeNull()
})

it('shows saved metadata in the catalog, with the access reset of a new customer', () => {
  const next = withMeta(PAGE, { ...META, title: 'Đổi tên', tags: ['Mới'] })
  expect(next).toMatchObject({
    title: 'Đổi tên',
    visibility: 'link',
    deployStatus: 'pending',
    verifiedAt: '2026-11-05',
  })
  expect(next.searchText).toBe('doi ten tung buoc du an a khach hang b he thong x moi cai-dat')
  expect(withMeta(PAGE, { ...META, customer: 'Khách hàng D' }).visibility).toBe('private')
  expect(withMeta(PAGE, { ...META, customer: 'Khách hàng D' }, 'transfer').visibility).toBe('private')
  // A corrected name keeps the access.
  expect(withMeta(PAGE, { ...META, customer: 'Khách hàng D' }, 'rename')).toMatchObject({
    customer: 'Khách hàng D',
    visibility: 'link',
  })
  const gone = { ...PAGE, visibility: 'gone' as const }
  expect(withMeta(gone, { ...META, customer: 'Khách hàng D' }, 'transfer').visibility).toBe('gone')
  expect(withMeta(gone, { ...META, customer: 'Khách hàng D' }, 'rename').visibility).toBe('gone')
})
