import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/')({
  component: HomePage,
})

function HomePage() {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <h1 className="font-semibold text-2xl">docs-hub</h1>
      <p className="mt-2 text-muted-foreground">Nơi quản lý tập trung các trang HTML, runbook và ứng dụng nhỏ.</p>
    </main>
  )
}
