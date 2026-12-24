import { expect, it } from 'vitest'

const SOURCES = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
})

// Tailwind 4: `outline-none` also sets the style that `outline-2` draws with, so the two together never show the focus.
it('never combines outline-none with an outline for the keyboard focus', () => {
  const lines = Object.entries(SOURCES).flatMap(([file, text]) =>
    text.split('\n').map((line, index) => ({ at: `${file}:${index + 1}`, line })),
  )
  const focusable = lines.filter(({ line }) => /(?<![\w-])focus-visible:outline-\d/.test(line))
  expect(focusable.length).toBeGreaterThan(0)
  const hidden = focusable.filter(({ line }) => /(?<![\w:-])outline-none(?![\w-])/.test(line))
  expect(hidden.map(({ at }) => at)).toEqual([])
})
