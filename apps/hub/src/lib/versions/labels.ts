import {
  type CatalogVersionSource,
  formatDateTime,
  HUB_ACTION_LABELS,
  type PageVersion,
  versionText,
} from '@docs-hub/shared'
import { label } from '../catalog-labels'
import type { DeployProgress } from './use-followed-versions'

// Vietnamese text of the version history screens.

export const SOURCE_LABELS: Record<CatalogVersionSource, string> = {
  hub: 'Đăng từ hub',
  push: 'Push từ máy tính',
  import: 'Nhập từ trang cũ',
  'app-build': 'Build từ repo ứng dụng',
}

/** `12345` → `12.345`. By hand: loading the locale data costs the diff worker more than rendering a small diff. */
export function formatNumber(value: number): string {
  return String(value).replace(/\B(?=(?:\d{3})+$)/g, '.')
}

/** `1234` → `1,2 KB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const [value, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KB'] : [bytes / (1024 * 1024), 'MB']
  return `${value.toFixed(1).replace('.', ',')} ${unit}`
}

export const shortSha = (commit: string) => commit.slice(0, 7)

/** How the version came to be: what the hub did, or where it came from. */
export function versionOrigin(slug: string, version: PageVersion): string {
  // The hub writes these commits too, with the words of a publish.
  if (version.source === 'app-build') return SOURCE_LABELS['app-build']
  const { action } = versionText(slug, version)
  return action ? HUB_ACTION_LABELS[action] : label(SOURCE_LABELS, version.source)
}

/** One line that names a version, for a place that shows little else about it. */
export function versionName(slug: string, version: PageVersion): string {
  return versionText(slug, version).name || shortSha(version.commit)
}

/** A message that says "bản này", shown away from its version: names the version first. */
export const aboutVersion = (version: PageVersion, message: string) =>
  `Về bản ${formatDateTime(version.createdAt)}: ${message}`

/** One line per version to choose from, by commit. Versions that would read the same also show their commit. */
export function versionOptions(slug: string, versions: PageVersion[]): Map<string, string> {
  const labels = versions.map((version) => `${formatDateTime(version.createdAt)} · ${versionName(slug, version)}`)
  const count = new Map<string, number>()
  for (const text of labels) count.set(text, (count.get(text) ?? 0) + 1)
  return new Map(
    versions.map(({ commit }, index) => {
      const text = labels[index] ?? ''
      // The time comes first and a phone cuts the end off, so the commit goes in front of the title.
      return [commit, (count.get(text) ?? 0) > 1 ? text.replace(' · ', ` · ${shortSha(commit)} · `) : text]
    }),
  )
}

/** What the screen that made a version says about its way to the visitors. */
export const PROGRESS_TEXT: Record<DeployProgress, string> = {
  waiting: 'Đang đưa lên mạng, thường mất vài phút.',
  live: 'Trang đang chạy phiên bản này.',
  failed: 'Đưa lên mạng bị lỗi nên phiên bản này chưa chạy. Nội dung đã lưu, không mất.',
  replaced: 'Trang đang chạy một phiên bản mới hơn.',
  unknown: 'Chưa xem được trạng thái mới nhất, màn hình này sẽ tự thử lại.',
  stopped: 'Chưa xong sau 10 phút nên màn hình này ngừng theo dõi. Xem lại sau ở mục Phiên bản của trang.',
}
