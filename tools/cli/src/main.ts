import path from 'node:path'
import { type ParseArgsOptionsConfig, parseArgs } from 'node:util'
import {
  COMMIT_SHA_PATTERN,
  type CommitResponse,
  CustomerChangeSchema,
  formatDateTime,
  matchesSearch,
  type PublishProgress,
  runningCommit,
  STATUS_LABELS,
  TYPE_LABELS,
  VISIBILITY_LABELS,
  versionDeployLabel,
} from '@docs-hub/shared'
import {
  customerChangeResult,
  describeAppBuild,
  describePlan,
  describeRestore,
  itemLines,
  keptExclusionsResult,
} from './describe.ts'
import { appBuildRefusal, COPIES_DELETION_TEXT, customerChangeText, HubToolError, UsageError } from './errors.ts'
import { formatBytes, plain, SOURCE_LABELS, safeJson, table } from './format.ts'
import { HubClient, hubConfigFrom, TOKEN_VARIABLE, tokenHider } from './hub.ts'
import { checkSlug, executePublish, planPublish } from './publish.ts'
import { executeRestore, planRestore } from './restore.ts'
import { readSiteFolder } from './site-folder.ts'
import { type Answers, keptNames, needsCopiesConsent, type VersionPlan } from './version-plan.ts'

// The `docs-hub` command. Results go to stdout; what is about to be sent, progress and errors go to stderr. With --json
// stdout is always exactly one JSON document. Exit codes: 0 done, 1 refused or failed, 2 wrong usage.

const HELP = `docs-hub: đăng và quản lý trang trên hub từ dòng lệnh.

Cách dùng:
  docs-hub push <thư-mục> --slug <slug> [tuỳ chọn]   đăng thư mục thành trang mới hoặc phiên bản mới
  docs-hub list [--search <từ khoá>]                 liệt kê trang, tìm có dấu hoặc không dấu
  docs-hub versions <slug> [--page <số>]             liệt kê phiên bản của trang
  docs-hub restore <slug> <commit>                   đưa một phiên bản cũ trở lại thành phiên bản mới nhất
                  [--customer-change <cách>] [--delete-copies]

Trong repo docs-hub gõ "npx --no -- docs-hub …", ở nơi khác gõ "node <repo>/tools/cli/bin/docs-hub.js …". Đừng bỏ
--no: khi chưa cài lệnh này, npx tải gói trùng tên trên npm về chạy, và gói đó đọc được token trong môi trường.

Mọi lệnh nhận --json (kết quả dạng JSON cho script) và --help.

Biến môi trường:
  DOCS_HUB_URL    địa chỉ hub, ví dụ https://hub.example.com
  DOCS_HUB_TOKEN  token quyền pages:write, tạo trong mục Cài đặt của hub; không nhận trên dòng lệnh

Tuỳ chọn của push:
  --slug <slug>         địa chỉ của trang (bắt buộc)
  --title <tiêu đề>     bắt buộc với trang mới, cùng --type và --project
  --type <loại>         runbook, guide, handbook, app, note hoặc other
  --project <dự án>
  --customer <khách>    để chuỗi rỗng ("") để xoá; --summary và --tag cũng vậy
  --status <trạng thái> active, draft hoặc archived (trang mới: active)
  --summary <mô tả>
  --tag <thẻ>           lặp lại được; thay toàn bộ thẻ cũ
  --entry <file>        file mở đầu tiên (mặc định index.html)
  --spa, --no-spa       bật, tắt chế độ ứng dụng một trang
  --note <ghi chú>      hiện trong danh sách phiên bản
  --app-commit <commit> bản build từ repo ứng dụng, tạo từ commit này (đủ 40 ký tự): hub ghi nguồn là repo ứng dụng.
                        Chỉ cập nhật trang đã có, dừng khi có file chứa khoá riêng hoặc token; thông báo không nêu
                        tiêu đề và khách hàng của trang
  --allow-secrets       chỉ dùng cùng --app-commit: vẫn đăng khi có file như vậy, ví dụ khoá API web vốn công khai
  --customer-change <cách>
                        bắt buộc khi khách hàng của trang đổi, cả với restore: rename (chỉ sửa tên
                        khách, giữ quyền xem, link và dữ liệu đã lưu) hoặc transfer (giao cho khách
                        khác: trang về Riêng tư, mất mật khẩu, link và dữ liệu đã lưu)
  --delete-copies       bắt buộc khi hub đang giữ bản dữ liệu của trang mà syncExclude có tên hub chưa ghi
                        nhận (tên mới, hoặc mọi tên khi hub đã mất ghi chép về danh sách), cả với restore:
                        đồng ý để hub xoá mọi bản đó, không hoàn tác được; bản đã sao lưu trong repo
                        docs-hub-backup vẫn còn
  --dry-run             chỉ kiểm tra, so sánh và liệt kê mọi file, không gửi gì

<thư-mục> là thư mục chứa file của trang, hoặc thư mục có page.json và site/ như trong repo nội dung. Nội dung thư mục
thay toàn bộ phiên bản cũ: file không còn trong thư mục sẽ bị bỏ. Trang đã có giữ nguyên thông tin trừ khi đổi bằng
tham số hoặc page.json.

Mã thoát: 0 thành công, 1 bị từ chối hoặc lỗi, 2 dùng sai lệnh.
`

