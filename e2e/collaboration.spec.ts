import { expect, test, type Page } from "@playwright/test";

async function canvasAlpha(page: Page, x: number, y: number): Promise<number> {
  return page.locator(".drawing-layer").evaluate((element, point) => {
    const canvas = element as HTMLCanvasElement;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas 2D context is unavailable");
    return context.getImageData(
      Math.round(point.x * window.devicePixelRatio),
      Math.round(point.y * window.devicePixelRatio),
      1,
      1
    ).data[3] ?? 0;
  }, { x, y });
}

test("two people join a board and receive a live stroke", async ({ browser, page }) => {
  await page.goto("/");
  const createBoard = page.getByRole("button", { name: /create.*board/i });
  await createBoard.focus();
  await createBoard.press("Enter");
  await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]{22}$/);

  const guestContext = await browser.newContext();
  const guestPage = await guestContext.newPage();
  await guestPage.goto(page.url());
  await expect(page.locator(".board-status")).toContainText(/connected/i);
  await expect(guestPage.locator(".board-status")).toContainText(/connected/i);

  const stage = page.locator(".canvas-stage");
  const bounds = await stage.boundingBox();
  if (!bounds) throw new Error("Board canvas is not visible");
  const y = Math.round(bounds.y + 120);
  const startX = Math.round(bounds.x + 120);
  const endX = Math.round(bounds.x + 300);
  const sampleX = Math.round((startX + endX) / 2 - bounds.x);
  const sampleY = y - bounds.y;

  await page.mouse.move(startX, y);
  await expect(guestPage.locator(".remote-cursor")).toBeVisible();
  await page.mouse.down();
  await page.mouse.move(endX, y, { steps: 8 });
  await expect.poll(() => canvasAlpha(guestPage, sampleX, sampleY)).toBeGreaterThan(0);
  await page.mouse.up();

  await guestContext.close();
});

test("saves offline strokes locally and syncs them after reconnecting", async ({ browser, page }) => {
  await page.goto("/");
  const createBoard = page.getByRole("button", { name: /create.*board/i });
  await createBoard.focus();
  await createBoard.press("Enter");
  await expect(page.locator(".board-status")).toContainText(/connected/i);

  const guestContext = await browser.newContext();
  const guestPage = await guestContext.newPage();
  await guestPage.goto(page.url());
  await expect(guestPage.locator(".board-status")).toContainText(/connected/i);
  const bounds = await page.locator(".canvas-stage").boundingBox();
  if (!bounds) throw new Error("Board canvas is not visible");
  const y = Math.round(bounds.y + 120);
  const startX = Math.round(bounds.x + 120);
  const endX = Math.round(bounds.x + 300);
  const sampleX = Math.round((startX + endX) / 2 - bounds.x);
  const sampleY = y - bounds.y;

  await page.context().setOffline(true);
  await expect(page.locator(".board-status")).toContainText(/connection lost/i);
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(endX, y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator(".offline-strokes")).toHaveText("1 offline stroke saved");
  await expect.poll(() => canvasAlpha(page, sampleX, sampleY)).toBeGreaterThan(0);
  expect(await canvasAlpha(guestPage, sampleX, sampleY)).toBe(0);

  await page.context().setOffline(false);
  await expect.poll(() => canvasAlpha(guestPage, sampleX, sampleY)).toBeGreaterThan(0);
  await expect(page.locator(".offline-strokes")).toHaveCount(0);
  await guestContext.close();
});

test("prevents a duplicated browser tab from reusing a participant seat", async ({ page }) => {
  await page.goto("/");
  const createBoard = page.getByRole("button", { name: /create.*board/i });
  await createBoard.focus();
  await createBoard.press("Enter");
  await expect(page.locator(".board-status")).toContainText(/connected/i);
  expect(await page.evaluate(() => sessionStorage.length)).toBeGreaterThan(0);

  const sessionStorageSnapshot = await page.evaluate(() =>
    Array.from({ length: sessionStorage.length }, (_, index) => {
      const key = sessionStorage.key(index);
      return key === null ? null : [key, sessionStorage.getItem(key)];
    }).filter((entry): entry is [string, string] => entry !== null)
  );
  const secondTab = await page.context().newPage();
  await secondTab.addInitScript((items) => {
    for (const [key, value] of items) sessionStorage.setItem(key, value);
  }, sessionStorageSnapshot);
  await secondTab.goto(page.url());
  await expect(secondTab.locator(".board-error")).toContainText(/another copy of this tab/i);
  await secondTab.close();
});
