// Real browsers against a running installation (no mocks): E2E_URL=https://panel.example npx playwright test -c playwright.e2e.config.js
// The CI points it at the production stack behind Caddy's HTTPS (.github/workflows/ci.yml).
import { defineConfig, devices } from "@playwright/test";
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

export default defineConfig({
  testDir: "./e2e",
  timeout: 90000,
  // One installation is shared by every test: run them one at a time.
  workers: 1,
  reporter: "list",
  use: {
    baseURL: process.env.E2E_URL,
    // Caddy's local certificate authority is trusted by curl and Node in the CI, not by these browsers.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: desktop } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: desktop } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: desktop } },
    { name: "phone-android", use: { ...devices["Pixel 7"], viewport: phone } },
    { name: "phone-iphone", use: { ...devices["iPhone 15"], viewport: phone } },
  ],
});
