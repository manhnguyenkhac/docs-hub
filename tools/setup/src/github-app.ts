import { createPrivateKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { createGitHubContentRepo, parseContentRepoEnv } from '../../../apps/hub/worker/catalog/content-repo.ts'
import {
  createGitHubApp,
  GITHUB_API_ORIGIN,
  GITHUB_API_VERSION,
  GITHUB_USER_AGENT,
} from '../../../apps/hub/worker/github/app.ts'
import { createAppJwt, importAppPrivateKey } from '../../../apps/hub/worker/github/app-jwt.ts'
import { GitHubApiError } from '../../../apps/hub/worker/github/errors.ts'
import { type ContentRepoName, createRepoClient } from '../../../apps/hub/worker/github/repo-client.ts'
import { GITHUB_WEBHOOK_PATH } from '../../../apps/hub/worker/github/webhook.ts'
import { createMemoryKvCache } from '../../../apps/hub/worker/lib/kv-cache.ts'
import { type Context, type Io, REPO_ROOT, SetupError, UsageError } from './io.ts'

// The GitHub App docs-hub-bot (D-09, D-47, D-48): the prefilled registration page, and the checks that the App, its
// installation and the two repos are what the hub needs. The App is reached with the hub's own client.

const CALLBACK_PATH = '/api/auth/callback/github'
const LOCAL_HUB = 'http://localhost:5173'
const PERMISSIONS: Record<string, string> = { contents: 'write', metadata: 'read', actions: 'read' }
const TIMEOUT_MS = 30_000

/** https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-using-url-parameters */
export function appRegistrationUrl(hub: string): string {
  const query = new URLSearchParams({
    name: 'docs-hub-bot',
    description: 'Owner sign-in, page commits and push webhook of docs-hub',
    url: hub,
    public: 'false',
    webhook_active: 'true',
    webhook_url: hub + GITHUB_WEBHOOK_PATH,
    ...PERMISSIONS,
  })
  query.append('events[]', 'push')
  for (const origin of [hub, LOCAL_HUB]) query.append('callback_urls[]', origin + CALLBACK_PATH)
  return `https://github.com/settings/apps/new?${query}`
}

export interface AppInput {
  hub: string
  appId: string
  /** PKCS#8 PEM, as the hub needs it. */
  privateKey: string
  contentRepo: string | undefined
  backupRepo: string | undefined
}

/** Hub settings read from GitHub, named like the Worker's secrets. */
export interface AppSettings {
  GITHUB_APP_ID: string
  GITHUB_APP_PRIVATE_KEY: string
  GITHUB_APP_CLIENT_ID: string
  GITHUB_APP_INSTALLATION_ID: string
  GITHUB_CONTENT_REPO: string
  GITHUB_BACKUP_REPO: string
  OWNER_GITHUB_ID: string
}

/** Reads the key file GitHub gave (PKCS#1) and converts it to the PKCS#8 form the Worker can import. */
export function readPrivateKey({ secrets }: Pick<Context, 'secrets'>, file: string): string {
  // The key itself typed where its path belongs: never repeat it.
  if (/-----BEGIN|[\r\n]/.test(file)) {
    throw new UsageError(
      'Sau --key phải là đường dẫn tới file khoá, không phải nội dung khoá. Nội dung đó đã nằm trong lịch sử shell: tạo khoá mới trên GitHub rồi xoá khoá này.',
    )
  }
  const absolute = path.resolve(file)
  const inRepo = path.relative(REPO_ROOT, absolute)
  if (!inRepo.startsWith('..') && !path.isAbsolute(inRepo)) {
    throw new UsageError(
      'File khoá đang nằm trong thư mục docs-hub, là repo công khai. Chuyển nó ra ngoài rồi chạy lại.',
    )
  }
  let pem: string
  try {
    pem = readFileSync(absolute, 'utf8')
  } catch {
    throw new UsageError(`Không đọc được file khoá ${absolute}. Kiểm tra lại đường dẫn sau --key.`)
  }
  secrets.add(pem)
  try {
    const key = createPrivateKey(pem)
    if (key.asymmetricKeyType !== 'rsa') throw new Error('not RSA')
    const pkcs8 = key.export({ type: 'pkcs8', format: 'pem' }) as string
    secrets.add(pkcs8)
    return pkcs8
  } catch {
    throw new UsageError('File sau --key không phải khoá riêng của GitHub App. Tạo khoá mới trong trang cài đặt App.')
  }
}

function parseRepo(value: string, option: string): ContentRepoName {
  try {
    // The backup repo's name has the same format; that it is another repo is checked below.
    return parseContentRepoEnv({ GITHUB_CONTENT_REPO: value })
  } catch {
    throw new UsageError(`${option} phải có dạng <tài-khoản>/<tên-repo>.`)
  }
}

const AppSchema = z.object({
  slug: z.string().min(1),
  client_id: z.string().min(1),
  owner: z.object({ login: z.string().min(1), id: z.number().int().positive(), type: z.string() }),
  permissions: z.record(z.string(), z.string()),
  events: z.array(z.string()),
})
const HookSchema = z.object({ url: z.string().optional(), insecure_ssl: z.union([z.string(), z.number()]).optional() })
const InstallationSchema = z.object({
  id: z.number().int().positive(),
  repository_selection: z.string(),
  suspended_at: z.string().nullish(),
  permissions: z.record(z.string(), z.string()),
  events: z.array(z.string()),
})
const RepoSchema = z.object({ private: z.boolean() })

async function call(io: Io, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/vnd.github+json')
  headers.set('user-agent', GITHUB_USER_AGENT)
  headers.set('x-github-api-version', GITHUB_API_VERSION)
  try {
    return await io.fetch(GITHUB_API_ORIGIN + path, {
      ...init,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    throw new SetupError('Không kết nối được tới api.github.com. Kiểm tra mạng rồi chạy lại.')
  }
}

/** Calls an `/app` endpoint as the App itself; GitHub accepts such a token for at most ten minutes, so never reuse it. */
async function callAsApp(
  { io, secrets }: Context,
  input: Pick<AppInput, 'appId' | 'privateKey'>,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const jwt = await createAppJwt(input.appId, await importAppPrivateKey(input.privateKey), Date.now())
  secrets.add(jwt)
  return call(io, path, { ...init, headers: { ...init.headers, authorization: `Bearer ${jwt}` } })
}

async function parse<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await res.json().catch(() => null))
  if (!parsed.success) throw new SetupError(`GitHub trả lời không đúng dạng mong đợi (${res.status}). Thử lại sau.`)
  return parsed.data
}

/** What `granted` lacks and what it has beyond the needs of the hub (D-09: least privilege). */
function comparePermissions(granted: Record<string, string>): { missing: string[]; extra: string[] } {
  const missing = Object.entries(PERMISSIONS)
    .filter(([name, level]) => granted[name] !== level && granted[name] !== 'write')
    .map(([name, level]) => `${name}: ${level}`)
  const extra = Object.entries(granted)
    .filter(([name, level]) => PERMISSIONS[name] !== level && PERMISSIONS[name] !== 'write')
    .map(([name, level]) => `${name}: ${level}`)
  return { missing, extra }
}

/**
 * Checks everything about the App that can be read, printing one line per check. Returns the hub's settings, or null
 * when something must be fixed first. Changes nothing on GitHub (creating an installation token is not a change).
 */
export async function checkGitHubApp(context: Context, input: AppInput): Promise<AppSettings | null> {
  const { io, say } = context
  let failures = 0
  const ok = (text: string) => say(`  [ĐẠT] ${text}`)
  const warn = (text: string) => say(`  [XEM LẠI] ${text}`)
  const fail = (text: string) => {
    failures++
    say(`  [LỖI] ${text}`)
  }

  const appRes = await callAsApp(context, input, '/app')
  if (appRes.status !== 200) {
    fail(
      appRes.status === 401
        ? 'GitHub không nhận khoá này cho App ID này: kiểm tra --app-id, --key, và đồng hồ của máy có đúng giờ không.'
        : `Không đọc được thông tin App (GitHub trả ${appRes.status}).`,
    )
    return null
  }
  const app = await parse(appRes, AppSchema)
  if (app.owner.type === 'User')
    ok(`App "${app.slug}" thuộc tài khoản ${app.owner.login} (ID ${app.owner.id}), là chủ sở hữu hub`)
  else fail(`App "${app.slug}" thuộc một tổ chức. Tạo App trong tài khoản cá nhân sẽ đăng nhập hub.`)

  const { missing, extra } = comparePermissions(app.permissions)
  if (missing.length > 0) fail(`App thiếu quyền ${missing.join(', ')}: sửa ở mục "Permissions & events" của App.`)
  else ok('App có đủ quyền Contents, Metadata, Actions')
  if (extra.length > 0) warn(`App có quyền thừa, nên bỏ: ${extra.join(', ')}.`)
  if (app.events.includes('push')) ok('App nhận sự kiện push')
  else fail('App chưa đăng ký sự kiện Push: chọn "Push" ở mục "Permissions & events" của App.')

  // Asked without signing in: GitHub shows an App to strangers only when any account may install it. Every
  // installation's webhooks are signed with the same secret, so the hub trusts them all (D-48).
  const publicRes = await call(io, `/apps/${encodeURIComponent(app.slug)}`)
  if (publicRes.status === 404) ok('Chỉ tài khoản của bạn cài được App')
  else if (publicRes.status === 200)
    fail('Tài khoản bất kỳ cài được App: trong mục "Advanced" của App, chọn "Make private".')
  else warn(`Chưa kiểm được App có để riêng tư không (GitHub trả ${publicRes.status}).`)

  const hookRes = await callAsApp(context, input, '/app/hook/config')
  const hook = hookRes.status === 200 ? await parse(hookRes, HookSchema) : {}
  const webhookUrl = input.hub + GITHUB_WEBHOOK_PATH
  if (hook.url === webhookUrl && String(hook.insecure_ssl ?? '0') === '0') ok('Webhook trỏ đúng địa chỉ hub')
  else fail(`Webhook của App phải bật (Active), có URL ${webhookUrl} và bật SSL verification.`)

  const contentRepo = input.contentRepo ?? `${app.owner.login}/docs-hub-content`
  const backupRepo = input.backupRepo ?? `${app.owner.login}/docs-hub-backup`
  const content = parseRepo(contentRepo, '--content-repo')
  const backup = parseRepo(backupRepo, '--backup-repo')
  // The hub compares them the same way (parseBackupRepoEnv): GitHub ignores case and a `.git` at the end.
  const sameName = (name: string) => name.toLowerCase().replace(/\.git$/, '')
  if (sameName(contentRepo) === sameName(backupRepo)) {
    fail('Repo sao lưu phải khác repo nội dung: nội dung repo đó được đưa lên web.')
    return null
  }

  const installationIds = new Set<number>()
  for (const [label, name, repo] of [
    ['nội dung', contentRepo, content],
    ['sao lưu', backupRepo, backup],
  ] as const) {
    const path = `/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/installation`
    const res = await callAsApp(context, input, path)
    if (res.status !== 200) {
      fail(`App chưa được cài vào repo ${label} ${name}, hoặc repo chưa có (GitHub trả ${res.status}).`)
      continue
    }
    const installation = await parse(res, InstallationSchema)
    const pending =
      comparePermissions(installation.permissions).missing.length > 0 || !installation.events.includes('push')
    if (installation.suspended_at) fail(`Bản cài đặt App ở repo ${label} đang bị tạm dừng (Suspended): bật lại.`)
    else if (pending)
      fail(`Bản cài đặt App ở repo ${label} chưa nhận quyền mới: mở trang cài đặt App và bấm chấp nhận.`)
    else installationIds.add(installation.id)
    if (installation.repository_selection === 'all' && label === 'nội dung') {
      warn('App đang được cài vào MỌI repo: nên đổi sang "Only select repositories" với hai repo này.')
    }
  }
  if (installationIds.size === 0) return null
  if (installationIds.size > 1) fail('Hai repo phải nằm trong cùng một bản cài đặt App.')
  const [installationId = 0] = installationIds

  const client = createGitHubApp({
    appId: input.appId,
    installationId: String(installationId),
    privateKeyPem: input.privateKey,
    cache: createMemoryKvCache(),
    fetch: (url, init) => io.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }),
  })
  try {
    context.secrets.add(await client.installationToken())
    ok('Tạo được token cài đặt')
    for (const [label, name, repo] of [
      ['nội dung', contentRepo, content],
      ['sao lưu', backupRepo, backup],
    ] as const) {
      const info = await createRepoClient(client, repo).json('GET ', '', RepoSchema)
      if (info.private) ok(`Repo ${label} ${name} là repo private`)
      else fail(`Repo ${label} ${name} đang CÔNG KHAI: đổi sang private trong Settings của repo.`)
    }
    const head = await createGitHubContentRepo(client, content).head()
    ok(`Đọc được HEAD của nhánh main ở ${contentRepo}: ${head.sha.slice(0, 7)}`)
  } catch (error) {
    // These messages name the endpoint and the status only (worker/github/errors.ts).
    fail(`Bản cài đặt App không dùng được: ${error instanceof GitHubApiError ? error.message : 'lỗi mạng'}.`)
  }
  if (failures > 0) return null
  return {
    GITHUB_APP_ID: input.appId,
    GITHUB_APP_PRIVATE_KEY: input.privateKey,
    GITHUB_APP_CLIENT_ID: app.client_id,
    GITHUB_APP_INSTALLATION_ID: String(installationId),
    GITHUB_CONTENT_REPO: contentRepo,
    GITHUB_BACKUP_REPO: backupRepo,
    OWNER_GITHUB_ID: String(app.owner.id),
  }
}

