// What sync.js shows on the page: a small notice when it decided something for the user, and a plain screen while a
// restore is written. DOM APIs only, inside a shadow root with inline styles, so the page's CSS and CSP do not matter.

/**
 * replaced: the other device's newer data is used. kept: this device's. newer: a reload would use the other's. reset:
 * asks whose data this is, because the hub has reset the page since. large, unsupported: the data cannot be copied, so
 * from now on only this device has it.
 */
export type NoticeKind = 'replaced' | 'kept' | 'newer' | 'failed' | 'reset' | 'large' | 'unsupported'

const TEXTS: Record<NoticeKind, string> = {
  replaced:
    'Hai thiết bị cùng sửa dữ liệu. Trang dùng bản mới hơn của thiết bị khác; bản của máy này được giữ trong lịch sử.',
  kept: 'Hai thiết bị cùng sửa dữ liệu. Trang dùng bản mới hơn của máy này; bản của thiết bị khác được giữ trong lịch sử.',
  newer: 'Thiết bị khác có dữ liệu mới hơn. Tải lại trang để dùng bản đó; bản của máy này được giữ trong lịch sử.',
  failed: 'Chưa lấy được dữ liệu mới hơn từ thiết bị khác. Dữ liệu trên máy này vẫn còn nguyên.',
  reset:
    'Trang này đã được đặt lại trên hub (đổi khách hàng hoặc tạo lại trang). Dữ liệu trên máy này có từ trước đó và ' +
    'chưa được đồng bộ. Giữ cho trang hiện tại, hay xoá khỏi máy này?',
  large: 'Dữ liệu của trang đã quá 20 MB nên thay đổi mới không được sao lưu và đồng bộ. Dữ liệu vẫn còn trên máy này.',
  unsupported:
    'Trang có dữ liệu mà hub không sao chép được, nên thay đổi mới không được sao lưu và đồng bộ. Dữ liệu vẫn còn ' +
    'trên máy này.',
}

/** Time for a screen reader to notice the empty status region before its text arrives. */
const ANNOUNCE_DELAY_MS = 100

const HOST_STYLE =
  'all:initial!important;display:block!important;position:fixed!important;z-index:2147483647!important;' +
  'left:0!important;right:0!important;bottom:0!important;pointer-events:none!important'
const BOX_STYLE =
  'box-sizing:border-box;max-width:28rem;margin:12px auto;padding:12px 16px 4px;width:calc(100% - 24px);' +
  'border-radius:12px;background:#1f2937;color:#fff;font:15px/1.45 system-ui,sans-serif;pointer-events:auto;' +
  'margin-bottom:calc(12px + env(safe-area-inset-bottom,0px))'
const ACTION_STYLE =
  'display:inline-flex;align-items:center;min-height:44px;margin:0 20px 0 0;padding:0;border:0;background:none;' +
  'color:#93c5fd;font:inherit;font-weight:600;text-decoration:underline;cursor:pointer'

function element<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, style: string, text = '') {
  const node = doc.createElement(tag)
  node.style.cssText = style
  node.textContent = text
  return node
}

function button(doc: Document, text: string, onClick: () => void): HTMLButtonElement {
  const node = element(doc, 'button', ACTION_STYLE, text)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

const hosts = new WeakSet<EventTarget>()

/** True for what this file shows. An event inside a shadow root reaches the window with the host as its target. */
export const isNotice = (target: EventTarget | null): boolean => target !== null && hosts.has(target)

/** Outside <body>, which apps replace or fill themselves. */
function mount(doc: Document, hostStyle: string, role: string): { host: HTMLElement; box: HTMLElement } {
  const host = element(doc, 'div', hostStyle)
  hosts.add(host)
  const box = element(doc, 'div', BOX_STYLE)
  box.setAttribute('role', role)
  box.lang = 'vi'
  host.attachShadow({ mode: 'open' }).append(box)
  doc.documentElement.append(host)
  return { host, box }
}

export interface NoticeActions {
  reload(kind: NoticeKind): void
  /** The answer to `reset`; closing the notice gives none. */
  answerReset(keep: boolean): void
}

/** Returns a function that shows one notice at a time; a new one replaces the one before. */
export function createNotices(
  win: Window,
  { reload, answerReset }: NoticeActions,
): (kind: NoticeKind, hubPage: string | null) => void {
  const doc = win.document
  let shown: HTMLElement | undefined
  return (kind, hubPage) => {
    shown?.remove()
    const { host, box } = mount(doc, HOST_STYLE, 'status')
    shown = host
    win.setTimeout(() => {
      box.append(element(doc, 'p', 'margin:0', TEXTS[kind]))
      if (kind === 'newer' || kind === 'failed') box.append(button(doc, 'Tải lại trang', () => reload(kind)))
      if (kind === 'reset') {
        const answer = (keep: boolean) => {
          host.remove()
          answerReset(keep)
        }
        // Nobody else may have this data: one wrong tap must not delete it.
        const erase = button(doc, 'Xoá khỏi máy này', () => {
          if (erase.dataset.sure) return answer(false)
          erase.dataset.sure = '1'
          erase.textContent = 'Chạm lần nữa để xoá hẳn'
        })
        box.append(
          button(doc, 'Giữ dữ liệu', () => answer(true)),
          erase,
        )
      }
      if (hubPage) {
        const link = element(doc, 'a', ACTION_STYLE, 'Xem trên hub')
        link.href = hubPage
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        box.append(link)
      }
      box.append(button(doc, kind === 'reset' ? 'Để sau' : 'Đóng', () => host.remove()))
    }, ANNOUNCE_DELAY_MS)
  }
}

const SCREEN_TEXTS = {
  writing: 'Đang lấy dữ liệu mới từ thiết bị khác…',
  blocked: 'Đang chờ để ghi dữ liệu mới. Hãy đóng các tab khác của trang này.',
  failed: 'Chưa ghi được dữ liệu vào máy này. Hãy đóng các tab khác của trang này rồi thử lại.',
}

let screen: HTMLElement | undefined

/**
 * Shown instead of the app while a restore is written; a new state replaces the one before. `giveUp`: the way into the
 * app when it fails again and again.
 */
export function showRestoreScreen(
  win: Window,
  state: keyof typeof SCREEN_TEXTS = 'writing',
  retry?: () => void,
  giveUp?: () => void,
): void {
  screen?.remove()
  const { host, box } = mount(win.document, `${HOST_STYLE};top:40%!important`, retry ? 'alert' : 'status')
  screen = host
  box.append(element(win.document, 'p', 'margin:0 0 8px', SCREEN_TEXTS[state]))
  if (retry) box.append(button(win.document, 'Thử lại', retry))
  if (giveUp) box.append(button(win.document, 'Mở trang, không đồng bộ lần này', giveUp))
}
