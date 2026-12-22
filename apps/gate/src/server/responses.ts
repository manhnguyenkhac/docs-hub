// Answers the gate writes itself, and the headers of what it lets through (docs/ARCHITECTURE.md §4.5).
// The gate's pages never name the page they stand in front of: no title, no slug.
import {
  GATE_LOGIN_PATH,
  MAX_PASSWORD_LENGTH,
  RETURN_PATH_PARAM,
  randomBytes,
  toBase64Url,
} from '@docs-hub/shared/gate'
import { wantsDocument } from './request.ts'

// --- Files of a non-public page ---

/**
 * Headers a file (or the page's `_headers`) must not carry on a non-public page, besides every Access-Control-*:
 * - Set-Cookie could replace the access cookie.
 * - Link: Pages remembers preload links and sends them as Early Hints ahead of the response, so possibly to visitors
 *   the gate then refuses; they name the page's files.
 * - The others let a shared cache or a later conditional request reuse the content without asking the gate.
 */
const REMOVED_HEADERS = [
  'Set-Cookie',
  'Link',
  'ETag',
  'Last-Modified',
  'Expires',
  'CDN-Cache-Control',
  'Cloudflare-CDN-Cache-Control',
  'Surrogate-Control',
]

const PROTECTED_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  // Pages are one site, so another page's <script> or <img> request carries this page's cookie; only this stops it.
  'Cross-Origin-Resource-Policy': 'same-origin',
}

export function protectResponse(file: Response, hubOrigin: string): Response {
  const response = new Response(file.body, file)
  const { headers } = response
  for (const name of [...headers.keys()]) if (name.startsWith('access-control-')) headers.delete(name)
  for (const name of REMOVED_HEADERS) headers.delete(name)
  for (const [name, value] of Object.entries(PROTECTED_HEADERS)) headers.set(name, value)
  // A second policy next to the page's own CSP: browsers enforce both.
  headers.append('Content-Security-Policy', `frame-ancestors ${hubOrigin}`)
  return response
}

// --- The gate's own answers ---

const STYLE = `
:root{color-scheme:light dark;--bg:#fafafa;--fg:#171717;--muted:#525252;--field:#fff;--line:#737373;--focus:#2563eb;--error:#b91c1c}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;font:1rem/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--fg)}
main{width:100%;max-width:24rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 8px}
p{margin:0 0 24px;color:var(--muted)}
label{display:block;margin:0 0 8px;font-weight:600}
input{display:block;width:100%;min-height:48px;padding:0 16px;border:1px solid var(--line);border-radius:12px;background:var(--field);color:inherit;font:inherit}
input[aria-invalid]{border:2px solid var(--error)}
.error{margin:8px 0 0;color:var(--error);font-weight:600}
button,.action{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;margin:16px 0 0;padding:0 20px;border:0;border-radius:999px;background:var(--fg);color:var(--bg);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
@media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#fafafa;--muted:#a3a3a3;--field:#171717;--line:#8a8a8a;--focus:#60a5fa;--error:#f87171}}
`

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

interface Answer {
  status: number
  title: string
  /** Trusted HTML below the title. */
  body: string
  headers?: Record<string, string>
}