/**
 * Gives the App's webhook a new secret. Its address stays as it is: `check` has compared it with the hub's, and a typing
 * mistake here would send the private repo's pushes to someone else. Resolves to what went wrong, or null.
 */
export async function putWebhookSecret(
  context: Context,
  input: Pick<AppInput, 'appId' | 'privateKey'>,
  secret: string,
): Promise<string | null> {
  try {
    const res = await callAsApp(context, input, '/app/hook/config', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content_type: 'json', secret }),
    })
    if (res.status !== 200) return `GitHub trả ${res.status} khi đặt webhook secret.`
    const { url } = await parse(res, HookSchema)
    return url?.endsWith(GITHUB_WEBHOOK_PATH)
      ? null
      : 'Webhook của App không trỏ tới hub: sửa Webhook URL trong trang App.'
  } catch (error) {
    if (error instanceof SetupError) return error.message
    throw error
  }
}

/**
 * What GitHub says of the client secret, the one value copied by hand: it answers 404 for an unknown user token when the
 * client signed in correctly, and 401 when it did not. Any other status proves nothing either way.
 */
export async function checkClientSecret(
  { io }: Context,
  clientId: string,
  clientSecret: string,
): Promise<'accepted' | 'refused' | number> {
  const res = await call(io, `/applications/${encodeURIComponent(clientId)}/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ access_token: 'docs-hub-setup-check' }),
  })
  if (res.status === 404) return 'accepted'
  return res.status === 401 ? 'refused' : res.status
}
