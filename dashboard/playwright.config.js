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
  ],
  use: {
    locale: "pt-BR",
    launchOptions: {
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    },
  },
});
