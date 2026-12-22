import { createDb } from '@docs-hub/db'
import {
  CreateShareLinkSchema,
  generatePassword,
  generateShareToken,
  hashPassword,
  type PageAccess,
  type PasswordCreated,
  SetPasswordSchema,
  SetVisibilitySchema,
  type ShareLinkCreated,
  sha256Hex,
} from '@docs-hub/shared'
import { type Context, Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import { apiError } from '../lib/api-error.ts'
import { readGateEnv, shareUrl } from '../lib/gate-env.ts'
import { readJsonBody } from '../lib/json-body.ts'
import {
  addShareLink,
  putBack,
  readAccess,
  revokeShareLink,
  setPassword,
  setVisibility,
  takeDown,
} from '../lib/page-access.ts'

// Page access, passwords, share links and take-down (contract in @docs-hub/shared access.ts). Owner session only: no
// path here is in TOKEN_ROUTES. Beyond the contract, setting the level or the password of a page that was taken down
// answers 409 `page_gone`: only put-back brings it back.

const DAY_MS = 24 * 60 * 60 * 1000

const pageNotFound = (c: Context) => apiError(c, 404, 'page_not_found', 'No such page in the catalog')
const pageGone = (c: Context) => apiError(c, 409, 'page_gone', 'The page was taken down; put it back first')
const badRequest = (c: Context) => apiError(c, 400, 'bad_request', 'Invalid request body')
const notConfigured = (c: Context) => apiError(c, 503, 'gate_not_configured', 'Page access is not configured')

export const accessRoutes = new Hono<AppEnv>()

accessRoutes.get('/:slug/access', async (c) => {
  const access = await readAccess(createDb(c.env.DB), c.req.param('slug'))
  return access ? c.json<PageAccess>(access) : pageNotFound(c)
})

accessRoutes.put('/:slug/access', async (c) => {
  const body = await readJsonBody(c, SetVisibilitySchema)
  if (!body) return badRequest(c)
  const { changed, access } = await setVisibility(createDb(c.env.DB), c.req.param('slug'), body.visibility, Date.now())
  if (!access) return pageNotFound(c)
  if (changed) return c.json<PageAccess>(access)
  if (access.visibility === 'gone') return pageGone(c)
  return apiError(c, 409, 'password_required', 'Set a password first')
})

accessRoutes.post('/:slug/access/password', async (c) => {
  const body = await readJsonBody(c, SetPasswordSchema)
  if (!body) return badRequest(c)
  const gate = readGateEnv(c.env)
  if (!gate) return notConfigured(c)
  const password = body.password ?? generatePassword()
  const record = await hashPassword(password, gate.passwordPepper)
  const { changed, access } = await setPassword(createDb(c.env.DB), c.req.param('slug'), record, Date.now())
  if (!access) return pageNotFound(c)
  return changed ? c.json<PasswordCreated>({ password, access }) : pageGone(c)
})

accessRoutes.post('/:slug/links', async (c) => {
  const body = await readJsonBody(c, CreateShareLinkSchema)
  if (!body) return badRequest(c)
  const gate = readGateEnv(c.env)
  if (!gate) return notConfigured(c)
  const slug = c.req.param('slug')
  const token = generateShareToken()
  const { changed, access, entry } = await addShareLink(createDb(c.env.DB), slug, {
    tokenHash: await sha256Hex(token),
    label: body.label,
    expiresAt: Date.now() + body.days * DAY_MS,
  })
  if (!access) return pageNotFound(c)
  const link = access.links[0]
  if (!changed || !link) {
    return apiError(c, 409, 'visibility_not_link', 'Share links need the access level "link"')
  }
  return c.json<ShareLinkCreated>({ url: shareUrl(gate.pagesHost, slug, entry, token), link })
})

accessRoutes.delete('/:slug/links/:id', async (c) => {
  const id = /^[1-9]\d{0,14}$/.test(c.req.param('id')) ? Number(c.req.param('id')) : 0
  const { access } = await revokeShareLink(createDb(c.env.DB), c.req.param('slug'), id, Date.now())
  if (!access) return pageNotFound(c)
  // Revoking a revoked link again is fine: the owner gets what they asked for.
  if (!access.links.some((link) => link.id === id)) return apiError(c, 404, 'link_not_found', 'No such share link')
  return c.json<PageAccess>(access)
})

accessRoutes.post('/:slug/take-down', async (c) => {
  const { access } = await takeDown(createDb(c.env.DB), c.req.param('slug'), Date.now())
  return access ? c.json<PageAccess>(access) : pageNotFound(c)
})

accessRoutes.post('/:slug/put-back', async (c) => {
  const { changed, access } = await putBack(createDb(c.env.DB), c.req.param('slug'), Date.now())
  if (!access) return pageNotFound(c)
  return changed ? c.json<PageAccess>(access) : apiError(c, 409, 'not_gone', 'The page is not taken down')
})
