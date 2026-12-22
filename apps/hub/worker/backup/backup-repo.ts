import { z } from 'zod'
import { CONTENT_BRANCH, parseContentRepoEnv, readRepoName } from '../catalog/content-repo.ts'
import { createGitHubPageRepo, type PageRepo } from '../content/page-repo.ts'
import type { GitHubApp } from '../github/app.ts'
import { GitHubApiError, GitHubAppConfigError } from '../github/errors.ts'
import { type ContentRepoName, createRepoClient } from '../github/repo-client.ts'
import { base64Encode } from '../lib/base64url.ts'

// docs-hub-backup (D-22): a private repo only the hub writes to. Its commits are made like those of the content repo,
// on top of `main` without force; only the text blobs and the first commit are its own.

/** The backup repo is set up in a way that must not go on; unlike a missing setting, this fails the cron run. */
export class BackupRepoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BackupRepoError'
  }
}

export interface BackupRepo extends Pick<PageRepo, 'tip' | 'createTree' | 'createCommit' | 'moveMain'> {
  /** Throws BackupRepoError unless GitHub says the repo is private. Call it before anything is written to it. */
  requirePrivate(): Promise<void>
  /** Stores a text file and returns its blob SHA. */
  uploadText(text: string): Promise<string>
}

/**
 * Reads `GITHUB_BACKUP_REPO` (`owner/name`). It must not be the content repo: that one is deployed to the pages, so
 * app data would be one step from being served. GitHub ignores the case of both names, and no repo name ends in `.git`.
 */
export function parseBackupRepoEnv(env: unknown): ContentRepoName {
  const repo = readRepoName(env, 'GITHUB_BACKUP_REPO')
  if (!repo) throw new GitHubAppConfigError('Backup repo is not configured: GITHUB_BACKUP_REPO')
  const content = parseContentRepoEnv(env)
  const id = ({ owner, name }: ContentRepoName) => `${owner}/${name}`.toLowerCase().replace(/\.git$/, '')
  if (id(repo) === id(content)) {
    throw new GitHubAppConfigError('GITHUB_BACKUP_REPO must not be the same repo as GITHUB_CONTENT_REPO')
  }
  return repo
}

/** The first commit of an empty repo: how to read and restore the rest. */
const README = `# docs-hub-backup

Bản sao lưu do docs-hub tự ghi. Đừng sửa tay: lần sao lưu sau sẽ ghi đè.

- \`snapshots/<slug>/latest/\`: dữ liệu ứng dụng mới nhất của một trang (localStorage và IndexedDB), không mã hoá. Các bản cũ hơn nằm trong lịch sử Git của thư mục.
- \`access.json\`: mức truy cập và nhãn, hạn của link chia sẻ từng trang. Không có mật khẩu, token hay mã băm.

## Ghép lại một bản dữ liệu

1. Trong thư mục \`latest\`, nối các file ghi ở \`files\` của \`manifest.json\` theo đúng thứ tự: \`cat payload-*.txt > payload.json\`
2. So mã kiểm tra: \`sha256sum payload.json\` phải bằng \`checksum\` trong \`manifest.json\`.
`

const ObjectSchema = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) })

export function createGitHubBackupRepo(app: Pick<GitHubApp, 'request'>, name: ContentRepoName): BackupRepo {
  const github = createRepoClient(app, name)
  const { tip, createTree, createCommit, moveMain } = createGitHubPageRepo(app, name)

  /** GitHub's git endpoints refuse an empty repo; this one makes its first commit, and refuses to touch any other. */
  async function firstCommit(): Promise<void> {
    const body = {
      message: 'backup: first commit',
      content: base64Encode(new TextEncoder().encode(README)),
      branch: CONTENT_BRANCH,
    }
    const res = await github.call('PUT /contents/{path}', '/contents/README.md', { body })
    await res.body?.cancel()
  }

  return {
    createTree,
    createCommit,
    moveMain,

    async requirePrivate() {
      const repo = await github.json('GET ', '', z.object({ private: z.boolean() }))
      if (!repo.private) throw new BackupRepoError('GITHUB_BACKUP_REPO is not a private repo')
    },

    async tip() {
      try {
        return await tip()
      } catch (error) {
        if (!(error instanceof GitHubApiError && error.status === 404)) throw error
        await firstCommit()
        return tip()
      }
    },

    async uploadText(content) {
      const endpoint = 'POST /git/blobs'
      const body = { content, encoding: 'utf-8' }
      let res = await github.call(endpoint, '/git/blobs', { body, allow: [409] })
      if (res.status === 409) {
        await res.body?.cancel()
        await firstCommit()
        res = await github.call(endpoint, '/git/blobs', { body })
      }
      return (await github.parse(endpoint, res, ObjectSchema)).sha
    },
  }
}
