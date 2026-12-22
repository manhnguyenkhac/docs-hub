import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { ApiError, meQuery } from '../api'

/** Goes to the login screen when a request says that the session ended while the hub was open. */
export function useSessionEnd(error: unknown): void {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const ended = error instanceof ApiError && error.status === 401
  useEffect(() => {
    if (!ended) return
    queryClient.removeQueries({ queryKey: meQuery.queryKey })
    void navigate({ to: '/login' })
  }, [ended, queryClient, navigate])
}
