import { z } from 'zod'
import type { PageMeta } from './page-meta.ts'
import { type CustomerChange, type CustomerNames, CustomerNamesSchema } from './publish.ts'
import { SITE_MAX_FILE_BYTES, type SiteProblem } from './site-check.ts'
import {
  ACCESS_RESETS,
  type AccessReset,
  type CommitResponse,
  CommitResponseSchema,
  GitTreeSchema,
} from './versions.ts'

// Publishes a page through the hub API: used by the publish screen, the CLI and the MCP server. Files the page already
// has are recognised by their git blob SHA and not sent again; GitHub's limit on creating content (80 requests a
// minute) shows up as 429 with Retry-After and is waited out.

export interface HubResponse {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
}

/** `fetch` for a hub API path; the caller adds the origin and its credentials (cookie or API token). */
export type HubFetch = (
  path: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<HubResponse>

export interface PublishFile {
  /** Relative to `site/`, with `/` separators. */
  path: string
  size: number
  /** Read when needed, so a large page is never in memory as a whole. */
  read(): Promise<Uint8Array<ArrayBuffer>>
}

export interface PublishProgress {
  phase: 'upload' | 'commit'
  filesDone: number
  filesTotal: number
  bytesDone: number
  bytesTotal: number
  /** Seconds the hub asked to wait, while waiting. */
  waiting?: number
}

export interface PublishOptions {
  hub: HubFetch
  slug: string
  meta: PageMeta
  files: PublishFile[]
  /** The version being replaced (PageMetaResponse); null creates a new page. */
  base: { commit: string; tree: string } | null
  note?: string
  /** What another customer than the one the page has now means (publish.ts); the hub refuses such a version without. */
  customerChange?: CustomerChange | undefined
  /** The two names `customerChange` answers for; the hub asks again when it finds others. */
  customer?: CustomerNames | undefined
  /** New names on `syncExclude` for which the owner agreed that the hub deletes the page's copies (publish.ts). */
  deleteCopiesFor?: string[] | undefined
  /** The commit of the app repository that built the files (publish.ts); needs an API token. */
  appCommit?: string | undefined
  /** Gets the hub's answer to the commit, with `accessReset` for a page that changed hands. */
  onCommitted?: (answer: CommitResponse) => void
  onProgress?: (progress: PublishProgress) => void
  /**
   * Runs after the uploads, right before each attempt at the commit: both can take minutes. When it throws, nothing is
   * published and publishPage rejects with that error.
   */
  beforeCommit?: () => Promise<void>
  /** Replaced in tests. */
  sleep?: (ms: number) => Promise<void>
  signal?: { readonly aborted: boolean }
}

/** The hub refused the publish; `code` is the API error code, `aborted`, `network` or `blob_mismatch`. */
export class PublishError extends Error {
  readonly code: string
  readonly status: number
  /** What is wrong with the files, for `invalid_site`. */
  readonly problems: readonly SiteProblem[]
  /** Both names, for `customer_change_required`. */
  readonly customer: CustomerNames | null
  /** `done`: the hub gave the page away before it failed (accessResetOf). */
  readonly accessReset: AccessReset | null
  /** The names to agree to, for `copies_deletion_required`. */
  readonly exclusions: readonly string[]

  constructor(
    code: string,
    status = 0,
    problems: readonly SiteProblem[] = [],
    customer: CustomerNames | null = null,
    accessReset: AccessReset | null = null,
    exclusions: readonly string[] = [],
  ) {
    super(`Publish failed: ${code}${status ? ` (${status})` : ''}`)
    this.name = 'PublishError'
    this.code = code
    this.status = status
    this.problems = problems
    this.customer = customer
    this.accessReset = accessReset
    this.exclusions = exclusions
  }
}

/**
 * No answer, one that cannot be read, or a failure of the hub itself. `github_error` is among them: the hub also sends
 * it when GitHub failed while `main` was moved and the check whether it moved failed too.
 */
const MAY_HAVE_COMMITTED = /^(?:network|bad_response|github_error|internal_error|http_5\d\d)$/

/**
 * Whether the version may exist although the request that makes it failed (publish, change of page.json, restore). The
 * owner must then look before trying again: the second try is refused because of the first. Ask this only about the
 * request that commits; while files are sent or a page is read, the same codes are ordinary errors.
 */
export function mayHaveCommitted(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  // Without a code of the hub the request broke, or its answer was not JSON.
  return typeof code !== 'string' || MAY_HAVE_COMMITTED.test(code)
}

const ProblemsSchema = z.object({
  error: z.object({ problems: z.array(z.object({ code: z.string(), path: z.string().optional() })) }),
})

/**
 * `error.problems` of an `invalid_site` answer; empty for any other body. The hub may know a code that this copy of the
 * client does not: siteProblemMessage has no text for it.
 */
export function siteProblemsOf(body: unknown): SiteProblem[] {
  const parsed = ProblemsSchema.safeParse(body)
  return parsed.success ? (parsed.data.error.problems as SiteProblem[]) : []
}

const CustomerSchema = z.object({ error: z.object({ customer: CustomerNamesSchema }) })

/** `error.customer` of a `customer_change_required` answer; null for any other body. */
export function customerNamesOf(body: unknown): CustomerNames | null {
  const parsed = CustomerSchema.safeParse(body)
  return parsed.success ? parsed.data.error.customer : null
}

const AccessResetSchema = z.object({ error: z.object({ accessReset: z.enum(ACCESS_RESETS) }) })

/**
 * `error.accessReset` of a failed publish, change of page.json or restore: `done` when the owner gave away a page whose
 * new customer `main` names already, and the hub did that before the request failed (D-67). Null otherwise.
 */
export function accessResetOf(body: unknown): AccessReset | null {
  const parsed = AccessResetSchema.safeParse(body)
  return parsed.success ? parsed.data.error.accessReset : null
}

const ExclusionsSchema = z.object({ error: z.object({ exclusions: z.array(z.string()) }) })

/** `error.exclusions` of a `copies_deletion_required` answer; empty for any other body. */
export function exclusionsOf(body: unknown): string[] {
  const parsed = ExclusionsSchema.safeParse(body)
  return parsed.success ? parsed.data.error.exclusions : []
}

const MAX_ATTEMPTS = 6
const MAX_WAIT_S = 120
/** Pause before the one other try of the file listing. */
const LISTING_RETRY_MS = 2_000
const PARALLEL_UPLOADS = 4
/** Larger files go one at a time: a phone cannot hold several 33 MB request bodies. */
const LARGE_FILE_BYTES = 2 * 1024 * 1024

/** SHA-1 of the git blob object, the id GitHub gives the content. */
export async function gitBlobSha(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`)
  const object = new Uint8Array(header.length + bytes.length)
  object.set(header)
  object.set(bytes, header.length)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', object))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Base64 in slices that fit the argument limit of String.fromCharCode. */
function base64Parts(bytes: Uint8Array): string[] {
  const step = 3 * 8192
  const parts: string[] = []
  for (let start = 0; start < bytes.length; start += step) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(start, start + step))))
  }
  return parts
}

/** Standard base64 of a file's bytes. */
export const toBase64 = (bytes: Uint8Array): string => base64Parts(bytes).join('')

/** The JSON body of a blob request. Base64 needs no escaping, so the text is joined once and never copied by JSON. */
const blobBody = (bytes: Uint8Array): string =>
  ['{"content":"', ...base64Parts(bytes), '","encoding":"base64"}'].join('')

async function errorOf(response: HubResponse): Promise<PublishError> {
  const body = (await response.json().catch(() => null)) as { error?: { code?: unknown } } | null
  const code = body?.error?.code
  return new PublishError(
    typeof code === 'string' ? code : `http_${response.status}`,
    response.status,
    siteProblemsOf(body),
    customerNamesOf(body),
    accessResetOf(body),
    exclusionsOf(body),
  )
}

/** Publishes the page and returns the new commit SHA. Safe to run again after a failure: nothing is half-published. */
export async function publishPage(options: PublishOptions): Promise<string> {
  const { hub, slug, meta, files, base, note, customerChange, onProgress, signal } = options
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const total = { filesTotal: files.length, bytesTotal: files.reduce((sum, file) => sum + file.size, 0) }
  const done = { filesDone: 0, bytesDone: 0 }
  const report = (phase: PublishProgress['phase'], waiting?: number) =>
    onProgress?.({ phase, ...done, ...total, ...(waiting === undefined ? {} : { waiting }) })
  const checkAborted = () => {
    if (signal?.aborted) throw new PublishError('aborted')
  }

  /** Sends a request, waiting and retrying while GitHub or the network is busy. */
  async function send(
    path: string,
    init: Parameters<HubFetch>[1],
    retryServerErrors: boolean,
    before?: () => Promise<void>,
  ): Promise<HubResponse> {
    for (let attempt = 1; ; attempt++) {
      await before?.()
      checkAborted()
      const response = await hub(path, init).catch(() => null)
      const busy = response?.status === 429
      const failed = response === null || response.status >= 500
      if (response && !busy && !(failed && retryServerErrors)) return response
      if (attempt >= MAX_ATTEMPTS || (!busy && !retryServerErrors)) {
        if (response) return response
        throw new PublishError('network')
      }
      const asked = Number(response?.headers.get('retry-after') ?? Number.NaN)
      const seconds = Math.min(Number.isFinite(asked) && asked > 0 ? asked : 2 ** attempt, MAX_WAIT_S)
      report('upload', seconds)
      await sleep(seconds * 1000)
    }
  }

  const known = new Set<string>()
  if (base) {
    // Only an optimisation: one more try, never a long wait. Without the listing every file is sent.
    const list = () => {
      checkAborted()
      return hub(`/api/pages/${slug}/versions/${base.commit}/files`).catch(() => null)
    }
    let response = await list()
    if (response === null || response.status >= 500) {
      await sleep(LISTING_RETRY_MS)
      response = await list()
    }
    const tree = response?.ok ? GitTreeSchema.safeParse(await response.json().catch(() => null)) : null
    if (tree?.success) for (const entry of tree.data.tree) if (entry.type === 'blob') known.add(entry.sha)
  }

  /** Reads a file. Its bytes end here: while a large file is on its way, only the request body is in memory. */
  const prepare = async (file: PublishFile): Promise<{ sha: string; body: string | null }> => {
    const bytes = await file.read()
    if (bytes.byteLength > SITE_MAX_FILE_BYTES) throw new PublishError('file_too_large')
    const sha = await gitBlobSha(bytes)
    return { sha, body: known.has(sha) ? null : blobBody(bytes) }
  }

  const shas = new Map<string, string>()
  const upload = async (file: PublishFile): Promise<void> => {
    checkAborted()
    const { sha, body } = await prepare(file)
    if (body !== null) {
      const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }
      const response = await send('/api/publish/blobs', init, true)
      if (!response.ok) throw await errorOf(response)
      const stored = (await response.json()) as { sha?: unknown }
      if (stored.sha !== sha) throw new PublishError('blob_mismatch')
      known.add(sha)
    }
    shas.set(file.path, sha)
    done.filesDone += 1
    done.bytesDone += file.size
    report('upload')
  }

  report('upload')
  const queue = files.filter((file) => file.size <= LARGE_FILE_BYTES)
  let failure: unknown
  const worker = async () => {
    for (let file = queue.shift(); file !== undefined && failure === undefined; file = queue.shift()) {
      await upload(file).catch((error: unknown) => {
        failure ??= error
      })
    }
  }
  await Promise.all(Array.from({ length: PARALLEL_UPLOADS }, worker))
  if (failure !== undefined) throw failure
  for (const file of files) if (file.size > LARGE_FILE_BYTES) await upload(file)

  report('commit')
  const body = JSON.stringify({
    slug,
    meta,
    files: files.map((file) => ({ path: file.path, sha: shas.get(file.path), size: file.size })),
    baseTree: base?.tree ?? null,
    ...(note ? { note } : {}),
    ...(customerChange ? { customerChange } : {}),
    ...(options.customer ? { customer: options.customer } : {}),
    ...(options.deleteCopiesFor ? { deleteCopiesFor: options.deleteCopiesFor } : {}),
    ...(options.appCommit ? { appCommit: options.appCommit } : {}),
  })
  // A commit whose answer got lost may exist: it is never repeated blindly, only when GitHub said "busy" before it.
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }
  const response = await send('/api/publish/commit', init, false, options.beforeCommit)
  if (!response.ok) throw await errorOf(response)
  const answer = (await response.json()) as { commit?: unknown; accessReset?: unknown }
  if (typeof answer.commit !== 'string') throw new PublishError('bad_response')
  const parsed = CommitResponseSchema.safeParse(answer)
  // An answer about the access that this client does not know yet is not a reset that is done.
  options.onCommitted?.(parsed.success ? parsed.data : { commit: answer.commit, accessReset: 'pending' })
  return answer.commit
}
