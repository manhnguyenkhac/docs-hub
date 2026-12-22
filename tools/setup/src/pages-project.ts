import { z } from 'zod'
import { type Context, SetupError } from './io.ts'

// Pages serves the files WITHOUT the gate when the daily Functions quota is used up, unless the project fails closed
// (docs/ARCHITECTURE.md §4.5). wrangler shows this setting nowhere, so it is read from the Cloudflare API.

const API = 'https://api.cloudflare.com/client/v4'
const TIMEOUT_MS = 30_000

const EnvironmentSchema = z.object({ fail_open: z.boolean().optional() })
const ProjectSchema = z.object({
  result: z.object({
    production_branch: z.string().optional(),
    deployment_configs: z.object({ preview: EnvironmentSchema, production: EnvironmentSchema }),
  }),
})

/** Reads the project and says whether it is safe; changes nothing. `token` needs Cloudflare Pages: Read or Edit. */
export async function checkPagesProject(
  { io, say }: Context,
  { account, project, token }: { account: string; project: string; token: string },
): Promise<boolean> {
  let res: Response
  try {
    res = await io.fetch(`${API}/accounts/${account}/pages/projects/${encodeURIComponent(project)}`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    throw new SetupError('Không kết nối được tới api.cloudflare.com. Kiểm tra mạng rồi chạy lại.')
  }
  if (res.status === 401 || res.status === 403) {
    throw new SetupError(
      `Cloudflare không nhận token này (${res.status}): token cần quyền Cloudflare Pages: Edit của đúng tài khoản.`,
    )
  }
  if (res.status === 404) throw new SetupError(`Không có Pages project "${project}" trong tài khoản này.`)
  const parsed = ProjectSchema.safeParse(await res.json().catch(() => null))
  if (res.status !== 200 || !parsed.success) {
    throw new SetupError(`Không đọc được project từ Cloudflare (HTTP ${res.status}). Xem trực tiếp trên dashboard.`)
  }
  const { production_branch: branch, deployment_configs: configs } = parsed.data.result

  let safe = true
  for (const environment of ['production', 'preview'] as const) {
    // Missing counts as open: that is Cloudflare's default.
    const closed = configs[environment].fail_open === false
    safe &&= closed
    say(
      closed
        ? `  [ĐẠT] ${environment}: Fail closed`
        : `  [LỖI] ${environment}: Fail open, trang riêng tư sẽ lộ khi hết hạn mức trong ngày`,
    )
  }
  if (!safe) {
    say(`Sửa: dash.cloudflare.com > Workers & Pages > ${project} > Settings > Runtime > Fail open / closed.`)
    say(
      'Chọn môi trường ở đầu trang Settings và đặt "Fail closed" cho CẢ Production và Preview, rồi chạy lại lệnh này.',
    )
  }
  if (branch === 'main') say('  [ĐẠT] Nhánh production là main')
  else {
    safe = false
    say(`  [LỖI] Nhánh production không phải main. Sửa ở Settings > Build > Branch control, hoặc tạo lại project.`)
  }
  return safe
}