/** The answer as a page for a person, or its title as plain text for scripts and subresources. */
function answer(request: Request, hubOrigin: string | null, { status, title, body, headers }: Answer): Response {
  const nonce = toBase64Url(randomBytes(16))
  const asPage = wantsDocument(request)
  const html = `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1>${title}</h1>
${body}
</main>
</body>
</html>
`
  return new Response(request.method === 'HEAD' ? null : asPage ? html : `${title}\n`, {
    status,
    headers: {
      ...PROTECTED_HEADERS,
      'Content-Type': asPage ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors ${hubOrigin ?? "'none'"}`,
      ...headers,
    },
  })
}

/** 503: the gate cannot decide, so nobody gets in. `hubOrigin` is null when the gate's own settings are missing. */
export function unavailable(request: Request, hubOrigin: string | null): Response {
  return answer(request, hubOrigin, {
    status: 503,
    title: 'Trang tạm thời không mở được',
    body: '<p>Chưa kiểm tra được quyền xem nên trang không được hiển thị. Bạn thử lại sau ít phút nhé.</p>',
  })
}

export function gone(request: Request, hubOrigin: string): Response {
  return answer(request, hubOrigin, {
    status: 410,
    title: 'Trang đã được gỡ',
    body: '<p>Chủ trang đã gỡ trang này. Nội dung không còn xem được ở địa chỉ này nữa.</p>',
  })
}

export function notFound(request: Request, hubOrigin: string): Response {
  return answer(request, hubOrigin, {
    status: 404,
    title: 'Không tìm thấy',
    body: '<p>Địa chỉ này không có nội dung.</p><a class="action" href="/">Về trang đầu</a>',
  })
}

export function methodNotAllowed(request: Request, hubOrigin: string, allow: string): Response {
  return answer(request, hubOrigin, {
    status: 405,
    title: 'Yêu cầu không được hỗ trợ',
    body: '<p>Địa chỉ này không nhận kiểu yêu cầu đó.</p><a class="action" href="/">Về trang đầu</a>',
    headers: { Allow: allow },
  })
}

/** 401 without a redirect or a form: subresources, fetches and other methods, and endpoints only the owner may call. */
export function accessRequired(request: Request, hubOrigin: string): Response {
  return answer(request, hubOrigin, {
    status: 401,
    title: 'Chưa có quyền xem',
    body: '<p>Bạn cần mở trang trước khi dùng địa chỉ này.</p><a class="action" href="/">Mở trang</a>',
  })
}

/** 403 of a `link` page: the same words whether the link is missing, wrong, expired or revoked. */
export function linkRequired(request: Request, hubOrigin: string): Response {
  return answer(request, hubOrigin, {
    status: 403,
    title: 'Không mở được trang',
    body: '<p>Trang này chỉ mở được bằng link chia sẻ còn hiệu lực. Bạn mở lại đúng link đã nhận, hoặc xin chủ trang một link mới.</p>',
  })
}

/** 403 of a grant that is wrong, expired or used: a link, never a redirect, so a refusal cannot loop. */
export function grantRefused(request: Request, hubOrigin: string, retryUrl: string): Response {
  return answer(request, hubOrigin, {
    status: 403,
    title: 'Chưa mở được trang',
    body: `<p>Lượt mở trang từ hub chỉ dùng được một lần, trong 60 giây. Bạn mở lại từ hub nhé.</p><a class="action" href="${escapeHtml(retryUrl)}">Mở lại từ hub</a>`,
  })
}

/** 503 for a prefetch of a grant: the browser drops it and asks again when the user really goes there. */
export function prefetchRefused(request: Request, hubOrigin: string): Response {
  return answer(request, hubOrigin, { status: 503, title: 'Không tải trước địa chỉ này', body: '' })
}

/** 403 or 400 of a login that did not come from the gate's own form. */
export function loginRefused(request: Request, hubOrigin: string, status: 400 | 403): Response {
  return answer(request, hubOrigin, {
    status,
    title: 'Yêu cầu không hợp lệ',
    body: '<p>Bạn mở lại trang rồi nhập mật khẩu nhé.</p><a class="action" href="/">Mở lại trang</a>',
  })
}

export function passwordForm(request: Request, hubOrigin: string, returnPath: string, wrong = false): Response {
  const error = wrong
    ? '\n<p class="error" id="error" role="alert">Mật khẩu không đúng. Bạn kiểm tra rồi nhập lại nhé.</p>'
    : ''
  return answer(request, hubOrigin, {
    status: 401,
    title: 'Nhập mật khẩu để mở trang',
    body: `<p>Chủ trang đã đặt mật khẩu cho trang này.</p>
<form method="post" action="${GATE_LOGIN_PATH}">
<input type="hidden" name="${RETURN_PATH_PARAM}" value="${escapeHtml(returnPath)}">
<label for="password">Mật khẩu</label>
<input id="password" name="password" type="password" required maxlength="${MAX_PASSWORD_LENGTH}" autocomplete="current-password" autocapitalize="none" spellcheck="false"${wrong ? ' aria-invalid="true" aria-describedby="error" autofocus' : ''}>${error}
<button type="submit">Mở trang</button>
</form>`,
    // With no-referrer browsers send `Origin: null` on the form's POST, and the same-origin check could not work.
    headers: { 'Referrer-Policy': 'same-origin' },
  })
}

export function tooManyAttempts(request: Request, hubOrigin: string, returnPath: string, waitMs: number): Response {
  const seconds = Math.max(1, Math.ceil(waitMs / 1000))
  return answer(request, hubOrigin, {
    status: 429,
    title: 'Nhập sai quá nhiều lần',
    body: `<p role="alert">Trang đang tạm khoá việc nhập mật khẩu. Bạn thử lại sau ${Math.ceil(seconds / 60)} phút nữa nhé.</p><a class="action" href="${escapeHtml(returnPath)}">Thử lại</a>`,
    headers: { 'Retry-After': String(seconds) },
  })
}

/** An answer for sync.js. Never with CORS headers: only the page itself may read it. */
export function json(status: number, body: object, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...PROTECTED_HEADERS, 'Content-Type': 'application/json', ...headers },
  })
}

/** Stored text, exactly as it was sent. */
export function plainText(text: string): Response {
  return new Response(text, { headers: { ...PROTECTED_HEADERS, 'Content-Type': 'text/plain;charset=UTF-8' } })
}

/** A redirect nobody may cache. `cookie` is a whole Set-Cookie value. */
export function redirect(status: 302 | 303, location: string, cookie?: string): Response {
  return new Response(null, {
    status,
    headers: { ...PROTECTED_HEADERS, Location: location, ...(cookie === undefined ? {} : { 'Set-Cookie': cookie }) },
  })
}
