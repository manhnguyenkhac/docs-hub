import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router'
import { LeaveGuard } from '@/components/leave-guard'
import { Screen, ScreenHeader } from '@/components/screen'

export interface RouterContext {
  queryClient: QueryClient
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  notFoundComponent: UnknownAddress,
})

/** An address with no screen, such as a mistyped or an old one. */
function UnknownAddress() {
  return (
    <Screen>
      <ScreenHeader title="Không có địa chỉ này" />
      <p className="mt-2 text-muted-foreground">
        docs-hub không có màn hình nào ở địa chỉ này. Hãy kiểm tra lại địa chỉ, hoặc về Danh mục để tìm trang.
      </p>
    </Screen>
  )
}

function RootLayout() {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <Outlet />
      <LeaveGuard />
    </div>
  )
}
