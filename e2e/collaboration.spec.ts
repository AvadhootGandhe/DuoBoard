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

test.beforeEach(async ({ page }, testInfo) => {
  // Keep the first-run tour from covering the board in tests that aren't about it.
  if (testInfo.title.includes("tour")) return;
  await page.addInitScript(() => localStorage.setItem("duoboard:tour-done", "1"));
});

test("first-run tour walks to the share step and reacts when a friend joins", async ({ browser, page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /create.*board/i }).click();
  await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]{22}$/);

  const tour = page.getByRole("dialog", { name: /pick a tool/i });
  await expect(tour).toBeVisible();
  for (let i = 0; i < 4; i += 1) await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("dialog", { name: /invite a friend/i })).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();

  const guestContext = await browser.newContext();
  const guestPage = await guestContext.newPage();
  await guestPage.goto(page.url());
  await expect(page.getByRole("dialog", { name: /it works/i })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.reload();
  await expect(page.locator(".board-status")).toContainText(/connected/i);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await guestContext.close();
});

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
  const prompt = secondTab.getByRole("alertdialog", { name: /already open in another tab/i });
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: /switch to this tab/i }).click();
  await expect(secondTab.locator(".board-status")).toContainText(/connected/i);
  await expect(page.getByRole("alertdialog", { name: /moved to another tab/i })).toBeVisible();
  await secondTab.close();
});

test("a new tab can take over a seat that is already open or recently closed", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /create.*board/i }).click();
  await expect(page.locator(".board-status")).toContainText(/connected/i);

  // Second tab in the same browser joins as the other participant.
  const friendTab = await page.context().newPage();
  await friendTab.goto(page.url());
  await expect(friendTab.locator(".board-status")).toContainText(/connected/i);

  // Third tab: board is full, but this browser already holds a seat, so offer to switch.
  const thirdTab = await page.context().newPage();
  await thirdTab.goto(page.url());
  const prompt = thirdTab.getByRole("alertdialog", { name: /already open in another tab/i });
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: /switch to this tab/i }).click();
  await expect(thirdTab.locator(".board-status")).toContainText(/connected/i);
  await expect(friendTab.getByRole("alertdialog", { name: /moved to another tab/i })).toBeVisible();

  // The displaced tab can take it back.
  await friendTab.getByRole("button", { name: /switch to this tab/i }).click();
  await expect(friendTab.locator(".board-status")).toContainText(/connected/i);
  await expect(thirdTab.getByRole("alertdialog", { name: /moved to another tab/i })).toBeVisible();

  // Closing the active tab and opening a new one works immediately, with no 90 second wait.
  await friendTab.close();
  const fourthTab = await page.context().newPage();
  await fourthTab.goto(page.url());
  await fourthTab.getByRole("button", { name: /switch to this tab/i }).click();
  await expect(fourthTab.locator(".board-status")).toContainText(/connected/i);
});

test("my finished stroke stays visible while the slow server confirms it", async ({ browser, page }) => {
  let serverDelayMs = 0;
  await page.routeWebSocket(/\/ws\//, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (serverDelayMs > 0) setTimeout(() => ws.send(message), serverDelayMs);
      else ws.send(message);
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: /create.*board/i }).click();
  await expect(page.locator(".board-status")).toContainText(/connected/i);
  const guestContext = await browser.newContext();
  const guestPage = await guestContext.newPage();
  await guestPage.goto(page.url());
  await expect(guestPage.locator(".board-status")).toContainText(/connected/i);

  const bounds = await page.locator(".canvas-stage").boundingBox();
  if (!bounds) throw new Error("Board canvas is not visible");
  const y = Math.round(bounds.y + 150);
  const startX = Math.round(bounds.x + 120);
  const endX = Math.round(bounds.x + 320);
  const sampleX = Math.round((startX + endX) / 2 - bounds.x);
  const sampleY = y - bounds.y;

  serverDelayMs = 1500; // everything the server sends back to the drawer is now slow
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(endX, y, { steps: 8 });
  await page.mouse.up();

  // Right after release the server has not echoed anything yet, but my stroke must already be there.
  expect(await canvasAlpha(page, sampleX, sampleY)).toBeGreaterThan(0);
  await page.waitForTimeout(600);
  expect(await canvasAlpha(page, sampleX, sampleY)).toBeGreaterThan(0);

  // The friend still receives it, and mine stays after the confirmation arrives.
  await expect.poll(() => canvasAlpha(guestPage, sampleX, sampleY)).toBeGreaterThan(0);
  serverDelayMs = 0;
  await page.waitForTimeout(2200);
  expect(await canvasAlpha(page, sampleX, sampleY)).toBeGreaterThan(0);
  await guestContext.close();
});

for (const tool of ["Rectangle", "Line", "Circle"]) {
  test(`${tool} shapes stay on the board for me and my friend`, async ({ browser, page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /create.*board/i }).click();
    await expect(page.locator(".board-status")).toContainText(/connected/i);
    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage();
    await guestPage.goto(page.url());
    await expect(guestPage.locator(".board-status")).toContainText(/connected/i);

    await page.getByRole("button", { name: new RegExp(tool) }).click();
    const bounds = await page.locator(".canvas-stage").boundingBox();
    if (!bounds) throw new Error("Board canvas is not visible");
    const x1 = bounds.x + 150, y1 = bounds.y + 150, x2 = bounds.x + 330, y2 = bounds.y + 270;
    await page.mouse.move(x1, y1);
    await page.mouse.down();
    await page.mouse.move(x2, y2, { steps: 10 });
    await page.mouse.up();

    // A pixel that lies on the outline of each shape.
    const sample = tool === "Line" ? { x: (x1 + x2) / 2 - bounds.x, y: (y1 + y2) / 2 - bounds.y }
      : tool === "Rectangle" ? { x: (x1 + x2) / 2 - bounds.x, y: y1 - bounds.y }
        : { x: x1 - bounds.x + Math.hypot(x2 - x1, y2 - y1), y: y1 - bounds.y };
    await expect.poll(() => canvasAlpha(guestPage, sample.x, sample.y)).toBeGreaterThan(0);
    await page.waitForTimeout(1000); // long enough for the server to confirm or reject it
    expect(await canvasAlpha(page, sample.x, sample.y)).toBeGreaterThan(0);
    expect(await canvasAlpha(guestPage, sample.x, sample.y)).toBeGreaterThan(0);
    await expect(page.locator(".board-error")).toHaveCount(0);
    await guestContext.close();
  });
}
