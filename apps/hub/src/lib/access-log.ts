import { type AccessLogEntry, formatDateTime, GATE_GRANT_PATH, GATE_LOGIN_PATH } from '@docs-hub/shared'

const DAY_MS = 24 * 60 * 60 * 1000

export interface LogDay {
  /** `Hôm nay, 22/12/2026`, `Hôm qua, …` or only the date. */
  title: string
  entries: { entry: AccessLogEntry; time: string }[]
}

/** The entries under the days they happened on, in Vietnam like every time in the hub, and in the order they came. */
export function groupByDay(entries: AccessLogEntry[], now: number): LogDay[] {
  const dateOf = (at: number) => formatDateTime(at).split(' ')[0]
  const names = new Map([
    [dateOf(now), 'Hôm nay, '],
    [dateOf(now - DAY_MS), 'Hôm qua, '],
  ])
  const days = new Map<string, LogDay>()
  for (const entry of entries) {
    const [date = '', time = ''] = formatDateTime(entry.at).split(' ')
    const day = days.get(date) ?? { title: `${names.get(date) ?? ''}${date}`, entries: [] }
    day.entries.push({ entry, time })
    days.set(date, day)
  }
  return [...days.values()]
}

/** Control characters and marks that turn the direction of the text. */
const INVISIBLE = /[\p{C}\p{Zl}\p{Zp}]/u

/**
 * What an entry says beside the page: the path as people read it (`/sổ-tay` instead of `%E1%BB%95`), where in the gate
 * a refusal happened, or null for the start of the page. A visitor can choose the path of a refusal: one that hides
 * something once decoded, or that the gate cut in the middle of a letter, stays as it was sent.
 */
export function placeOf({ kind, path }: Pick<AccessLogEntry, 'kind' | 'path'>): string | null {
  if (path === '/') return null
  if (kind === 'denied' && path === GATE_LOGIN_PATH) return 'khi gửi mật khẩu'
  if (kind === 'denied' && path === GATE_GRANT_PATH) return 'khi mở từ hub'
  try {
    const decoded = decodeURI(path)
    return INVISIBLE.test(decoded) ? path : decoded
  } catch {
    return path
  }
}
