import { PUBLISH_MAX_FILES } from '@docs-hub/shared'
import { type ChosenFile, cleanSiteFiles } from './site-files'
import { UnzipError, type UnzipReply } from './unzip'

// From the browser's file pickers to the files of a page.

const isZip = (file: File) => /\.zip$/i.test(file.name)

/** Sends one message to a worker and ends the worker with its answer; aborting stops it. */
export function askWorker<T>(worker: Worker, message: unknown, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const finish = (settle: () => void) => {
      worker.terminate()
      settle()
    }
    worker.onmessage = (event: MessageEvent<T>) => finish(() => resolve(event.data))
    // Also reached when the phone runs out of memory in the worker.
    worker.onerror = () => finish(() => reject(new UnzipError('unreadable')))
    signal.addEventListener('abort', () => finish(() => reject(signal.reason)), { once: true })
    worker.postMessage(message)
  })
}

const unzipInWorker = (archive: File, signal: AbortSignal) =>
  askWorker<UnzipReply>(new Worker(new URL('./unzip.worker.ts', import.meta.url), { type: 'module' }), archive, signal)

/**
 * The picked files as a page. A single `.zip` is unpacked; a `.zip` among other files is a download of the page and
 * stays as it is. `webkitRelativePath` is set when a folder was picked.
 */
export async function readPickedFiles(
  picked: readonly File[],
  signal: AbortSignal,
): Promise<{ files: ChosenFile[]; skipped: string[] }> {
  const [first] = picked
  if (first && picked.length === 1 && isZip(first) && !first.webkitRelativePath) {
    const reply = await unzipInWorker(first, signal)
    if (!reply.ok) throw new UnzipError(reply.code, reply.path)
    return reply
  }
  return cleanSiteFiles(picked.map((file) => ({ path: file.webkitRelativePath || file.name, blob: file })))
}

/** Why the picked files could not be read, in Vietnamese. */
export function readErrorMessage(error: unknown): string {
  if (!(error instanceof UnzipError)) return 'Không đọc được file. Hãy chọn lại.'
  const path = error.path ?? ''
  switch (error.code) {
    case 'archive_too_large':
      return 'File zip lớn hơn 100 MB. Trang lớn hãy đưa lên bằng git push từ máy tính.'
    case 'unpacked_too_large':
      return 'File zip giải nén ra hơn 200 MB nên hub không mở. Trang lớn hãy đưa lên bằng git push từ máy tính.'
    case 'too_many_files':
      return `File zip có quá nhiều file: đăng qua hub tối đa ${PUBLISH_MAX_FILES} file.`
    case 'file_too_large':
      return `"${path}" trong file zip lớn hơn 25 MiB.`
    case 'duplicate_path':
      return `File zip có hai file cùng tên "${path}".`
    case 'empty':
      return 'File zip không có file nào dùng được.'
    case 'corrupt':
      return `"${path}" trong file zip bị hỏng: nội dung không khớp với lúc nén. Hãy tải hoặc nén lại file zip rồi chọn lại.`
    case 'unreadable':
      return 'Không mở được file zip: file bị hỏng, có mật khẩu hoặc dùng kiểu nén lạ.'
  }
}
