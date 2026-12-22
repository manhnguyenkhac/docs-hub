import { Check, Copy, Share2 } from 'lucide-react'
import { CopyStatus } from '@/components/copy-status'
import { Button } from '@/components/ui/button'
import { canShare, shareUrl, useCopy } from '@/lib/use-copy'

/** The address to give to visitors, for the levels where it is all they need or all but the password. */
export function PageAddress({ url }: { url: string }) {
  const [copied, copy] = useCopy()
  return (
    <div className="mt-3">
      <p className="font-medium text-sm">Địa chỉ của trang</p>
      <code className="mt-1 block select-all rounded-lg bg-muted p-3 font-mono text-sm [overflow-wrap:anywhere]">
        {url}
      </code>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="outline" className="min-h-11 px-4" onClick={() => void copy(url)}>
          {copied === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          Sao chép địa chỉ
        </Button>
        {canShare() && (
          <Button variant="outline" className="min-h-11 px-4" onClick={() => shareUrl(url)}>
            <Share2 aria-hidden="true" />
            Chia sẻ địa chỉ
          </Button>
        )}
      </div>
      <CopyStatus state={copied} />
    </div>
  )
}
