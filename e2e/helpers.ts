import { Locator, Page, expect, request } from '@playwright/test';
import { BACKEND, SEED_POLICY } from './global-setup';

export const AUTH = { Authorization: `Bearer ${process.env.E2E_API_KEY}` };

export function api() {
  return request.newContext({ baseURL: BACKEND, extraHTTPHeaders: AUTH });
}

/** 每个测试开始前把后端策略恢复到已知种子状态(PUT 后轮询 GET 确认生效, 避免后续用例读到旧值) */
export async function resetPolicyToSeed() {
  const ctx = await api();
  const res = await ctx.put('/api/v1/policy', { data: { policy: SEED_POLICY } });
  if (!res.ok()) throw new Error(`reseed failed: ${res.status()} ${await res.text()}`);
  const norm = (s: string) => {
    try {
      return JSON.stringify(JSON.parse(s));
    } catch {
      return s.trim();
    }
  };
  // 等上一测试页面上迟到的 submit PUT 落地(偶发在断言完成后才发出), 确认连续两次读到的都是种子才算完成
  await new Promise((s) => setTimeout(s, 300));
  let stable = 0;
  for (let i = 0; i < 40 && stable < 2; i++) {
    const r = await ctx.get('/api/v1/policy');
    const body = (await r.json()) as { policy: string };
    stable = norm(body.policy) === norm(SEED_POLICY) ? stable + 1 : 0;
    if (stable < 2) await new Promise((s) => setTimeout(s, 100));
  }
  await ctx.dispose();
}

/** 读取后端当前策略 */
export async function getPolicy(): Promise<string> {
  const ctx = await api();
  const res = await ctx.get('/api/v1/policy');
  const body = (await res.json()) as { policy: string };
  await ctx.dispose();
  return body.policy;
}

/** 顶层 fieldset (hosts/groups/acls/ssh/tagOwners/autoApprovers) */
export const fieldset = (page: Page, name: string) =>
  page.locator(`fieldset:has(> legend:text-is("${name}"))`);

/** 字段 label (src/dst/proto/action/users/checkPeriod...), label 文本形如 "src*" */
export const fieldLabel = (root: Locator, name: string) =>
  root.locator('label.label').filter({ hasText: new RegExp(`^${name}`) });

/** column-group 字段: label 后面的 div.flex.gap-2 容器 */
export const columnBox = (root: Locator, name: string) =>
  fieldLabel(root, name).locator(
    'xpath=following-sibling::div[contains(concat(" ",normalize-space(@class)," ")," gap-2 ")][1]',
  );

/** 普通字段 (action/proto/checkPeriod): label 所在整行 */
export const fieldRow = (root: Locator, name: string) => fieldLabel(root, name).locator('xpath=..');

/** column-group 的 picker 触发按钮 (小圆 + 号, mat-icon[fonticon=add]) */
export const pickerTrigger = (box: Locator) => box.locator('button.btn-primary.btn-xs').first();

/** column-group 中的条目 badge (带 close 按钮的 span) */
export const badgeItems = (box: Locator) =>
  box.locator('span.flex.items-center').filter({ hasText: 'close' });
export const closeBtn = (item: Locator) => item.locator('button').filter({ hasText: 'close' });

/** add 圆按钮 (row-group / edit-group 级, mat-icon 是 ligature 文本 "add") */
export const rowAddBtn = (root: Locator) =>
  root.locator('button.btn-circle:not(.btn-xs)').filter({ hasText: 'add' }).last();

/** picker 弹层 (CDK overlay) */
export const overlay = (page: Page) => page.locator('.cdk-overlay-pane').last();
/** picker 左栏分类按钮 */
export const pickerCategory = (page: Page, name: string) =>
  overlay(page)
    .locator('ul.menu')
    .first()
    .locator('li button')
    .filter({ hasText: new RegExp(`^${name}`) });
/** picker 左栏分类的文本列表(用于断言分类集合) */
export const pickerCategories = (page: Page) => overlay(page).locator('ul.menu').first();
/** picker 右栏条目 */
export const pickerItem = (page: Page, text: string) =>
  overlay(page).locator('ul.menu').nth(1).locator('li button').filter({ hasText: text });
/** picker 自定义输入 (Tag/Ip 等带 define 的分类) 与确认 */
export const customInput = (page: Page) => overlay(page).locator('input[placeholder="custom..."]');
export const customAddBtn = (page: Page) => overlay(page).locator('button.btn-ghost');
/** dst picker 端口栏 */
export const portInput = (page: Page) => overlay(page).locator('input[placeholder^="port"]');
export const portPreview = (page: Page) => overlay(page).locator('span.font-mono');
export const portAddBtn = (page: Page) =>
  overlay(page).locator('button.btn-primary').filter({ hasText: 'add' });

export const toastSuccess = (page: Page, text: string | RegExp) =>
  page.locator('.alert-success', { hasText: text });
export const toastError = (page: Page, text: string | RegExp) =>
  page.locator('.alert-error', { hasText: text });
export const checkBtn = (page: Page) =>
  page.locator('button.btn-accent').filter({ hasText: 'check' });

/** 通过 localStorage 注入 apikey 完成登录 */
export async function login(page: Page) {
  await page.addInitScript((key) => {
    localStorage.setItem('__apikey', key);
    localStorage.setItem('__prefix', '');
  }, process.env.E2E_API_KEY!);
}

export const expectVisible = (l: Locator) => expect(l).toBeVisible();

/**
 * 点击 column-group 的 picker 触发, 选分类+条目/自定义;
 * dst(有端口栏)时统一经端口栏 add 确认(端口留空即 :*)。
 */
export async function pickInto(
  page: Page,
  box: Locator,
  actions: { category: string; item?: string; custom?: string; port?: string },
) {
  await pickerTrigger(box).click();
  await expectVisible(overlay(page));
  await pickerCategory(page, actions.category).click();
  if (actions.item) {
    await pickerItem(page, actions.item).click();
  }
  if (actions.custom) {
    await customInput(page).fill(actions.custom);
    await customAddBtn(page).click();
  }
  if (
    await portInput(page)
      .isVisible()
      .catch(() => false)
  ) {
    if (actions.port !== undefined) {
      await portInput(page).fill(actions.port);
    }
    await portAddBtn(page).click();
  }
}