export interface Io {
  env: Record<string, string | undefined>
  cwd(): string
  stdout: { write(text: string): unknown }
  stderr: { write(text: string): unknown; isTTY?: boolean }
}

/** What a command prints: `text` for people, `json` with --json. */
interface Output {
  text: string
  json: unknown
}

interface Command {
  options: ParseArgsOptionsConfig
  /** Names of the positional arguments, all required. */
  args: string[]
  run(context: { hub: HubClient; io: Io; args: string[]; values: Values }): Promise<Output>
}

type Values = Record<string, string | boolean | (string | boolean)[] | undefined>
const text = (values: Values, name: string) => values[name] as string | undefined
const flag = (values: Values, name: string) => values[name] as boolean | undefined

const COMMON = { json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } as const
const PUSH_TEXT_OPTIONS = [
  ...['slug', 'title', 'type', 'project', 'customer', 'status', 'summary', 'entry', 'note'],
  'app-commit',
]

/** What the owner has to say when a new version has such a consequence. */
const ANSWER_OPTIONS = { 'customer-change': { type: 'string' }, 'delete-copies': { type: 'boolean' } } as const

const COMMANDS: Record<string, Command> = {
  push: {
    options: {
      ...Object.fromEntries(PUSH_TEXT_OPTIONS.map((name) => [name, { type: 'string' as const }])),
      tag: { type: 'string', multiple: true },
      spa: { type: 'boolean' },
      ...ANSWER_OPTIONS,
      'allow-secrets': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
    },
    args: ['thư-mục'],
    run: push,
  },
  list: { options: { search: { type: 'string' } }, args: [], run: list },
  versions: { options: { page: { type: 'string' } }, args: ['slug'], run: versions },
  restore: { options: ANSWER_OPTIONS, args: ['slug', 'commit'], run: restore },
}

export async function run(argv: string[], streams: Io): Promise<number> {
  const hide = tokenHider(streams.env)
  const io: Io = {
    ...streams,
    stdout: { write: (output) => streams.stdout.write(hide(output)) },
    stderr: { write: (output) => streams.stderr.write(hide(output)), isTTY: streams.stderr.isTTY === true },
  }
  const json = argv.includes('--json')
  try {
    const output = await execute(argv, io)
    io.stdout.write(json ? `${safeJson(output.json, 2)}\n` : `${output.text.trimEnd()}\n`)
    return 0
  } catch (error) {
    // Only the name of an unexpected error: its message may quote anything.
    const known =
      error instanceof HubToolError
        ? error
        : new HubToolError('unexpected', `Lỗi không mong đợi (${error instanceof Error ? error.name : 'unknown'}).`)
    const { code, message, details, accessReset } = known
    const failure = { code, message, details, ...(accessReset && { accessReset }) }
    if (json) io.stdout.write(`${safeJson({ error: failure }, 2)}\n`)
    else io.stderr.write(`${[plain(message), ...itemLines(details, '  - ', MAX_LINES)].join('\n')}\n`)
    return known instanceof UsageError ? 2 : 1
  }
}

/** Longest list on stderr; a dry run prints everything. */
const MAX_LINES = 20

