import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const base = process.env.BMZ_URL || "http://127.0.0.1:18776";
assert.equal(base, "http://127.0.0.1:18776");
const storage = await (await fetch(base + "/api/profile/storage")).json();
assert.match(
  storage.profileDirectory.replaceAll("\\", "/"),
  /target\/node-migration-node-runtime-20261115\/data\/profile$/,
);
const proof = "verification/node-migration-final-20261115";
await mkdir(proof, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const result = {
  scope: "Node HTTP + installed upstream CLI + isolated browser; anonymous public download only",
  liveUnmark: false,
};
try {
  const page = await browser.newPage({ acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await page
    .locator("#url")
    .fill("https://www.tiktok.com/@fixture_creator/video/0000000000000000000");
  await page.locator("#analyze").click();
  await page.waitForFunction(
    () =>
      !document.getElementById("results").hidden ||
      document.getElementById("status").textContent.startsWith("!"),
    {},
    { timeout: 150000 },
  );
  if (await page.locator("#results").isHidden())
    throw Error((await page.locator("#status").textContent()).slice(0, 300));
  const event = page.waitForEvent("download", { timeout: 180000 });
  await page.locator("#download").click();
  const download = await event;
  assert.equal(await download.failure(), null);
  const target = "target/node-migration-node-runtime-20261115/received-owner-case.mp4";
  await download.saveAs(target);
  const bytes = await readFile(target);
  assert.ok(bytes.length > 0);
  result.bytes = bytes.length;
  result.sha256 = createHash("sha256").update(bytes).digest("hex");
  result.file = target;
  for (const view of ["profile", "settings", "download-status", "downloader"]) {
    await page.locator(`[data-view="${view}"]`).first().click();
    await page.waitForFunction((v) => !document.getElementById(v + "-view").hidden, view);
  }
  await page.screenshot({ path: proof + "/node-ui.png", fullPage: true });
  assert.deepEqual(errors, []);
  result.success = true;
} catch (e) {
  result.success = false;
  result.error = e.message;
  throw e;
} finally {
  await writeFile(proof + "/live-result.json", JSON.stringify(result, null, 2));
  await browser.close();
}
console.log(JSON.stringify(result));
