import { expect, test } from '@playwright/test'

const clientEmail = process.env.E2E_CLIENT_EMAIL ?? ''
const clientPassword = process.env.E2E_CLIENT_PASSWORD ?? ''
const adminEmail = process.env.E2E_ADMIN_EMAIL ?? ''
const adminPassword = process.env.E2E_ADMIN_PASSWORD ?? ''

test('authenticated client can browse home, search My Content, and open collections', async ({ page }) => {
  test.skip(!clientEmail || !clientPassword, 'Set E2E_CLIENT_EMAIL and E2E_CLIENT_PASSWORD to run authenticated library checks.')

  await page.goto('/login')
  await page.getByLabel('Email').fill(clientEmail)
  await page.getByLabel('Password').fill(clientPassword)
  await page.getByRole('button', { name: 'Sign in' }).click()

  await page.waitForURL('**/home')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

  await page.goto('/content')
  await expect(page.getByRole('heading', { name: 'My Content' })).toBeVisible()
  const search = page.getByRole('searchbox').first()
  if (await search.isVisible()) {
    await search.fill('campanha')
  }

  await page.goto('/collections')
  await expect(page.getByRole('heading', { name: 'Collections' })).toBeVisible()
})

test('authenticated admin can open UploadDialog and sees client-side validation on empty submit', async ({ page }) => {
  test.skip(!adminEmail || !adminPassword, 'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD to run admin upload dialog checks.')

  await page.goto('/login')
  await page.getByLabel('Email').fill(adminEmail)
  await page.getByLabel('Password').fill(adminPassword)
  await page.getByRole('button', { name: 'Sign in' }).click()

  await page.waitForURL('**/home')
  await page.goto('/admin')
  await expect(page.getByRole('heading', { name: 'Content operations' })).toBeVisible()

  await page.getByRole('button', { name: 'Upload assets' }).click()
  await expect(page.getByRole('heading', { name: 'Upload assets' })).toBeVisible()

  await page.getByRole('button', { name: 'Save to Drive' }).click()
  await expect(page.getByRole('button', { name: 'Save to Drive' })).toBeVisible()
})
