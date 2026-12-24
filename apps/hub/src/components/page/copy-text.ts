import { formatDateTime, isImported, type PageSnapshot, type SnapshotManifest, snapshotTime } from '@docs-hub/shared'
import { formatBytes } from '@/lib/versions/labels'

// The words for a copy of the app data, in the list of the hub and in a backup.

/** With no-break spaces, so that the id of the device does not stand alone on a line. */
const originText = (device: string) => (isImported(device) ? 'Nạp từ bản sao lưu' : `Thiết\u00a0bị\u00a0${device}`)

/** What the times of a copy say, as the start of a sentence. */
export function timeText(snapshot: PageSnapshot): string {
  const time = snapshotTime(snapshot)
  if (time.kind === 'unedited') return 'Chưa ai sửa'
  // The time of an imported copy is that of the import; when it was edited stands in the backup only.
  if (isImported(snapshot.device)) return `Nạp hoặc dùng lại lúc ${formatDateTime(time.at)}`
  return `${time.kind === 'reused' ? 'Dùng lại lúc' : 'Sửa lần cuối'} ${formatDateTime(time.at)}`
}

export const detailsText = ({ receivedAt, device, size }: PageSnapshot) =>
  `Nhận lúc ${formatDateTime(receivedAt)} · ${originText(device)} · ${formatBytes(size)}`

/** A backup does not tell an edit from "Dùng lại". */
export function backupTimeText({ createdAt }: SnapshotManifest): string {
  const time = Date.parse(createdAt)
  return Number.isNaN(time) ? 'Chưa ai sửa' : `Dữ liệu lúc ${formatDateTime(new Date(time).toISOString())}`
}

export const backupDetailsText = ({ deviceId }: SnapshotManifest, size: number) =>
  `${originText(deviceId.slice(0, 8))} · ${formatBytes(size)}`
