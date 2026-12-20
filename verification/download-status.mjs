import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const base = process.env.BMZ_URL || "http://127.0.0.1:8777";
const historyFile = process.env.BMZ_HISTORY || "data/queue.json";
const originalHistory = await readFile(historyFile);
const historyHash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const checks = [];
let loads = 0;
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (request.resourceType() === "document") loads++;
});
// Test-only SSE transport: production uses the existing /api/events stream unchanged.
await page.addInitScript(() => {
  window.EventSource = class extends EventTarget {
    constructor() {
      super();
      window.testQueueStream = this;
    }
  };
});
const job = (id, state, extra = {}) => ({
  id,
  state,
  platform: "tiktok",
  source: "DOWNLOADER",
  author: "owner",
  title: "video.mp4",
  url: "https://www.tiktok.com/@owner/video/123",
  stage: state,
  files: [],
  mediaIds: ["m1"],
  completedMediaIds: [],
  mediaCount: 1,
  progress: 0,
  created: "2026-10-05T01:00:00Z",
  ...extra,
});
async function emit(jobs) {
  await page.evaluate((records) => {
    window.testQueueStream.dispatchEvent(
      new MessageEvent("queue", { data: JSON.stringify(records) }),
    );
  }, jobs);
}
const card = (id) => page.locator(`.download-status-job[data-job-id="${id}"]`);
try {
  await page.goto(base);
  await page.waitForFunction(() => !!window.testQueueStream);
  const stored = JSON.parse(originalHistory);
  const actual = await (await page.request.get(`${base}/api/queue`)).json();
  assert.deepEqual(
    actual.map((j) => j.id),
    stored.map((j) => j.id),
  );
  await page.locator("#url").fill("https://www.instagram.com/p/PRESERVED/");
  await page.route("**/api/analyze", (route) =>
    route.fulfill({
      json: {
        success: true,
        jobId: "selection-fixture",
        post: {
          platform: "instagram",
          author: "owner",
          title: "preserved carousel",
          mediaCount: 2,
        },
        media: [1, 2].map((index) => ({
          id: `m${index}`,
          type: "image",
          thumbnail: "",
          formats: [],
        })),
      },
    }),
  );
  await page.locator("#analyze").click();
  await page.locator("#results").waitFor({ state: "visible" });
  await page.locator(".media-card").first().click();
  const icon = page.getByRole("button", { name: "Download status", exact: true });
  assert.equal(await icon.getAttribute("title"), "Download status");
  const buttonBox = await icon.boundingBox();
  assert.ok(buttonBox.y > 800 && buttonBox.width >= 42 && buttonBox.height <= 48);
  await icon.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#download-status-view").isVisible(), true);
  assert.equal(await page.locator('.view-nav [aria-current="page"]').count(), 0);
  assert.equal(await icon.getAttribute("aria-current"), "page");
  checks.push("DS1: icon and keyboard open Download Status; bottom sidebar and active style");
  assert.equal(loads, 1);
  checks.push("DS2: navigation does not reload or open tabs");
  await page.locator('[data-view="downloader"]').click();
  assert.equal(await page.locator("#url").inputValue(), "https://www.instagram.com/p/PRESERVED/");
  assert.equal(await page.locator("#results").isVisible(), true);
  assert.equal(await page.locator('.media-card[aria-pressed="true"]').count(), 1);
  await icon.focus();
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#download-status-view").isVisible(), true);
  checks.push(
    "DS3: Downloader input, analysis and media selection survive switching; Space opens status",
  );
  await emit([
    job("success", "complete", { files: ["video.mp4"], completedMediaIds: ["m1"] }),
    job("failure", "failed", { error: "network connection interrupted" }),
    job("partial", "failed", {
      platform: "instagram",
      source: "SCRAPER",
      mediaCount: 5,
      mediaIds: ["m1", "m2", "m3", "m4", "m5"],
      completedMediaIds: ["m1", "m2", "m3", "m4"],
      retainPartial: true,
      files: ["bundle.zip", "1.jpg", "2.jpg", "3.jpg", "4.jpg"],
    }),
    job("active", "downloading"),
    job("removed", "complete", {
      source: "BATCHER",
      completedMediaIds: ["m1"],
      bookmarkActionStatus: "COMPLETED",
    }),
    job("unmark-failed", "complete", {
      source: "BATCHER",
      completedMediaIds: ["m1"],
      bookmarkActionStatus: "FAILED",
    }),
    job("paused", "paused"),
    null,
    { id: "broken" },
    job("bad-fields", "failed", {
      files: null,
      title: {},
      error: "java.lang.RuntimeException: internal\n at com.bmz.Queue.run(Queue.java:12)",
    }),
  ]);
  assert.match(await card("success").innerText(), /✓ download completed/);
  checks.push("DS4: completed job");
  assert.match(
    await card("failure").innerText(),
    /! download failed[\s\S]*network connection interrupted/,
  );
  checks.push("DS5: failed job with actual safe reason");
  assert.match(
    await card("partial").innerText(),
    /! partial download[\s\S]*4 \/ 5 completed[\s\S]*1 failed/,
  );
  checks.push("DS6: partial success and failure counts");
  assert.match(await card("active").innerText(), /downloading\.\.\./);
  assert.equal(await card("active").locator("progress").count(), 0);
  assert.equal(await page.locator("#download-manager-badge").innerText(), "1");
  await emit([job("active", "downloading", { progress: 72, speed: "2 MB/s" })]);
  assert.equal(await card("active").locator("progress").getAttribute("value"), "72");
  assert.match(await card("active").innerText(), /72.0%/);
  await emit([job("active", "complete", { completedMediaIds: ["m1"], files: ["video.mp4"] })]);
  assert.match(await card("active").innerText(), /✓ download completed/);
  assert.equal(await page.locator("#download-manager-badge").isVisible(), false);
  checks.push("DS7: live SSE updates, real progress, no synthetic progress, active badge");
  await emit([
    job("removed", "complete", { source: "BATCHER", bookmarkActionStatus: "COMPLETED" }),
    job("unmark-failed", "complete", { source: "BATCHER", bookmarkActionStatus: "FAILED" }),
    job("paused", "paused"),
  ]);
  assert.match(
    await card("removed").innerText(),
    /TikTok · Batcher[\s\S]*✓ download completed[\s\S]*✓ Favorites removed/i,
  );
  checks.push("DS8: download and Unmark success shown separately");
  assert.match(
    await card("unmark-failed").innerText(),
    /✓ download completed[\s\S]*! could not remove from Favorites/,
  );
  assert.doesNotMatch(await card("unmark-failed").innerText(), /download failed/);
  checks.push("DS9: Unmark failure does not change download success");
  assert.match(await card("paused").innerText(), /paused/);
  let resumed = false;
  await page.route("**/api/queue/paused/resume", (route) => {
    resumed = true;
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/queue", (route) => route.fulfill({ json: [job("paused", "queued")] }));
  await card("paused").getByRole("button", { name: "resume" }).click();
  await page.waitForFunction(() =>
    document.querySelector("#downloads-active-list").textContent.includes("waiting..."),
  );
  assert.equal(resumed, true);
  checks.push("existing resume endpoint reused");
  await emit(
    Array.from({ length: 68 }, (_, index) =>
      job(`old-${index}`, "complete", {
        mediaCount: 0,
        mediaIds: [],
        files: ["bundle.zip", "1.jpg", "2.jpg"],
        created: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      }),
    ),
  );
  assert.equal(await page.locator("#downloads-recent-list article").count(), 50);
  assert.equal(
    await page.locator("#downloads-recent-list article").first().getAttribute("data-job-id"),
    "old-67",
  );
  assert.match(await card("old-67").innerText(), /2 media/);
  await card("old-67").locator("summary").click();
  await page.locator("#downloads-more").click();
  assert.equal(await page.locator("#downloads-recent-list article").count(), 68);
  assert.equal(await card("old-67").locator("details").getAttribute("open"), "");
  assert.equal(await page.locator("#history-summary").innerText(), "download history (68)");
  checks.push(
    "DS10: same history source; original IDs, files and history panel retained; newest first and load more",
  );
  await mkdir("verification/artifacts", { recursive: true });
  await emit([
    job("live", "downloading", { progress: 72, speed: "2 MB/s" }),
    job("finished", "complete", {
      platform: "instagram",
      source: "SCRAPER",
      title: "carousel",
      mediaCount: 3,
      completedMediaIds: ["m1", "m2", "m3"],
    }),
    job("partial", "failed", {
      source: "BATCHER",
      mediaCount: 5,
      completedMediaIds: ["m1", "m2", "m3", "m4"],
      retainPartial: true,
      bookmarkActionStatus: "PENDING",
    }),
    job("unmark", "complete", { source: "BATCHER", bookmarkActionStatus: "FAILED" }),
  ]);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: "verification/artifacts/download-status-desktop.png" });
  await page.evaluate(() => window.scrollTo(0, 1000));
  assert.equal((await icon.boundingBox()).y, buttonBox.y);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.equal(await icon.isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: "verification/artifacts/download-status-mobile.png" });
  await emit([]);
  assert.equal(await page.locator("#downloads-empty").isVisible(), true);
  assert.equal(await page.locator("#downloads-active-empty").isVisible(), true);
  assert.equal(await page.locator(".download-status-job").count(), 0);
  await emit([
    null,
    job("unsafe", "failed", {
      files: null,
      error: "java.lang.IllegalStateException: secret\n at com.bmz.Queue.run(Queue.java:1)",
    }),
  ]);
  assert.doesNotMatch(await card("unsafe").innerText(), /java\.lang|secret|Queue.java/);
  assert.equal(loads, 1);
  assert.equal(page.context().pages().length, 1);
  assert.deepEqual(errors, []);
  assert.equal(historyHash(await readFile(historyFile)), historyHash(originalHistory));
  checks.push(
    "responsive, stable sidebar, empty states, corrupt-item isolation, safe error copy, original history unchanged",
  );
  await mkdir("verification/results", { recursive: true });
  await writeFile(
    "verification/results/download-status.json",
    JSON.stringify({ checks, errors }, null, 2),
  );
  console.log(checks.join("\n"));
} finally {
  await browser.close();
}
