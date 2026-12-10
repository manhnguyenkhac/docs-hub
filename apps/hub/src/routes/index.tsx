import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { LogOut } from 'lucide-react'
import { ErrorAlert } from '@/components/error-alert'
import { Button } from '@/components/ui/button'
import { ApiError, meQuery, signOut } from '@/lib/api'

export const Route = createFileRoute('/')({
  beforeLoad: async ({ context }) => {
    try {
      await context.queryClient.ensureQueryData(meQuery)
    } catch (error) {
      // Signed out (401) or sign-in not configured yet (503): the login page explains what to do.
      if (error instanceof ApiError && (error.status === 401 || error.status === 503)) throw redirect({ to: '/login' })
      throw error
    }
  },
  component: HomePage,
})

function HomePage() {
  const { data: me } = useSuspenseQuery(meQuery)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const leave = useMutation({
    mutationFn: signOut,
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: meQuery.queryKey })
      await navigate({ to: '/login' })
    },
  })

  return (
    <main className="mx-auto max-w-2xl p-6">
      <header className="flex items-center justify-between gap-4">
        <h1 className="font-semibold text-2xl">docs-hub</h1>
        <Button variant="outline" className="h-11 px-4" disabled={leave.isPending} onClick={() => leave.mutate()}>
          <LogOut aria-hidden="true" />
          Đăng xuất
        </Button>
      </header>
      <ErrorAlert
        message={leave.isError ? 'Không đăng xuất được. Vui lòng thử lại.' : null}
        className="mt-4 empty:mt-0"
      />
      <p className="mt-4">Xin chào, {me.name}.</p>
      <p className="mt-2 text-muted-foreground">Nơi quản lý tập trung các trang HTML, runbook và ứng dụng nhỏ.</p>
    </main>
  )
}
