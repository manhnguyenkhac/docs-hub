import { describe, expect, it } from 'vitest'
import { PageMetaSchema, pageMetaJsonSchema } from './page-meta'

const minimal = { title: 'Hướng dẫn cài đặt hệ thống X', type: 'runbook', project: 'Dự án A', status: 'active' }

describe('PageMetaSchema', () => {
  it('accepts the minimal metadata and applies defaults', () => {
    expect(PageMetaSchema.parse(minimal)).toEqual({
      ...minimal,
      tags: [],
      entry: 'index.html',
      spa: false,
      sync: false,
    })
  })

  it('trims text fields', () => {
    expect(PageMetaSchema.parse({ ...minimal, title: '  Tiêu đề  ', tags: [' a '] })).toMatchObject({
      title: 'Tiêu đề',
      tags: ['a'],
    })
  })

  it('accepts every optional field', () => {
    const full = {
      ...minimal,
      $schema: '../../schema/page.schema.json',
      customer: 'Khách A',
      summary: 'Các bước cài đặt và kiểm tra',
      tags: ['cai-dat'],
      appliesTo: 'Hệ thống X v2.1',
      verifiedAt: '2026-11-05',
      entry: 'docs/start.html',
      spa: true,
      sync: true,
    }
    expect(PageMetaSchema.parse(full)).toEqual(full)
  })

  it.each([
    ['missing title', { ...minimal, title: undefined }],
    ['blank title', { ...minimal, title: '   ' }],
    ['unknown type', { ...minimal, type: 'blog' }],
    ['unknown status', { ...minimal, status: 'old' }],
    ['non-ISO verifiedAt', { ...minimal, verifiedAt: '05/11/2026' }],
    ['absolute entry', { ...minimal, entry: '/index.html' }],
    ['protocol-relative entry', { ...minimal, entry: '//x.html' }],
    ['parent traversal entry', { ...minimal, entry: '../x.html' }],
    ['nested traversal entry', { ...minimal, entry: 'a/../b.html' }],
    ['dot segment entry', { ...minimal, entry: './index.html' }],
    ['backslash entry', { ...minimal, entry: 'a\\b.html' }],
    ['drive letter entry', { ...minimal, entry: 'C:/x.html' }],
    ['non-HTML entry', { ...minimal, entry: 'app.js' }],
    ['empty tag', { ...minimal, tags: [''] }],
    ['too many tags', { ...minimal, tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
    ['access rules in Git', { ...minimal, visibility: 'public' }],
  ])('rejects %s', (_case, input) => {
    expect(PageMetaSchema.safeParse(input).success).toBe(false)
  })
})

describe('pageMetaJsonSchema', () => {
  it('requires only the four mandatory fields and forbids unknown keys', () => {
    const schema = pageMetaJsonSchema()
    expect(new Set(schema.required as string[])).toEqual(new Set(['title', 'type', 'project', 'status']))
    expect(schema.additionalProperties).toBe(false)
  })
})
