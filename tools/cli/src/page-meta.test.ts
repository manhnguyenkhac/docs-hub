import { PageMetaSchema } from '@docs-hub/shared'
import { expect, it } from 'vitest'
import { changedFields, resolveMeta } from './page-meta.ts'

const PAGE = { title: 'Sổ chi tiêu', type: 'app', project: 'Dự án A' }
const syncExclude = { localStorage: ['pin', 'nháp'], indexedDB: ['khoá'] }
const current = PageMetaSchema.parse({ ...PAGE, status: 'active', sync: true, syncExclude })

it('resolveMeta takes the list of what is never uploaded from page.json; the hub adds the names that stay', () => {
  expect(resolveMeta(current, PAGE, {})).not.toHaveProperty('syncExclude')
  expect(resolveMeta(current, undefined, { title: 'Tên mới' })).toMatchObject({ title: 'Tên mới', syncExclude })
})

it('changedFields sees a change of that list only when it names something else', () => {
  const withList = (list?: typeof syncExclude | { localStorage: string[] }) => ({ ...current, syncExclude: list })
  expect(changedFields(current, withList({ ...syncExclude, localStorage: ['nháp', 'pin', 'pin'] }))).toEqual([])
  expect(changedFields(current, withList({ localStorage: ['pin', 'nháp'] }))).toEqual(['syncExclude'])
  expect(changedFields(current, withList())).toEqual(['syncExclude'])
  expect(changedFields(withList(), { ...withList({ localStorage: [] }), title: 'Khác' })).toEqual(['title'])
})
