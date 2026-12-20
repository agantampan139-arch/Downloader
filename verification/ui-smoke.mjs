/* global scraperState, renderScraper */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const base = process.env.BMZ_URL || "http://127.0.0.1:8765";
const browser = await chromium.launch({ channel: "chrome", headless: true });
await mkdir("verification/artifacts", { recursive: true });
await mkdir("verification/results", { recursive: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  reducedMotion: "reduce",
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const checks = [];
// Queue fixtures must not be overwritten by the real isolated server's empty SSE queue.
await page.route("**/api/events", (route) =>
  route.fulfill({ contentType: "text/event-stream", body: "" }),
);
let documentLoads = 0;
page.on("request", (request) => {
  if (request.resourceType() === "document") documentLoads += 1;
});

try {
  await page.goto(base);
  await page.waitForFunction(() => document.querySelector("#output").value.length > 0);
  assert.equal(await page.locator("#analyze").isDisabled(), true);
  assert.equal(
    await page.locator("body").evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(5, 5, 5)",
  );
  assert.equal(await page.locator("#results").isVisible(), false);
  assert.equal(await page.locator("#downloader-view").isVisible(), true);
  assert.equal(await page.locator("#scraper-view").isVisible(), false);
  assert.equal(await page.locator('[data-view="downloader"]').getAttribute("aria-current"), "page");
  assert.equal((await page.locator(".sidebar").boundingBox()).width, 220);
  assert.equal(await page.locator(".view-nav button").count(), 3);
  assert.equal(
    await page.evaluate(() => {
      const ids = Array.from(document.querySelectorAll("[id]"), (element) => element.id);
      return new Set(ids).size === ids.length;
    }),
    true,
  );
  await page.screenshot({ path: "verification/artifacts/desktop-empty.png", fullPage: true });
  checks.push("actual localhost loads; dark palette; empty/analyze-disabled state");
  await page.locator("#url").fill("https://evil.example/media");
  assert.equal(await page.locator("#analyze").isDisabled(), true);
  assert.match(await page.locator("#status").innerText(), /valid/);
  checks.push("unsupported host rejected inline");
  await page.locator('[data-view="scraper"]').focus();
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#scraper-view").isVisible(), true);
  assert.equal(await page.locator("#downloader-view").isVisible(), false);
  assert.equal(await page.locator("#scraper-prompt").isVisible(), true);
  assert.equal(await page.locator('[data-scraper-platform][aria-pressed="true"]').count(), 0);
  await page.screenshot({
    path: "verification/artifacts/desktop-scraper-empty.png",
    fullPage: true,
  });
  for (const platform of ["x", "instagram", "tiktok"]) {
    await page.locator(`[data-scraper-platform="${platform}"]`).click();
    assert.equal(await page.locator('[data-scraper-platform][aria-pressed="true"]').count(), 1);
    assert.equal(
      (await page.locator("#scraper-connection-state").textContent()).includes("Not connected"),
      true,
    );
    assert.equal(await page.locator("#scraper-results").isVisible(), false);
  }
  assert.equal(await page.locator("#scraper-url").count(), 0);
  assert.equal(await page.locator("#scraper-connect").isDisabled(), true);
  await page.locator("#scraper-open-settings").click();
  assert.equal(await page.locator("#settings-view").isVisible(), true);
  await page.locator('[data-view="downloader"]').focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#url").inputValue(), "https://evil.example/media");
  assert.match(await page.locator("#status").innerText(), /valid/);
  await page.locator('[data-view="scraper"]').click();
  assert.equal(
    await page.locator('[data-scraper-platform="tiktok"]').getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await page.locator("#scraper-url").count(), 0);
  await page.screenshot({
    path: "verification/artifacts/desktop-scraper-disconnected.png",
    fullPage: true,
  });
  await page.locator('[data-view="downloader"]').click();
  checks.push(
    "default Downloader; unique IDs; 220px sidebar; keyboard navigation without reload; source input and session errors; state preserved",
  );

  // Only this browser test intercepts extraction. Production contains no fixture mode.
  const fixture = {
    success: true,
    jobId: "ui-fixture",
    post: {
      platform: "instagram",
      author: "ui_test_fixture",
      title: "mock extractor: mixed carousel",
      mediaCount: 3,
    },
    media: Array.from({ length: 3 }, (_, i) => ({
      id: `media_${i + 1}`,
      type: i === 2 ? "video" : "image",
      thumbnail: "",
      width: 1080,
      height: 1080,
      duration: i === 2 ? 18 : null,
      formats: [
        { id: "best", label: "best quality (automatic)" },
        { id: "test-format", label: "1080p source / test fixture" },
      ],
    })),
  };
  await page.route("**/api/analyze", (route) => route.fulfill({ json: fixture }));
  await page.locator("#url").fill("https://www.instagram.com/p/ABC/");
  assert.equal(await page.locator("#analyze").isEnabled(), true);
  await page.locator("#analyze").click();
  await page.locator("#results").waitFor({ state: "visible" });
  assert.equal(await page.locator('.media-card[aria-pressed="true"]').count(), 3);
  await page.locator("#unselect-all").click();
  assert.equal(await page.locator("#download").isDisabled(), true);
  await page.locator(".media-card").first().focus();
  await page.keyboard.press("Space");
  assert.equal(await page.locator('.media-card[aria-pressed="true"]').count(), 1);
  await page.locator("#select-all").click();
  assert.equal(await page.locator("#selected-count").innerText(), "3 selected");
  await page.locator(".format-label select").last().selectOption("test-format");
  let received;
  await page.route("**/api/download?async=true", (route) => {
    received = route.request().postDataJSON();
    return route.fulfill({ json: { id: "ui-only-download" } });
  });
  await page.locator("#download").click();
  await page.waitForFunction(() =>
    document.querySelector("#download-status").textContent.includes("antrean"),
  );
  assert.equal(received.mediaIds.length, 3);
  assert.equal(received.options.formats.media_3, "test-format");
  assert.equal(received.options.formats.media_1, "best");
  checks.push(
    "mocked carousel selection, keyboard toggle, select/unselect, per-item formats, queue request",
  );
  const downloaderSnapshot = await page.locator("#downloader-view").evaluate((view) => ({
    input: view.querySelector("#url").value,
    results: view.querySelector("#results").innerHTML,
    format: Array.from(view.querySelectorAll(".format-label select")).at(-1).value,
    status: view.querySelector("#download-status").textContent,
  }));
  await page.locator('[data-view="scraper"]').click();
  // Only browser tests intercept these requests; production uses the real bookmark API.
  await page.locator('[data-scraper-platform="instagram"]').click();
  const emptyListing = {
    id: "listing-ui",
    platform: "instagram",
    url: "https://www.instagram.com/fixture_user/saved/",
    items: [],
    nextOffset: 50,
    hasMore: false,
  };
  let finishRead;
  await page.route("**/api/accounts/instagram/bookmarks", async (route) => {
    await new Promise((resolve) => {
      finishRead = resolve;
    });
    await route.fulfill({
      json: { listing: emptyListing, context: { username: "owner", contextId: "fixture-context" } },
    });
  });
  await page.route("**/api/scraper/status/instagram", (route) =>
    route.fulfill({ json: { platform: "instagram", state: "CONNECTED", sessionAvailable: true } }),
  );
  await page.evaluate(() => {
    scraperState.platforms.instagram.importedSession = true;
    scraperState.platforms.instagram.connectionState = "CONNECTED";
    renderScraper();
  });
  await page.locator("#scraper-connect").click();
  assert.equal(await page.locator("#scraper-loading").isVisible(), true);
  assert.equal(await page.locator("#scraper-connect").isDisabled(), true);
  assert.equal(await page.locator("#scraper-results").isVisible(), false);
  finishRead();
  await page.locator("#scraper-results").waitFor({ state: "visible" });
  assert.equal(
    (await page.locator("#scraper-connection-state").textContent()).includes("Connected"),
    true,
  );
  assert.equal(await page.locator("#scraper-connect").innerText(), "refresh bookmarks");
  assert.equal(await page.locator("#scraper-found").innerText(), "0 bookmarks with media found");
  assert.equal(await page.locator("#scraper-download").isDisabled(), true);
  const bookmarks = [
    { id: "bookmark-carousel", author: "fixture_carousel", thumbnail: "", mediaCount: 5 },
    { id: "bookmark-video", author: "fixture_video", thumbnail: "", mediaCount: 1 },
  ];
  await page.route("**/api/accounts/instagram/bookmarks", (route) =>
    route.fulfill({
      json: {
        listing: { ...emptyListing, items: bookmarks },
        context: { username: "owner", contextId: "fixture-context" },
      },
    }),
  );
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(
    () => document.querySelectorAll("#scraper-media-grid .media-card").length === 2,
  );
  assert.equal(await page.locator("#scraper-media-grid .media-card").count(), 2);
  assert.equal(await page.locator("#scraper-found").innerText(), "2 bookmarks with media found");
  assert.equal(await page.locator("#scraper-selected-count").innerText(), "0 posts selected");
  assert.equal(await page.locator("#scraper-select-all").count(), 0);
  const wholePost = page.locator('#scraper-media-grid input[type="checkbox"]');
  await wholePost.first().focus();
  await page.keyboard.press("Space");
  assert.equal(await wholePost.first().isChecked(), true);
  assert.equal(await page.locator("#scraper-download").innerText(), "↓ download selected (1)");
  await wholePost.nth(1).check();
  assert.equal(await page.locator("#scraper-selected-count").innerText(), "2 posts selected");
  await wholePost.first().uncheck();
  await wholePost.nth(1).uncheck();
  assert.equal(await page.locator("#scraper-download").isDisabled(), true);
  await wholePost.first().check();
  await page.locator('[data-scraper-platform="x"]').click();
  await page.locator('[data-scraper-platform="instagram"]').click();
  assert.equal(await page.locator("#scraper-selected-count").innerText(), "1 posts selected");
  let bookmarkDownload;
  await page.route("**/api/bookmarks/instagram/download", (route) => {
    bookmarkDownload = route.request().postDataJSON();
    return route.fulfill({ json: [{ id: "bookmark-only-download" }] });
  });
  await page.locator("#scraper-download").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("antrean"),
  );
  assert.deepEqual(bookmarkDownload.bookmarkIds, ["bookmark-carousel"]);
  assert.equal(bookmarkDownload.listingId, "listing-ui");
  assert.equal(bookmarkDownload.options.audio, "video");
  await page.screenshot({
    path: "verification/artifacts/desktop-scraper-fixture.png",
    fullPage: true,
  });
  await page.locator('[data-view="downloader"]').click();
  assert.deepEqual(
    await page.locator("#downloader-view").evaluate((view) => ({
      input: view.querySelector("#url").value,
      results: view.querySelector("#results").innerHTML,
      format: Array.from(view.querySelectorAll(".format-label select")).at(-1).value,
      status: view.querySelector("#download-status").textContent,
    })),
    downloaderSnapshot,
  );
  // Run the existing downloader selection updater while scraper cards are mounted.
  await page.evaluate("updateSelection()");
  assert.equal(await page.locator("#scraper-media-grid input:checked").count(), 1);
  assert.equal(await page.locator("#scraper-media-grid .bookmark-open").first().isEnabled(), true);
  checks.push(
    "mocked bookmark API loading, empty and results; one carousel = one card; separate selections; selected bookmark queue request; downloader DOM and formats unchanged",
  );
  await page.screenshot({
    path: "verification/artifacts/desktop-fixture-results.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await page.screenshot({
    path: "verification/artifacts/mobile-fixture-results.png",
    fullPage: true,
  });
  checks.push("390px responsive view has no horizontal overflow");
  await page.locator('[data-view="scraper"]').click();
  assert.equal(
    await page.locator(".sidebar").evaluate((sidebar) => getComputedStyle(sidebar).position),
    "static",
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
  );
  await page.screenshot({
    path: "verification/artifacts/mobile-scraper-fixture.png",
    fullPage: true,
  });
  await page.locator('[data-view="downloader"]').click();
  for (const width of [320, 699, 700, 1024, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      true,
    );
    assert.equal(
      await page.locator(".sidebar").evaluate((sidebar) => getComputedStyle(sidebar).position),
      width < 700 ? "static" : "fixed",
    );
  }
  checks.push(
    "responsive sidebar/topbar at 320, 390, 699, 700, 1024 and 1920px; no horizontal overflow",
  );
  await page.route("**/api/analyze", (route) =>
    route.fulfill({ status: 422, json: { message: "login required", action: "import cookies" } }),
  );
  await page.locator("#analyze").click();
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("login required"),
  );
  assert.match(await page.locator("#status").innerText(), /import cookies/);
  checks.push("extractor failure produces inline error plus action");
  let dialogs = 0;
  page.on("dialog", async (dialog) => {
    dialogs += 1;
    await dialog.dismiss();
  });
  await page.route("**/api/analyze", (route) =>
    route.fulfill({
      status: 422,
      json: {
        code: "NO_CLEAN_SOURCE",
        message: "clean TikTok source is not available for this post.",
        action: "try another post or update the extractor",
      },
    }),
  );
  await page.locator("#analyze").click();
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("clean TikTok source"),
  );
  assert.match(
    await page.locator("#status").innerText(),
    /clean TikTok source is not available for this post\./,
  );
  assert.equal(dialogs, 0);
  checks.push("NO_CLEAN_SOURCE appears in existing inline status with no popup");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText("https://www.instagram.com/p/ABC/"));
  await page.locator("#url").fill("");
  await page.locator("#paste").click();
  await page.waitForFunction(() => document.querySelector("#url").value.includes("/p/ABC/"));
  assert.equal(await page.locator("#analyze").isEnabled(), true);
  await page.locator("#batch-details > summary").click();
  await page
    .locator("#batch")
    .fill("https://www.instagram.com/p/ABC/\nhttps://x.com/test/status/123");
  await page.locator("#options-details > summary").click();
  await page.locator("#template").fill("{platform}_{postid}_{index}");
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-view="downloader"]').click();
  assert.equal(await page.locator("#batch-details").getAttribute("open"), "");
  assert.equal(await page.locator("#options-details").getAttribute("open"), "");
  assert.equal(await page.locator("#template").inputValue(), "{platform}_{postid}_{index}");
  let batchRequest;
  const historyJob = {
    id: "test-history",
    state: "complete",
    stage: "complete",
    title: "test history fixture",
    url: "https://www.instagram.com/p/ABC/",
    files: ["fixture.jpg"],
  };
  await page.route("**/api/queue", (route) => {
    if (route.request().method() === "POST") {
      batchRequest = route.request().postDataJSON();
      return route.fulfill({ json: [{ id: "batch-test-1" }, { id: "batch-test-2" }] });
    }
    return route.fulfill({ json: [historyJob] });
  });
  await page.locator("#queue-batch").click();
  await page.locator("#history-details").waitFor({ state: "visible" });
  assert.equal(batchRequest.urls.length, 2);
  assert.equal(batchRequest.options.template, "{platform}_{postid}_{index}");
  assert.equal(await page.locator("#batch").inputValue(), "");
  await page.locator("#history-summary").click();
  assert.equal(
    await page.locator("#history-list .file-link").getAttribute("href"),
    "/api/files/test-history/0",
  );
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-view="downloader"]').click();
  assert.equal(await page.locator("#history-details").getAttribute("open"), "");
  let settingsRequest;
  await page.route("**/api/settings", (route) => {
    settingsRequest = route.request().postDataJSON();
    return route.fulfill({ json: settingsRequest });
  });
  await page.locator("#concurrency").fill("3");
  await page.locator("#save-settings").click();
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("saved"));
  assert.equal(settingsRequest.concurrency, 3);
  checks.push(
    "clipboard paste; batch queue request; options save; history file link; open disclosures and option values survive navigation (mutations intercepted)",
  );
  assert.equal(documentLoads, 1);
  checks.push("all view and platform switches keep a single document load");
  assert.deepEqual(errors, []);
  const report = { base, checks, browserErrors: errors, fixtureResultsAreNotLiveDownloads: true };
  await writeFile("verification/results/ui-results.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await context.close();
  await browser.close();
}
