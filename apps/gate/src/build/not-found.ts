// The Vietnamese 404 page written when a page has `spa: false` and no 404.html of its own (docs/ARCHITECTURE.md §4.3).

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
}

/** A small self-contained 404 page whose only link goes back to the page's entry file. */
export function notFoundPage(entry: string): string {
  const href = entry === 'index.html' ? '/' : escapeAttribute(encodeURI(`/${entry}`))
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Không tìm thấy trang</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 24px; box-sizing: border-box;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.5;
    background: #fafafa; color: #171717; }
  main { max-width: 28rem; text-align: center; }
  h1 { font-size: 1.5rem; margin: 0 0 8px; }
  p { margin: 0 0 24px; color: #525252; }
  a { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 20px;
    border-radius: 999px; background: #171717; color: #fafafa; text-decoration: none; font-weight: 600; }
  a:focus-visible { outline: 3px solid #2563eb; outline-offset: 2px; }
  @media (prefers-color-scheme: dark) {
    body { background: #0a0a0a; color: #fafafa; }
    p { color: #a3a3a3; }
    a { background: #fafafa; color: #171717; }
    a:focus-visible { outline-color: #60a5fa; }
  }
</style>
</head>
<body>
<main>
<h1>Không tìm thấy trang</h1>
<p>Đường dẫn này không có trong trang. Có thể địa chỉ bị gõ sai hoặc nội dung đã được chuyển đi.</p>
<a href="${href}">Về trang đầu</a>
</main>
</body>
</html>
`
}
