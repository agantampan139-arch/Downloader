import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, stat, writeFile } from "node:fs/promises";

const base = process.env.BMZ_URL || "http://127.0.0.1:8765";
const url = process.env.BMZ_TEST_URL || "https://x.com/captainamerica/status/719944021058060289";
const tag = process.env.BMZ_TEST_TAG || "ui-live";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  acceptDownloads: true,
});
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await mkdir("verification/artifacts", { recursive: true });
await mkdir("verification/results", { recursive: true });
try {
  await page.goto(base);
  await page.locator("#url").fill(url);
  await page.locator("#analyze").click();
  await page.locator("#results").waitFor({ state: "visible", timeout: 300000 });
  const mediaCount = await page.locator("#media-grid .media-card").count();
  assert.ok(mediaCount > 0);
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="instagram"]').click();
  await page.locator('[data-view="downloader"]').click();
  assert.equal(await page.locator("#url").inputValue(), url);
  assert.equal(
    await page.locator('#media-grid .media-card[aria-pressed="true"]').count(),
    mediaCount,
  );
  await page.screenshot({
    path: `verification/artifacts/${tag}-results.png`,
    fullPage: true,
  });
  const downloading = page.waitForEvent("download", { timeout: 300000 });
  await page.locator("#download").click();
  await page.locator('[data-view="scraper"]').click();
  const download = await downloading;
  const destination = `verification/artifacts/${download.suggestedFilename()}`;
  await download.saveAs(destination);
  assert.equal(await download.failure(), null);
  const bytes = (await stat(destination)).size;
  assert.ok(bytes > 1000);
  await page.waitForFunction(() =>
    document.querySelector("#download-status").textContent.includes("download ready"),
  );
  await page.locator('[data-view="downloader"]').click();
  assert.equal(await page.locator("#download").isEnabled(), true);
  assert.deepEqual(errors, []);
  const result = {
    mock: false,
    url,
    destination,
    bytes,
    mediaCount,
    downloadCompletedWhileScraperVisible: true,
    browserErrors: errors,
  };
  await writeFile(`verification/results/${tag}-results.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
