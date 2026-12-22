import { randomBytes } from 'node:crypto'
import { parseAuthEnv } from '../../../apps/hub/worker/auth/config.ts'
import { parseGitHubAppEnv } from '../../../apps/hub/worker/github/index.ts'
import { parseWebhookSecret } from '../../../apps/hub/worker/github/webhook.ts'
import { parseGateEnv } from '../../../apps/hub/worker/lib/gate-env.ts'
import { type AppInput, checkClientSecret, checkGitHubApp, putWebhookSecret } from './github-app.ts'
import { type Context, confirm, SetupError, UsageError } from './io.ts'
import { checkPagesProject } from './pages-project.ts'
import {
  HUB_WORKER,
  listPagesSecrets,
  listWorkerSecrets,
  putPagesSecrets,
  putWorkerSecrets,
  readPagesHost,
} from './wrangler.ts'

// Sends every setting of the hub Worker and of the Pages project (docs/ARCHITECTURE.md §6). Values shared by several
// places are generated once here, so nobody copies them by hand.

/** Where a value goes, in the order the places are written. */
const TARGETS = ['production', 'preview', 'app', 'worker'] as const
type Target = (typeof TARGETS)[number]

/**
 * The random secrets and where each one goes, in writing order. The last place is the one that puts the secret to use:
 * the hub (page passwords, grants, sessions, webhooks) or, for page cookies, the preview environment that serves the
 * pages. While that place does not have it nothing can depend on it, so a run that stopped half-way is simply run
 * again; once it has it, only `rotate` replaces it.
 */
const GENERATED = {
  COOKIE_SECRET: ['production', 'preview'],
  GRANT_SECRET: ['production', 'preview', 'worker'],
  PASSWORD_PEPPER: ['production', 'preview', 'worker'],
  GITHUB_WEBHOOK_SECRET: ['app', 'worker'],
  BETTER_AUTH_SECRET: ['worker'],
} as const satisfies Record<string, readonly Target[]>
type Generated = keyof typeof GENERATED
export const GENERATED_NAMES = Object.keys(GENERATED) as Generated[]

const CONSEQUENCES: Record<Generated, string> = {
  COOKIE_SECRET: 'mọi người đang xem trang phải nhập lại mật khẩu hoặc mở lại link, sau khi trang được deploy lại',
  GRANT_SECRET: 'trang riêng tư không mở được từ hub cho tới khi trang đó được deploy lại',
  PASSWORD_PEPPER:
    'MỌI mật khẩu trang đã đặt đều hỏng, phải đặt lại từng trang trong hub, sau khi trang được deploy lại',
  GITHUB_WEBHOOK_SECRET: 'không ảnh hưởng ai, App và hub được đổi cùng lúc',
  BETTER_AUTH_SECRET: 'bạn bị đăng xuất khỏi hub trên mọi thiết bị',
}

/** The other settings of the Worker; HUB_URL is the only one of the Pages project. */
const WORKER_SETTINGS = [
  'BETTER_AUTH_URL',
  'PAGES_HOST',
  'GITHUB_APP_ID',
  'GITHUB_APP_PRIVATE_KEY',
  'GITHUB_APP_INSTALLATION_ID',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_CONTENT_REPO',
  'GITHUB_BACKUP_REPO',
  'OWNER_GITHUB_ID',
]
const PAGES_SETTINGS = ['HUB_URL']

const CLIENT_SECRET = 'GITHUB_APP_CLIENT_SECRET'

type Values = Record<string, string>
type Batches = Record<Target, Values>

/** What reading Fail closed back takes: the account and a token with Cloudflare Pages: Read or Edit. */
export interface CloudflareAccess {
  account: string
  token: string
}

export interface SecretsInput extends AppInput {
  project: string
  cloudflare: CloudflareAccess
}

export type RotateInput = Pick<SecretsInput, 'appId' | 'privateKey' | 'project'> & {
  /** Present when the names are written to the Pages project. */
  cloudflare?: CloudflareAccess
}

const emptyBatches = (): Batches => ({ production: {}, preview: {}, app: {}, worker: {} })

function targetLabel(target: Target, project: string): string {
  if (target === 'worker') return `Worker ${HUB_WORKER}`
  if (target === 'app') return 'GitHub App (webhook secret)'
  return `Pages project ${project}, môi trường ${target}`
}

function describe(batches: Batches, project: string, targets: readonly Target[] = TARGETS): string {
  return targets
    .filter((target) => Object.keys(batches[target]).length > 0)
    .map((target) => `  ${targetLabel(target, project)}:\n    ${Object.keys(batches[target]).join(', ')}`)
    .join('\n')
}

function generateInto(context: Context, batches: Batches, name: Generated): void {
  const value = randomBytes(32).toString('hex')
  context.secrets.add(value)
  for (const target of GENERATED[name]) batches[target][name] = value
}

