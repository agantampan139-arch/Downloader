import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { createContext } from "../server/core.mjs";
import { createApplication } from "../server/server.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-routing-ui-"));
fs.cpSync("src/main/resources/static", path.join(root, "src/main/resources/static"), {
  recursive: true,
});
const ctx = createContext({
  root,
  env: {
    BMZ_PORT: "0",
    BMZ_NO_BROWSER: "1",
    BMZ_RETRIES: "0",
    APIFY_API_TOKEN: "fixture-apify-token",
  },
});
const sample = path.join(root, "image.png");
const generated = await ctx.run("ffmpeg", [
  "-hide_banner",
  "-loglevel",
  "error",
  "-f",
  "lavfi",
  "-i",
  "color=red:s=16x16",
  "-frames:v",
  "1",
  sample,
]);
assert.equal(generated.code, 0);
const starts = [];
let remote = 0;
ctx.scraperFetch = async (url, options) => {
  if (url.includes("/runs?")) {
    starts.push(JSON.parse(options.body));
    return Response.json({ data: { id: `run${++remote}`, status: "READY" } });
  }
  if (url.includes("/actor-runs/"))
    return Response.json({
      data: { status: "SUCCEEDED", defaultDatasetId: "dataset", usageTotalUsd: 0.01 },
    });
  if (url.includes("/datasets/"))
    return Response.json([
      {
        id: "123",
        webVideoUrl: "https://www.tiktok.com/@owner/photo/123",
        slideshowImageLinks: [
          "https://p16.tiktokcdn.com/one.jpg",
          "https://p16.tiktokcdn.com/two.jpg",
        ],
      },
    ]);
  return Response.json({
    data: { pricingInfos: [{ pricingModel: "PAY_PER_EVENT", minimalMaxTotalChargeUsd: 0.001 }] },
  });
};
ctx.scraperMediaFetch = async () => {
  const stream = fs.createReadStream(sample);
  stream.statusCode = 200;
  stream.headers = { "content-length": fs.statSync(sample).size, "content-type": "image/png" };
  return stream;
};
const originalRun = ctx.run;
ctx.run = async (tool, args, options) =>
  args.includes("--dump-single-json") || args.includes("--resolve-json")
    ? { code: 1, stdout: "", stderr: "HTTP Error 403: Forbidden" }
    : originalRun(tool, args, options);
const app = await createApplication({ context: ctx });
let mutations = 0;
ctx.sessionCrypt = async (b, protect) =>
  protect ? Buffer.from(b.toString("base64")) : Buffer.from(b.toString(), "base64");
const states = Object.fromEntries(
  ["tiktok", "instagram", "x"].map((p) => [
    p,
    {
      cookies: [
        {
          domain: "." + (p === "x" ? "x.com" : p + ".com"),
          name: p === "x" ? "auth_token" : "sessionid",
          value: "fixture-" + p,
          path: "/",
          secure: true,
          httpOnly: true,
          expires: -1,
        },
      ],
      origins: [],
    },
  ]),
);
ctx.runtimeRequest = async (p, action) => {
  if (action === "unmark") {
    mutations++;
    throw Error("Mutation forbidden in read-only fixture");
  }
  if (action === "post")
    throw Object.assign(Error("Fixture media source unavailable"), {
      code: "upstream_extractor_failure",
    });
  if (action === "login-status")
    return { status: "CONNECTED", username: "owner", state: states[p] };
  return {
    username: "owner",
    state: states[p],
    data:
      action === "favorites"
        ? {
            providerHealth: "HEALTHY",
            items: [{ url: "https://www.tiktok.com/@owner/photo/123", title: "Fixture carousel" }],
            hasMore: false,
            complete: true,
          }
        : {},
  };
};
for (const p of ["tiktok", "instagram", "x"])
  assert.equal(
    (await (await fetch(app.url + `/api/accounts/${p}/login`)).json()).status,
    "CONNECTED",
  );
