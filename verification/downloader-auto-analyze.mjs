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
const analyzed = [];
let failNext = false;
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(() => {
  window.EventSource = class extends EventTarget {};
});
await page.route("**/api/**", async (route) => {
  const req = route.request(),
    path = new URL(req.url()).pathname;
  let json = {};
  if (req.method() === "POST") mutations.push(path);
  if (path === "/api/analyze") {
    const url = req.postDataJSON().url;
    analyzed.push(url);
    await new Promise((done) => setTimeout(done, url.includes("slow") ? 900 : 40));
    if (failNext) {
      failNext = false;
      await route.fulfill({ status: 502, json: { message: "fixture failure" } });
      return;
    }
    json = { jobId: url, post: { platform: "x", author: "fixture", title: url }, media: [] };
  } else if (path === "/api/health") json = { dependencies: [], cookies: {} };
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
  const input = page.locator("#url");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const first = "https://x.com/user/status/101";
  await page.evaluate((url) => navigator.clipboard.writeText(url), first);
  await input.focus();
  await page.keyboard.press("Control+V");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("media found"),
  );
  assert.deepEqual(analyzed, [first]);
  await input.dispatchEvent("input");
  await page.waitForTimeout(650);
  assert.equal(analyzed.length, 1, "duplicate input must not spend another API request");
  const second = "https://www.instagram.com/p/Second/";
  await page.evaluate((url) => navigator.clipboard.writeText(url), second);
  await page.locator("#paste").click();
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("media found"),
  );
  assert.equal(analyzed.at(-1), second);
  await input.fill("https://x.com/slow/status/303");
  await page.waitForTimeout(500);
  await input.fill("https://www.tiktok.com/@user/video/404");
  await page.waitForTimeout(1500);
  assert.equal(analyzed.at(-1), "https://www.tiktok.com/@user/video/404");
  assert.equal(
    await page.locator("#caption").textContent(),
    "https://www.tiktok.com/@user/video/404",
  );
  const count = analyzed.length;
  await input.fill("https://example.com/invalid");
  await page.waitForTimeout(650);
  assert.equal(analyzed.length, count);
  assert.equal(await page.locator("#results").isVisible(), false);
  failNext = true;
  await input.fill("https://x.com/user/status/505");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("fixture failure"),
  );
  await page.locator("#analyze").click();
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("media found"),
  );
  assert.equal(analyzed.filter((u) => u.endsWith("505")).length, 2);
  assert.equal(
    mutations.some((p) => /download|unmark/.test(p)),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS automatic keyboard/button paste, duplicate suppression, stale responses, invalid URL, manual retry, no automatic downloads",
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
