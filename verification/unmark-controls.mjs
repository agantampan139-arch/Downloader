import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage();
  await page.route("https://www.instagram.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<main><article><button aria-label="Remove from saved" onclick="this.dataset.clicked=1"><svg aria-label="Remove"></svg></button></article></main>',
    }),
  );
  await page.goto("https://www.instagram.com/p/FIXTURE/");
  await page.addScriptTag({
    content: await readFile(
      "src/main/resources/static/browser-extension/bookmark-actions.js",
      "utf8",
    ),
  });
  const result = await page.evaluate(() =>
    globalThis.bmzRemoveBookmark({ platform: "instagram", url: location.href }),
  );
  assert.equal(result.requested, true);
  assert.equal(await page.locator("button").getAttribute("data-clicked"), "1");
  console.log("PASS nested Instagram saved labels click one physical control");
} finally {
  await browser.close();
}
