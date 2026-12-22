import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { PageMetaSchema } from './page-meta.ts'
import {
  accessResetOf,
  customerNamesOf,
  exclusionsOf,
  gitBlobSha,
  type HubFetch,
  mayHaveCommitted,
  PublishError,
  type PublishFile,
  publishPage,
  siteProblemsOf,
  toBase64,
} from './publish-client.ts'

const META = PageMetaSchema.parse({ title: 'Trang thử', type: 'note', project: 'Dự án A', status: 'active' })
const COMMIT = 'c'.repeat(40)
const TREE = 'd'.repeat(40)

function textFile(path: string, text: string): PublishFile {
  const bytes = new TextEncoder().encode(text)
  return { path, size: bytes.byteLength, read: async () => bytes }
}

interface Call {
  path: string
  body: Record<string, unknown> | null
}

/** A hub that stores blobs like GitHub; `failures` answers the next blob requests instead. */
function fakeHub(
  options: {
    failures?: (number | 'network')[]
    tree?: unknown
    treeStatus?: number
    commitStatus?: number
    commitError?: unknown
    /** The body of a successful commit; `{ commit: COMMIT }` by default. */
    committed?: Record<string, unknown>
    /** Commit requests answered with "GitHub is busy" first. */
    busyCommits?: number
  } = {},
) {
  const calls: Call[] = []
  const failures = [...(options.failures ?? [])]
  let busyCommits = options.busyCommits ?? 0
  const answer = (status: number, body: unknown, retryAfter?: string) => ({
    ok: status < 300,
    status,
    headers: { get: (name: string) => (name === 'retry-after' ? (retryAfter ?? null) : null) },
    json: async () => body,
  })
  const hub: HubFetch = async (path, init) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null
    calls.push({ path, body })
    if (path === '/api/publish/blobs') {
      const failure = failures.shift()
      if (failure === 'network') throw new TypeError('network')
      if (failure !== undefined) return answer(failure, { error: { code: 'github_busy' } }, '7')
      const bytes = Uint8Array.from(atob(String(body?.content)), (char) => char.charCodeAt(0))
      return answer(200, { sha: await gitBlobSha(bytes) })
    }
    if (path === '/api/publish/commit') {
      if (busyCommits-- > 0) return answer(429, { error: { code: 'github_busy' } }, '7')
      return options.commitStatus
        ? answer(options.commitStatus, { error: options.commitError ?? { code: 'page_changed' } })
        : answer(200, options.committed ?? { commit: COMMIT })
    }
    return answer(options.treeStatus ?? (options.tree ? 200 : 502), options.tree ?? {})
  }
  return { hub, calls, count: (path: string) => calls.filter((call) => call.path === path).length }
}

describe('gitBlobSha', () => {
  it('gives the ids git gives', async () => {
    expect(await gitBlobSha(new Uint8Array())).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')
    expect(await gitBlobSha(new TextEncoder().encode('hello\n'))).toBe('ce013625030ba8dba906f756967f9e9ca394464a')
  })
})

it('encodes bytes across slice boundaries', () => {
  const bytes = Uint8Array.from({ length: 3 * 8192 + 5 }, (_, index) => index % 256)
  expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'))
})

