import { useEffect } from 'react'

const APP = 'docs-hub'

/** The browser tab and the task switcher name the screen ("Cài đặt · docs-hub"); without a title, only the app. */
export function useDocumentTitle(title?: string): void {
  useEffect(() => {
    document.title = title ? `${title} · ${APP}` : APP
    return () => {
      document.title = APP
    }
  }, [title])
}
