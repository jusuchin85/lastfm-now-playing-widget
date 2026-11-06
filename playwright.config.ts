import { mkdirSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const browsers = ["chromium", "firefox", "webkit"] as const;
const firefoxHome = path.resolve(process.cwd(), "node_modules/.cache/firefox-home");
mkdirSync(firefoxHome, { recursive: true });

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
        ...(browserName === "firefox" && process.platform === "darwin"
          ? {
              launchOptions: {
                env: {
                  ...process.env,
                  HOME: firefoxHome,
                  CFFIXED_USER_HOME: firefoxHome,
                },
              },
            }
          : {}),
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