describe('publishPage', () => {
  it('sends each file once, then one commit with every file', async () => {
    const { hub, calls, count } = fakeHub()
    const files = [textFile('index.html', '<h1>Xin chào</h1>'), textFile('a/b.css', 'b{}')]
    const phases: string[] = []
    const commit = await publishPage({
      hub,
      slug: 'thu',
      meta: META,
      files,
      base: null,
      note: 'Bản đầu',
      onProgress: (progress) => phases.push(`${progress.phase} ${progress.filesDone}/${progress.filesTotal}`),
    })
    expect(commit).toBe(COMMIT)
    expect(count('/api/publish/blobs')).toBe(2)
    expect(calls.at(-1)?.body).toEqual({
      slug: 'thu',
      meta: META,
      baseTree: null,
      note: 'Bản đầu',
      files: await Promise.all(
        files.map(async (file) => ({ path: file.path, size: file.size, sha: await gitBlobSha(await file.read()) })),
      ),
    })
    expect(phases).toEqual(['upload 0/2', 'upload 1/2', 'upload 2/2', 'commit 2/2'])
  })

  it('skips the files the current version already has', async () => {
    const same = textFile('index.html', 'cũ')
    const tree = {
      sha: TREE,
      truncated: false,
      tree: [{ path: 'site/index.html', type: 'blob', sha: await gitBlobSha(await same.read()), size: same.size }],
    }
    const { hub, calls, count } = fakeHub({ tree })
    await publishPage({
      hub,
      slug: 'thu',
      meta: META,
      files: [same, textFile('moi.css', 'mới')],
      base: { commit: COMMIT, tree: TREE },
    })
    expect(calls[0]?.path).toBe(`/api/pages/thu/versions/${COMMIT}/files`)
    expect(count('/api/publish/blobs')).toBe(1)
    expect(calls.at(-1)?.body).toMatchObject({ baseTree: TREE })
  })

  it('waits as long as GitHub asks and tries again', async () => {
    const { hub, count } = fakeHub({ failures: [429, 'network', 502] })
    const waits: number[] = []
    const sleep = async (ms: number) => void waits.push(ms)
    await publishPage({ hub, slug: 'thu', meta: META, files: [textFile('index.html', 'a')], base: null, sleep })
    expect(count('/api/publish/blobs')).toBe(4)
    expect(waits).toEqual([7000, 4000, 7000])
  })

  it('stops with the API error code and never commits after a failed upload', async () => {
    const { hub, count } = fakeHub({ failures: [413] })
    const publish = publishPage({ hub, slug: 'thu', meta: META, files: [textFile('index.html', 'a')], base: null })
    await expect(publish).rejects.toMatchObject({ name: 'PublishError', code: 'github_busy', status: 413 })
    expect(count('/api/publish/commit')).toBe(0)
  })

  it('reports a refused commit once, without repeating it', async () => {
    const { hub, count } = fakeHub({ commitStatus: 409 })
    const publish = publishPage({ hub, slug: 'thu', meta: META, files: [textFile('index.html', 'a')], base: null })
    await expect(publish).rejects.toEqual(new PublishError('page_changed', 409))
    expect(count('/api/publish/commit')).toBe(1)
  })

  it.each([
    ['one more time after a server error', 502, 2],
    ['never when GitHub is busy', 429, 1],
  ])('asks for the files of the old version %s, then sends every file', async (_, status, requests) => {
    const { hub, count } = fakeHub({ treeStatus: status })
    const waits: number[] = []
    const commit = await publishPage({
      hub,
      slug: 'thu',
      meta: META,
      files: [textFile('index.html', 'a')],
      base: { commit: COMMIT, tree: TREE },
      sleep: async (ms) => void waits.push(ms),
    })
    expect(commit).toBe(COMMIT)
    expect(count(`/api/pages/thu/versions/${COMMIT}/files`)).toBe(requests)
    expect(waits).toEqual(Array(requests - 1).fill(2000))
    expect(count('/api/publish/blobs')).toBe(1)
  })

  it('sends what another customer means, and carries both names when the hub asks for it', async () => {
    const files = [textFile('index.html', 'a')]
    const base = { commit: COMMIT, tree: TREE }
    const sent = fakeHub()
    await publishPage({ hub: sent.hub, slug: 'thu', meta: META, files, base, customerChange: 'rename' })
    expect(sent.calls.at(-1)?.body).toMatchObject({ baseTree: TREE, customerChange: 'rename' })
    expect(sent.calls.at(-1)?.body).not.toHaveProperty('customer')
    const shown = { from: 'Khách hàng A', to: 'Khách hàng B' }
    const sleep = async () => {}
    await publishPage({
      hub: sent.hub,
      slug: 'thu',
      meta: META,
      files,
      base,
      customerChange: 'transfer',
      customer: shown,
      sleep,
    })
    expect(sent.calls.at(-1)?.body).toMatchObject({ customerChange: 'transfer', customer: shown })

    const customer = { from: 'Khách hàng A', to: null }
    const { hub } = fakeHub({ commitStatus: 409, commitError: { code: 'customer_change_required', customer } })
    await expect(publishPage({ hub, slug: 'thu', meta: META, files, base })).rejects.toMatchObject({
      code: 'customer_change_required',
      status: 409,
      customer,
    })
  })

  it('sends the names the copies are deleted for, and reads them from the refusal', async () => {
    const files = [textFile('index.html', 'a')]
    const exclusions = ['localStorage:pin']
    const sent = fakeHub()
    const change = { slug: 'thu', meta: META, files, base: null }
    await publishPage({ ...change, hub: sent.hub, deleteCopiesFor: exclusions })
    expect(sent.calls.at(-1)?.body).toMatchObject({ deleteCopiesFor: exclusions })
    const { hub } = fakeHub({ commitStatus: 409, commitError: { code: 'copies_deletion_required', exclusions } })
    const refused = { code: 'copies_deletion_required', status: 409, exclusions, customer: null }
    await expect(publishPage({ ...change, hub })).rejects.toMatchObject(refused)
  })

  it('hands over the whole answer of the commit, with what became of the access', async () => {
    const answers: unknown[] = []
    const { hub } = fakeHub({ committed: { commit: COMMIT, accessReset: 'pending' } })
    const files = [textFile('index.html', 'a')]
    const commit = await publishPage({
      hub,
      slug: 'thu',
      meta: META,
      files,
      base: null,
      onCommitted: (a) => answers.push(a),
    })
    expect([commit, answers]).toEqual([COMMIT, [{ commit: COMMIT, accessReset: 'pending' }]])
    // Anything else from the hub is not passed on, and does not count as done.
    const odd = fakeHub({ committed: { commit: COMMIT, accessReset: 'maybe' } })
    await publishPage({ hub: odd.hub, slug: 'thu', meta: META, files, base: null, onCommitted: (a) => answers.push(a) })
    expect(answers.at(-1)).toEqual({ commit: COMMIT, accessReset: 'pending' })
  })

  it('carries the problems of refused files', async () => {
    const problems = [{ code: 'entry_missing', path: 'index.html' }]
    const { hub } = fakeHub({ commitStatus: 400, commitError: { code: 'invalid_site', problems } })
    const publish = publishPage({ hub, slug: 'thu', meta: META, files: [textFile('a.html', 'a')], base: null })
    await expect(publish).rejects.toMatchObject({ code: 'invalid_site', status: 400, problems })
  })

  it('asks the caller again right before every attempt at the commit', async () => {
    const { hub, calls } = fakeHub({ busyCommits: 1 })
    const files = [textFile('index.html', 'a')]
    const beforeCommit = async () => void calls.push({ path: 'beforeCommit', body: null })
    await publishPage({ hub, slug: 'demo', meta: META, files, base: null, beforeCommit, sleep: async () => {} })
    expect(calls.map((call) => call.path)).toEqual([
      '/api/publish/blobs',
      'beforeCommit',
      '/api/publish/commit',
      'beforeCommit',
      '/api/publish/commit',
    ])
  })

  it('does not commit when the caller refuses, and passes the reason on', async () => {
    const { hub, count } = fakeHub()
    const files = [textFile('index.html', 'a')]
    const beforeCommit = () => Promise.reject(new Error('đã chia sẻ'))
    await expect(publishPage({ hub, slug: 'demo', meta: META, files, base: null, beforeCommit })).rejects.toThrow(
      'đã chia sẻ',
    )
    expect(count('/api/publish/commit')).toBe(0)
  })

  it('lets go of the bytes of a file while it is being sent', async () => {
    setFlagsFromString('--expose_gc')
    const collectGarbage = runInNewContext('gc') as () => void
    const { hub } = fakeHub()
    let bytes: WeakRef<Uint8Array<ArrayBuffer>> | undefined
    let kept: boolean | undefined
    const file: PublishFile = {
      path: 'index.html',
      size: 3_000_000,
      read: async () => {
        const read = new Uint8Array(3_000_000)
        bytes = new WeakRef(read)
        return read
      },
    }
    const watching: HubFetch = async (path, init) => {
      if (path === '/api/publish/blobs') {
        // A WeakRef keeps its target until the end of the job that made or read it.
        await new Promise((resolve) => setTimeout(resolve))
        collectGarbage()
        kept = bytes?.deref() !== undefined
      }
      return hub(path, init)
    }
    await publishPage({ hub: watching, slug: 'thu', meta: META, files: [file], base: null })
    expect(kept).toBe(false)
  })

  it('stops when aborted', async () => {
    const { hub, calls } = fakeHub()
    const signal = { aborted: true }
    const files = [textFile('index.html', 'a')]
    await expect(publishPage({ hub, slug: 'thu', meta: META, files, base: null, signal })).rejects.toMatchObject({
      code: 'aborted',
    })
    expect(calls).toEqual([])
  })
})

