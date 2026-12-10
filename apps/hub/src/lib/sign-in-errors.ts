import { ApiError } from './api'

// Vietnamese text for the `?error=` codes the GitHub callback sends back to /login, and for a failed start.

const CALLBACK_MESSAGES: Record<string, string> = {
  not_owner: 'Tài khoản GitHub này không có quyền truy cập docs-hub.',
  access_denied: 'Bạn đã huỷ đăng nhập trên GitHub.',
  state_not_found: 'Phiên đăng nhập đã hết hạn. Vui lòng thử lại.',
  state_mismatch: 'Phiên đăng nhập đã hết hạn. Vui lòng thử lại.',
  please_restart_the_process: 'Phiên đăng nhập đã hết hạn. Vui lòng thử lại.',
  invalid_callback_request: 'Phiên đăng nhập đã hết hạn. Vui lòng thử lại.',
}

export function callbackErrorMessage(code: string): string {
  return CALLBACK_MESSAGES[code] ?? 'Đăng nhập không thành công. Vui lòng thử lại.'
}

export function startErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 503) return 'Máy chủ chưa được cấu hình đăng nhập.'
    if (error.status === 429) return 'Bạn thử đăng nhập quá nhanh. Vui lòng đợi vài giây rồi thử lại.'
  }
  return 'Không bắt đầu được đăng nhập. Vui lòng thử lại.'
}
