import { createDb, eq, pageAccess, pages } from '@docs-hub/db'
import { hubGoPath, isValidSlug, RETURN_PATH_PARAM, safeReturnPath, signGrant } from '@docs-hub/shared'
import { type Context, Hono } from 'hono'
import { LOGIN_PATH, type ResolveAuth } from '../auth/index.ts'
import { type AppEnv, readOwner } from '../auth/middleware.ts'
import { grantUrl, readGateEnv, startPath } from '../lib/gate-env.ts'
import { noticePage } from '../lib/notice-page.ts'

// GET /go/:slug?to=<path> (docs/ARCHITECTURE.md §4.5, D-20, D-47): owner session → single-use grant → the page. Any
// site can make the owner's browser open this address (the session cookie is SameSite=Lax). That is harmless: it can
// only land on the page's own host, on a plain path of it, and the other site never sees the redirect or the grant.

const notFound = (c: Context) =>
  c.html(noticePage('Không tìm thấy trang', 'Trang này không có trong danh mục của docs-hub.'), 404)
const notReady = (c: Context) =>
  c.html(noticePage('Chưa mở được trang', 'Máy chủ docs-hub chưa được cấu hình xong. Vui lòng thử lại sau.'), 503)

export function goRoutes(resolveAuth: ResolveAuth) {
  const routes = new Hono<AppEnv>()

  routes.use('*', async (c, next) => {
    await next()
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
  })

  routes.get('/:slug', async (c) => {
    const slug = c.req.param('slug')
    if (!isValidSlug(slug)) return notFound(c)
    const state = resolveAuth(c.env)
    if (!state.ok) {
      console.error(state.reason)
      return notReady(c)
    }
    const to = safeReturnPath(c.req.query(RETURN_PATH_PARAM))
    // Before the catalog lookup, so a signed-out visitor cannot tell which slugs exist.
    if (!(await readOwner(c, state))) {
      return c.redirect(`${LOGIN_PATH}?${new URLSearchParams({ next: hubGoPath(slug, to) })}`)
    }

    const [page] = await createDb(c.env.DB)
      .select({ entry: pages.entry, visibility: pageAccess.visibility })
      .from(pages)
      .leftJoin(pageAccess, eq(pageAccess.slug, pages.slug))
      .where(eq(pages.slug, slug))
    if (!page) return notFound(c)
    if (page.visibility === 'gone') {
      const text = 'Không ai mở được trang này, kể cả bạn. Vào danh mục, chọn trang rồi đặt trở lại để xem.'
      return c.html(noticePage('Trang đã được gỡ', text), 410)
    }
    const gate = readGateEnv(c.env)
    if (!gate) return notReady(c)
    const grant = await signGrant(gate.grantSecret, slug, Date.now())
    return c.redirect(grantUrl(gate.pagesHost, slug, grant, to === '/' ? startPath(page.entry) : to))
  })

  routes.all('*', notFound)
  return routes
}