it('customerNamesOf reads only the names of a customer_change_required answer', () => {
  const customer = { from: null, to: 'Khách hàng B' }
  expect(customerNamesOf({ error: { code: 'customer_change_required', customer } })).toEqual(customer)
  for (const body of [null, {}, { error: { customer: { from: 1, to: 'x' } } }, { error: { customer: {} } }]) {
    expect(customerNamesOf(body)).toBeNull()
  }
})

it('exclusionsOf reads only the names of a copies_deletion_required answer', () => {
  const exclusions = ['localStorage:pin']
  expect(exclusionsOf({ error: { code: 'copies_deletion_required', exclusions } })).toEqual(exclusions)
  for (const body of [null, {}, { error: {} }, { error: { exclusions: 'pin' } }, { error: { exclusions: [1] } }]) {
    expect(exclusionsOf(body)).toEqual([])
  }
})

it('accessResetOf reads only what the hub did to the access of a page before a request failed', () => {
  expect(accessResetOf({ error: { code: 'commit_refused', accessReset: 'done' } })).toBe('done')
  for (const body of [
    null,
    {},
    { error: { code: 'x' } },
    { error: { accessReset: 'later' } },
    { accessReset: 'done' },
  ]) {
    expect(accessResetOf(body)).toBeNull()
  }
})

