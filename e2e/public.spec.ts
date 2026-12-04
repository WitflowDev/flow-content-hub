import { expect, test } from '@playwright/test'

test('the landing page presents the Content Day', async ({ page }) => {
  const availabilityRequests: string[] = []
  await page.route('**/api/content-day/availability*', async (route) => {
    availabilityRequests.push(route.request().url())
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ configured: false, busy: [] }),
    })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('New content.')
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible()

  // Below-the-fold feature images use lazy loading and async decoding.
  await expect(page.locator('.feature-visual img').first()).toHaveAttribute('loading', 'lazy')
  await expect(page.locator('.feature-visual img').first()).toHaveAttribute('decoding', 'async')

  // Availability is deferred until the booking calendar approaches the viewport.
  expect(availabilityRequests).toHaveLength(0)

  // Clicking the interactive preview facade mounts the interactive HubPreview.
  const launch = page.getByRole('button', { name: 'Explore interactive preview' })
  if (await launch.isVisible()) {
    await launch.click()
  }
  await expect(page.getByRole('navigation', { name: 'Preview navigation' })).toBeVisible()

  await page.locator('#agenda').scrollIntoViewIfNeeded()
  await expect.poll(() => availabilityRequests.length).toBeGreaterThan(0)
})

test('the login page asks for the library', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible()
  await expect(page.getByLabel('Email')).toBeVisible()
  await expect(page.getByLabel('Password')).toBeVisible()
})

test('a share link that cannot be opened says so', async ({ page }) => {
  await page.goto('/share/not-a-real-share-link')
  await expect(page.getByRole('heading', { name: 'This link is not available.' })).toBeVisible()
  await expect(page.getByText('The collection may have been removed, or this link has expired.')).toBeVisible()
})