async function execute(argv: string[], io: Io): Promise<Output> {
  refuseToken(argv, io)
  const [name, ...rest] = argv
  const wantsHelp = argv.includes('--help') || argv.includes('-h') || name === 'help'
  if (wantsHelp) return { text: HELP, json: { help: HELP } }
  const command = name !== undefined && Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
  if (!command) {
    throw new UsageError(
      `${name === undefined ? 'Thiếu tên lệnh' : 'Không có lệnh này'}: dùng push, list, versions hoặc restore (docs-hub --help).`,
    )
  }
  const { values, positionals } = parse(rest, command)
  return command.run({ hub: new HubClient(hubConfigFrom(io.env)), io, args: positionals, values })
}

/** The command line ends up in the shell history and in the process list, so a token there is already exposed. */
function refuseToken(argv: string[], io: Io): void {
  const hide = tokenHider(io.env)
  const exposed = argv.some((arg) => /dhp_[\w-]{8,}/.test(arg) || hide(arg) !== arg)
  if (!exposed && !argv.some((arg) => /^--?token\b/i.test(arg))) return
  throw new UsageError(
    `Không nhận token trên dòng lệnh, chỉ đọc từ biến môi trường ${TOKEN_VARIABLE}.${
      exposed ? ' Token vừa gõ đã nằm trong lịch sử shell: hãy thu hồi nó trong hub và tạo token mới.' : ''
    }`,
  )
}

function parse(args: string[], command: Command): { values: Values; positionals: string[] } {
  const usage = 'Xem docs-hub --help.'
  let parsed: { values: Values; positionals: string[] }
  try {
    parsed = parseArgs({
      args,
      options: { ...COMMON, ...command.options },
      allowPositionals: true,
      allowNegative: true,
    })
  } catch (error) {
    // Node names the option in English; its value is not repeated.
    const option = /'(?:-\w, )?(--?[\w-]+)/.exec(error instanceof Error ? error.message : '')?.[1] ?? ''
    const unknown = (error as { code?: unknown }).code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION'
    throw new UsageError(
      unknown ? `Không có tham số ${option}. ${usage}` : `Tham số ${option} thiếu hoặc sai giá trị. ${usage}`,
    )
  }
  if (parsed.positionals.length !== command.args.length) {
    const expected = command.args.map((arg) => `<${arg}>`).join(' ')
    throw new UsageError(`${expected ? `Lệnh cần đúng: ${expected}` : 'Lệnh này không nhận thêm giá trị'}. ${usage}`)
  }
  return parsed
}

async function push(context: Parameters<Command['run']>[0]): Promise<Output> {
  const appCommit = text(context.values, 'app-commit')
  if (appCommit === undefined) {
    if (flag(context.values, 'allow-secrets')) throw new UsageError('--allow-secrets chỉ dùng cùng --app-commit.')
    return publishFolder(context)
  }
  if (!COMMIT_SHA_PATTERN.test(appCommit)) throw new UsageError('--app-commit phải là mã commit đủ 40 ký tự.')
  return publishFolder(context, appCommit).catch((error: unknown) => {
    throw appBuildRefusal(error)
  })
}

