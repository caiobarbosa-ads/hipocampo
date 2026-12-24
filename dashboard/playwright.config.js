import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  timeout: 45000,
  // SwiftShader scenes share CPU resources; serialize visual checks for stable timing.
  workers: 1,
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    {
      name: "firefox-app",
      testMatch: "**/app.spec.js",
      use: { browserName: "firefox", launchOptions: { args: [] } },
    },
    {
      name: "webkit-app",
      testMatch: "**/app.spec.js",
      use: { browserName: "webkit", launchOptions: { args: [] } },
    },
  ],
  use: {
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: {
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    },
  },
});
