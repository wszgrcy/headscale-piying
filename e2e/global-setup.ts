import { request, expect } from '@playwright/test';

/**
 * 全局准备:
 * 1. 检查 headscale 后端可用 (HEADSCALE_API, 默认 http://127.0.0.1:8080)
 * 2. 校验 API key (E2E_API_KEY 环境变量; CI 中由 workflow 创建并注入)
 * 3. 保证用户 alice 存在
 *
 * API key 同时用于: 浏览器 localStorage 登录 + 测试内 request context 直接调 REST 核对。
 */
export const BACKEND = process.env.HEADSCALE_API || 'http://127.0.0.1:8080';

export const SEED_POLICY = JSON.stringify({
  acls: [{ action: 'accept', src: ['*'], dst: ['*:*'] }],
  tagOwners: { 'tag:test': ['alice@'] },
});

export default async function globalSetup() {
  const apiKey = process.env.E2E_API_KEY;
  if (!apiKey) {
    throw new Error('E2E_API_KEY is not set (point it at a headscale apikey)');
  }

  const ctx = await request.newContext({
    baseURL: BACKEND,
    extraHTTPHeaders: { Authorization: `Bearer ${apiKey}` },
  });

  const health = await ctx.get('/api/v1/health');
  expect(health.status(), 'headscale backend not reachable').toBeLessThan(300);

  // 保证 alice/bob 存在 (已存在时创建会 4xx, 忽略); bob 用于「改选成员/多用户」类用例
  for (const name of ['alice', 'bob']) {
    await ctx.post('/api/v1/user', { data: { name } }).catch(() => undefined);
  }

  // 种子策略, 保证测试从已知状态开始
  const put = await ctx.put('/api/v1/policy', { data: { policy: SEED_POLICY } });
  expect(put.status(), `seed policy failed: ${await put.text()}`).toBe(200);

  await ctx.dispose();
}
