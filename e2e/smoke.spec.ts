import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  // Client Supabase simulé : aucune requête ne sort vers un vrai serveur.
  await page.route(/localhost:54321/, (route) => route.fulfill({ status: 401, json: { message: 'mock' } }));
});

test('la page de connexion s’affiche en français, en arabe (rtl) puis en tamasheq (tifinagh)', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Connexion');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

  await page.evaluate(() => localStorage.setItem('kw.lang', 'ar'));
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('تسجيل الدخول');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');

  await page.evaluate(() => localStorage.setItem('kw.lang', 'tmh'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'tmh');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  const family = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(family.startsWith('"Noto Sans Tifinagh"')).toBe(true);
  // La police tifinagh est réellement servie et chargée.
  const loaded = await page.evaluate(async () => {
    const faces = await document.fonts.load("16px 'Noto Sans Tifinagh'", 'ⵜⴰⵎⴰⵌⴰⵇ');
    return faces.length > 0 && document.fonts.check("16px 'Noto Sans Tifinagh'", 'ⵜ');
  });
  expect(loaded).toBe(true);
});
