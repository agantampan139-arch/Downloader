import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const base = process.env.BMZ_URL || "http://127.0.0.1:18769";
assert.equal(new URL(base).hostname, "127.0.0.1");
const storage = await (await fetch(`${base}/api/profile/storage`)).json();
assert.match(
  storage.profileDirectory.replaceAll("\\", "/"),
  /target\/update-runtime\/data\/profile$/,
);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Packaged UI and real backend; never the owner's personal browser profile.
  await page.goto(base);
  await page
    .locator("#url")
    .fill(
      "https://www.tiktok.com/@fixture_creator/video/0000000000000000000?is_from_webapp=1&sender_device=pc",
    );
  await page.locator("#analyze").click();
  await page.locator("#results").waitFor({ state: "visible", timeout: 180000 });
  const transfer = page.waitForEvent("download", { timeout: 180000 });
  await page.locator("#download").click();
  const download = await transfer;
  assert.equal(await download.failure(), null);
  await mkdir("target/update-runtime/proof", { recursive: true });
  const destination = "target/update-runtime/proof/tiktok-owner-case.mp4";
  await download.saveAs(destination);
  const bytes = await readFile(destination);
  assert.ok(bytes.length > 0);
  await page.locator("#batch-details summary").click();
  const url = "https://www.tiktok.com/@fixture_creator/video/0000000000000000000";
  await page.locator("#batch").fill(`${url}\n${url}`);
  const bundleDownload = page.waitForEvent("download", { timeout: 180000 });
  await page.locator("#queue-batch").click();
  const archive = await bundleDownload;
  assert.match(archive.suggestedFilename(), /^bmz-selection-.*\.zip$/);
  assert.equal(await archive.failure(), null);
  await archive.saveAs("target/update-runtime/proof/selection.zip");
  await page.waitForFunction(() => !document.querySelector("#queue-batch").disabled);
  const history = await (await page.request.get(`${base}/api/queue`)).json();
  const grouped = history.filter((job) => job.bundleId);
  assert.ok(grouped.length >= 2);
  const latestBundle = grouped.at(-1).bundleId;
  assert.equal(grouped.filter((job) => job.bundleId === latestBundle).length, 2);
  assert.ok(
    grouped
      .filter((job) => job.bundleId === latestBundle)
      .every((job) => job.deliveryStatus === "COMPLETED"),
  );
  assert.deepEqual(errors, []);
  await writeFile(
    "target/update-runtime/proof/live-result.json",
    JSON.stringify(
      {
        analyze: "PASS",
        browserDownload: "PASS",
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        liveUnmarkTested: false,
        realBatchZip: "PASS (two selected jobs, one browser attachment)",
      },
      null,
      2,
    ),
  );
  await page.screenshot({ path: "target/update-runtime/proof/downloader.png", fullPage: true });
  console.log(`PASS actual owner URL analyze + browser download: ${bytes.length} bytes`);
} finally {
  await browser.close();
}