/** `appCommit`: an app repository publishes its build, unattended. */
async function publishFolder(
  { hub, io, args, values }: Parameters<Command['run']>[0],
  appCommit?: string,
): Promise<Output> {
  const slug = text(values, 'slug')
  if (slug === undefined) throw new UsageError('Thiếu --slug: địa chỉ của trang, ví dụ --slug huong-dan-cai-dat.')
  checkSlug(slug)
  const answers = answersFrom(values)
  const folder = await readSiteFolder(path.resolve(io.cwd(), args[0] as string))
  const tags = values.tag as string[] | undefined
  const plan = await planPublish(hub, {
    slug,
    files: folder.files,
    pageJson: folder.pageJson,
    meta: {
      title: text(values, 'title'),
      type: text(values, 'type'),
      project: text(values, 'project'),
      customer: text(values, 'customer'),
      status: text(values, 'status'),
      summary: text(values, 'summary'),
      tags: tags?.filter((tag) => tag.trim() !== ''),
      entry: text(values, 'entry'),
      spa: flag(values, 'spa'),
    },
    note: text(values, 'note'),
    // The owner makes the page: only they can say what it is and who may open it.
    ...(appCommit !== undefined && { mode: 'update', appCommit }),
  })
  const describe = (limit: number) =>
    (appCommit === undefined
      ? describePlan(plan, folder, limit, answers.customerChange)
      : describeAppBuild(plan, limit)
    ).join('\n')
  const dryRun = flag(values, 'dry-run') === true
  if (!dryRun) io.stderr.write(`${describe(MAX_LINES)}\n`)
  const skip = dryRun || plan.upToDate
  if (!skip) requireAnswers(plan, answers)
  if (!skip && appCommit !== undefined && !flag(values, 'allow-secrets')) refuseSecrets(plan)
  const progress = progressLine(io)
  const done = skip ? null : await executePublish(hub, plan, { ...progress, ...answers }).finally(progress.clear)
  const { changes } = plan
  const url = hub.pageUrl(slug)
  const result = dryRun
    ? 'Chạy thử: chưa gửi gì lên hub.'
    : done === null
      ? 'Không có gì thay đổi so với phiên bản hiện tại nên không đăng.'
      : `Đã ghi phiên bản ${done.commit}.\nTrang được deploy sau ít phút: ${url}${resultLines(plan, answers, done)}`
  return {
    text: dryRun ? `${describe(Number.POSITIVE_INFINITY)}\n\n${result}` : result,
    json: {
      slug,
      commit: done?.commit ?? null,
      created: plan.base === null,
      dryRun,
      url,
      visibility: plan.visibility,
      directory: folder.dir,
      meta: plan.meta,
      metaChanges: plan.metaChanges,
      syncExclude: exclusionsJson(plan, done),
      customerKept: plan.customerKept,
      customerChange: customerChangeJson(plan, answers),
      accessReset: done?.accessReset ?? null,
      files: { total: plan.files.length, bytes: plan.bytes, ...changes },
      ignored: folder.ignored,
      warnings: plan.warnings,
    },
  }
}

const CLEAR_LINE = '\r\u001b[K'

/** One line on stderr, rewritten in place; nothing when stderr is not a terminal. */
function progressLine(io: Io): { onProgress?: (progress: PublishProgress) => void; clear: () => void } {
  if (!io.stderr.isTTY) return { clear: () => {} }
  return {
    onProgress({ filesDone, filesTotal, bytesDone, bytesTotal, waiting }) {
      const sent = `${filesDone}/${filesTotal} file, ${formatBytes(bytesDone)}/${formatBytes(bytesTotal)}`
      const state = waiting === undefined ? `Đang gửi ${sent}` : `Hub đang bận, chờ ${waiting} giây (${sent})`
      io.stderr.write(`${CLEAR_LINE}${state}`)
    },
    clear: () => io.stderr.write(CLEAR_LINE),
  }
}

async function list({ hub, values }: Parameters<Command['run']>[0]): Promise<Output> {
  const search = text(values, 'search') ?? ''
  const pages = (await hub.pages()).filter((page) => matchesSearch(page.searchText, search))
  const rows = pages.map((page) => [
    page.slug,
    TYPE_LABELS[page.type],
    STATUS_LABELS[page.status],
    VISIBILITY_LABELS[page.visibility],
    page.project,
    page.title,
  ])
  const header = ['SLUG', 'LOẠI', 'TRẠNG THÁI', 'QUYỀN XEM', 'DỰ ÁN', 'TIÊU ĐỀ']
  return {
    text: pages.length > 0 ? table([header, ...rows]) : search ? 'Không có trang nào khớp.' : 'Chưa có trang nào.',
    json: { pages: pages.map(({ searchText: _, ...page }) => page) },
  }
}

async function versions({ hub, args, values }: Parameters<Command['run']>[0]): Promise<Output> {
  const slug = args[0] as string
  checkSlug(slug)
  const page = text(values, 'page') ?? '1'
  if (!/^[1-9]\d{0,4}$/.test(page)) throw new UsageError('--page phải là số trang từ 1.')
  // Only the first page has the newest versions, and one of those is running unless the page is taken down.
  const [result, listed] = await Promise.all([
    hub.versions(slug, Number(page)),
    page === '1' ? hub.listedPage(slug) : undefined,
  ])
  const running = page === '1' && listed?.visibility !== 'gone' ? runningCommit(result.versions) : null
  const rows = result.versions.map((version) => [
    version.commit,
    formatDateTime(version.createdAt),
    SOURCE_LABELS[version.source],
    version.deployStatus ? versionDeployLabel(version.deployStatus, version.commit === running) : '',
    `${version.current ? '(hiện tại) ' : ''}${version.message}`,
  ])
  const lines = [
    result.versions.length > 0
      ? table([['COMMIT', 'THỜI ĐIỂM', 'NGUỒN', 'DEPLOY', 'GHI CHÚ'], ...rows])
      : 'Không có phiên bản nào.',
  ]
  if (result.nextPage !== null) lines.push(`Còn phiên bản cũ hơn: thêm --page ${result.nextPage}`)
  return { text: lines.join('\n'), json: { slug, ...result } }
}

