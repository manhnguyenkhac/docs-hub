import { describe, expect, it } from 'vitest'
import { renderDiff, revealInvisible } from './diff-html'
import { compareTexts } from './line-diff'

function render(before: string, after: string): string {
  const diff = compareTexts(before, after, { kind: 'plain', maxRows: 1000, timeout: 5_000 })
  return renderDiff(diff?.hunks ?? [])
}
/** Tags diff2html writes itself; a tag of the content would be another one or carry other attributes. */
const tagsOf = (html: string) => [...html.matchAll(/<\/?([a-z0-9]+)([^>]*)>/gi)].map((match) => match[0])
const OWN_TAG =
  /^<\/?(?:div|span|table|tbody|tr|td|label|input|svg|path|ins|del)(?: (?:class|id|data-lang|type|name|value|aria-hidden|height|title|version|viewBox|width|d)="[^"<>]*")*\s*\/?>$/

const HOSTILE = [
  '<script>window.x = 1</script>',
  '<img src=x onerror="alert(1)">',
  "</div></td></table><svg onload='alert(1)'>",
  '<ins>giả</ins><del class="d2h-change">giả</del>',
  '--- a/x',
  '+++ b/x',
  'diff --git a/x b/x',
  '@@ -1,1 +1,1 @@ <b>',
  '{{{content}}} {{> partial}}',
  '&lt;b&gt; &amp;',
]

describe('renderDiff', () => {
  it('escapes markup in added, removed, changed and equal lines', () => {
    const equal = HOSTILE.join('\n')
    const html = render(
      `${equal}\n${HOSTILE.map((line) => `cũ ${line}`).join('\n')}`,
      `${equal}\n${HOSTILE.map((line) => `mới ${line}`).join('\n')}`,
    )
    for (const tag of tagsOf(html)) expect(tag).toMatch(OWN_TAG)
    expect(html).not.toMatch(/<(?:script|img)/i)
    expect(html).not.toContain('onerror="')
    expect(html).toContain('&lt;script&gt;window.x = 1&lt;&#x2F;script&gt;')
    expect(html).toContain('{{{content}}}')
    expect(html).toContain('&amp;lt;b&amp;gt; &amp;amp;')
  })

  it('keeps lines that look like patch headers as lines', () => {
    const html = render(HOSTILE.join('\n'), '')
    expect(html.match(/class="d2h-code-line-prefix">-</g)).toHaveLength(HOSTILE.length)
  })

  it('marks the words that differ', () => {
    const html = render('cổng là 8080 nhé', 'cổng là 9090 nhé')
    expect(html).toContain('<del>8080</del>')
    expect(html).toContain('<ins>9090</ins>')
  })

  it('says how many equal lines it left out', () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `dòng ${i}`)
    expect(render(lines.join('\n'), lines.with(1500, 'khác').join('\n'))).toContain('⋯ 1.497 dòng giống nhau')
  })

  it('cuts a very long line around its first difference', () => {
    const long = 'x'.repeat(50_000)
    const html = render(`${long}cũ${long}`, `${long}mới${long}`)
    expect(html.length).toBeLessThan(20_000)
    expect(html).toContain('cũ')
    expect(html).toContain('mới')
    expect(html).toContain('ký tự⟩')
  })

  it('makes invisible and text-reordering characters visible', () => {
    expect(revealInvisible('a\u202eb\u200bc\ufeff\r\t👩‍💻')).toBe('a⟨U+202E⟩b⟨U+200B⟩c⟨U+FEFF⟩⟨U+000D⟩\t👩‍💻')
    expect(render('\ufeffa', 'a')).toContain('⟨U+FEFF⟩')
  })
})
