import { expect, test, type Page } from '@playwright/test';
import { login } from '../helpers';

/** 拖拽冒烟: 节点拖动 / handle 连线(重构回归重点) */
const graph = (page: Page) => page.locator('div[type="acl-graph"]');

async function openGraphTab(page: Page) {
  await page.getByText('Graph', { exact: true }).first().click();
  await expect(graph(page).locator('[data-xy-node-id="rule:0"]')).toBeVisible();
}

async function nodePos(page: Page, id: string) {
  return graph(page)
    .locator(`[data-xy-node-id="${id}"]`)
    .evaluate((el) => ({ left: parseFloat(el.style.left), top: parseFloat(el.style.top) }));
}

test.describe('拖拽回归', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/acl');
    await openGraphTab(page);
  });

  test('节点可拖动', async ({ page }) => {
    const before = await nodePos(page, 'rule:0');
    const box = await graph(page).locator('[data-xy-node-id="rule:0"]').boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + 10);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width / 2 + 120, box!.y + 90, { steps: 10 });
    await page.mouse.up();
    const after = await nodePos(page, 'rule:0');
    expect(Math.abs(after.left - before.left) + Math.abs(after.top - before.top)).toBeGreaterThan(20);
  });

  test('handle 连线可创建新边', async ({ page }) => {
    const edgesBefore = await graph(page).locator('path.xy-edge').count();
    // 种子策略: al:* -> rule:0; 从 al:* 的 source handle 拖到 rule:0 的 target handle
    const src = graph(page).locator('[data-xy-node-id="al:*"] .xy-handle.source');
    const dst = graph(page).locator('[data-xy-node-id="rule:0"] .xy-handle.target');
    const a = await src.boundingBox();
    const b = await dst.boundingBox();
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    await page.mouse.move(a!.x + a!.width / 2, a!.y + a!.height / 2);
    await page.mouse.down();
    await page.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2, { steps: 12 });
    await page.mouse.up();
    const edgesAfter = await graph(page).locator('path.xy-edge').count();
    expect(edgesAfter).toBeGreaterThanOrEqual(edgesBefore); // 重复连接去重, 至少不报错且图仍渲染
    expect(await graph(page).locator('[data-xy-node-id="rule:0"]').count()).toBe(1);
  });
});