/** Writes the batches in order and stops at the first failure, saying exactly how far it came. */
async function send(
  context: Context,
  batches: Batches,
  { project, ...input }: RotateInput,
  next: string,
): Promise<boolean> {
  const put: Record<Target, (values: Values) => Promise<string | null>> = {
    production: (values) => putPagesSecrets(context, project, 'production', values),
    preview: (values) => putPagesSecrets(context, project, 'preview', values),
    app: (values) => putWebhookSecret(context, input, values.GITHUB_WEBHOOK_SECRET as string),
    worker: (values) => putWorkerSecrets(context, values),
  }
  const todo = TARGETS.filter((target) => Object.keys(batches[target]).length > 0)
  context.say(`\nĐang ghi. Đừng đóng cửa sổ. Nếu bị ngắt, nơi chưa có dòng [ĐẠT] coi như chưa đặt: ${next}`)
  for (const [index, target] of todo.entries()) {
    const failure = await put[target](batches[target]).catch((error: unknown) => {
      // wrangler could not even start; the places before this one have been written all the same.
      if (error instanceof SetupError) return `    ${error.message}`
      throw error
    })
    if (failure === null) {
      context.say(`  [ĐẠT] ${targetLabel(target, project)}: đã đặt ${Object.keys(batches[target]).length} giá trị`)
      continue
    }
    const section = (title: string, targets: readonly Target[]) =>
      targets.length > 0 ? `\n${title}\n${describe(batches, project, targets)}` : ''
    context.say(`  [LỖI] ${targetLabel(target, project)}:\n${failure}`)
    context.say(
      [
        section('ĐÃ đặt xong:', todo.slice(0, index)),
        section('LỖI, coi như CHƯA đặt:', [target]),
        section('CHƯA đụng tới:', todo.slice(index + 1)),
        `\nSửa lỗi trên rồi ${next}`,
      ].join(''),
    )
    return false
  }
  return true
}

/** Prints every name and where it goes, without asking GitHub or Cloudflare anything. */
export function printSecretsPlan({ say }: Pick<Context, 'say'>, project: string): void {
  const batches = emptyBatches()
  for (const name of GENERATED_NAMES) for (const target of GENERATED[name]) batches[target][name] = ''
  for (const name of PAGES_SETTINGS) batches.production[name] = batches.preview[name] = ''
  for (const name of WORKER_SETTINGS) batches.worker[name] = ''
  say('Lệnh secrets đặt các giá trị sau:')
  say(describe(batches, project))
  say(`\nCông cụ tự sinh: ${GENERATED_NAMES.join(', ')}. Cái nào đang được dùng thì giữ nguyên.`)
  say(`Bạn dán một lần, không hiện ra: ${CLIENT_SECRET}. Phần còn lại đọc từ GitHub, Cloudflare và tham số.`)
}

async function readClientSecret(context: Context, clientId: string, alreadySet: boolean): Promise<string | null> {
  const { io, secrets, say } = context
  const given =
    io.env[CLIENT_SECRET] ??
    (await io.askHidden(
      `Dán client secret của GitHub App rồi Enter (chữ không hiện ra)${alreadySet ? '; để trống để giữ cái đang có' : ''}: `,
    ))
  if (given === null) throw new SetupError('Đã huỷ. Chưa đặt gì.')
  const value = given.trim()
  if (value === '' && alreadySet) {
    say('  Giữ client secret đang có.')
    return null
  }
  if (value === '') throw new UsageError('Thiếu client secret. Tạo ở mục "Client secrets" của GitHub App. Chưa đặt gì.')
  secrets.add(value)
  const answer = await checkClientSecret(context, clientId, value)
  if (answer === 'refused') {
    throw new SetupError('GitHub từ chối client secret này. Tạo cái mới ở trang GitHub App rồi chạy lại. Chưa đặt gì.')
  }
  say(
    answer === 'accepted'
      ? '  [ĐẠT] GitHub nhận client secret'
      : `  [XEM LẠI] Chưa kiểm được client secret (GitHub trả ${answer}). Nếu đăng nhập hub báo lỗi, tạo client secret mới rồi chạy lại.`,
  )
  return value
}

/** Runs the hub's own parsers over the settings, so a value the hub would refuse is never sent. */
function assertHubAccepts(worker: Values): void {
  // A secret that stays as it is cannot be read back; a stand-in lets the parsers check the rest.
  const kept = Object.fromEntries([...GENERATED_NAMES, CLIENT_SECRET].map((name) => [name, 'x'.repeat(64)]))
  const env = { ...kept, ...worker }
  try {
    parseAuthEnv(env)
    parseGitHubAppEnv(env)
    parseWebhookSecret(env)
    parseGateEnv(env)
  } catch (error) {
    // These errors name the settings only, never their values.
    throw new SetupError(`Hub sẽ không nhận cấu hình này (${(error as Error).message}). Chưa đặt gì.`)
  }
}

