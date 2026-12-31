import { expect, test } from '@playwright/test';

/** 登录页与路由守卫: 未登录(无 localStorage key)访问受保护页必须被重定向到 /login;
 * 用真实表单 + 真 apikey 登录成功后跳到 /user */

test('未登录访问 /acl 被守卫重定向到 /login', async ({ page }) => {
  await page.goto('/dashboard/acl');
  await expect(page).toHaveURL(/\/login/);
});

test('登录页表单用真 apikey 登录成功跳转 /user', async ({ page }) => {
  await page.goto('/dashboard/login');
  await expect(page.locator('input[type=password]')).toBeVisible();
  await page.locator('input[type=password]').fill(process.env.E2E_API_KEY!);
  await page.locator('input[type=submit]').click();
  await expect(page).toHaveURL(/\/user/, { timeout: 10_000 });
  // key 已存入 localStorage(守卫放行)
  const key = await page.evaluate(() => localStorage.getItem('__apikey'));
  expect(key).toBe(process.env.E2E_API_KEY);
});
