// DEMO ONLY. The files of one deployed page, answered the way Cloudflare Pages answers them. prepare-site
// (apps/gate/src/build) needs a file system, so what it adds to a deploy folder is added here on the fly.
import { PAGE_INFO_FILE, type PageInfo } from '@docs-hub/shared'
import { getMimeType } from 'hono/utils/mime'
import { notFoundPage } from '../../../gate/src/build/not-found.ts'

export interface DeployedSite extends PageInfo {
  entry: string
  spa: boolean
  /** The bytes of a file of `site/`, or null when there is none. */
  read(path: string): Promise<BodyInit | null>
}

/** What Pages puts on every static file; the gate has to replace it on a page that is not public. */
const PAGES_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'public, max-age=0, must-revalidate',
  'X-Content-Type-Options': 'nosniff',
}

/** Read by Pages itself and never served; the demo does not apply it. */
const CONTROL_FILE = '_headers'

const fileResponse = (name: string, body: BodyInit, status = 200) =>
  new Response(body, {
    status,
    headers: { ...PAGES_HEADERS, 'Content-Type': getMimeType(name) ?? 'application/octet-stream' },
  })

function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname.slice(1))
  } catch {
    return null
  }
}

/** Pages has one address per HTML file: `` for index.html, `a/` for a/index.html and `b` for b.html. */
const addressOf = (name: string) => name.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')

export async function serveSite(site: DeployedSite, requestUrl: string): Promise<Response> {
  const { pathname, search } = new URL(requestUrl)
  const path = decodePath(pathname)
  if (path === PAGE_INFO_FILE) return Response.json({ slug: site.slug, commit: site.commit } satisfies PageInfo)

  let names: string[] = []
  if (path === '' || path?.endsWith('/')) names = [`${path}index.html`, `${path.slice(0, -1)}.html`]
  else if (path !== null && path !== CONTROL_FILE) names = [path, `${path}.html`, `${path}/index.html`]
  for (const name of names) {
    const body = await site.read(name)
    if (body === null) continue
    const address = addressOf(name)
    if (address === path) return fileResponse(name, body)
    return new Response(null, { status: 308, headers: { Location: `${encodeURI(`/${address}`)}${search}` } })
  }

  const own = await site.read('404.html')
  const shell = own === null && site.spa ? await site.read('index.html') : null
  return shell === null
    ? fileResponse('404.html', own ?? notFoundPage(site.entry), 404)
    : fileResponse('index.html', shell)
}
