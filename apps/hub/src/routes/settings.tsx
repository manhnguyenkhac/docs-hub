import { createFileRoute } from '@tanstack/react-router'
import { BackupSection } from '@/components/backup-section'
import { DevicesSection } from '@/components/devices-section'
import { Screen, ScreenHeader } from '@/components/screen'
import { TokensSection } from '@/components/tokens-section'
import { ensureOwner } from '@/lib/guard'

export const Route = createFileRoute('/settings')({
  beforeLoad: ({ context }) => ensureOwner(context.queryClient),
  component: SettingsScreen,
})

function SettingsScreen() {
  return (
    <Screen>
      <ScreenHeader title="Cài đặt" />
      <TokensSection />
      <BackupSection />
      <DevicesSection />
    </Screen>
  )
}
