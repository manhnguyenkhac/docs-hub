// Command line of prepare-site (docs/ARCHITECTURE.md §4.3). No top-level side effects: main.ts runs it.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { PageMetaSchema } from '@docs-hub/shared'
import { PrepareSiteError, prepareSite } from './prepare-site.ts'

export interface CliIO {
  log(message: string): void
  error(message: string): void
}

export const USAGE =
  'Cách dùng: npm run prepare-site -w @docs-hub/gate -- --page <content>/pages/<slug> --commit <sha> --out <thư mục> [--sync-script apps/gate/dist/client/sync.js]'

/** Exit codes: 0 ok, 1 content or validation error, 2 usage error. */
export async function runCli(argv: string[], io: CliIO = console): Promise<number> {
  let values: { page?: string; commit?: string; out?: string; 'sync-script'?: string }
  try {
    ;({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        page: { type: 'string' },
        commit: { type: 'string' },
        out: { type: 'string' },
        'sync-script': { type: 'string' },
      },
    }))
  } catch (error) {
    io.error((error as Error).message)
    io.error(USAGE)
    return 2
  }
  if (!values.page || !values.commit || !values.out) {
    io.error('Thiếu --page, --commit hoặc --out.')
    io.error(USAGE)
    return 2
  }

  // npm run -w changes the working folder to the workspace; resolve paths where the command was typed.
  const base = process.env.INIT_CWD ?? process.cwd()
  const pageDir = path.resolve(base, values.page)
  const outDir = path.resolve(base, values.out)
  const syncScriptPath = values['sync-script'] === undefined ? undefined : path.resolve(base, values['sync-script'])
  const slug = path.basename(pageDir)

  try {
    const pageJsonPath = path.join(pageDir, 'page.json')
    // A UTF-8 BOM (added by some Windows editors) is stripped and accepted; the content repo validator does the same.
    const text = (await readFile(pageJsonPath, 'utf8')).replace(/^﻿/, '')
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch (error) {
      io.error(`page.json không phải JSON hợp lệ (${pageJsonPath}): ${(error as Error).message}`)
      return 1
    }
    const parsed = PageMetaSchema.safeParse(raw)
    if (!parsed.success) {
      io.error(`page.json không hợp lệ (${pageJsonPath}):`)
      for (const issue of parsed.error.issues) {
        const where = issue.path.length > 0 ? issue.path.map(String).join('.') : '(gốc)'
        io.error(`- ${where}: ${issue.message}`)
      }
      return 1
    }
    const result = await prepareSite({
      siteDir: path.join(pageDir, 'site'),
      outDir,
      slug,
      commit: values.commit,
      meta: parsed.data,
      syncScriptPath,
    })
    const notFound = { created: 'đã tạo 404.html', kept: 'giữ 404.html của trang', spa: 'SPA, không có 404.html' }
    io.log(
      `Đã chuẩn bị trang "${slug}" tại ${outDir}: ${result.files} file, ${result.htmlFiles} file HTML, ` +
        `chèn sync.js vào ${result.injected} file, ${notFound[result.notFound]}.`,
    )
    return 0
  } catch (error) {
    if (error instanceof PrepareSiteError) {
      io.error(error.message)
    } else {
      io.error(`Lỗi khi chuẩn bị trang "${slug}": ${(error as Error).message}`)
    }
    return 1
  }
}
