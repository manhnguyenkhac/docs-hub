import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  type AccessReset,
  appBuildText,
  type CatalogPage,
  type CatalogVisibility,
  type CustomerChange,
  type CustomerNames,
  changeExclusions,
  checkSiteFiles,
  excludedNames,
  namesWithout,
  type PageMeta,
  PageMetaSchema,
  type PageVersion,
  type PublishCommit,
  PublishCommitSchema,
  RestoreSchema,
  viFold,
  withExclusions,
} from '@docs-hub/shared'

// A hub on localhost for the tests of the CLI and the MCP server. It follows the contracts of @docs-hub/shared and
// keeps pages the way GitHub would: blobs by SHA and one tree per commit.

/** Invented token; the prefix is the hub's, the rest says what it is. */
export const TEST_TOKEN = 'dhp_fake-token-for-tests-only'

interface StoredVersion {
  commit: string
  message: string
  source: PageVersion['source']
  meta: PageMeta
  files: { path: string; sha: string; size: number }[]
}

export interface RecordedRequest {
  method: string
  path: string
  authorization: string | undefined
}

interface Answer {
  status: number
  body?: unknown
  bytes?: Uint8Array
  headers?: Record<string, string>
}

// Git names its objects by their SHA-1: these are object ids as the hub returns them, not a protection of anything.
const sha1 = (data: string | Uint8Array) => createHash('sha1').update(data).digest('hex')
const blobSha = (bytes: Uint8Array) => sha1(Buffer.concat([Buffer.from(`blob ${bytes.byteLength}\0`), bytes]))
const pageJson = (meta: PageMeta) => Buffer.from(JSON.stringify(meta))
const refuse = (status: number, code: string, more: object = {}): Answer => ({
  status,
  body: { error: { code, message: code, ...more } },
})

