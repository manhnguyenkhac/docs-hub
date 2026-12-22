import type { AccessLogKind } from './access-log.ts'
import type { CatalogDeployStatus, CatalogVisibility } from './catalog.ts'
import type { PageStatus, PageType } from './page-meta.ts'
import type { CustomerChange } from './publish.ts'

// Vietnamese labels of the catalog values, for the hub's screens and the CLI.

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

/** The two answers to another customer (CUSTOMER_CHANGES). */
export const CUSTOMER_CHANGE_LABELS: Record<CustomerChange, string> = {
  rename: 'Chỉ sửa tên khách',
  transfer: 'Giao cho khách khác',
}

export const VISIBILITY_LABELS: Record<CatalogVisibility, string> = {
  private: 'Riêng tư',
  password: 'Mật khẩu',
  link: 'Link chia sẻ',
  public: 'Công khai',
  gone: 'Đã gỡ',
}

export const ACCESS_KIND_LABELS: Record<AccessLogKind, string> = {
  owner: 'Chủ sở hữu',
  password: 'Mật khẩu',
  link: 'Link chia sẻ',
  denied: 'Bị từ chối',
}

/** State of the newest deploy. For one version of a page use versionDeployLabel: an older one ran before. */
export const DEPLOY_LABELS: Record<CatalogDeployStatus, string> = {
  pending: 'Đang đưa lên mạng',
  live: 'Đang chạy',
  failed: 'Đưa lên mạng bị lỗi',
}
