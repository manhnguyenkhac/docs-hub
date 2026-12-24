import { useQuery } from '@tanstack/react-query'
import type { Ref } from 'react'
import { ExclusionNames } from '@/components/publish/delete-copies'
import { Button } from '@/components/ui/button'
import { snapshotsQuery } from '@/lib/api-snapshots'
import { META_FIELD_LABELS } from '@/lib/meta-form'

/** Whether the page syncs and what stays on the devices, as the gate goes by it now: a row of the metadata list. */
export function SyncRow({ slug, onEdit, ref }: { slug: string; onEdit: () => void; ref: Ref<HTMLButtonElement> }) {
  const state = useQuery(snapshotsQuery(slug))
  const { sync, exclusions = [], missingExclusions } = state.data ?? {}
  const text = () => {
    if (state.isPending) return 'Đang tải…'
    if (!state.data) return 'Không đọc được trạng thái.'
    if (missingExclusions) return 'Đang tạm dừng, lý do ở mục “Dữ liệu đã lưu”.'
    return sync ? 'Đang bật' : 'Đang tắt'
  }
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{META_FIELD_LABELS.sync}</dt>
      <dd className="min-w-0">
        <p>{text()}</p>
        {exclusions.length > 0 && (
          <div className="mt-1">
            <p className="text-muted-foreground">Chỉ nằm trên thiết bị, không gửi lên hub:</p>
            <ExclusionNames names={exclusions} />
          </div>
        )}
        {sync && exclusions.length === 0 && (
          <p className="text-muted-foreground">Chưa khai dữ liệu nào chỉ nằm trên thiết bị.</p>
        )}
        <Button ref={ref} variant="outline" className="mt-2 min-h-11 px-4" onClick={onEdit}>
          Sửa đồng bộ
        </Button>
      </dd>
    </div>
  )
}
