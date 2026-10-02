import { defineConfig } from "@playwright/test";

const browsers = ["chromium", "firefox", "webkit"] as const;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  workers: 2,
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
  },
  projects: browsers.flatMap((browserName) =>
    [320, 600].map((width) => ({
      name: `${browserName}-${width}`,
      use: {
        browserName,
        viewport: { width, height: 960 },
      },
    })),
  ),
  webServer: {
    command: "node --import tsx tests/serve-fixture.ts",
    url: "http://127.0.0.1:3100/health",
    reuseExistingServer: false,
    timeout: 30_000,
    env: { NODE_ENV: "test" },
  },
});
