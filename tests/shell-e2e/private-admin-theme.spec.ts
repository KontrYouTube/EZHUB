import { expect, test } from '@playwright/test';

test('the admin theme persists before login without an API mutation', async ({ page }) => {
  const mutations: string[] = [];
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    if (request.method() !== 'GET') mutations.push(request.method());
    await route.fulfill({ json: { required: false } });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Вход в панель управления' })).toBeVisible();
  const theme = page.getByRole('button', { name: /тем[ау]/i });
  await expect(theme).toBeVisible();
  const before = await page.locator('html').getAttribute('data-ezhub-theme');
  await theme.click();
  await expect(page.locator('html')).not.toHaveAttribute('data-ezhub-theme', before ?? '');
  const after = await page.locator('html').getAttribute('data-ezhub-theme');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ezhub-theme', after!);
  expect(mutations).toEqual([]);
});
