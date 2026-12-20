import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";

const root = resolve("src/main/resources/static");
const server = createServer(async (req, res) => {
  const file = resolve(root, `.${req.url === "/" ? "/index.html" : req.url}`);
  if (!file.startsWith(root + "/") && !file.startsWith(root + "\\")) {
    res.writeHead(403).end();
    return;
  }
  try {
    res.setHeader(
      "Content-Type",
      { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(file)] ||
        "text/plain",
    );
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const platforms = ["x", "instagram", "tiktok"];
const reads = [];
const mutations = [];
const errors = [];
let connected = true;
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => {
  window.EventSource = class extends EventTarget {};
});
await page.route("**/api/**", async (route) => {
  const req = route.request(),
    path = new URL(req.url()).pathname;
  let json = {};
  if (req.method() === "POST") mutations.push(path);
  if (path === "/api/health") json = { dependencies: [], cookies: {} };
  else if (path === "/api/settings") json = { concurrency: 2 };
  else if (path === "/api/queue" || path === "/api/accounts") json = [];
  else if (path === "/api/profile") json = { profile: { username: "fixture" } };
  else if (path === "/api/bookmarks") {
    await new Promise((done) => setTimeout(done, 100));
    json = platforms.map((platform) => ({ platform, importedSession: connected, url: "" }));
  } else if (path === "/api/sessions")
    json = Object.fromEntries(platforms.map((p) => [p, { stayLogin: true }]));
  else if (path.includes("/scraper/status/"))
    json = { platform: path.split("/").at(-1), state: connected ? "CONNECTED" : "DISCONNECTED" };
  else if (/\/accounts\/(x|instagram|tiktok)\/bookmarks$/.test(path)) {
    reads.push(path);
    assert.equal(req.postDataJSON().offset, 0);
    await new Promise((done) => setTimeout(done, 70));
    json = {
      context: { contextId: "fixture", username: "owner" },
      listing: { id: "fixture", url: "", items: [], hasMore: false },
    };
  }
  await route.fulfill({ json });
});
try {
  await page.goto(base);
  await page.locator('[data-view="batcher"]').click();
  await page.locator('[data-batcher-platform="x"]').click();
  await page.waitForFunction(() => !document.querySelector("#batcher-results").hidden);
  assert.equal(reads.length, 1, "platform selection must load without pressing Load");
  for (let i = 0; i < 5; i++) await page.locator('[data-batcher-platform="x"]').click();
  assert.equal(reads.length, 1);
  await page.reload();
  await page.waitForFunction(() => !document.querySelector("#batcher-view").hidden);
  assert.equal(
    await page.locator('[data-batcher-platform="x"]').getAttribute("aria-pressed"),
    "true",
  );
  await page.locator('[data-view="batcher"]').click();
  await page.locator('[data-batcher-platform="instagram"]').click();
  await page.waitForFunction(() => document.querySelector("#batcher-results").hidden === false);
  await page.reload();
  await page.waitForFunction(() => !document.querySelector("#batcher-view").hidden);
  assert.equal(
    await page.locator('[data-batcher-platform="instagram"]').getAttribute("aria-pressed"),
    "true",
  );
  for (const view of ["settings", "profile", "download-status", "downloader"]) {
    await page.locator(`[data-view="${view}"]`).first().click();
    await page.reload();
    await page.waitForFunction((name) => !document.getElementById(`${name}-view`).hidden, view);
  }
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem("bmz.navigation.v1")));
  assert.deepEqual(Object.keys(saved).sort(), ["batcherPlatform", "scraperPlatform", "view"]);
  await page.evaluate(() => sessionStorage.setItem("bmz.navigation.v1", "invalid"));
  await page.reload();
  assert.equal(await page.locator("#downloader-view").isVisible(), true);
  await page.locator('[data-view="batcher"]').click();
  const reading = page.waitForRequest("**/api/accounts/tiktok/bookmarks");
  await page.locator('[data-batcher-platform="tiktok"]').click();
  await reading;
  connected = false;
  await page.evaluate(() => window.BmzApp.sessionChanged("tiktok", true));
  assert.equal(
    await page.locator("#batcher-results").isVisible(),
    false,
    "late response must not restore the disconnected account listing",
  );
  const before = reads.length;
  await page.reload();
  await page.locator('[data-view="batcher"]').click();
  await page.locator('[data-batcher-platform="tiktok"]').click();
  await page.waitForFunction(() => !document.querySelector("#batcher-open-settings").hidden);
  assert.equal(reads.length, before);
  assert.equal(
    mutations.some((path) => /download|unmark/.test(path)),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS navigation restore, autoload, duplicate clicks, disconnected account, no mutations",
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
