import { unzipBlob } from './unzip'

// One archive per worker: inflating a few megabytes takes long enough to freeze the form on a phone.
self.onmessage = async (event: MessageEvent<Blob>) => {
  self.postMessage(await unzipBlob(event.data))
}
