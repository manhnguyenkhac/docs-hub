import { type ParseArgsOptionsConfig, parseArgs } from 'node:util'
import { originOf } from '../../../apps/hub/worker/auth/config.ts'
import { type AppInput, appRegistrationUrl, checkGitHubApp, readPrivateKey } from './github-app.ts'
import { type Context, confirm, type Io, Redactor, SetupError, UsageError } from './io.ts'
import { checkPagesProject } from './pages-project.ts'
import {
  type CloudflareAccess,
  GENERATED_NAMES,
  goesTo,
  isGenerated,
  printSecretsPlan,
  rotateSecrets,
  setSecrets,
} from './secrets.ts'

// `npm run setup -- <command>`: the error-prone parts of docs/SETUP.md. Never deploys and never runs migrations.
// Exit codes: 0 done, 1 refused or failed, 2 wrong usage.

const HELP = `Công cụ cài đặt docs-hub. Hướng dẫn đầy đủ: docs/SETUP.md

  npm run setup -- app-url --hub <địa-chỉ-hub>
      In địa chỉ trang tạo GitHub App đã điền sẵn.

  npm run setup -- check --hub <địa-chỉ-hub> --app-id <số> --key <file.pem>
      Kiểm tra GitHub App và hai repo. Không thay đổi gì.

  npm run setup -- secrets --hub <địa-chỉ-hub> --pages <pages-project> --app-id <số> --key <file.pem>
                         --account <account-id>
      Kiểm tra như trên, sinh các secret còn thiếu, hỏi lại, rồi đặt mọi giá trị cho hub và Pages project.
      Cuối cùng đọc lại Fail closed, nên hỏi API token của Cloudflare (không hiện ra).
      Chạy lại được: secret đang dùng được giữ nguyên. Thêm --dry-run để chỉ xem danh sách, không gọi đi đâu.

  npm run setup -- rotate <TÊN_SECRET>... [--pages <pages-project> --account <account-id>]
      Thay secret đang dùng bằng giá trị mới ở mọi nơi dùng nó (khi bị lộ). Tên: ${GENERATED_NAMES.join(', ')}.
      Tên nào ghi vào Pages project thì cần --pages, --account. GITHUB_WEBHOOK_SECRET cần --app-id, --key.

  npm run setup -- pages-fail-closed --account <account-id> --pages <pages-project>
      Đọc xem Pages project đã đặt Fail closed cho cả hai môi trường chưa. Hỏi một API token, không hiện ra.

Tuỳ chọn cho check và secrets: --content-repo, --backup-repo (mặc định <chủ-App>/docs-hub-content và
<chủ-App>/docs-hub-backup).

Secret không bao giờ gõ trên dòng lệnh, không in ra và không ghi ra file. secrets và rotate chỉ chạy trong terminal,
không nhận câu trả lời từ pipe hay script.
`

type Values = Partial<Record<string, string | boolean>>

interface Command {
  options: string[]
  required: string[]
  /** Positional arguments allowed (names of secrets). */
  takesNames?: boolean
  run(context: Context, values: Values, names: string[]): Promise<boolean>
}

const APP_OPTIONS = ['hub', 'app-id', 'key', 'content-repo', 'backup-repo']

const COMMANDS: Record<string, Command> = {
  'app-url': {
    options: ['hub'],
    required: ['hub'],
    async run({ say }, values) {
      say(appRegistrationUrl(readHub(values)))
      return true
    },
  },
  check: {
    options: APP_OPTIONS,
    required: ['hub', 'app-id', 'key'],
    async run(context, values) {
      const input = readAppInput(context, values)
      if (!(await confirmReading(context, 'GitHub'))) return false
      const settings = await checkGitHubApp(context, input)
      context.say(settings ? '\nGitHub App đã sẵn sàng.' : '\nSửa các mục [LỖI] rồi chạy lại.')
      return settings !== null
    },
  },
  secrets: {
    options: [...APP_OPTIONS, 'pages', 'account', 'dry-run'],
    required: ['hub', 'app-id', 'key', 'pages'],
    async run(context, values) {
      const app = readAppInput(context, values)
      const project = readProject(values)
      if (values['dry-run']) {
        printSecretsPlan(context, project)
        context.say('\nChạy thử: chưa gọi GitHub hay Cloudflare, chưa đặt gì.')
        return true
      }
      need(values, ['account'])
      requireTerminal(context.io)
      const cloudflare = await readCloudflareAccess(context, values)
      if (!(await confirmReading(context, 'GitHub và Cloudflare'))) return false
      return setSecrets(context, { ...app, project, cloudflare })
    },
  },
  rotate: {
    options: ['app-id', 'key', 'pages', 'account'],
    required: [],
    takesNames: true,
    async run(context, values, given) {
      const names = [...new Set(given)].filter(isGenerated)
      if (names.length === 0 || names.length !== new Set(given).size) {
        throw new UsageError(`Sau rotate cần một hoặc nhiều tên trong: ${GENERATED_NAMES.join(', ')}.`)
      }
      const withPages = names.some((name) => goesTo(name, 'preview'))
      if (withPages) need(values, ['pages', 'account'])
      const withApp = names.some((name) => goesTo(name, 'app'))
      if (withApp) need(values, ['app-id', 'key'])
      requireTerminal(context.io)
      const app = withApp ? readAppKey(context, values) : { appId: '', privateKey: '' }
      return rotateSecrets(context, names, {
        ...app,
        project: values.pages === undefined ? '' : readProject(values),
        cloudflare: withPages ? await readCloudflareAccess(context, values) : undefined,
      })
    },
  },
  'pages-fail-closed': {
    options: ['account', 'pages'],
    required: ['account', 'pages'],
    async run(context, values) {
      const project = readProject(values)
      const access = await readCloudflareAccess(context, values)
      if (!(await confirmReading(context, 'Cloudflare'))) return false
      return checkPagesProject(context, { ...access, project })
    },
  },
}

