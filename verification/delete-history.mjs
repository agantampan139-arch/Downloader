import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { createApplication } from "../server/server.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-delete-history-"));
assert.ok(root.startsWith(path.join(os.tmpdir(), "bmz-delete-history-")));
fs.cpSync("src/main/resources", path.join(root, "src/main/resources"), { recursive: true });
fs.mkdirSync(path.join(root, "data"));
const seed = (state = "complete") => ({
  id: randomUUID(),
  state,
  title: "history fixture",
  files: [],
  mediaIds: [],
  completedMediaIds: [],
  deliveryMode: "BROWSER_DOWNLOAD",
  deliveryStatus: state === "complete" ? "COMPLETED" : "READY",
});
const one = seed(),
  two = seed(),
  paused = seed("paused");
const media = path.join(root, "data/temp", one.id, "result/video.mp4");
fs.mkdirSync(path.dirname(media), { recursive: true });
fs.writeFileSync(media, "fixture");
one.files = [media];
fs.writeFileSync(path.join(root, "data/queue.json"), JSON.stringify([one, two, paused]));
const dead = Number(
  execFileSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).trim(),
);
const testRoot = path.join(root, "target/browser-download-fixture");
fs.mkdirSync(path.join(testRoot, "browser-saves"), { recursive: true });
fs.mkdirSync(path.join(testRoot, "data"));
const testFile = path.join(testRoot, "browser-saves/test.mp4");
fs.writeFileSync(testFile, "test");
fs.writeFileSync(path.join(testRoot, "data/queue.json"), "[]");
fs.writeFileSync(
  path.join(testRoot, ".bmz-test-media.json"),
  JSON.stringify({
    format: "BMZ_TEST_MEDIA_V1",
    completed: true,
    pid: dead,
    files: ["browser-saves/test.mp4"],
  }),
);
const sentinel = path.join(root, "verification/checkpoints/backup.zip");
fs.mkdirSync(path.dirname(sentinel), { recursive: true });
fs.writeFileSync(sentinel, "keep");
let app, browser;
try {
  app = await createApplication({ root, env: { BMZ_PORT: "0", BMZ_NO_BROWSER: "1" } });
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(app.url);
  await page.locator("#history-details").waitFor({ state: "visible" });
  await page.locator("#history-summary").click();
  await page
    .locator("#history-list button")
    .filter({ hasText: /^Delete$/ })
    .first()
    .click();
  await page.locator("#history-delete-confirm:not([disabled])").waitFor();
  assert.equal(
    await page.locator("#history-delete-cancel").evaluate((el) => el === document.activeElement),
    true,
  );
  await page.keyboard.press("Escape");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "data/queue.json"))).length, 3);
  await page.locator("#history-delete-all").click();
  await page.locator("#history-delete-confirm:not([disabled])").waitFor();
  await page.locator("#history-delete-cancel").click();
  assert.ok(fs.existsSync(media));
  // Delete one from the Downloader history, then all remaining from Download Status.
  await page
    .locator("#history-list button")
    .filter({ hasText: /^Delete$/ })
    .first()
    .click();
  await page.locator("#history-delete-confirm:not([disabled])").waitFor();
  await page.locator("#history-delete-confirm").click();
  await page.waitForFunction(() =>
    document.querySelector("#history-delete-description").textContent.includes("1 history dan"),
  );
  await page.locator("#history-delete-cancel").click();
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "data/queue.json"))).length, 2);
  const nav = page.locator('[aria-controls="download-status-view"]');
  await nav.click();
  await page.locator("#downloads-delete-history").click();
  await page.locator("#history-delete-tests").check();
  await page.waitForFunction(() =>
    document
      .querySelector("#history-delete-description")
      .textContent.includes("termasuk 1 file tes"),
  );
  await page.locator("#history-delete-confirm").click();
  await page.waitForFunction(() =>
    document.querySelector("#history-delete-description").textContent.includes("1 history dan"),
  );
  assert.equal(fs.existsSync(media), false);
  assert.equal(fs.existsSync(testFile), false);
  assert.equal(fs.readFileSync(sentinel, "utf8"), "keep");
  await page.locator("#history-delete-cancel").click();
  assert.match(await page.locator("#downloads-counts").innerText(), /0 completed/);
  await page.reload();
  const rows = await (await fetch(app.url + "/api/queue")).json();
  assert.deepEqual(
    rows.map((j) => j.id),
    [paused.id],
  );
  await browser.close();
  browser = null;
  await app.close();
  app = null;
  app = await createApplication({ root, env: { BMZ_PORT: "0", BMZ_NO_BROWSER: "1" } });
  const persisted = await (await fetch(app.url + "/api/queue")).json();
  assert.deepEqual(
    persisted.map((j) => j.id),
    [paused.id],
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real HTTP/browser Delete, Delete All, preview checkbox, Cancel/Escape, safe focus, SSE, protected files, reload/restart; isolated data only.",
  );
} finally {
  await browser?.close();
  await app?.close();
  fs.rmSync(root, { recursive: true, force: true });
}
