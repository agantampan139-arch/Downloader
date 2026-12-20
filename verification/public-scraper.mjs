import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { chromium } from "playwright";
import { createContext } from "../server/core.mjs";
import { createApplication } from "../server/server.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-public-ui-"));
fs.cpSync("src/main/resources/static", path.join(root, "src/main/resources/static"), {
  recursive: true,
});
const ctx = createContext({ root, env: { BMZ_PORT: "0", BMZ_NO_BROWSER: "1", BMZ_RETRIES: "0" } });
ctx.apiCrypt = async (b, protect) =>
  protect ? Buffer.from(b.toString("base64")) : Buffer.from(b.toString(), "base64");
const image = path.join(root, "fixture.webp"),
  video = path.join(root, "fixture.mkv");
for (const args of [
  ["-f", "lavfi", "-i", "color=red:s=64x48", "-frames:v", "1", image],
  ["-f", "lavfi", "-i", "color=blue:s=64x48:r=10", "-t", "0.3", "-c:v", "libx264", video],
]) {
  const r = await ctx.run("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args]);
  assert.equal(r.code, 0, r.stderr);
}
const starts = [],
  remote = new Map();
let rejectStart = false;
ctx.scraperFetch = async (url, options) => {
  assert.equal(options.headers.Authorization, "Bearer fixture-apify-token");
  assert.equal(options.redirect, "error");
  if (url.includes("/runs?")) {
    starts.push({ url, input: JSON.parse(options.body) });
    if (rejectStart) return new Response("private-token-error", { status: 402 });
    const platform = url.includes("harshmaur")
        ? "tiktok"
        : url.includes("automation_craft")
          ? "instagram"
          : "x",
      id = `run${starts.length}`;
    remote.set(id, platform);
    return new Response(JSON.stringify({ data: { id, status: "RUNNING" } }));
  }
  if (url.includes("/abort")) return new Response(JSON.stringify({ data: { status: "ABORTED" } }));
  if (url.includes("/actor-runs/")) {
    const id = url.split("/").at(-1);
    return new Response(
      JSON.stringify({
        data: { id, status: "SUCCEEDED", defaultDatasetId: id, usageTotalUsd: 0.002 },
      }),
    );
  }
  const id = url.match(/datasets\/([^/]+)/)?.[1],
    p = remote.get(id);
  const data =
    p === "instagram"
      ? [
          {
            id: "1",
            shortCode: "abc",
            caption: "fixture carousel",
            carousel: [
              { type: "Image", displayUrl: "https://scontent.cdninstagram.com/a.jpg" },
              { type: "Video", videoUrl: "https://scontent.cdninstagram.com/b.mp4" },
            ],
          },
        ]
      : p === "tiktok"
        ? [
            {
              id: "123",
              text: "fixture TikTok",
              webVideoUrl: "https://www.tiktok.com/@publicuser/video/123",
              mediaUrls: ["https://api.apify.com/v2/key-value-stores/fixture/records/video.mp4"],
            },
          ]
        : [
            {
              id: "123",
              text: "fixture X",
              media: [
                { type: "photo", url: "https://pbs.twimg.com/media/a.jpg" },
                {
                  type: "video",
                  variants: [{ content_type: "video/mp4", url: "https://video.twimg.com/a.mp4" }],
                },
              ],
            },
          ];
  return new Response(JSON.stringify(data));
};
ctx.scraperMediaFetch = async (url) => {
  const input = /\.mp4/.test(url) ? video : image,
    stream = fs.createReadStream(input);
  stream.statusCode = 200;
  stream.headers = {
    "content-type": input === video ? "video/mp4" : "image/webp",
    "content-length": fs.statSync(input).size,
  };
  return stream;
};
const app = await createApplication({ context: ctx });
await ctx.apiSettings.add({ provider: "apify", key: "fixture-apify-token" });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ acceptDownloads: true });
const errors = [],
  bookmarkReads = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (/\/accounts\/.*\/bookmarks/.test(r.url())) bookmarkReads.push(r.url());
});
try {
  await page.goto(app.url);
  await page.locator('[data-view="scraper"]').click();
  assert.equal(starts.length, 0);
  assert.equal(bookmarkReads.length, 0);
  assert.equal(await page.locator("#legacy-bookmark-scraper").isVisible(), false);
  for (const platform of ["instagram", "tiktok", "x"]) {
    await page.locator("#public-scraper-platform").selectOption(platform);
    await page.locator("#public-scraper-profile").fill("publicuser");
    await page.locator("#public-scraper-limit").fill("2");
    await page.locator("#public-scraper-budget").fill("0.05");
    await page.locator("#public-scraper-start").click();
    await page.locator("#public-scraper-grid article").first().waitFor();
    await page.locator("#public-scraper-select").click();
    const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
    await page.locator("#public-scraper-download").click();
    const received = await downloadPromise,
      destination = path.join(root, `${platform}.zip`);
    await received.saveAs(destination);
    const zip = fs.readFileSync(destination);
    assert.equal(zip.readUInt32LE(0), 0x04034b50);
    assert.ok(zip.includes(Buffer.from(platform === "tiktok" ? ".mp4" : ".png")));
    await page.waitForFunction(() => !document.querySelector("#public-scraper-download").disabled);
    assert.equal(
      starts.length,
      ["instagram", "tiktok", "x"].indexOf(platform) + 1,
      "download must reuse run instead of starting a paid Actor",
    );
  }
  const before = starts.length;
  await page.reload();
  await page.locator("#public-scraper-grid article").first().waitFor();
  assert.equal(starts.length, before);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator("#public-scraper-profile").fill("https://127.0.0.1/profile");
  await page.locator("#public-scraper-start").click();
  await page.getByText(/Gunakan URL profil publik/).waitFor();
  assert.equal(starts.length, before);
  rejectStart = true;
  await page.locator("#public-scraper-profile").fill("otherpublic");
  await page.locator("#public-scraper-start").click();
  await page.getByText("Kredit Apify tidak tersedia.", { exact: true }).waitFor();
  assert.equal(bookmarkReads.length, 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS public Scraper Chrome + HTTP + real FFmpeg: all 3 adapters, profile submission, media selection/preview, real ZIP delivery, reload without paid rerun, mobile width, URL validation, quota error, bookmark isolation",
  );
} finally {
  await browser.close();
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
}
