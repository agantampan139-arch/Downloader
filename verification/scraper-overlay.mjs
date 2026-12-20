import { chromium } from "playwright";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

const base = "http://127.0.0.1:8772";
const settings = await (await fetch(`${base}/api/settings`)).json();
assert.match(settings.output.replaceAll("\\", "/"), /\/target\/bookmark-verification\/downloads$/);
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  const items = [
    {
      id: "instagram_carousel",
      author: "carousel",
      thumbnail: "https://fixture.test/1.svg",
      mediaCount: 3,
    },
    {
      id: "instagram_video",
      author: "video",
      thumbnail: "https://fixture.test/2.svg",
      mediaCount: 1,
    },
  ];
  await page.route("https://fixture.test/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><rect width="480" height="360" fill="#242424"/><circle cx="240" cy="180" r="85" fill="#484848"/></svg>',
    }),
  );
  await page.route("**/api/bookmarks/instagram/read", (route) =>
    route.fulfill({
      json: {
        id: "overlay-list",
        platform: "instagram",
        url: "https://www.instagram.com/fixture/saved/",
        items,
        nextOffset: 50,
        hasMore: false,
      },
    }),
  );
  const media = [1, 2, 3].map((index) => ({
    id: `m${index}`,
    type: index === 2 ? "video" : "image",
    thumbnail: `https://fixture.test/${index}.svg`,
    duration: index === 2 ? 12 : null,
  }));
  let opened;
  await page.route("**/api/bookmarks/instagram/posts/*", (route) => {
    opened = route.request().postDataJSON();
    return route.fulfill({ json: { success: true, jobId: "overlay-analysis", media } });
  });
  let queued;
  await page.route("**/api/bookmarks/instagram/download", (route) => {
    queued = route.request().postDataJSON();
    return route.fulfill({ json: [{ id: "fixture-partial" }, { id: "fixture-whole" }] });
  });
  await page.goto(base);
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="instagram"]').click();
  await page.locator("#scraper-url").fill("https://www.instagram.com/fixture/saved/");
  await page.locator("#scraper-connect").click();
  await page.locator(".bookmark-card").first().waitFor();
  assert.equal(await page.locator("#scraper-select-all").count(), 0);
  assert.equal(await page.locator("#scraper-download").isDisabled(), true);
  const checkboxes = page.locator('.bookmark-card input[type="checkbox"]');
  const open = page.locator(".bookmark-open").first();
  await open.click();
  const dialog = page.locator("#scraper-post-dialog");
  await page.locator("#scraper-post-apply").waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector("#scraper-post-apply").disabled);
  assert.deepEqual(opened, { listingId: "overlay-list" });
  assert.equal(await page.locator('#scraper-post-grid [aria-pressed="true"]').count(), 0);
  assert.equal(await checkboxes.first().isChecked(), false);
  await page.locator("#scraper-post-select-all").click();
  assert.equal(await page.locator('#scraper-post-grid [aria-pressed="true"]').count(), 3);
  await page.locator("#scraper-post-unselect-all").click();
  assert.equal(await page.locator('#scraper-post-grid [aria-pressed="true"]').count(), 0);
  await page.locator('#scraper-post-grid [data-id="m2"]').click();
  await page.screenshot({ path: "verification/artifacts/scraper-overlay-desktop.png" });
  await page.locator("#scraper-post-apply").click();
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await checkboxes.first().evaluate((input) => input.indeterminate), true);
  assert.equal(await page.locator(".bookmark-selection").first().innerText(), "foto 0 + video 1");
  await open.click();
  await page.waitForFunction(() => !document.querySelector("#scraper-post-apply").disabled);
  assert.equal(
    await page.locator('#scraper-post-grid [data-id="m2"]').getAttribute("aria-pressed"),
    "true",
  );
  await page.locator("#scraper-post-select-all").click();
  await page.keyboard.press("Escape");
  assert.equal(await checkboxes.first().evaluate((input) => input.indeterminate), true);
  assert.equal(await open.evaluate((button) => document.activeElement === button), true);
  await checkboxes.nth(1).check();
  assert.equal(await dialog.isVisible(), false);
  await page.locator("#scraper-download").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("antrean"),
  );
  assert.deepEqual(queued.bookmarkIds, ["instagram_video"]);
  assert.deepEqual(queued.mediaSelections, { instagram_carousel: ["m2"] });
  assert.equal(queued.options.audio, "video");
  // Applying all selections changes the right checkbox to checked; clearing all removes it.
  await open.click();
  await page.waitForFunction(() => !document.querySelector("#scraper-post-apply").disabled);
  await page.locator("#scraper-post-select-all").click();
  await page.locator("#scraper-post-apply").click();
  assert.equal(await checkboxes.first().isChecked(), true);
  assert.equal(await checkboxes.first().evaluate((input) => input.indeterminate), false);
  assert.equal(await page.locator(".bookmark-selection").first().innerText(), "foto 2 + video 1");
  await open.click();
  await page.waitForFunction(() => !document.querySelector("#scraper-post-apply").disabled);
  assert.equal(await page.locator('#scraper-post-grid [aria-pressed="true"]').count(), 3);
  await page.locator("#scraper-post-unselect-all").click();
  await page.locator("#scraper-post-apply").click();
  assert.equal(await checkboxes.first().isChecked(), false);
  assert.equal(await checkboxes.first().evaluate((input) => input.indeterminate), false);
  assert.equal(await page.locator(".bookmark-selection").first().innerText(), "foto 0 + video 0");
  await checkboxes.nth(1).uncheck();
  await page.setViewportSize({ width: 390, height: 844 });
  await open.click();
  await page.waitForFunction(() => !document.querySelector("#scraper-post-apply").disabled);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(
    await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
    true,
  );
  await page.screenshot({ path: "verification/artifacts/scraper-overlay-mobile.png" });
  await page.locator("#scraper-post-cancel").click();
  // Closing while extraction is pending must not reopen or modify the dialog.
  let finish;
  await page.route("**/api/bookmarks/instagram/posts/*", async (route) => {
    await new Promise((resolve) => {
      finish = resolve;
    });
    await route.fulfill({ json: { media } });
  });
  await open.click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-post-status").textContent.includes("loading"),
  );
  await page.locator("#scraper-post-close").click();
  const response = page.waitForResponse((url) => url.url().includes("/posts/"));
  finish();
  await response;
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await page.locator("#scraper-download").isDisabled(), true);
  // A v1.0-style handshake must produce an update instruction before requesting Favorites.
  await page.addInitScript(() => {
    window.favoriteRequests = 0;
    window.addEventListener("message", (event) => {
      if (event.data?.type !== "bmz-bridge-request") return;
      if (event.data.action === "favorites") window.favoriteRequests++;
      if (event.data.action === "ping")
        window.postMessage(
          { type: "bmz-bridge-response", id: event.data.id, ok: true },
          location.origin,
        );
    });
  });
  await page.reload();
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="tiktok"]').click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-bridge-status").textContent.includes("versi lama"),
  );
  await page.locator("#scraper-url").fill("https://www.tiktok.com/@fixture_user");
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("memerlukan ekstensi BMZ v1.1"),
  );
  assert.equal(await page.evaluate(() => window.favoriteRequests), 0);
  assert.deepEqual(errors, []);
  const result = {
    defaultUnselected: true,
    imageOpensOverlay: true,
    checkboxSelectsWholePost: true,
    mixedWholeAndPartialDownload: true,
    selectAllAndUnselectAll: true,
    escapeDiscardsDraftAndRestoresFocus: true,
    lateResponseIgnored: true,
    mobileFitsViewport: true,
    oldExtensionGetsUpdateInstruction: true,
    browserErrors: errors,
  };
  await writeFile("verification/results/scraper-overlay.json", JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
