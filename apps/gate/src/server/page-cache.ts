// What one isolate remembers between requests. Only answers are kept, never failures: after an error the next request
// asks again, and until then the gate refuses.
import type { PageInfo } from '@docs-hub/shared'
import { type GateEnv, GateSetupError } from './config.ts'
import { findShareLink, type PageRule, readPageRule, type ShareLink } from './store.ts'

/** How long a changed access rule or a revoked link may stay unnoticed. */
export const CACHE_MS = 30_000

/** Written by prepare-site into every deploy bundle (`PAGE_INFO_FILE` in @docs-hub/shared). */
export const PAGE_INFO_PATH = '/__hub/page.json'
/** prepare-site has checked the slug in full (`isValidSlug`); this refuses a file that is something else. */
const SLUG_PATTERN = /^[a-z0-9-]{1,28}$/
const COMMIT_PATTERN = /^[0-9a-f]{40}$/

interface Cached<T> {
  value: T
  until: number
}

export class PageCache {
  #page: PageInfo | undefined
  readonly #rules = new Map<string, Cached<PageRule>>()
  readonly #links = new Map<number, Cached<ShareLink>>()

  /**
   * The page this deployment serves, and its commit. It comes from the bundle, never from the Host header: every URL of
   * a deployment, old ones included, has to get the same rule.
   */
  async page(env: GateEnv, requestUrl: string): Promise<PageInfo> {
    if (this.#page !== undefined) return this.#page
    const file = await env.ASSETS.fetch(new URL(PAGE_INFO_PATH, requestUrl).href)
    // A page with `spa: true` answers index.html for a missing file, so the content decides, not the status alone.
    const info = file.ok ? ((await file.json().catch(() => null)) as Partial<PageInfo> | null) : null
    const { slug, commit } = info ?? {}
    if (
      typeof slug !== 'string' ||
      !SLUG_PATTERN.test(slug) ||
      typeof commit !== 'string' ||
      !COMMIT_PATTERN.test(commit)
    ) {
      throw new GateSetupError(`${PAGE_INFO_PATH} is missing or invalid`)
    }
    this.#page = { slug, commit }
    return this.#page
  }

  /** The rule seen less than CACHE_MS ago, if any. */
  knownRule(slug: string, now: number): PageRule | undefined {
    const cached = this.#rules.get(slug)
    return cached && cached.until > now ? cached.value : undefined
  }

  async loadRule(db: D1Database, slug: string, now: number): Promise<PageRule> {
    const value = await readPageRule(db, slug)
    this.#rules.set(slug, { value, until: now + CACHE_MS })
    return value
  }

  /** True while the link a cookie was made from is neither revoked nor expired. */
  async isLinkActive(db: D1Database, slug: string, linkId: number, now: number): Promise<boolean> {
    const cached = this.#links.get(linkId)
    if (cached && cached.until > now) return cached.value.expiresAt > now
    const link = await findShareLink(db, slug, 'id', linkId, now)
    if (link) this.#links.set(linkId, { value: link, until: now + CACHE_MS })
    else this.#links.delete(linkId)
    return link !== null
  }
}