export class FakeHub {
  readonly requests: RecordedRequest[] = []
  readonly blobs = new Map<string, Uint8Array>()
  /** Versions of each page, oldest first. */
  readonly pages = new Map<string, StoredVersion[]>()
  /** Who can open a page, when it is not private. */
  readonly visibility = new Map<string, CatalogVisibility>()
  /** As if the owner had revoked the token. */
  revoked = false
  /** Answers given instead of the hub's own, by `METHOD /path`. */
  readonly overrides = new Map<string, Answer>()
  /** Runs when `METHOD /path` was answered: what the owner does meanwhile. */
  readonly meanwhile = new Map<string, () => void>()
  /** Pages the catalog does not list yet, as after a `git push` that the hub has not seen: no version is current. */
  readonly uncatalogued = new Set<string>()
  /** The catalog's customer of a page when it is not the one in page.json, as after a `git push`; the hub goes by page.json. */
  readonly catalogCustomer = new Map<string, string | null>()
  /** `customerChange` of every commit and restore request that got that far, in order. */
  readonly customerAnswers: (CustomerChange | undefined)[] = []
  /** `customer` of the same requests: the names the answer was given for. */
  readonly shownNames: (CustomerNames | undefined)[] = []
  /** Names on the list `syncExclude` in force that page.json lacks, as after a push that forgot them. */
  readonly missingExclusions = new Map<string, string[]>()
  /** Pages whose note of the list in force is lost. */
  readonly lostNotes = new Set<string>()
  /** Pages with copies of their data on the hub. */
  readonly copies = new Set<string>()
  /** `deleteCopiesFor` of every commit and restore request that got that far, in order. */
  readonly copiesAnswers: (string[] | undefined)[] = []
  /** What the hub says about the access of a page, instead of `done` for a page that changed hands. */
  accessReset: AccessReset | undefined
  #commits = 0
  readonly #server = createServer((request, response) => {
    this.#answer(request).then(
      ({ status, body, bytes, headers }) => {
        const meanwhile = this.meanwhile.get(`${request.method} ${request.url}`)
        if (typeof meanwhile === 'function') meanwhile()
        const type = bytes ? 'application/octet-stream' : 'application/json'
        response.writeHead(status, { 'Content-Type': type, ...headers })
        response.end(bytes ?? JSON.stringify(body ?? null))
      },
      () => response.destroy(),
    )
  })

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve))
    return this
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections()
    await new Promise((resolve) => this.#server.close(resolve))
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
  }

  get env(): Record<string, string> {
    return { DOCS_HUB_URL: this.url, DOCS_HUB_TOKEN: TEST_TOKEN }
  }

  /** Adds a version of a page without going through the API. */
  seed(slug: string, meta: Partial<PageMeta>, files: Record<string, string | Uint8Array>, message = 'Bản đầu'): string {
    const stored = Object.entries(files).map(([path, content]) => {
      const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
      return { path, sha: this.store(bytes), size: bytes.byteLength }
    })
    const full = PageMetaSchema.parse({ title: slug, type: 'note', project: 'Dự án A', status: 'active', ...meta })
    return this.#write(slug, full, stored, message)
  }

  /** Content of the newest version of a page, by path. */
  content(slug: string): Record<string, string> {
    const files = this.pages.get(slug)?.at(-1)?.files ?? []
    return Object.fromEntries(files.map((file) => [file.path, new TextDecoder().decode(this.blobs.get(file.sha))]))
  }

  /** `METHOD /path` of every request that can change something. */
  get writes(): string[] {
    return this.requests.filter(({ method }) => method !== 'GET').map(({ method, path }) => `${method} ${path}`)
  }

  /** Adds a blob, like an upload, and returns its SHA. */
  store(content: string | Uint8Array): string {
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
    const sha = blobSha(bytes)
    this.blobs.set(sha, bytes)
    return sha
  }

  #write(slug: string, meta: PageMeta, files: StoredVersion['files'], message: string, isAppBuild = false): string {
    const commit = sha1(`commit ${this.#commits++}`)
    const source = isAppBuild ? 'app-build' : 'hub'
    this.store(pageJson(meta))
    this.pages.set(slug, [...(this.pages.get(slug) ?? []), { commit, message, source, meta, files }])
    return commit
  }

  #tree(version: StoredVersion) {
    return {
      sha: sha1(JSON.stringify([version.meta, version.files])),
      truncated: false,
      tree: [
        {
          path: 'page.json',
          type: 'blob',
          sha: blobSha(pageJson(version.meta)),
          size: pageJson(version.meta).byteLength,
        },
        { path: 'site', type: 'tree', sha: sha1(JSON.stringify(version.files)) },
        ...version.files.map(({ path, sha, size }) => ({ path: `site/${path}`, type: 'blob', sha, size })),
      ],
    }
  }

  async #answer(request: IncomingMessage): Promise<Answer> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const { pathname, searchParams } = new URL(request.url ?? '/', this.url)
    const route = `${request.method} ${pathname}`
    this.requests.push({
      method: request.method ?? '',
      path: request.url ?? '',
      authorization: request.headers.authorization,
    })
    const override = this.overrides.get(route)
    if (override) return override
    if (this.revoked || request.headers.authorization !== `Bearer ${TEST_TOKEN}`) return refuse(401, 'unauthorized')
    const body = (): unknown => JSON.parse(Buffer.concat(chunks).toString('utf8'))

    if (route === 'GET /api/pages') return { status: 200, body: { pages: this.#catalog(searchParams) } }
    if (route === 'POST /api/publish/blobs') {
      const { content } = body() as { content: string }
      return { status: 200, body: { sha: this.store(Buffer.from(content, 'base64')) } }
    }
    if (route === 'POST /api/publish/commit') return this.#commit(body())
    const blob = /^GET \/api\/blobs\/([0-9a-f]{40})$/.exec(route)
    if (blob) {
      const bytes = this.blobs.get(blob[1] as string)
      return bytes ? { status: 200, bytes } : refuse(404, 'blob_not_found')
    }
    const page = /^(GET|POST) \/api\/pages\/([a-z0-9-]+)\/(.+)$/.exec(route)
    const stored = this.pages.get(page?.[2] ?? '')
    if (!page || !stored) return refuse(404, page ? 'page_not_found' : 'not_found')
    return this.#pageRoute(page[2] as string, stored, `${page[1]} ${page[3]}`, body)
  }

  #pageRoute(slug: string, stored: StoredVersion[], route: string, body: () => unknown): Answer {
    const current = stored.at(-1) as StoredVersion
    if (route === 'GET meta') {
      const missing = this.missingExclusions.get(slug)
      const isListUnknown = this.lostNotes.has(slug) && excludedNames(current.meta.syncExclude).length > 0
      const more = {
        ...(missing && { missingExclusions: missing }),
        ...(isListUnknown && { isListUnknown }),
        ...(this.copies.has(slug) && { hasCopies: true }),
      }
      return {
        status: 200,
        body: { meta: current.meta, ...more, commit: current.commit, tree: this.#tree(current).sha },
      }
    }
    if (route === 'GET versions') {
      const versions = stored.toReversed().map(
        (version): PageVersion => ({
          commit: version.commit,
          message: version.message,
          createdAt: '2026-11-05T02:30:00.000Z',
          source: version.source,
          deployStatus: 'live',
          current: version === current && !this.uncatalogued.has(slug),
        }),
      )
      return { status: 200, body: { versions, nextPage: null } }
    }
    const listing = /^GET versions\/([0-9a-f]{40})\/files$/.exec(route)
    const restored = route === 'POST restore' ? RestoreSchema.parse(body()).commit : undefined
    const version = stored.find(({ commit }) => commit === (listing?.[1] ?? restored))
    if (!version) return refuse(404, 'version_not_found')
    if (restored === undefined) return { status: 200, body: this.#tree(version) }
    return this.#newVersion(slug, version, 'Khôi phục', RestoreSchema.parse(body()), true)
  }

  #newVersion(
    slug: string,
    { meta, files }: Pick<StoredVersion, 'meta' | 'files'>,
    message: string,
    asked: Pick<PublishCommit, 'customerChange' | 'customer' | 'deleteCopiesFor' | 'appCommit'>,
    isRestore = false,
  ): Answer {
    const current = this.pages.get(slug)?.at(-1)
    const moved = current ? this.#customerChange(slug, meta, asked.customerChange, asked.customer) : false
    if (typeof moved !== 'boolean') return moved
    this.copiesAnswers.push(asked.deleteCopiesFor)
    // The hub's rule for the list of what is never uploaded.
    const written = excludedNames(current?.meta.syncExclude)
    const held = this.lostNotes.has(slug) ? null : [...written, ...(this.missingExclusions.get(slug) ?? [])]
    const next = { sync: meta.sync, names: excludedNames(meta.syncExclude) }
    const { kept, added } = changeExclusions({ held, written, next, isRestore })
    if (this.copies.has(slug) && !moved && namesWithout(added, asked.deleteCopiesFor ?? []).length > 0) {
      return refuse(409, 'copies_deletion_required', { exclusions: added })
    }
    if (moved || added.length > 0) this.copies.delete(slug)
    this.missingExclusions.delete(slug)
    this.lostNotes.delete(slug)
    const syncExclude = withExclusions(meta.syncExclude, kept)
    const full = { ...meta, ...(syncExclude && { syncExclude }) }
    const commit = this.#write(slug, full, files, message, asked.appCommit !== undefined)
    const answer = this.#committed(commit, moved)
    return { status: 200, body: { ...answer, ...(kept.length > 0 && { keptExclusions: kept }) } }
  }

  #commit(body: unknown): Answer {
    const request = PublishCommitSchema.safeParse(body)
    if (!request.success) return refuse(400, 'bad_request')
    const { slug, meta, files, baseTree, note, appCommit } = request.data
    const problems = checkSiteFiles(files, meta)
    if (problems.length > 0) return refuse(400, 'invalid_site', { problems })
    const current = this.pages.get(slug)?.at(-1)
    if (baseTree === null && current) return refuse(409, 'slug_taken')
    if (baseTree !== null && !current) return refuse(404, 'page_not_found')
    if (baseTree !== null && current && this.#tree(current).sha !== baseTree) return refuse(409, 'page_changed')
    if (files.some((file) => !this.blobs.has(file.sha))) return refuse(422, 'unknown_blob')
    const message = appCommit ? appBuildText(appCommit, note) : (note ?? 'Cập nhật')
    return this.#newVersion(slug, { meta, files }, message, request.data)
  }

  #committed(commit: string, changedHands: boolean) {
    const accessReset = this.accessReset ?? (changedHands ? 'done' : undefined)
    return { commit, ...(accessReset ? { accessReset } : {}) }
  }

  /**
   * The hub's rule (D-67): another customer than the one in page.json needs an answer for these names; `transfer`
   * makes the page private. The refusal, or whether the page changed hands.
   */
  #customerChange(
    slug: string,
    meta: PageMeta,
    answer: CustomerChange | undefined,
    shown: CustomerNames | undefined,
  ): Answer | boolean {
    this.customerAnswers.push(answer)
    this.shownNames.push(shown)
    const from = this.pages.get(slug)?.at(-1)?.meta.customer ?? null
    const to = meta.customer ?? null
    if (from === to) return false
    // An answer counts for the names it was given for only.
    const other = shown !== undefined && (shown.from !== from || shown.to !== to)
    if (!answer || other) return refuse(409, 'customer_change_required', { customer: { from, to } })
    this.catalogCustomer.delete(slug)
    if (answer === 'transfer' && this.visibility.get(slug) !== 'gone') this.visibility.delete(slug)
    return answer === 'transfer'
  }

  #customerOf(slug: string): string | null {
    const known = this.catalogCustomer.get(slug)
    return known === undefined ? (this.pages.get(slug)?.at(-1)?.meta.customer ?? null) : known
  }

  #catalog(query: URLSearchParams): CatalogPage[] {
    return [...this.pages]
      .filter(([slug]) => !this.uncatalogued.has(slug))
      .map(([slug, stored]): CatalogPage => {
        const { meta } = stored.at(-1) as StoredVersion
        return {
          slug,
          title: meta.title,
          type: meta.type,
          project: meta.project,
          customer: this.#customerOf(slug),
          status: meta.status,
          summary: meta.summary ?? null,
          tags: meta.tags,
          appliesTo: meta.appliesTo ?? null,
          verifiedAt: meta.verifiedAt ?? null,
          searchText: viFold([slug, meta.title, meta.project, meta.summary ?? '', ...meta.tags].join(' ')),
          visibility: this.visibility.get(slug) ?? 'private',
          deployStatus: 'live',
          updatedAt: '2026-11-05T02:30:00.000Z',
        }
      })
      .filter((page) =>
        (['project', 'type', 'status'] as const).every((name) => !query.has(name) || query.get(name) === page[name]),
      )
  }
}
