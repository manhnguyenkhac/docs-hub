// Invented sample app for the sync specs (e2e/sync-*.spec.ts): keeps data in localStorage and IndexedDB (3 stores,
// version 2). With ?restless=1 it behaves as badly towards a restore as a real app can: it rewrites its data whenever it
// starts, and while it is left it empties localStorage and saves the old data it still holds in memory. With ?wipe=1 it
// deletes every database of the page when it starts, also those it does not know.
const statusEl = document.getElementById('status')
const noteEl = document.getElementById('note')
const saveEl = document.getElementById('save')

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function openDb() {
  const req = indexedDB.open('sample-app', 2)
  req.onupgradeneeded = () => {
    const db = req.result
    if (!db.objectStoreNames.contains('files')) {
      db.createObjectStore('files', { keyPath: 'id' }).createIndex('bySavedAt', 'savedAt')
    }
    if (!db.objectStoreNames.contains('log')) db.createObjectStore('log', { autoIncrement: true })
    if (!db.objectStoreNames.contains('byDate')) db.createObjectStore('byDate')
  }
  return request(req)
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

async function seed(db) {
  localStorage.setItem('sample:init', '1')
  localStorage.setItem('sample:note', 'Xin chào, đồng bộ!')
  localStorage.setItem('sample:settings', JSON.stringify({ theme: 'tối', fontSize: 16 }))
  const tx = db.transaction(['files', 'log', 'byDate'], 'readwrite')
  tx.objectStore('files').put({
    id: 'photo',
    blob: new Blob([new Uint8Array(PNG_SIGNATURE)], { type: 'image/png' }),
    savedAt: new Date(Date.UTC(2026, 11, 7, 1, 2, 3, 456)),
    bytes: new Uint8Array([0, 1, 127, 128, 255]),
    tags: new Set(['ảnh', 'mẫu']),
    size: new Map([
      ['w', 1],
      ['h', 1],
    ]),
  })
  tx.objectStore('log').add({ at: new Date(Date.UTC(2026, 11, 7)), text: 'Khởi tạo' })
  tx.objectStore('byDate').put('Ngày đầu năm', new Date(Date.UTC(2026, 0, 1)))
  await done(tx)
}

async function main() {
  if (new URLSearchParams(location.search).has('wipe')) {
    for (const { name } of await indexedDB.databases()) await request(indexedDB.deleteDatabase(name))
  }
  const db = await openDb()
  if (localStorage.getItem('sample:init') !== '1') await seed(db)
  noteEl.value = localStorage.getItem('sample:note') ?? ''
  saveEl.addEventListener('click', async () => {
    const text = noteEl.value
    localStorage.setItem('sample:note', text)
    const tx = db.transaction('files', 'readwrite')
    tx.objectStore('files').put({
      id: 'note',
      blob: new Blob([text], { type: 'text/plain;charset=utf-8' }),
      savedAt: new Date(),
    })
    await done(tx)
    statusEl.textContent = 'Đã lưu'
  })
  if (new URLSearchParams(location.search).has('restless')) {
    localStorage.setItem('sample:opened', String(Date.now()))
    const tx = db.transaction('log', 'readwrite')
    tx.objectStore('log').add({ at: new Date(), text: 'Mở trang' })
    await done(tx)
    const memory = { ...localStorage }
    const saveAll = () => {
      localStorage.clear()
      Object.assign(localStorage, memory)
    }
    addEventListener('beforeunload', saveAll)
    addEventListener('pagehide', saveAll)
    addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveAll()
    })
  }
  statusEl.textContent = 'Sẵn sàng'
}

main().catch((error) => {
  statusEl.textContent = `Lỗi: ${error}`
})
