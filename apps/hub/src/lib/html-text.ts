// Small text helpers for HTML the owner picks or pastes. They work on the source as text: the hub never renders it.

/** A title sits near the top; a page with inlined images can be megabytes long. */
export const TITLE_SEARCH_CHARS = 256 * 1024

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (entity, decimal, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? entity
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity
  })
}

/** Text of the document's `<title>`, or an empty string. */
export function detectTitle(html: string): string {
  const start = html.slice(0, TITLE_SEARCH_CHARS).replace(/<!--[\s\S]*?-->/g, '')
  // An <svg> in the body has titles of its own.
  const head = start.split(/<(?:body|svg)[\s>]/i, 1)[0] ?? ''
  const title = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1] ?? ''
  return decodeEntities(title).replace(/\s+/g, ' ').trim().slice(0, 200)
}

/**
 * HTML from an AI chat is often copied with the answer around it: the ```html block is taken out. `trimmed` says so.
 */
export function cleanPastedHtml(text: string): { html: string; trimmed: boolean } {
  if (text.trimStart().startsWith('<')) return { html: text, trimmed: false }
  const block = /```(?:html?)?[^\S\n]*\r?\n([\s\S]*?)(?:\r?\n```|$)/i.exec(text)?.[1]
  return block?.trimStart().startsWith('<') ? { html: block, trimmed: true } : { html: text, trimmed: false }
}

/** False for plain text or Markdown pasted by mistake. */
export function looksLikeHtml(text: string): boolean {
  return /<(?:!doctype|html|head|body|div|main|section|article|h[1-6]|p|table|ul|ol|script|style)[\s>]/i.test(text)
}
