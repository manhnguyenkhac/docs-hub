import { expect, it } from 'vitest'
import { clearDraft, loadDraft, metaDraftKey, publishDraftKey, saveDraft } from './draft-store'
import { EMPTY_DRAFT } from './meta-form'

function memory(): Storage {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  } as Storage
}

it('keeps typed text per page and forgets it when told to', () => {
  const store = memory()
  const stored = { draft: { ...EMPTY_DRAFT, title: 'Đang gõ' }, saved: EMPTY_DRAFT, slug: 'dang-go', slugEdited: true }
  saveDraft(publishDraftKey(null), stored, () => store)
  expect(loadDraft(publishDraftKey(null), () => store)).toEqual(stored)
  expect(loadDraft(publishDraftKey('dang-go'), () => store)).toBeNull()
  expect(loadDraft(metaDraftKey('dang-go'), () => store)).toBeNull()
  clearDraft(publishDraftKey(null), () => store)
  expect(loadDraft(publishDraftKey(null), () => store)).toBeNull()
})

it('reads a draft that was kept before the form had the list of what stays on the device', () => {
  const store = memory()
  const { syncExclude: _, ...older } = { ...EMPTY_DRAFT, title: 'Đang gõ' }
  store.setItem('k', JSON.stringify({ draft: older, saved: older }))
  expect(loadDraft('k', () => store)?.draft).toEqual({ ...EMPTY_DRAFT, title: 'Đang gõ' })
})

it('ignores stored text it cannot read and a browser without storage', () => {
  const store = memory()
  for (const value of ['{', '{"draft":{"title":1}}', 'null']) {
    store.setItem('k', value)
    expect(loadDraft('k', () => store)).toBeNull()
  }
  const blocked = () => {
    throw new DOMException('Denied', 'SecurityError')
  }
  expect(loadDraft('k', blocked)).toBeNull()
  expect(() => saveDraft('k', { draft: EMPTY_DRAFT, saved: EMPTY_DRAFT }, blocked)).not.toThrow()
  expect(() => clearDraft('k', blocked)).not.toThrow()
})