it('siteProblemsOf reads only what an invalid_site answer carries', () => {
  const problems = [{ code: 'entry_missing', path: 'a.html' }, { code: 'no_files' }]
  expect(siteProblemsOf({ error: { code: 'invalid_site', problems } })).toEqual(problems)
  for (const body of [null, 'x', {}, { error: { code: 'x' } }, { error: { problems: [1] } }]) {
    expect(siteProblemsOf(body)).toEqual([])
  }
})

describe('mayHaveCommitted', () => {
  // Every code of publish.ts and versions.ts, of the hub's sign-in check, and those the clients make themselves.
  const open = 'network bad_response github_error internal_error http_500 http_502 http_503 http_524'
  const settled =
    'aborted blob_mismatch file_too_large bad_request invalid_site page_not_found version_not_found blob_not_found slug_taken page_changed head_moved commit_refused customer_change_required copies_deletion_required too_many_exclusions already_current invalid_version invalid_meta length_required payload_too_large unsupported_media_type unknown_blob github_busy github_not_configured unauthorized forbidden not_found http_400 http_404 http_429'

  it.each(open.split(' '))('%s leaves open whether the commit was made', (code) => {
    expect(mayHaveCommitted(new PublishError(code))).toBe(true)
  })

  it.each(settled.split(' '))('%s means that nothing was committed', (code) => {
    expect(mayHaveCommitted(new PublishError(code))).toBe(false)
  })

  it('counts a request that broke and an answer that cannot be read', () => {
    expect(mayHaveCommitted(new TypeError('Failed to fetch'))).toBe(true)
    expect(mayHaveCommitted(new SyntaxError('Unexpected end of JSON input'))).toBe(true)
    // Its `code` is a number, not an answer of the hub.
    expect(mayHaveCommitted(new DOMException('gone', 'AbortError'))).toBe(true)
  })
})
