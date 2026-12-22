import { describe, expect, it } from 'vitest'
import { isScannable, scanFindingMessage, scanText } from './content-scan.ts'

// Built from parts, so that neither this file nor a secret scanner sees a real-looking value.
const ip = (...octets: number[]) => octets.join('.')
const kinds = (text: string) => scanText('a.html', text).map((finding) => finding.kind)

describe('scanText', () => {
  it('finds private keys and tokens without repeating them', () => {
    const key = ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' ')
    const token = `ghp${'_'}${'a1B2'.repeat(9)}`
    expect(scanText('a.html', `<pre>${key}</pre><code>${token}</code>`)).toEqual([
      { kind: 'private_key', path: 'a.html', samples: [] },
      { kind: 'token', path: 'a.html', samples: [] },
    ])
    expect(kinds(['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' '))).toEqual(['private_key'])
    expect(kinds(`"AKIA${'ABCD1234'.repeat(2)}"`)).toEqual(['token'])
  })

  it('finds the three private IPv4 ranges, each address once, three at most', () => {
    const text = `ssh ${ip(10, 1, 2, 3)}:22, ${ip(172, 16, 0, 9)} và ${ip(192, 168, 1, 1)} rồi ${ip(10, 1, 2, 3)}`
    expect(scanText('a.html', text)).toEqual([
      { kind: 'private_ip', path: 'a.html', samples: [ip(10, 1, 2, 3), ip(172, 16, 0, 9), ip(192, 168, 1, 1)] },
    ])
    expect(scanText('a', [1, 2, 3, 4, 5].map((n) => ip(10, 0, 0, n)).join(' '))[0]?.samples).toHaveLength(3)
  })

  it('finds an address at the end of a sentence and in a list without spaces', () => {
    const samples = (text: string) => scanText('a.html', text)[0]?.samples
    expect(samples(`Máy chủ ở ${ip(10, 0, 0, 5)}.`)).toEqual([ip(10, 0, 0, 5)])
    expect(samples(`<td>${ip(10, 0, 0, 5)}.</td>`)).toEqual([ip(10, 0, 0, 5)])
    const list = [ip(10, 0, 0, 1), ip(10, 0, 0, 2), ip(192, 168, 0, 3)]
    expect(samples(list.join(','))).toEqual(list)
    expect(samples(`${ip(8, 8, 8, 8)},${ip(10, 0, 0, 2)}`)).toEqual([ip(10, 0, 0, 2)])
    expect(samples(`máy chủ,${ip(10, 0, 0, 2)},cổng`)).toEqual([ip(10, 0, 0, 2)])
  })

  it('reads a long list of one address in linear time', () => {
    const start = performance.now()
    expect(kinds(`${ip(10, 0, 0, 1)},`.repeat(25_000))).toEqual(['private_ip'])
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it('stays quiet on ordinary content', () => {
    const svgPath = `<path d="M3 4l-${ip(10, 5, 3, 2)}-1,${ip(10, 5, 3, 2)}z">`
    const compactPath = `<path d="M${ip(1, 5, 3, 2)},${ip(10, 5, 3, 2)} 4 5,${ip(10, 5, 3, 2)} 6">`
    const image = `data:image/png;base64,iVBORw0KAIza${'Ab1'.repeat(30)}`
    const others = `${ip(172, 32, 0, 1)} ${ip(8, 8, 8, 8)} ${ip(10, 0, 0, 256)} phiên bản 1.${ip(10, 2, 3, 4)} ghp_ngan`
    const version = `bản ${ip(10, 2, 3, 4)}.5`
    expect(kinds(svgPath + compactPath + image + others + version)).toEqual([])
  })
})

it('names the file and the kind in Vietnamese, and an address but never a secret', () => {
  const token = `ghp${'_'}${'a1B2'.repeat(9)}`
  const key = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')
  expect(scanText('a.html', `${key} ${token} ${ip(10, 0, 0, 5)} ${ip(10, 0, 0, 6)}`).map(scanFindingMessage)).toEqual([
    '"a.html" có khoá riêng (private key).',
    '"a.html" có chuỗi giống token hoặc khoá API.',
    `"a.html" có địa chỉ IP nội bộ: ${ip(10, 0, 0, 5)}, ${ip(10, 0, 0, 6)}.`,
  ])
})

it('skips files that are not text', () => {
  expect(['a.png', 'font.WOFF2', 'x.pdf'].some(isScannable)).toBe(false)
  expect(['index.html', 'app.js', 'LICENSE', '.htaccess'].every(isScannable)).toBe(true)
})
