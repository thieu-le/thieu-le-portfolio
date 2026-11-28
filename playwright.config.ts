import { defineConfig } from "@playwright/test";

// Mobile UI regression tests (tests/e2e). The site runs against a local
// stand-in for Supabase and Data Dragon (tests/e2e/mock-server.mjs), so the
// tests need no keys or network access. Run with `npm run test:ui`.
const MOCK = "http://127.0.0.1:4010";
const PORT = 3100;

const phone = { isMobile: true, hasTouch: true, deviceScaleFactor: 1 };

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "phone-375", use: { ...phone, viewport: { width: 375, height: 667 } } },
    { name: "phone-390", use: { ...phone, viewport: { width: 390, height: 844 } } },
    { name: "tablet-768", use: { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1 } },
  ],
  webServer: [
    {
      command: "node tests/e2e/mock-server.mjs",
      url: `${MOCK}/health`,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx next dev -p ${PORT}`,
      url: `http://127.0.0.1:${PORT}/otp`,
      timeout: 180_000,
      reuseExistingServer: !process.env.CI,
      env: { SUPABASE_URL: MOCK, OTP_DDRAGON_URL: `${MOCK}/dd`, NEXT_TELEMETRY_DISABLED: "1" },
    },
  ],
});
