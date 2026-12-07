import { describe, expect, it } from 'vitest'
import { normalizeText } from './compare.ts'

describe('normalizeText', () => {
  it('collapses whitespace so layout-only differences do not count', () => {
    expect(normalizeText('  Bước 1\n\n  Cài đặt\tmáy chủ  ')).toBe('Bước 1 Cài đặt máy chủ')
  })

  it('keeps real text differences', () => {
    expect(normalizeText('Đã đồng bộ')).not.toBe(normalizeText('Lỗi đồng bộ'))
  })
})
