import { z } from 'zod'
import { type Context, SetupError, type WranglerResult } from './io.ts'

// The few wrangler commands of the setup (checked against wrangler 4.171). The list commands give back the names of the
// secrets, never their values.

export const HUB_WORKER = 'docs-hub'
export type PagesEnvironment = 'production' | 'preview'

const LOGIN_HINT = 'Nếu chưa đăng nhập Cloudflare, chạy "npx wrangler login" rồi thử lại.'

/** The end of what wrangler printed, without colours; secrets are taken out when it is shown. */
export function wranglerOutput({ stdout, stderr }: WranglerResult): string {
  const lines = `${stdout}\n${stderr}`.split('\n').map((line) => line.trimEnd())
  return lines
    .filter((line) => line !== '')
    .slice(-15)
    .map((line) => `    ${line}`)
    .join('\n')
}

function parseJsonOutput<T>(text: string, schema: z.ZodType<T>): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(text.slice(Math.max(text.indexOf('['), 0))))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

// An answer this code does not understand must stop the setup: read as "no secrets yet", it would replace them.
function unreadable(command: string, result: WranglerResult): SetupError {
  return new SetupError(`Không đọc được kết quả của "${command}".\n${wranglerOutput(result)}\n${LOGIN_HINT}`)
}

const SecretListSchema = z.array(z.object({ name: z.string() }))

/** Names of the Worker's secrets; none when the Worker does not exist yet. */
export async function listWorkerSecrets(context: Context): Promise<Set<string>> {
  const args = ['secret', 'list', '--name', HUB_WORKER]
  const result = await context.io.wrangler(args)
  if (result.code !== 0 && `${result.stdout}${result.stderr}`.includes(`Worker "${HUB_WORKER}" not found`)) {
    return new Set()
  }
  const secrets = result.code === 0 ? parseJsonOutput(result.stdout, SecretListSchema) : null
  if (!secrets) throw unreadable(`wrangler ${args.join(' ')}`, result)
  return new Set(secrets.map((secret) => secret.name))
}

/** Names of the secrets of one environment of the Pages project. */
export async function listPagesSecrets(
  context: Context,
  project: string,
  environment: PagesEnvironment,
): Promise<Set<string>> {
  // `--env` is missing from wrangler's help for Pages; without it only production is read and set.
  const args = ['pages', 'secret', 'list', '--project-name', project, '--env', environment]
  const result = await context.io.wrangler(args)
  const [, list] = result.stdout.split(`"${environment}" environment of your Pages project`)
  if (result.code !== 0 || list === undefined) throw unreadable(`wrangler ${args.join(' ')}`, result)
  return new Set([...list.matchAll(/^\s*- (\w+):/gm)].map((match) => match[1] as string))
}

const ProjectListSchema = z.array(z.object({ 'Project Name': z.string(), 'Project Domains': z.string() }))

/**
 * The `pages.dev` host of the project, or null when the project does not exist. Cloudflare adds a suffix when the name
 * is already taken on pages.dev, so the host cannot be derived from the name.
 */
export async function readPagesHost(context: Context, project: string): Promise<string | null> {
  const args = ['pages', 'project', 'list', '--json']
  const result = await context.io.wrangler(args)
  const projects = result.code === 0 ? parseJsonOutput(result.stdout, ProjectListSchema) : null
  if (!projects) throw unreadable(`wrangler ${args.join(' ')}`, result)
  const domains = projects.find((entry) => entry['Project Name'] === project)?.['Project Domains'].split(', ')
  return domains?.find((domain) => domain.endsWith('.pages.dev')) ?? null
}

/** Sets all `values` in one request. Resolves to wrangler's output when it failed, or null when it succeeded. */
async function putSecrets(context: Context, args: string[], values: Record<string, string>): Promise<string | null> {
  const result = await context.io.wrangler(args, JSON.stringify(values))
  return result.code === 0 ? null : `${wranglerOutput(result)}\n    ${LOGIN_HINT}`
}

/** wrangler creates an empty Worker of this name when there is none, so this works before the first deploy. */
export const putWorkerSecrets = (context: Context, values: Record<string, string>) =>
  putSecrets(context, ['secret', 'bulk', '--name', HUB_WORKER], values)

export const putPagesSecrets = (
  context: Context,
  project: string,
  environment: PagesEnvironment,
  values: Record<string, string>,
) => putSecrets(context, ['pages', 'secret', 'bulk', '--project-name', project, '--env', environment], values)
