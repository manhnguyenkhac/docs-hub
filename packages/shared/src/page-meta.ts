import { z } from 'zod'
import { SYNC_EXCLUDE_MAX_PATTERN_LENGTH, SYNC_EXCLUDE_MAX_PATTERNS } from './sync-exclude.ts'

/** Kinds of pages the hub manages (docs/ARCHITECTURE.md §3). */
export const PAGE_TYPES = ['runbook', 'guide', 'handbook', 'app', 'note', 'other'] as const
export const PAGE_STATUSES = ['active', 'archived', 'draft'] as const
export type PageType = (typeof PAGE_TYPES)[number]
export type PageStatus = (typeof PAGE_STATUSES)[number]

/** Not trimmed: a key or database name may begin or end with a space. */
const ExcludePatterns = z
  .array(z.string().min(1).max(SYNC_EXCLUDE_MAX_PATTERN_LENGTH))
  .max(SYNC_EXCLUDE_MAX_PATTERNS)
  .optional()

/**
 * Metadata stored next to every page in the content repo as `pages/<slug>/page.json`.
 * Access rules (visibility, passwords, share links) are deliberately NOT part of it: they live in D1 only.
 */
export const PageMetaSchema = z
  .strictObject({
    $schema: z.string().optional().describe('Đường dẫn tới JSON Schema, chỉ để editor kiểm tra.'),
    title: z.string().trim().min(1).max(200).describe('Tiêu đề hiển thị trong danh mục.'),
    type: z.enum(PAGE_TYPES).describe('Loại trang: runbook, guide, handbook, app, note, other.'),
    project: z.string().trim().min(1).max(100).describe('Dự án hoặc nhóm trang, dùng để lọc.'),
    customer: z.string().trim().min(1).max(100).optional().describe('Khách hàng (nếu là tài liệu dự án khách).'),
    status: z.enum(PAGE_STATUSES).describe('active: đang dùng; archived: lưu trữ; draft: nháp.'),
    summary: z.string().trim().max(500).optional().describe('Mô tả ngắn hiện dưới tiêu đề.'),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]).describe('Thẻ để tìm kiếm.'),
    appliesTo: z.string().trim().max(200).optional().describe('Hệ thống/phiên bản mà tài liệu áp dụng.'),
    verifiedAt: z.iso.date().optional().describe('Ngày xác minh lại với hệ thống thật (YYYY-MM-DD).'),
    entry: z
      .string()
      .regex(/^[^/\\:?#][^\\:?#]*\.html?$/, 'entry phải là đường dẫn tương đối tới file .html, dùng dấu /')
      // Later used to build paths and the SPA fallback: no traversal or empty segments.
      .refine(
        (v) => v.split('/').every((s) => s !== '' && s !== '.' && s !== '..'),
        'entry không được chứa "..", "." hay "//"',
      )
      .default('index.html')
      .describe('File mở đầu tiên, tương đối với site/ (dùng dấu /, không có "..").'),
    spa: z
      .boolean()
      .default(false)
      .describe(
        'true: ứng dụng một trang; đường dẫn lạ trả về index.html (cần entry = index.html và site/ không có 404.html ở gốc).',
      ),
    sync: z.boolean().default(false).describe('true: hub sao lưu và đồng bộ dữ liệu trình duyệt của trang.'),
    syncExclude: z
      .strictObject({
        localStorage: ExcludePatterns.describe('Tên khoá localStorage.'),
        indexedDB: ExcludePatterns.describe('Tên database IndexedDB.'),
      })
      .optional()
      .describe(
        'Dữ liệu trình duyệt không bao giờ gửi lên hub khi sync: true. Mỗi mẫu phải khớp trọn tên khoá hoặc tên database, phân biệt hoa thường; dấu * khớp mọi chuỗi ký tự. Không loại trừ được một phần của giá trị hay một store trong database. Thêm một tên thì hub xoá mọi bản sao dữ liệu đang giữ của trang rồi các thiết bị gửi lại phần còn lại; bản đã sao lưu trong repo docs-hub-backup vẫn còn. Bản có sync: true không bỏ được tên nào: thiếu tên thì tên đó vẫn có hiệu lực. Muốn bỏ một tên thì đăng một bản sync: false đã không còn tên đó, rồi mới đăng bản sync: true.',
      ),
  })
  .meta({ title: 'docs-hub page.json', description: 'Thông tin mô tả một trang trong docs-hub-content.' })

/** Parsed metadata with defaults applied. */
export type PageMeta = z.infer<typeof PageMetaSchema>

/** JSON Schema for editors (input shape: fields with defaults are optional). */
export function pageMetaJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(PageMetaSchema, { io: 'input' }) as Record<string, unknown>
}
