import type { CatalogVersionSource } from '@docs-hub/shared'

// Text output in a terminal.

export const SOURCE_LABELS: Record<CatalogVersionSource, string> = {
  hub: 'Hub',
  push: 'Git push',
  import: 'Nhập từ Vercel',
  'app-build': 'Build từ repo app',
}

/**
 * Characters that show nothing but change what is read: text direction, "tag" characters (U+E0000 and up), zero-width
 * spaces. U+200C and U+200D stay: emoji and some scripts need them.
 */
const INVISIBLE = '(?![\\u200c\\u200d])[\\p{Cf}\\u{e0000}-\\u{e0fff}]'
const INVISIBLE_PATTERN = new RegExp(INVISIBLE, 'gu')
const ESCAPED_IN_JSON = new RegExp(`[\\u007f-\\u009f\\u2028\\u2029]|${INVISIBLE}`, 'gu')

/**
 * One line of text that cannot move the cursor, colour the terminal or hide something: titles, messages and file names
 * come from elsewhere.
 */
export function plain(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(INVISIBLE_PATTERN, '')
    .trim()
}

/** JSON with the characters that `plain` takes out written as `\uXXXX`: readers get the same value. */
export function safeJson(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(ESCAPED_IN_JSON, (character) =>
    Array.from({ length: character.length }, (_, index) => {
      const unit = character.charCodeAt(index).toString(16)
      return `\\u${unit.padStart(4, '0')}`
    }).join(''),
  )
}

/** Left-aligned columns, two spaces apart. */
export function table(rows: string[][]): string {
  const cells = rows.map((row) => row.map(plain))
  const widths = (cells[0] ?? []).map((_, column) => Math.max(...cells.map((row) => [...(row[column] ?? '')].length)))
  return cells
    .map((row) =>
      row
        .map((cell, column) => cell + ' '.repeat((widths[column] ?? 0) - [...cell].length))
        .join('  ')
        .trimEnd(),
    )
    .join('\n')
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const [value, unit] = bytes < 1024 ** 2 ? [bytes / 1024, 'KB'] : [bytes / 1024 ** 2, 'MB']
  return `${value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} ${unit}`
}
