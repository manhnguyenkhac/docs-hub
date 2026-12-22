import { type CatalogPage, PageMetaSchema } from '@docs-hub/shared'
import { describe, expect, it } from 'vitest'
import { customerChangeOf } from './version-plan.ts'

// The other rules of a plan are tested through the command; a broken page.json is not something the fake hub stores.

const meta = (customer?: string) =>
  PageMetaSchema.parse({ title: 'T', type: 'note', project: 'P', status: 'active', ...(customer ? { customer } : {}) })
const listed = (customer: string | null) => ({ customer }) as CatalogPage

describe('customerChangeOf', () => {
  it('goes by page.json as the hub does, and by the catalog only when page.json is broken', () => {
    expect(customerChangeOf(listed('Khách A'), meta('Khách B'), meta('Khách B'))).toBeNull()
    expect(customerChangeOf(listed('Khách A'), meta('Khách B'), meta())).toEqual({ from: 'Khách B', to: null })
    expect(customerChangeOf(listed('Khách A'), null, meta('Khách B'))).toEqual({ from: 'Khách A', to: 'Khách B' })
    expect(customerChangeOf(listed(null), null, meta())).toBeNull()
    expect(customerChangeOf(undefined, null, meta('Khách B'))).toBeNull()
  })
})
