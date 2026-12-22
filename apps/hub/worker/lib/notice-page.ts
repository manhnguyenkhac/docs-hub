/**
 * A small self-contained page for hub addresses the browser opens directly (`/go/<slug>`), where a JSON error would be
 * unreadable. Both texts are fixed strings of the code, never request data, so nothing needs escaping.
 */
export function noticePage(title: string, text: string): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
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
<h1>${title}</h1>
<p>${text}</p>
<a href="/">Về danh mục</a>
</main>
</body>
</html>
`
}
