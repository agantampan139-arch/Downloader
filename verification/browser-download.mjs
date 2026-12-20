import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { resolve, join, basename } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright";

// Offline preparation fixtures; attachment, SSE, browser download and cleanup use the real server.
const runtime = await mkdtemp(resolve("target/browser-download-"));
const data = join(runtime, "data");
const saves = join(runtime, "browser-saves");
await mkdir(saves, { recursive: true });
const originalHistory = await readFile("data/queue.json");
const oldFiles = await readdir("downloads");
const seeds = [];
async function prepared(name, source = "DOWNLOADER", count = 1, size = 6) {
  const id = randomUUID();
  const dir = join(data, "temp", id, "result");
  await mkdir(dir, { recursive: true });
  const file = join(dir, name);
  if (name.endsWith(".zip")) {
    execFileSync("python", [
      "-c",
      "import zipfile,sys\nwith zipfile.ZipFile(sys.argv[1],'w') as z:\n z.writestr('image_01.jpg',b'image-one')\n z.writestr('video_02.mp4',b'video-two')",
      file,
    ]);
  } else if (size > 6) {
    const handle = await open(file, "w");
    await handle.truncate(size);
    await handle.write(Buffer.from([42]), 0, 1, size - 1);
    await handle.close();
  } else await writeFile(file, Buffer.from([255, 216, 1, 2, 255, 217]));
  const record = {
    id,
    state: "ready",
    deliveryMode: "BROWSER_DOWNLOAD",
    deliveryStatus: "READY",
    source,
    platform: "instagram",
    author: "fixture",
    title: name,
    url: "https://www.instagram.com/p/FIXTURE/",
    mediaCount: count,
    mediaIds: Array.from({ length: count }, (_, i) => `m${i + 1}`),
    completedMediaIds: Array.from({ length: count }, (_, i) => `m${i + 1}`),
    files: [file],
  };
  seeds.push(record);
  return record;
}
const image = await prepared("instagram_fixture_123_01.jpg");
const video = await prepared("tiktok_fixture_123_01.mp4", "DOWNLOADER", 1, 32 * 1024 * 1024);
const zip = await prepared("bmz-downlod_instagram_123.zip", "DOWNLOADER", 2);
const scraper = await prepared("instagram_scraper_123_01.jpg", "SCRAPER");
const batcher = await prepared("instagram_batcher_123_01.jpg", "BATCHER");
await writeFile(join(data, "queue.json"), JSON.stringify(seeds));
const probe = createServer();
await new Promise((accept) => probe.listen(0, "127.0.0.1", accept));
const port = probe.address().port;
await new Promise((accept) => probe.close(accept));
const base = `http://127.0.0.1:${port}`;
const jdk = (await readdir("tools/java"))[0];
const java = resolve("tools/java", jdk, "bin/java.exe");
const jar = resolve(process.env.BMZ_TEST_JAR || "target/browser-delivery-build/downlod-1.0.0.jar");
const server = spawn(java, ["-jar", jar], {
  windowsHide: true,
  env: {
    ...process.env,
    BMZ_PORT: String(port),
    BMZ_DATA: data,
    BMZ_OUTPUT: join(runtime, "legacy-downloads"),
  },
  stdio: "ignore",
});
let browser;
const errors = [];
const checks = [];
async function state(job) {
  return (await fetch(`${base}/api/queue/${job.id}`)).json();
}
async function assertDelivered(job, download) {
  assert.equal(download.suggestedFilename(), basename(job.files[0]));
  const dest = join(saves, download.suggestedFilename());
  await download.saveAs(dest);
  assert.equal(await download.failure(), null);
  for (let i = 0; i < 50 && (await state(job)).deliveryStatus !== "COMPLETED"; i++)
    await new Promise((accept) => setTimeout(accept, 100));
  assert.equal((await state(job)).state, "complete");
  await assert.rejects(stat(join(data, "temp", job.id)), { code: "ENOENT" });
  return dest;
}
try {
  let connected = false;
  for (let i = 0; i < 100; i++) {
    try {
      connected = (await (await fetch(`${base}/api/health`)).json()).status === "ok";
    } catch {
      /* startup */
    }
    if (connected) break;
    await new Promise((accept) => setTimeout(accept, 200));
  }
  assert.equal(connected, true, "isolated server starts");
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ acceptDownloads: true });
  page.on("pageerror", (error) => errors.push(error.message));
  let current = image;
  const analysis = () => ({
    success: true,
    jobId: "fixture-analysis",
    post: {
      platform: "instagram",
      author: "fixture",
      title: current.title,
      mediaCount: current.mediaCount,
    },
    media: current.mediaIds.map((id) => ({ id, type: "image", thumbnail: "", formats: [] })),
  });
  await page.route("**/api/analyze", (route) => route.fulfill({ json: analysis() }));
  await page.route("**/api/download?async=true", (route) => route.fulfill({ json: current }));
  await page.goto(base);
  await page.waitForFunction(
    () =>
      document.querySelector("#downloads-counts").textContent.length > 0 ||
      document.querySelector("#queue-list").textContent.length > 0,
  );
  for (const fixture of [image, video, zip]) {
    current = fixture;
    const headers = await page.request.head(`${base}/api/files/${fixture.id}/0`);
    assert.match(headers.headers()["content-disposition"], /^attachment;/);
    assert.equal(Number(headers.headers()["content-length"]), (await stat(fixture.files[0])).size);
    assert.equal((await state(fixture)).state, "ready");
    await page.locator("#url").fill(fixture.url);
    await page.locator("#analyze").click();
    await page.locator("#download").waitFor({ state: "visible" });
    const received = page.waitForEvent("download");
    await page.locator("#download").click();
    const dest = await assertDelivered(fixture, await received);
    if (fixture === video) assert.equal((await stat(dest)).size, 32 * 1024 * 1024);
    await page.waitForFunction(() => !document.querySelector("#download").disabled);
  }
  checks.push(
    "BD1-BD4: image, video and ZIP arrive as browser attachments with original filenames; cleanup follows stream completion",
  );
  checks.push(
    "BD10: 32 MB video uses browser-native transfer; backend bounded-chunk streaming also checked by the Java suite",
  );
  await page.locator('[data-view="download-status"]').click();
  assert.match(
    await page.locator(`.download-status-job[data-job-id="${image.id}"]`).innerText(),
    /download sent to browser/,
  );
  checks.push("BD6: Download Status distinguishes ready results from results delivered to browser");
  const listing = {
    id: "fixture-listing",
    platform: "instagram",
    url: "https://www.instagram.com/fixture/saved/",
    items: [
      {
        id: "fixture-post",
        url: image.url,
        author: "fixture",
        thumbnail: "",
        title: "fixture",
        mediaCount: 1,
      },
    ],
    hasMore: false,
    nextOffset: 1,
  };
  await page.route("**/api/bookmarks/instagram/read", (route) => route.fulfill({ json: listing }));
  await page.route("**/api/bookmarks/instagram/download", (route) =>
    route.fulfill({ json: [scraper] }),
  );
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="instagram"]').click();
  await page.locator("#scraper-url").fill(listing.url);
  await page.locator("#scraper-connect").click();
  await page.locator('#scraper-media-grid input[type="checkbox"]').check();
  const scraped = page.waitForEvent("download");
  await page.locator("#scraper-download").click();
  await assertDelivered(scraper, await scraped);
  checks.push("BD7: Scraper uses the same browser attachment and cleanup path");
  current = batcher;
  await page.route("**/api/bookmarks/instagram/posts/fixture-post", (route) =>
    route.fulfill({ json: analysis() }),
  );
  const batchResult = async (requestId) => ({
    id: requestId,
    jobId: batcher.id,
    platform: "instagram",
    bookmarkId: "fixture-post",
    total: 1,
    downloaded: 1,
    completedMediaIds: ["m1"],
    deliveryStatus: (await state(batcher)).deliveryStatus,
    phase: (await state(batcher)).deliveryStatus === "COMPLETED" ? "COMPLETE" : "READY",
  });
  let requestId;
  await page.route("**/api/batcher/download", async (route) => {
    requestId = route.request().postDataJSON().requestId;
    await route.fulfill({ json: await batchResult(requestId) });
  });
  await page.route("**/api/batcher/actions/*", async (route) =>
    route.fulfill({ json: await batchResult(requestId) }),
  );
  await page.locator('[data-view="batcher"]').click();
  await page.locator('[data-batcher-platform="instagram"]').click();
  await page.locator("#batcher-media-grid .bookmark-open").first().click();
  const batched = page.waitForEvent("download");
  await page.locator("#batcher-post-download").click();
  await assertDelivered(batcher, await batched);
  await page.waitForFunction(() => !document.querySelector("#scraper-post-dialog").open);
  assert.match(await page.locator("#batcher-status").innerText(), /sent to browser/);
  checks.push(
    "BD8: Batcher initiates browser download, waits for server delivery, and reports accurate completion",
  );
  checks.push(
    "BD9: no application Save File Picker is used; interrupted/canceled HTTP transfer and no-unmark safety are covered by the Java suite",
  );
  assert.equal(
    (await fetch(`${base}/api/settings`).then((response) => response.json())).downloadMode,
    "BROWSER_DOWNLOAD",
  );
  assert.deepEqual(await readFile("data/queue.json"), originalHistory);
  assert.deepEqual(await readdir("downloads"), oldFiles);
  await assert.rejects(stat(join(runtime, "legacy-downloads")), { code: "ENOENT" });
  assert.deepEqual(errors, []);
  checks.push(
    "BD5: old history and download directories unchanged; no new permanent output folder",
  );
  await mkdir("verification/results", { recursive: true });
  await writeFile(
    "verification/results/browser-download.json",
    JSON.stringify({ runtime, checks, errors, fixturesOnly: true }, null, 2),
  );
  console.log(checks.join("\n"));
} finally {
  if (browser) await browser.close();
  server.kill();
}