/** Checks the App, works out what is missing, asks, then sends. Safe to run again at any time. */
export async function setSecrets(context: Context, input: SecretsInput): Promise<boolean> {
  const { say } = context
  const { project, hub } = input
  say('Bước 1/3: kiểm tra GitHub App')
  const app = await checkGitHubApp(context, input)
  if (!app) {
    say('\nChưa đặt gì. Sửa các mục [LỖI] rồi chạy lại.')
    return false
  }

  say('\nBước 2/3: đọc tên các secret đang có trên Cloudflare')
  const pagesHost = await readPagesHost(context, project)
  if (!pagesHost) {
    throw new SetupError(
      `Không thấy Pages project "${project}" trong tài khoản Cloudflare đang đăng nhập. Chưa đặt gì.`,
    )
  }
  const existing: Partial<Record<Target, Set<string>>> = {
    production: await listPagesSecrets(context, project, 'production'),
    preview: await listPagesSecrets(context, project, 'preview'),
    // The App shows its webhook secret as asterisks, so only the Worker tells whether one is in use.
    worker: await listWorkerSecrets(context),
  }

  const batches = emptyBatches()
  const notes: string[] = []
  const conflicts: Generated[] = []
  for (const name of GENERATED_NAMES) {
    const places: readonly Target[] = GENERATED[name]
    const lacking = places.filter((target) => existing[target]?.has(name) === false)
    const inUse = !lacking.includes(places.at(-1) as Target)
    if (inUse && lacking.length === 0) {
      notes.push(`Giữ nguyên ${name} (đang được dùng)`)
    } else if (inUse) {
      conflicts.push(name)
      notes.push(`${name} đang được dùng nhưng thiếu ở: ${lacking.map((t) => targetLabel(t, project)).join('; ')}`)
    } else {
      generateInto(context, batches, name)
      const leftover = places.filter((target) => existing[target]?.has(name))
      notes.push(
        leftover.length === 0
          ? `Tạo mới ${name}`
          : `Tạo mới ${name}, GHI ĐÈ bản đang có ở ${leftover.map((t) => targetLabel(t, project)).join('; ')}: ${CONSEQUENCES[name]}`,
      )
    }
  }
  for (const note of notes) say(`  ${note}`)
  if (GENERATED_NAMES.some((name) => existing.worker?.has(name))) {
    say('  Cloudflare không cho đọc lại giá trị, nên ở đây chỉ so được tên.')
    say('  Nếu lần rotate gần nhất chưa báo "Xong", các nơi có thể đang lệch nhau: chạy lại rotate đó.')
  }
  if (conflicts.length > 0) {
    // A secret cannot be read back, so the only way to make the places equal again is a new value everywhere.
    const effects = conflicts.map((name) => `  ${name}: ${CONSEQUENCES[name]}`).join('\n')
    throw new SetupError(
      `Không đọc lại được secret đã đặt, nên phải thay ở mọi nơi. Chưa đặt gì. Việc thay có hậu quả:\n${effects}\nNếu chấp nhận, chạy: npm run setup -- rotate ${conflicts.join(' ')} --pages ${project} --account ${input.cloudflare.account}\nrồi chạy lại lệnh này.`,
    )
  }

  const clientSecret = await readClientSecret(
    context,
    app.GITHUB_APP_CLIENT_ID,
    existing.worker?.has(CLIENT_SECRET) === true,
  )
  Object.assign(batches.worker, app, { BETTER_AUTH_URL: hub, PAGES_HOST: pagesHost })
  if (clientSecret !== null) batches.worker[CLIENT_SECRET] = clientSecret
  for (const target of ['production', 'preview'] as const) batches[target].HUB_URL = hub
  assertHubAccepts(batches.worker)

  say('\nBước 3/3: đặt giá trị. Sẽ ghi vào:')
  say(describe(batches, project))
  say(`Địa chỉ trang sẽ là https://<slug>.${pagesHost}. Chủ sở hữu hub: GitHub ID ${app.OWNER_GITHUB_ID}.`)
  if (!(await confirm(context, 'Ghi các giá trị này?'))) {
    say('Đã dừng. Chưa đặt gì.')
    return false
  }
  if (!(await send(context, batches, input, 'chạy lại đúng lệnh này. Giá trị dở dang sẽ được thay an toàn.')))
    return false

  const missing = await findMissing(context, project)
  if (missing.length > 0) {
    say(`\n[LỖI] Đọc lại vẫn thiếu:\n${missing.map((line) => `  ${line}`).join('\n')}\nChạy lại lệnh này.`)
    return false
  }
  say('\nĐọc lại thấy đủ tên ở cả ba nơi.')
  if (!(await recheckFailClosed(context, project, input.cloudflare))) return false
  say('\nXong. Giá trị mới chỉ có tác dụng với trang được deploy từ bây giờ.')
  return true
}

