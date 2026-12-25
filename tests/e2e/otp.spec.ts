import { expect, test } from "@playwright/test";
import { expectFitsWithoutScroll, expectNoHorizontalScroll, isPhone, open, rowCount, splitWords } from "./helpers";

test.describe("One-Trick Stats directory", () => {
  test("fits the screen and filters by search and lane", async ({ page }) => {
    await open(page, "/otp");
    await expectNoHorizontalScroll(page);

    const rows = page.locator(".otp-directory tbody .otp-link-row");
    await expect(rows.first()).toBeVisible();
    const total = await rows.count();
    expect(total).toBeGreaterThan(10);

    await page.getByRole("textbox", { name: "Search champions" }).fill("nunu");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Nunu & Willump");
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(rows).toHaveCount(total);

    await page.getByRole("group", { name: "Lane" }).getByRole("button", { name: "Jungle" }).click();
    await expect(page).toHaveURL(/lane=jungle/);
    await expectNoHorizontalScroll(page);
  });

  test("champion names are not split mid-word", async ({ page }) => {
    await open(page, "/otp");
    for (const link of await page.locator(".otp-directory .otp-row-link").all()) {
      expect(await splitWords(link)).toEqual([]);
    }
  });

  test("a row opens the champion page", async ({ page }) => {
    await open(page, "/otp");
    await page.getByRole("link", { name: "Kog'Maw" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Kog'Maw" })).toBeVisible();
  });
});

test.describe("One-Trick Stats champion page", () => {
  test("fits the screen", async ({ page }) => {
    await open(page, "/otp/nunu?vs=kogmaw");
    await expectNoHorizontalScroll(page);
  });

  test("matchup table shows full opponent names and every stat column", async ({ page }) => {
    await open(page, "/otp/nunu");
    const table = page.getByRole("region", { name: "Opponent statistics" });
    await expect(table).toBeVisible();
    await expectFitsWithoutScroll(table);
    for (const link of await table.locator(".otp-row-link").all()) {
      expect(await splitWords(link), "opponent name broken across lines").toEqual([]);
    }
  });

  test("tapping an opponent shows the matchup detail", async ({ page }) => {
    await open(page, "/otp/nunu");
    await page.getByRole("region", { name: "Opponent statistics" }).getByRole("link", { name: "Zed" }).click();
    await expect(page).toHaveURL(/vs=zed/);
    const panel = page.locator("#matchup-detail");
    await expect(panel.getByRole("heading", { name: "Nunu & Willump vs Zed" })).toBeVisible();
    // Below 70rem the panel sits under the table, so the page scrolls to it.
    await expect(panel).toBeInViewport({ ratio: 0.1 });
  });

  test("power spikes show a curve and a readable table", async ({ page }) => {
    await open(page, "/otp/ahri");
    const section = page.locator("section", { has: page.locator("#power-spikes") });
    await expect(section.getByRole("img", { name: /win chance along each build/i })).toBeVisible();
    await expect(section.locator(".otp-spike-legend > span")).toHaveCount(4);
    await expect(section.getByRole("row", { name: /all builds/i })).toBeVisible();
    // All three item windows are visible without a sideways scroll.
    await expectFitsWithoutScroll(section.locator(".overflow-x-auto"));
    await expect(section.getByRole("columnheader", { name: "3+ items" })).toBeVisible();
    await expect(section.getByText("-0.0%")).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test("matchup stats sit in even rows", async ({ page }) => {
    await open(page, "/otp/nunu?vs=kogmaw");
    const metrics = page.locator("#matchup-detail .otp-metric");
    await expect(metrics).toHaveCount(5);
    // Five tiles: 3 + 2, never a lone tile on a third row.
    expect(await rowCount(metrics)).toBe(2);
  });

  test("setup cards keep each build on one line", async ({ page }) => {
    await open(page, "/otp/nunu");
    const setup = page.locator("section[aria-labelledby='usual-setup']");
    const build = setup.locator(".otp-card").filter({ hasText: "Core build" });
    expect(await rowCount(build.locator("div.justify-between").first().locator(".otp-item"))).toBe(1);
    const runes = setup.locator(".otp-card").filter({ hasText: "Runes" });
    // The six rune icons of the top page stay on one row.
    expect(await rowCount(runes.locator("div.justify-between").first().locator("img"))).toBe(1);
  });

  test("players table shows games and win rate without scrolling sideways", async ({ page }) => {
    await open(page, "/otp/nunu");
    const scroller = page.locator(".overflow-x-auto", { has: page.getByRole("columnheader", { name: "Player" }) });
    await expect(scroller).toBeVisible();
    await expectFitsWithoutScroll(scroller);
    const winRate = await scroller.getByRole("columnheader", { name: "Win rate" }).boundingBox();
    const box = await scroller.boundingBox();
    expect(winRate!.x + winRate!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
    if (isPhone(page)) {
      // Rank moves under the player's name.
      await expect(scroller.getByRole("columnheader", { name: "Rank" })).toBeHidden();
      await expect(scroller.locator("tbody th").first()).toContainText(/LP/);
    }
  });

  test("region and lane links keep working", async ({ page }) => {
    await open(page, "/otp/nunu?vs=kogmaw");
    await page.getByRole("navigation", { name: "Regions" }).getByRole("link", { name: /^KR/ }).click();
    await expect(page).toHaveURL(/region=na,euw/);
    await expect(page).toHaveURL(/vs=kogmaw/);
    await expectNoHorizontalScroll(page);
  });
});
