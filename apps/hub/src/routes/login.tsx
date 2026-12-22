import { parseHubGoPath } from '@docs-hub/shared'
import { useMutation } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { LogIn } from 'lucide-react'
import { z } from 'zod'
import { ErrorAlert } from '@/components/error-alert'
import { Button } from '@/components/ui/button'
import { meQuery, startGitHubSignIn } from '@/lib/api'
import { callbackErrorMessage, startErrorMessage } from '@/lib/sign-in-errors'
import { useDocumentTitle } from '@/lib/use-document-title'

const LoginSearchSchema = z.object({
  error: z
    .string()
    .regex(/^[a-z0-9_]{1,64}$/i)
    .optional()
    .catch(undefined),
  /** Where to go after the sign-in: only a `/go/<slug>` path, anything else is dropped. */
  next: z.unknown().transform(parseHubGoPath).optional(),
})

export const Route = createFileRoute('/login')({
  validateSearch: LoginSearchSchema,
  beforeLoad: async ({ context, search }) => {
    const me = await context.queryClient.fetchQuery(meQuery).catch(() => null)
    // `/go/…` is answered by the Worker, not by a screen of the SPA: load it as a document.
    if (me) throw search.next ? redirect({ href: search.next, reloadDocument: true }) : redirect({ to: '/' })
  },
  component: LoginPage,
})

function LoginPage() {
  useDocumentTitle('Đăng nhập')
  const { error, next } = Route.useSearch()
  const signIn = useMutation({
    mutationFn: () => startGitHubSignIn(next),
    onSuccess: (url) => window.location.assign(url),
  })
  const leaving = signIn.isPending || signIn.isSuccess
  const message = signIn.isError ? startErrorMessage(signIn.error) : error ? callbackErrorMessage(error) : null

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 p-6">
      <div>
        <h1 className="font-semibold text-2xl">docs-hub</h1>
        <p className="mt-2 text-muted-foreground">
          {next
            ? 'Trang bạn vừa mở chỉ dành cho chủ sở hữu. Đăng nhập bằng tài khoản GitHub của chủ sở hữu để xem.'
            : 'Đăng nhập bằng tài khoản GitHub của chủ sở hữu để quản lý các trang.'}
        </p>
      </div>
      <Button size="lg" className="min-h-11 w-full" disabled={leaving} onClick={() => signIn.mutate()}>
        <LogIn aria-hidden="true" />
        {leaving ? 'Đang chuyển sang GitHub…' : 'Đăng nhập bằng GitHub'}
      </Button>
      {/* Below the button with room for two lines, so a message appearing moves nothing. */}
      <ErrorAlert message={message} className="min-h-17" />
    </main>
  )
}
