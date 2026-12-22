// Measurement-only scenarios for publishing and versions (T4.2, T4.3, T4.6), run by github-cpu.ts. GitHub's answers are
// prepared strings of a realistic size: the fake repo of the tests hashes every object, which would drown the Worker's
// own work. Never imported by worker/index.ts.

import { env } from 'cloudflare:workers'
import { PUBLISH_MAX_FILES } from '@docs-hub/shared'
import { createGitHubPageRepo } from '../content/page-repo.ts'
import { createApp } from '../index.ts'
import { TEST_HUB_ORIGIN } from '../test/auth-flow.ts'
import { CONFIG as AUTH_CONFIG, type AuthSetup } from './auth-scenarios.ts'

const FILE_COUNTS = [60, 250, PUBLISH_MAX_FILES]
const SLUG = 'trang-do'
const META = {
  title: 'Trang đo CPU',
  type: 'app',
  project: 'Dự án A',
  status: 'active',
  tags: ['mẫu'],
  entry: 'index.html',
  spa: false,
  sync: false,
}

/** A well-formed id that differs per seed. */
const sha = (seed: string | number) =>
  [...String(seed)]
    .map((letter) => letter.charCodeAt(0).toString(16))
    .join('')
    .padStart(40, 'a0b1c2d3')
const API = 'https://api.github.test/repos/owner-test/docs-hub-content'
const path = (i: number) => (i === 0 ? 'index.html' : `assets/vendor/chunk-${i}.0123abcd.js`)

/** Like GitHub's: every entry carries its full URL. */
const treeAnswer = (files: number) =>
  JSON.stringify({
    sha: sha(files),
    url: `${API}/git/trees/${sha(files)}`,
    tree: Array.from({ length: files }, (_, i) => ({
      path: path(i),
      mode: '100644',
      type: 'blob',
      sha: sha(i),
      size: 1234 + i,
      url: `${API}/git/blobs/${sha(i)}`,
    })),
    truncated: false,
  })

/** One page of history; commits made through the API are signed, which makes each entry about 4.5 kB. */
const commitsAnswer = () =>
  JSON.stringify(
    Array.from({ length: 30 }, (_, i) => ({
      sha: sha(`c${i}`),
      commit: {
        author: { name: 'docs-hub-bot', date: '2026-12-13T08:00:00Z' },
        committer: { name: 'GitHub', date: '2026-12-13T08:00:00Z' },
        message: `publish(${SLUG}): Bản ${i}\n\nDocs-Hub-Source: hub\n`,
        tree: { sha: sha(i) },
        verification: { verified: true, signature: 'x'.repeat(900), payload: 'x'.repeat(400) },
      },
      author: { login: 'docs-hub-bot', urls: 'x'.repeat(1500) },
      committer: { login: 'web-flow', urls: 'x'.repeat(1500) },
    })),
  )

export interface PublishSetup {
  run(name: string): Promise<void>
}

export function setupPublish(auth: AuthSetup): PublishSetup {
  const branch = JSON.stringify({ commit: { sha: sha('head'), commit: { message: 'm', tree: { sha: sha('root') } } } })
  const folder = JSON.stringify({
    type: 'dir',
    sha: sha('page'),
    entries: [
      { name: 'page.json', type: 'file', sha: sha('json') },
      { name: 'site', type: 'dir', sha: sha('site') },
    ],
  })
  const trees = new Map(FILE_COUNTS.map((files) => [files, treeAnswer(files)]))
  const commits = commitsAnswer()
  let files = 0

  const request = async (url: string, init: RequestInit = {}) => {
    // Sending the request turns its text into bytes; that is the Worker's cost too.
    const sent = new Request(`https://api.github.test${url}`, init)
    const bytes = sent.body ? (await sent.arrayBuffer()).byteLength : 0
    if (url.includes('/branches/')) return new Response(branch)
    if (url.includes('/page.json')) return new Response(JSON.stringify(META))
    if (url.includes('/contents/')) return new Response(folder)
    if (url.includes('/commits?')) return new Response(commits)
    // The tree of site/ is the only large one; the root tree gets two entries.
    if (url.includes('/git/trees')) {
      return new Response(init.method === 'GET' || bytes > 2000 ? trees.get(files) : `{"sha":"${sha('new')}"}`)
    }
    return new Response(`{"sha":"${sha('new')}"}`)
  }
  const pageRepo = createGitHubPageRepo({ request }, { owner: 'owner-test', name: 'docs-hub-content' })
  const app = createApp(() => ({ ok: true, auth: auth.auth, config: AUTH_CONFIG }), undefined, {
    pageRepo: () => pageRepo,
    now: () => Date.now(),
  })

  const bodies = new Map(
    FILE_COUNTS.map((count) => [
      `publish-commit-${count}`,
      JSON.stringify({
        slug: SLUG,
        meta: META,
        files: Array.from({ length: count }, (_, i) => ({ path: path(i), sha: sha(i), size: 1234 + i })),
        baseTree: sha('page'),
      }),
    ]),
  )
  const send = async (method: string, target: string, body?: string) => {
    const response = await app.request(
      TEST_HUB_ORIGIN + target,
      { method, headers: { Cookie: auth.cookie, Origin: TEST_HUB_ORIGIN }, ...(body ? { body } : {}) },
      env,
    )
    if (response.status !== 200) throw new Error(`${method} ${target} answered ${response.status}`)
    await response.arrayBuffer()
  }

  return {
    async run(name) {
      files = Number(name.split('-').at(-1))
      const commit = bodies.get(name)
      if (commit) return send('POST', '/api/publish/commit', commit)
      if (name === 'versions-30') return send('GET', `/api/pages/${SLUG}/versions`)
      // `sync` changes, so the rules for site/ are checked against the whole file list.
      const body = JSON.stringify({ meta: { ...META, sync: true }, baseTree: sha('page') })
      return send('PUT', `/api/pages/${SLUG}/meta`, body)
    },
  }
}

export const PUBLISH_SCENARIOS: Record<string, (s: PublishSetup) => Promise<unknown>> = Object.fromEntries(
  [...FILE_COUNTS.map((count) => `publish-commit-${count}`), 'versions-30', `meta-sync-${FILE_COUNTS.at(-1)}`].map(
    (name) => [name, (s: PublishSetup) => s.run(name)],
  ),
)
