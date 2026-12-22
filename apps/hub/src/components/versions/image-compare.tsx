import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ErrorAlert } from '@/components/error-alert'
import { blobQuery } from '@/lib/api-versions'
import { loadErrorMessage } from '@/lib/versions/errors'
import { displayPath, type FileChange } from '@/lib/versions/files'
import { formatBytes } from '@/lib/versions/labels'

/** The old and the new picture next to each other. `mime` comes from the list of raster types, never from the server. */
export function ImageCompare({ change, mime }: { change: FileChange; mime: string }) {
  const name = displayPath(change.path)
  return (
    <div className="grid grid-cols-2 gap-3 border-border border-t p-4">
      <Picture side="Bản cũ" file={change.before} name={name} mime={mime} />
      <Picture side="Bản mới" file={change.after} name={name} mime={mime} />
    </div>
  )
}

function Picture({ side, file, name, mime }: { side: string; file: FileChange['before']; name: string; mime: string }) {
  return (
    <figure className="min-w-0">
      <figcaption className="mb-2 text-muted-foreground text-xs">
        {side} · {file ? formatBytes(file.size) : 'không có file'}
      </figcaption>
      {file && <PictureFile sha={file.sha} alt={`${side} của ${name}`} mime={mime} />}
    </figure>
  )
}

function PictureFile({ sha, alt, mime }: { sha: string; alt: string; mime: string }) {
  const { data: blob, error } = useQuery(blobQuery(sha))
  const [url, setUrl] = useState<string | null>(null)
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    if (!blob) return
    const objectUrl = URL.createObjectURL(blob.slice(0, blob.size, mime))
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [blob, mime])

  if (error) return <ErrorAlert message={loadErrorMessage(error, 'ảnh')} />
  if (broken) return <p className="text-muted-foreground text-sm">Trình duyệt không đọc được ảnh này.</p>
  if (!url) {
    return (
      <div aria-busy="true" className="h-24 animate-pulse rounded-lg bg-muted motion-reduce:animate-none">
        <span className="sr-only">Đang tải ảnh…</span>
      </div>
    )
  }
  return (
    <img
      src={url}
      alt={alt}
      onError={() => setBroken(true)}
      className="max-h-80 max-w-full rounded-lg border border-border bg-muted object-contain"
    />
  )
}
