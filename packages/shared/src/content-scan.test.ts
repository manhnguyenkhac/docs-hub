import { describe, expect, it } from 'vitest'
import { scanFile, scanFindingMessage, scanText } from './content-scan.ts'
import { API_TOKEN_PATTERN } from './gate.ts'
import { SITE_MAX_FILE_BYTES } from './site-check.ts'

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

  it('finds an API token of the hub itself, in the form the hub makes', () => {
    const token = `dhp${'_'}${'aB3-_'.repeat(8)}xyz`
    expect(token).toMatch(API_TOKEN_PATTERN)
    expect(kinds(`DOCS_HUB_TOKEN=${token}\n`)).toEqual(['token'])
    expect(kinds(`DOCS_HUB_TOKEN=${token.slice(0, -1)}\n`)).toEqual([])
  })

  it('finds a token longer than the longest length it looks at', () => {
    for (const prefix of [`ghp${'_'}`, `github${'_'}pat_`, 'sk-', 'xoxb-', 'glpat-']) {
      expect(kinds(`TOKEN=${prefix}${'a1B2'.repeat(80)}\n`)).toEqual(['token'])
    }
  })

  it('finds PGP and PuTTY keys, and a PEM key in base64, but no certificate', () => {
    const pem = (name: string) => [['-----BEGIN', name].join(' '), 'MIIB'.repeat(8), ''].join('-----\n')
    expect(kinds(pem(['PGP', 'PRIVATE KEY BLOCK'].join(' ')))).toEqual(['private_key'])
    expect(kinds(`PuTTY-User-Key${'-'}File-3: ssh-ed25519`)).toEqual(['private_key'])
    for (const name of [
      'PRIVATE KEY',
      'RSA PRIVATE KEY',
      'EC PRIVATE KEY',
      'OPENSSH PRIVATE KEY',
      'ENCRYPTED PRIVATE KEY',
    ]) {
      expect(kinds(`client-key-data: ${btoa(pem(name))}`)).toEqual(['private_key'])
    }
    for (const name of ['CERTIFICATE', 'PUBLIC KEY', 'PGP PUBLIC KEY BLOCK']) {
      expect(kinds(`${pem(name)} certificate-authority-data: ${btoa(pem(name))}`)).toEqual([])
    }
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

  it('finds an address at the end of a long list without spaces', () => {
    const list = `${`${ip(8, 8, 8, 8)},`.repeat(100)}${ip(10, 0, 0, 2)}`
    expect(scanText('a.csv', list)[0]?.samples).toEqual([ip(10, 0, 0, 2)])
    expect(scanText('a.csv', `máy chủ,${list}`)[0]?.samples).toEqual([ip(10, 0, 0, 2)])
  })

  it('reads a long list of one address in linear time', () => {
    const start = performance.now()
    expect(kinds(`${ip(10, 0, 0, 1)},`.repeat(25_000))).toEqual(['private_ip'])
    expect(performance.now() - start).toBeLessThan(2000)
  })

  // V8 gives up ("Maximum call stack size exceeded") when an open-ended repeat goes over about 16 million characters.
  it.each(['ghp_', 'github_pat_', 'xoxb-', 'sk-', 'glpat-'])(
    'reads the largest file made of one long run after %s',
    { timeout: 60_000 },
    (prefix) => {
      expect(() => scanText('a.js', `"${prefix}${'a'.repeat(SITE_MAX_FILE_BYTES - 20)}"`)).not.toThrow()
    },
  )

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

describe('scanFile', () => {
  const token = `ghp${'_'}${'a1B2'.repeat(9)}`
  const scan = (path: string, bytes: Uint8Array, isText?: boolean) => scanFile(path, async () => bytes, isText)
  const utf16 = (text: string, littleEndian: boolean, mark = '\ufeff') => {
    const view = new DataView(new ArrayBuffer((mark.length + text.length) * 2))
    for (const [index, unit] of [...(mark + text)].entries())
      view.setUint16(index * 2, unit.charCodeAt(0), littleEndian)
    return new Uint8Array(view.buffer)
  }
  const utf8 = (text: string) => new TextEncoder().encode(text)
  const found = { kind: 'token', path: 'a.html', samples: [] }
  const notScanned = (path: string) => ({ kind: 'not_scanned', path, samples: [] })

  it('reads UTF-8 and both kinds of UTF-16', async () => {
    const text = `Mã của trang: ${token}`
    for (const bytes of [utf8(text), utf8(`\ufeff${text}`), utf16(text, true), utf16(text, false)]) {
      expect(await scan('a.html', bytes)).toEqual([found])
    }
    expect(await scan('a.html', utf16('Trang thử', true))).toEqual([])
  })

  it('says so when a file is not text after all', async () => {
    expect(await scan('a.html', utf16(token, true, ''))).toEqual([notScanned('a.html')])
    expect(await scan('data.bin', Uint8Array.of(1, 0, 2))).toEqual([notScanned('data.bin')])
    expect(await scan('a.html', utf8(`${token}\0`))).toEqual([found, notScanned('a.html')])
  })

  it('says so about archives, Office files and PDF without reading them', async () => {
    for (const path of ['a.zip', 'A.PDF', 'b.docx', 'c.xls', 'd.gz', 'e.wasm']) {
      expect(await scan(path, utf8('%PDF-1.7'))).toEqual([notScanned(path)])
    }
    for (const path of ['index.html', 'logo.svg', 'LICENSE']) {
      expect(await scan(path, utf8(token))).toEqual([{ ...found, path }])
    }
  })

  it('looks into text with the name of an image, and says nothing about real images, fonts and media', async () => {
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52)
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46)
    const gif = Uint8Array.of(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x2c, 0x01, 0x2c, 0x01, 0xf7, 0x7f, 0x01)
    const woff2 = Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0)
    for (const [path, bytes] of [
      ['a.png', png],
      ['b.JPG', jpeg],
      ['c.gif', gif],
      ['font.WOFF2', woff2],
    ] as const) {
      expect(await scan(path, bytes)).toEqual([])
    }
    // A key renamed to look like a picture; a tiny file that is text says nothing either.
    expect(await scan('khoa.png', utf8(token))).toEqual([{ ...found, path: 'khoa.png' }])
    expect(await scan('a.png', utf8('x'))).toEqual([])
    expect(await scanFile('a.png', () => Promise.reject(new Error('gone')))).toEqual([])
  })

  it('reads only the start of a media file that is no text', async () => {
    const video = new Uint8Array(1_000_000).fill(1)
    video[2] = 0
    const asked: (number | undefined)[] = []
    const read = async (bytes?: number) => {
      asked.push(bytes)
      return video.subarray(0, bytes)
    }
    expect(await scanFile('a.mp4', read)).toEqual([])
    expect(asked).toEqual([1024])
  })

  it('looks into text whatever its name is', async () => {
    for (const path of ['a.png', 'a.pdf']) expect(await scan(path, utf8(token), true)).toEqual([{ ...found, path }])
  })

  it('counts a file that cannot be read as not looked into', async () => {
    expect(await scanFile('a.html', () => Promise.reject(new Error('gone')))).toEqual([notScanned('a.html')])
  })

  it('has a Vietnamese sentence for it', () => {
    expect(scanFindingMessage({ kind: 'not_scanned', path: 'a.pdf', samples: [] })).toBe(
      '"a.pdf" chưa được kiểm tra nội dung vì không đọc được như văn bản.',
    )
  })
})
