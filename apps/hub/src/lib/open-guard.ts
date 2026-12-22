import { type MouseEvent, useEffect, useState } from 'react'
import { isOffline } from './api-access'

export const OPEN_OFFLINE_TEXT = 'Không có kết nối mạng nên chưa mở được trang: mở trang cần có mạng.'

/**
 * Opening a page goes through the network (`/go/<slug>`): offline, the browser would leave the hub for its own error
 * page. A click on such a link without a network stays here and says why.
 */
export function useOpenGuard(): { message: string | null; guard: (event: MouseEvent) => void } {
  const [blocked, setBlocked] = useState(false)
  // Back online, the reason no longer holds.
  useEffect(() => {
    const online = () => setBlocked(false)
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [])
  const guard = (event: MouseEvent) => {
    if (!(event.target instanceof Element) || !event.target.closest('a[href^="/go/"]')) return
    const offline = isOffline()
    setBlocked(offline)
    if (offline) event.preventDefault()
  }
  return { message: blocked ? OPEN_OFFLINE_TEXT : null, guard }
}
