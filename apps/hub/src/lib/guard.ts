import type { QueryClient } from '@tanstack/react-query'
import { redirect } from '@tanstack/react-router'
import { ApiError, meQuery } from '@/lib/api'

/**
 * `beforeLoad` of every screen that needs the owner: sends a signed-out visitor to the login screen. No answer at all
 * (offline) is not signed out: the screen opens, and shows only what the API answers or the saved catalog, which a 401
 * or a sign-out has deleted.
 */
export async function ensureOwner(queryClient: QueryClient): Promise<void> {
  try {
    await queryClient.ensureQueryData(meQuery)
  } catch (error) {
    // Signed out (401) or sign-in not configured yet (503): the login page explains what to do.
    if (error instanceof ApiError && (error.status === 401 || error.status === 503)) throw redirect({ to: '/login' })
    if (error instanceof TypeError) return
    throw error
  }
}