/** Writing secrets to Pages changes the same settings object as Fail closed, so it is read again after each write. */
async function recheckFailClosed(context: Context, project: string, access: CloudflareAccess): Promise<boolean> {
  context.say('\nĐọc lại Fail closed của Pages project:')
  try {
    if (await checkPagesProject(context, { ...access, project })) return true
  } catch (error) {
    if (!(error instanceof SetupError)) throw error
    context.say(`  [LỖI] ${error.message}`)
  }
  context.say('Các giá trị đã ghi xong; chỉ còn Fail closed như trên. Sửa rồi chạy: npm run setup -- pages-fail-closed')
  return false
}

/** Reads the names back from the three places. */
async function findMissing(context: Context, project: string): Promise<string[]> {
  const expected = (target: Target, settings: string[]) => [
    ...settings,
    ...GENERATED_NAMES.filter((name) => (GENERATED[name] as readonly Target[]).includes(target)),
  ]
  const present = {
    production: await listPagesSecrets(context, project, 'production'),
    preview: await listPagesSecrets(context, project, 'preview'),
    worker: await listWorkerSecrets(context),
  }
  return (['production', 'preview', 'worker'] as const).flatMap((target) => {
    const names = expected(target, target === 'worker' ? WORKER_SETTINGS : PAGES_SETTINGS)
    const missing = names.filter((name) => !present[target].has(name))
    return missing.length > 0 ? [`${targetLabel(target, project)}: ${missing.join(', ')}`] : []
  })
}

/** Replaces random secrets everywhere at once, after a leak or when the places no longer match. */
export async function rotateSecrets(context: Context, names: Generated[], input: RotateInput): Promise<boolean> {
  const { say } = context
  const batches = emptyBatches()
  for (const name of names) generateInto(context, batches, name)
  say('Sẽ THAY các secret sau bằng giá trị mới, không hoàn tác được:')
  for (const name of names) say(`  ${name}: ${CONSEQUENCES[name]}`)
  if (names.includes('GRANT_SECRET') && !names.includes('COOKIE_SECRET')) {
    say(
      '  Nếu GRANT_SECRET đã bị lộ, hãy thay cùng lúc cả COOKIE_SECRET: người có nó đã có thể tự lấy cookie chủ sở hữu.',
    )
  }
  say('Ghi vào:')
  say(describe(batches, input.project))
  if (!(await confirm(context, 'Thay các secret này?'))) {
    say('Đã dừng. Chưa đổi gì.')
    return false
  }
  const unknown = await findUnused(context, names, input.project)
  if (unknown.length > 0) {
    say(`Chưa đổi gì. Chưa thấy secret đang dùng:\n${unknown.map((line) => `  ${line}`).join('\n')}`)
    say('Có thể wrangler đang đăng nhập một tài khoản Cloudflare khác (xem: npx wrangler whoami).')
    say('rotate chỉ thay secret đang dùng; lần đầu thì chạy npm run setup -- secrets.')
    return false
  }
  if (!(await send(context, batches, input, 'chạy lại đúng lệnh này ngay, vì các nơi đang giữ giá trị khác nhau.'))) {
    return false
  }
  if (input.cloudflare && !(await recheckFailClosed(context, input.project, input.cloudflare))) return false
  say('\nXong.')
  if (Object.keys(batches.preview).length > 0) {
    say(
      'Trang đang chạy vẫn dùng secret cũ: deploy lại MỌI trang, rồi xoá các bản deploy cũ (docs/SETUP.md, phần lộ secret).',
    )
  }
  return true
}

/**
 * The names that the place using them (the last place they are written to) does not have. A Worker that does not exist,
 * or another account signed in to wrangler, shows up here before anything is written.
 */
async function findUnused(context: Context, names: Generated[], project: string): Promise<string[]> {
  const unknown: string[] = []
  for (const place of ['preview', 'worker'] as const) {
    const named = names.filter((name) => GENERATED[name].at(-1) === place)
    if (named.length === 0) continue
    const present =
      place === 'worker' ? await listWorkerSecrets(context) : await listPagesSecrets(context, project, place)
    for (const name of named) if (!present.has(name)) unknown.push(`${name}: ${targetLabel(place, project)}`)
  }
  return unknown
}

export function isGenerated(name: string): name is Generated {
  return Object.hasOwn(GENERATED, name)
}

/** Whether a name is written to the Pages project, or to the GitHub App. */
export const goesTo = (name: Generated, target: 'preview' | 'app') =>
  (GENERATED[name] as readonly Target[]).includes(target)