async function restore({ hub, io, args, values }: Parameters<Command['run']>[0]): Promise<Output> {
  const [slug, from] = args as [string, string]
  if (!/^[0-9a-f]{40}$/.test(from)) {
    throw new UsageError('<commit> phải là mã đủ 40 ký tự, lấy từ docs-hub versions <slug>.')
  }
  const answers = answersFrom(values)
  const plan = await planRestore(hub, slug, from)
  io.stderr.write(`${describeRestore(plan, MAX_LINES, answers.customerChange).join('\n')}\n`)
  requireAnswers(plan, answers)
  const done = await executeRestore(hub, plan, answers)
  const url = hub.pageUrl(slug)
  return {
    text: `Đã khôi phục "${slug}" về nội dung của ${from}, ghi thành phiên bản ${done.commit}.\nTrang được deploy sau ít phút: ${url}${resultLines(plan, answers, done)}`,
    json: {
      slug,
      commit: done.commit,
      restoredFrom: from,
      url,
      visibility: plan.visibility,
      meta: plan.meta,
      metaChanges: plan.metaChanges,
      syncExclude: exclusionsJson(plan, done),
      customerChange: customerChangeJson(plan, answers),
      accessReset: done.accessReset ?? null,
      files: { total: plan.files.length, bytes: plan.bytes, ...plan.changes },
      warnings: plan.warnings,
    },
  }
}

function answersFrom(values: Values): Answers {
  const answer = text(values, 'customer-change')
  const deleteCopies = flag(values, 'delete-copies') === true
  if (answer === undefined) return { deleteCopies }
  const parsed = CustomerChangeSchema.safeParse(answer)
  if (parsed.success) return { customerChange: parsed.data, deleteCopies }
  throw new UsageError('--customer-change phải là rename (chỉ sửa tên khách) hoặc transfer (giao cho khách khác).')
}

/** For an unattended run: nobody reads the warnings in the log of a run that succeeded. */
function refuseSecrets({ warnings }: VersionPlan): void {
  const secrets = warnings.filter(({ kind }) => kind === 'private_key' || kind === 'token')
  if (secrets.length === 0) return
  throw new HubToolError(
    'secrets_found',
    'Chưa ghi gì: bản build có file chứa khoá riêng hoặc chuỗi giống token. Bỏ chúng khỏi bản build; nếu chúng vốn được công khai (ví dụ khoá API web) thì chạy lại với --allow-secrets, trong workflow là allow-secrets: true. Các file đó:',
    [...new Set(secrets.map(({ path }) => path))],
  )
}

/** Asked here, before anything is sent: the plan on stderr has just said what each answer does. */
function requireAnswers(plan: VersionPlan, answers: Answers): void {
  if (plan.customerChange && !answers.customerChange) {
    throw new HubToolError(
      'customer_change_required',
      `Chưa ghi gì: ${customerChangeText(plan.customerChange)} Chạy lại với --customer-change rename hoặc --customer-change transfer.`,
    )
  }
  if (needsCopiesConsent(plan, answers)) {
    throw new HubToolError(
      'copies_deletion_required',
      `Chưa ghi gì: ${COPIES_DELETION_TEXT} Đồng ý thì chạy lại với --delete-copies. Các tên đó:`,
      plan.exclusions.added,
    )
  }
}

const customerChangeJson = ({ customerChange }: VersionPlan, answers: Answers) =>
  customerChange && { ...customerChange, as: answers.customerChange ?? null }

const exclusionsJson = (plan: VersionPlan, done: CommitResponse | null) => ({
  ...plan.exclusions,
  kept: keptNames(plan, done),
})

/** What the hub did besides writing the version. */
const resultLines = (plan: VersionPlan, answers: Answers, { accessReset, keptExclusions }: CommitResponse) =>
  [customerChangeResult(plan, answers.customerChange, accessReset), keptExclusionsResult(plan, keptExclusions)]
    .filter((line) => line !== null)
    .map((line) => `\n${line}`)
    .join('')