/** The account and a Cloudflare API token, asked without showing it; Fail closed is read with them. */
async function readCloudflareAccess(context: Context, values: Values): Promise<CloudflareAccess> {
  const account = String(values.account)
  if (!/^[0-9a-f]{32}$/.test(account)) {
    throw new UsageError('--account phải là Account ID 32 ký tự, xem bằng "npx wrangler whoami".')
  }
  const token = (
    context.io.env.CLOUDFLARE_API_TOKEN ??
    (await context.io.askHidden('Dán API token của Cloudflare (Pages) rồi Enter (chữ không hiện ra): ')) ??
    ''
  ).trim()
  if (token === '') throw new UsageError('Thiếu API token của Cloudflare.')
  context.secrets.add(token)
  return { account, token }
}

/** A piped "y" must not replace secrets: every confirmation of the commands that write comes from a person. */
function requireTerminal(io: Io): void {
  if (!io.isTerminal) {
    throw new UsageError(
      'Lệnh này chỉ chạy khi bạn tự trả lời trong terminal (Terminal của VS Code hoặc Windows Terminal), không nhận câu trả lời từ pipe hay script.',
    )
  }
}

async function confirmReading(context: Context, where: string): Promise<boolean> {
  if (await confirm(context, `Sẽ hỏi ${where}, chỉ đọc, chưa thay đổi gì.`)) return true
  context.say('Đã dừng. Chưa làm gì.')
  return false
}

function readHub(values: Values): string {
  const origin = originOf(String(values.hub))
  if (!origin?.startsWith('https://')) {
    throw new UsageError('--hub phải là địa chỉ gốc của hub, ví dụ https://docs-hub.<acct>.workers.dev')
  }
  return origin
}

function readProject(values: Values): string {
  const project = String(values.pages)
  if (!/^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/.test(project)) {
    throw new UsageError('--pages phải là tên Pages project (chữ thường, số, gạch nối), không kèm .pages.dev.')
  }
  return project
}

function readAppKey(context: Context, values: Values): Pick<AppInput, 'appId' | 'privateKey'> {
  const appId = String(values['app-id'])
  if (!/^\d+$/.test(appId)) throw new UsageError('--app-id phải là số App ID ở đầu trang cài đặt của GitHub App.')
  return { appId, privateKey: readPrivateKey(context, String(values.key)) }
}

function readAppInput(context: Context, values: Values): AppInput {
  return {
    hub: readHub(values),
    ...readAppKey(context, values),
    contentRepo: values['content-repo'] as string | undefined,
    backupRepo: values['backup-repo'] as string | undefined,
  }
}

function need(values: Values, names: string[]): void {
  const missing = names.filter((name) => values[name] === undefined)
  if (missing.length > 0) throw new UsageError(`Thiếu ${missing.map((name) => `--${name}`).join(', ')}.`)
}

function parse(args: string[], command: Command): { values: Values; names: string[] } {
  const options: ParseArgsOptionsConfig = Object.fromEntries(
    command.options.map((name) => [name, { type: name === 'dry-run' ? 'boolean' : 'string' }]),
  )
  try {
    const { values, positionals } = parseArgs({ args, options, allowPositionals: command.takesNames === true })
    need(values as Values, command.required)
    return { values: values as Values, names: positionals }
  } catch (error) {
    if (error instanceof UsageError) throw error
    // Node's message may repeat a value; only the option's name is shown.
    const option = /'(--?[\w-]+)/.exec(error instanceof Error ? error.message : '')?.[1]
    const exposed = /secret|token|pepper|password/i.test(option ?? '')
    throw new UsageError(
      `${option ? `Tham số ${option} không dùng được hoặc thiếu giá trị` : 'Thừa giá trị trên dòng lệnh'}.${
        exposed ? ' Secret không nhận trên dòng lệnh: cái vừa gõ đã nằm trong lịch sử shell, hãy tạo cái mới.' : ''
      }`,
    )
  }
}

export async function run(argv: string[], io: Io): Promise<number> {
  const secrets = new Redactor()
  const say = (text = '') => io.write(secrets.hide(`${text}\n`))
  const [name = 'help', ...args] = argv
  try {
    if (name === 'help' || argv.includes('--help') || argv.includes('-h')) {
      say(HELP)
      return 0
    }
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
    if (!command) throw new UsageError(`Không có lệnh này. Dùng: ${Object.keys(COMMANDS).join(', ')}.`)
    const { values, names } = parse(args, command)
    return (await command.run({ io, secrets, say }, values, names)) ? 0 : 1
  } catch (error) {
    if (error instanceof UsageError) {
      say(`Lỗi: ${error.message}\nXem cách dùng: npm run setup -- help`)
      return 2
    }
    // Only the name of an unexpected error: its message may quote anything.
    const known = error instanceof SetupError
    say(`\nLỗi: ${known ? error.message : `không mong đợi (${error instanceof Error ? error.name : 'unknown'})`}`)
    return 1
  }
}
