import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.PORT || 4321);
const baseURL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e/spec',
  timeout: 30_000,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // ACL 测试共享同一个 headscale 后端状态, 必须串行
  workers: 1,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    viewport: { width: 1440, height: 900 },
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node e2e/serve.js',
    url: `${baseURL}/dashboard/`,
    reuseExistingServer: true,
    stdout: 'pipe',
  },
  globalSetup: './e2e/global-setup.ts',
});
