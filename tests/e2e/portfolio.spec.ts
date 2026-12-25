import { expect, test } from "@playwright/test";
import { expectNoHorizontalScroll, isPhone, open } from "./helpers";

test.describe("Portfolio home", () => {
  test("never scrolls sideways, even before sections animate in", async ({ page }) => {
    await open(page, "/");
    await expectNoHorizontalScroll(page);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(1200);
    await expectNoHorizontalScroll(page);
  });

  test("hero heading starts below the fixed navigation", async ({ page }) => {
    await open(page, "/");
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toBeVisible();
    await page.waitForTimeout(900); // entrance animation
    const nav = await page.locator("nav").first().boundingBox();
    const h1 = await heading.boundingBox();
    expect(h1!.y).toBeGreaterThanOrEqual(nav!.y + nav!.height);
  });

  test("mobile menu is readable and navigates", async ({ page }) => {
    test.skip(!isPhone(page), "the menu button only shows on phones");
    await open(page, "/");
    const toggle = page.getByRole("button", { name: "Toggle menu" });
    const menu = page.locator("#mobile-menu");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Closed: collapsed, and its links can't be reached by keyboard or screen readers.
    await expect(menu).toHaveAttribute("inert", "");
    expect((await menu.boundingBox())?.height ?? 0).toBeLessThan(1);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(menu).not.toHaveAttribute("inert");
    await expect(menu.getByRole("link", { name: "Contact" })).toBeInViewport();
    // The open menu needs a solid background so the hero text doesn't show through.
    const bg = await page.locator("nav").first().evaluate((n) => getComputedStyle(n).backgroundColor);
    expect(bg).not.toBe("rgba(0, 0, 0, 0)");

    await menu.getByRole("link", { name: "Contact" }).click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#contact")).toBeInViewport({ ratio: 0.1 });
  });

  test("resume is reachable on every screen", async ({ page }) => {
    await open(page, "/");
    await page.locator("#resume").scrollIntoViewIfNeeded();
    if (isPhone(page)) {
      // Phone browsers show a blank box for PDFs in an iframe.
      await expect(page.getByTitle("Resume PDF Viewer")).toBeHidden();
      await expect(page.getByTestId("resume-mobile-link")).toBeVisible();
      await expect(page.getByTestId("resume-mobile-link")).toHaveAttribute("href", "/resume.pdf");
    } else {
      await expect(page.getByTitle("Resume PDF Viewer")).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "Download Resume" })).toBeVisible();
  });
});
