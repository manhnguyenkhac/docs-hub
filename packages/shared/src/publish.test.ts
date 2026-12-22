import { describe, expect, it } from 'vitest'
import { CUSTOMER_CHANGE_LABELS } from './labels.ts'
import { PageMetaSchema } from './page-meta.ts'
import { CUSTOMER_CHANGES, PublishCommitSchema } from './publish.ts'
import { RestoreSchema, UpdateMetaSchema } from './versions.ts'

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

  it('has a Vietnamese label for each answer', () => {
    expect(CUSTOMER_CHANGES.map((answer) => CUSTOMER_CHANGE_LABELS[answer])).toEqual([
      'Chỉ sửa tên khách',
      'Giao cho khách khác',
    ])
  })
})