ctx.extractor.bookmarks = async () => [
  [
    3,
    "https://p16.tiktokcdn.com/fixture.jpg",
    {
      tweet_id: "123",
      author: { name: "owner" },
      post_shortcode: "ABC",
      username: "owner",
      extension: "jpg",
    },
  ],
];
const baseAnalyze = ctx.extractor.analyze;
ctx.extractor.analyze = async (url, options) => {
  if (url.includes("tiktok.com")) return baseAnalyze(url, options);
  const platform = url.includes("instagram.com") ? "instagram" : "x",
    jobId = randomUUID();
  const a = {
    success: true,
    jobId,
    url,
    post: {
      platform,
      postId: platform === "x" ? "123" : "ABC",
      title: "Fixture carousel",
      author: "owner",
      mediaCount: 2,
    },
    media: [1, 2].map((i) => ({
      id: "media_" + i,
      type: "image",
      index: i,
      engine: "apify",
      formats: [{ id: "best", label: "Fixture", ext: "png" }],
      detail: {
        url: `https://p16.tiktokcdn.com/${i}.jpg`,
        keyHash: createHash("sha256").update("fixture-apify-token").digest("hex"),
      },
    })),
  };
  ctx.extractor.cache.set(jobId, a);
  return a;
};
const executablePath = [
  "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
].find((p) => fs.existsSync(p));
const browser = await chromium.launch({ headless: true, executablePath });
const page = await browser.newPage({ acceptDownloads: true });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
  await page.goto(app.url);
  await page.locator('[data-view="settings"]').click();
  await page.locator("#tiktok-routing-form").waitFor({ timeout: 1500 });
  await page.locator("#routing-monthly").fill("0.2");
  await page.locator("#routing-save").click();
  await page.waitForFunction(() =>
    document.querySelector("#routing-status").textContent.includes("tersimpan"),
  );
  assert.equal(ctx.tiktokRouter.snapshot().settings.monthlyUsd, 0.2);
  await page.reload();
  await page.locator('[data-view="settings"]').click();
  await page.waitForFunction(() => document.querySelector("#routing-monthly").value === "0.2");
  assert.equal(await page.locator("#batcher-post-unmark").count(), 0);
  assert.equal(await page.locator("#batcher-download-unmark").count(), 0);
  await page.locator('[data-view="downloader"]').click();
  await page.locator("#url").fill("https://www.tiktok.com/@owner/photo/123");
  await page.waitForFunction(
    () => document.querySelectorAll("#media-grid .media-card").length === 2,
    {},
    { timeout: 20000 },
  );
  assert.equal(starts.length, 1);
  assert.deepEqual(starts[0].postURLs, ["https://www.tiktok.com/@owner/photo/123"]);
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("#media-grid img")].length === 2 &&
      [...document.querySelectorAll("#media-grid img")].every(
        (i) => i.complete && i.naturalWidth > 0,
      ),
    {},
    { timeout: 4000 },
  );
  const downloaderFile = page.waitForEvent("download");
  await page.locator("#select-all").click();
  await page.locator("#download").click();
  const downloaded = await downloaderFile;
  assert.ok(fs.statSync(await downloaded.path()).size > 0);
  assert.equal(await downloaded.failure(), null);
  for (const platform of ["tiktok", "instagram", "x"]) {
    await page.locator('[data-view="batcher"]').click();
    await page.locator(`[data-batcher-platform="${platform}"]`).click();
    await page.locator("#batcher-media-grid .bookmark-open").first().waitFor({ timeout: 10000 });
    await page.locator("#batcher-media-grid .bookmark-open").first().click();
    await page.waitForFunction(
      () => document.querySelector("#scraper-post-grid").children.length === 2,
    );
    await page.locator("#scraper-post-select-all").click();
    const received = page.waitForEvent("download");
    received.catch(() => {});
    if (platform === "tiktok") {
      await page.locator("#scraper-post-apply").click();
      await page.locator("#batcher-download-keep").click();
    } else await page.locator("#batcher-post-download").click();
    const file = await received;
    assert.equal(await file.failure(), null);
    assert.ok(fs.statSync(await file.path()).size > 0);
    await page.waitForFunction(() => !document.querySelector("#scraper-post-dialog").open);
  }
  assert.equal(mutations, 0);
  assert.equal(starts.length, 1);
  await ctx.tiktokRouter.hold({ code: "challenge_required" });
  await page.locator('[data-view="settings"]').click();
  await page.waitForFunction(() =>
    document.querySelector("#routing-status").textContent.includes("verifikasi"),
  );
  assert.equal(starts.length, 1);
  assert.deepEqual(errors, []);
  await fs.promises.mkdir("verification/results", { recursive: true });
  await fs.promises.writeFile(
    "verification/results/tiktok-routing.json",
    JSON.stringify(
      {
        fixtureOnly: true,
        starts: starts.length,
        pageErrors: errors,
        checks: [
          "settings persisted across reload",
          "no cleanup controls",
          "automatic analyze uses public fallback",
          "carousel preserved",
          "challenge pauses routing",
          "Downloader ZIP delivered",
          "Batcher TikTok/Instagram/X ZIP delivered without mutation",
        ],
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS routing UI: Settings persistence, read-only Batcher, fallback carousel, challenge; zero page errors",
  );
} catch (error) {
  console.log(
    JSON.stringify({
      errors,
      state: await page.evaluate(() => ({
        dialog: document.querySelector("#scraper-post-dialog").open,
        postStatus: document.querySelector("#scraper-post-status").textContent,
        grid: document.querySelector("#scraper-post-grid").textContent,
        inputs: document.querySelectorAll("#scraper-post-grid input").length,
        batcherStatus: document.querySelector("#batcher-status").textContent,
      })),
    }),
  );
  throw error;
} finally {
  await browser.close();
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
}
