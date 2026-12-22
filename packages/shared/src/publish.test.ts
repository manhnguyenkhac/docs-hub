import { describe, expect, it } from 'vitest'
import { CUSTOMER_CHANGE_LABELS } from './labels.ts'
import { PageMetaSchema } from './page-meta.ts'
import { CUSTOMER_CHANGES, PublishCommitSchema } from './publish.ts'
import { CommitResponseSchema, RestoreSchema, UpdateMetaSchema } from './versions.ts'

const SHA = 'a'.repeat(40)
const META = PageMetaSchema.parse({ title: 'Trang thử', type: 'note', project: 'Dự án A', status: 'active' })
const FILES = [{ path: 'index.html', sha: SHA, size: 1 }]

describe('customerChange', () => {
  const requests = {
    publish: (customerChange?: unknown) =>
      PublishCommitSchema.safeParse({ slug: 'thu', meta: META, files: FILES, baseTree: SHA, customerChange }),
    meta: (customerChange?: unknown) => UpdateMetaSchema.safeParse({ meta: META, baseTree: SHA, customerChange }),
    restore: (customerChange?: unknown) => RestoreSchema.safeParse({ commit: SHA, customerChange }),
  }

  it.each(Object.entries(requests))('is optional in a %s request and takes only the two answers', (_name, parse) => {
    expect(parse().success).toBe(true)
    for (const answer of CUSTOMER_CHANGES) expect(parse(answer).data).toMatchObject({ customerChange: answer })
    for (const other of ['delete', '', null, 1]) expect(parse(other).success).toBe(false)
  })

  const withNames = {
    publish: (customer: unknown) =>
      PublishCommitSchema.safeParse({ slug: 'thu', meta: META, files: FILES, baseTree: SHA, customer }),
    meta: (customer: unknown) => UpdateMetaSchema.safeParse({ meta: META, baseTree: SHA, customer }),
    restore: (customer: unknown) => RestoreSchema.safeParse({ commit: SHA, customer }),
  }

  it.each(Object.entries(withNames))('takes the names the owner saw in a %s request', (_name, parse) => {
    expect(parse(undefined).success).toBe(true)
    expect(parse({ from: 'Khách hàng A', to: null }).success).toBe(true)
    expect(parse({ from: null, to: 'Khách hàng B' }).data).toMatchObject({
      customer: { from: null, to: 'Khách hàng B' },
    })
    for (const wrong of [{ from: 'A' }, { from: 'A', to: 'B', more: 1 }, { from: 'x'.repeat(101), to: null }, 'A']) {
      expect(parse(wrong).success).toBe(false)
    }
  })

  it('says in the answer of a commit whether the access of a page that changed hands is reset yet', () => {
    for (const accessReset of ['done', 'pending', undefined]) {
      expect(CommitResponseSchema.safeParse({ commit: SHA, accessReset }).success).toBe(true)
    }
    expect(CommitResponseSchema.safeParse({ commit: SHA, accessReset: 'maybe' }).success).toBe(false)
  })

  it('has a Vietnamese label for each answer', () => {
    expect(CUSTOMER_CHANGES.map((answer) => CUSTOMER_CHANGE_LABELS[answer])).toEqual([
      'Chỉ sửa tên khách',
      'Giao cho khách khác',
    ])
  })
})
