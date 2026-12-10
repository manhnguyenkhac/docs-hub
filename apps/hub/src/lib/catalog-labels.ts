import type { CatalogDeployStatus, CatalogVisibility, PageStatus, PageType } from '@docs-hub/shared'

// Vietnamese labels of the catalog values. Lookups fall back to the raw value, so a value the SPA does not know yet
// (added to page.json or D1 later) still shows.

export const TYPE_LABELS: Record<PageType, string> = {
  runbook: 'Runbook',
  guide: 'Hướng dẫn',
  handbook: 'Sổ tay',
  app: 'Ứng dụng',
  note: 'Ghi chú',
  other: 'Khác',
}

export const STATUS_LABELS: Record<PageStatus, string> = {
  active: 'Đang dùng',
  draft: 'Nháp',
  archived: 'Lưu trữ',
}

export const VISIBILITY_LABELS: Record<CatalogVisibility, string> = {
  private: 'Riêng tư',
  password: 'Mật khẩu',
  link: 'Link chia sẻ',
  public: 'Công khai',
}

export const DEPLOY_LABELS: Record<CatalogDeployStatus, string> = {
  pending: 'Đang deploy',
  live: 'Đã deploy',
  failed: 'Deploy lỗi',
}

export function label<T extends string>(labels: Record<T, string>, value: T): string {
  return (labels as Record<string, string>)[value] ?? value
}

/** `2026-11-30` → `30/11/2026`. */
export function formatDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-')
  return year && month && day ? `${day}/${month}/${year}` : isoDate
}
