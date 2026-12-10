import { expect, type Page, test } from '@playwright/test'

// Owner sign-in screens (T2.2). The hub API is mocked with page.route: CI has no GitHub App secrets, and the Worker
// side of the flow is covered by apps/hub/worker/auth/*.test.ts.

const OWNER = { name: 'Chủ sở hữu', image: null }
const GITHUB_URL = 'https://github.com/login/oauth/authorize?client_id=Iv-e2e&state=e2e-state'

async function mockMe(page: Page, signedIn: () => boolean) {
  await page.route('**/api/me', (route) =>
    signedIn()
      ? route.fulfill({ json: OWNER })
      : route.fulfill({ status: 401, json: { error: { code: 'unauthorized', message: 'Sign-in required' } } }),
  )
}

test('signed out: the home page sends the owner to the login screen', async ({ page }) => {
  await mockMe(page, () => false)
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { name: 'docs-hub' })).toBeVisible()
  const button = page.getByRole('button', { name: 'Đăng nhập bằng GitHub' })
  await expect(button).toBeVisible()
  expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
})

test('the button starts the GitHub sign-in', async ({ page }) => {
  await mockMe(page, () => false)
  let body: unknown
  await page.route('**/api/auth/sign-in/social', async (route) => {
    body = route.request().postDataJSON()
    await route.fulfill({ json: { url: GITHUB_URL, redirect: true } })
  })
  await page.route('https://github.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>GitHub</title><p>GitHub</p>' }),
  )
  await page.goto('/login')
  await page.getByRole('button', { name: 'Đăng nhập bằng GitHub' }).click()
  await page.waitForURL(GITHUB_URL)
  expect(body).toStrictEqual({ provider: 'github', callbackURL: '/', errorCallbackURL: '/login' })
})

test('explains why a sign-in was refused', async ({ page }) => {
  await mockMe(page, () => false)
  await page.goto('/login?error=not_owner')
  await expect(page.getByRole('alert')).toHaveText('Tài khoản GitHub này không có quyền truy cập docs-hub.')
  await page.goto('/login?error=access_denied')
  await expect(page.getByRole('alert')).toHaveText('Bạn đã huỷ đăng nhập trên GitHub.')
  await page.goto('/login?error=something_else')
  await expect(page.getByRole('alert')).toHaveText('Đăng nhập không thành công. Vui lòng thử lại.')
  // An invalid code shows nothing; the live region itself stays in the page so later messages are announced.
  await page.goto('/login?error=%3Cscript%3E')
  await expect(page.getByRole('button', { name: 'Đăng nhập bằng GitHub' })).toBeVisible()
  await expect(page.getByRole('alert')).toBeEmpty()
})

test('tells the owner when the sign-in cannot start', async ({ page }) => {
  await mockMe(page, () => false)
  await page.route('**/api/auth/sign-in/social', (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: 'auth_not_configured', message: 'Sign-in is not configured' } },
    }),
  )
  await page.goto('/login')
  const button = page.getByRole('button', { name: 'Đăng nhập bằng GitHub' })
  const before = await button.boundingBox()
  await button.click()
  await expect(page.getByRole('alert')).toHaveText('Máy chủ chưa được cấu hình đăng nhập.')
  // The message appears below the button in reserved space: nothing moves.
  expect((await button.boundingBox())?.y).toBe(before?.y)
  await expect(page.getByRole('button', { name: 'Đăng nhập bằng GitHub' })).toBeEnabled()
})

test('signed in: the home page shows the catalog, and the owner can sign out', async ({ page }) => {
  let signedIn = true
  await mockMe(page, () => signedIn)
  await page.route('**/api/pages', (route) => route.fulfill({ json: { pages: [] } }))
  const signOutMethods: string[] = []
  await page.route('**/api/auth/sign-out', async (route) => {
    signOutMethods.push(route.request().method())
    signedIn = false
    await route.fulfill({ json: { success: true } })
  })

  await page.goto('/login')
  await expect(page).toHaveURL(/\/$/)
  // The catalog replaced the greeting (T2.7).
  await expect(page.getByRole('heading', { name: 'Danh mục' })).toBeVisible()
  const signOut = page.getByRole('button', { name: 'Đăng xuất' })
  expect((await signOut.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await signOut.click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('button', { name: 'Đăng nhập bằng GitHub' })).toBeVisible()
  expect(signOutMethods).toStrictEqual(['POST'])
})

test('follows the system light or dark setting', async ({ page }) => {
  await mockMe(page, () => false)
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'docs-hub' })).toBeVisible()
  const light = await background()
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await background()).not.toBe(light)
})
