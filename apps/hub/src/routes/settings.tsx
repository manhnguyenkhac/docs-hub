import { createFileRoute, Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { BackupSection } from '@/components/backup-section'
import { DevicesSection } from '@/components/devices-section'
import { Screen, ScreenHeader, Section } from '@/components/screen'
import { TokensSection } from '@/components/tokens-section'
import { buttonVariants } from '@/components/ui/button'
import { ensureOwner } from '@/lib/guard'

export const Route = createFileRoute('/settings')({
  beforeLoad: ({ context }) => ensureOwner(context.queryClient),
  component: SettingsScreen,
})

function SettingsScreen() {
  return (
    <Screen>
      <ScreenHeader title="Cài đặt" />
      <Section id="access-log-heading" title="Nhật ký truy cập">
        <p className="text-muted-foreground text-sm">Ai đã mở các trang không công khai và ai bị từ chối.</p>
        <Link to="/access-log" className={cn(buttonVariants({ variant: 'outline' }), 'mt-3 min-h-11 px-4')}>
          Xem nhật ký
        </Link>
      </Section>
      <TokensSection />
      <BackupSection />
      <DevicesSection />
    </Screen>
  )
}
