import { type BackupQuestion, readBackup } from './backup-file'

// Unpacking, hashing and reading 20 MB takes long enough to freeze the screen on a phone.
self.onmessage = async (event: MessageEvent<BackupQuestion>) => {
  self.postMessage(await readBackup(event.data))
}
