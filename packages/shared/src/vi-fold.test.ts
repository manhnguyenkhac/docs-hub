import { describe, expect, it } from 'vitest'
import { matchesSearch, viFold } from './vi-fold.ts'

describe('viFold', () => {
  it.each([
    ['Cài đặt', 'cai dat'],
    ['ĐỒNG BỘ dữ liệu', 'dong bo du lieu'],
    ['Hướng dẫn sử dụng', 'huong dan su dung'],
    ['  nhiều\t khoảng\n trắng  ', 'nhieu khoang trang'],
    ['plain ASCII-text 42', 'plain ascii-text 42'],
    ['', ''],
  ])('folds %j to %j', (input, expected) => {
    expect(viFold(input)).toBe(expected)
  })

  it('folds precomposed and decomposed input alike', () => {
    const decomposed = 'Cài đặt'.normalize('NFD')
    expect(viFold(decomposed)).toBe(viFold('Cài đặt'))
  })

  it('lets a query without accents match accented text', () => {
    expect(viFold('Cài đặt máy chủ ứng dụng').includes(viFold('cai dat'))).toBe(true)
  })
})

describe('matchesSearch', () => {
  const text = viFold('Cài đặt máy chủ Hướng dẫn từng bước Dự án A cai-dat')

  it.each([
    ['cai dat', true],
    ['Cài đặt', true],
    ['CÀI ĐẶT', true],
    ['dat cai', true],
    ['  may   chu ', true],
    ['huong', true],
    ['cai-dat', true],
    ['', true],
    ['   ', true],
    ['cai xoa', false],
    ['đồng bộ', false],
  ])('%j → %s', (query, expected) => {
    expect(matchesSearch(text, query)).toBe(expected)
  })
})
