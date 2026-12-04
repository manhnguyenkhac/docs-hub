import { expect, test } from '@playwright/test'

test('hub shell renders in Vietnamese', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'docs-hub' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi')
})

test('worker API answers through the dev server', async ({ request }) => {
  const res = await request.get('/api/health')
  expect(res.ok()).toBe(true)
  expect(await res.json()).toEqual({ ok: true })
})
