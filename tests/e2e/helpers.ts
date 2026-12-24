import { expect, type Page, type Locator } from "@playwright/test";

/** Opens a page and hides the Next.js dev badge, which sits over content. */
export async function open(page: Page, path: string) {
  await page.goto(path, { waitUntil: "networkidle" });
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  // Measure with the real web font (Geist), not the system fallback, which is
  // much wider on Linux CI runners (DejaVu Sans) than anything users see.
  await page.evaluate(() => document.fonts.ready);
}

export const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 640;

/** The page must never scroll sideways. */
export async function expectNoHorizontalScroll(page: Page) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, "page is wider than the screen").toBeLessThanOrEqual(clientWidth);
}

/** A scroll container must fit its content without a sideways scroll. */
export async function expectFitsWithoutScroll(el: Locator) {
  const { scrollWidth, clientWidth } = await el.evaluate((n) => ({ scrollWidth: n.scrollWidth, clientWidth: n.clientWidth }));
  expect(scrollWidth, "content is cut off and needs a sideways scroll").toBeLessThanOrEqual(clientWidth + 1);
}

/** Words that were split across lines inside the element's text, e.g. "Ezre|al". */
export async function splitWords(el: Locator): Promise<string[]> {
  return el.evaluate((node) => {
    const split: string[] = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const text = t.textContent ?? "";
      for (const m of text.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(t, m.index);
        range.setEnd(t, m.index + m[0].length);
        const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
        if (tops.size > 1) split.push(m[0]);
      }
    }
    return split;
  });
}

/** Number of distinct rows the elements are laid out in (by vertical center, so mixed sizes count as one row). */
export async function rowCount(items: Locator): Promise<number> {
  const centers = await items.evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return Math.round((r.top + r.bottom) / 2);
    }),
  );
  return new Set(centers).size;
}
