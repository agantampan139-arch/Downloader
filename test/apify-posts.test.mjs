import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createContext } from "../server/core.mjs";
import { createPublicScraper } from "../server/public-scraper.mjs";
import { normalizePostUrls } from "../server/scraper-adapters.mjs";
const url = "https://www.tiktok.com/@owner/photo/123";
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-posts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = createContext({ root, env: {} });
  let time = Date.UTC(2026, 11, 31, 23, 59),
    token = "server-token",
    mode = "ok";
  ctx.now = () => time;
  ctx.apiSettings = { resolveApify: async () => ({ token, actor: "owner~actor" }) };
  ctx.extractor = { cache: new Map() };
  const calls = [];
  ctx.scraperFetch = async (u, o) => {
    calls.push({ url: u, options: o });
    let body;
    if (u.includes("/runs?")) {
      if (mode === "timeout") throw Error("uncertain");
      body = { data: { id: "remote1", status: "READY" } };
    } else if (u.endsWith("/abort")) body = { data: { status: "ABORTED" } };
    else if (u.includes("/actor-runs/"))
      body = { data: { status: "SUCCEEDED", defaultDatasetId: "dataset1", usageTotalUsd: 0.01 } };
    else if (u.includes("/datasets/"))
      body = [
        {
          id: "123",
          webVideoUrl: url,
          slideshowImageLinks: [
            "https://p16.tiktokcdn.com/one.jpg?sig=secret",
            "https://p16.tiktokcdn.com/two.jpg?sig=secret",
          ],
        },
      ];
    else
      body = {
        data: {
          pricingInfos: [
            {
              pricingModel: mode === "unsupported" ? "PRICE_PER_DATASET_ITEM" : "PAY_PER_EVENT",
              startedAt: "2020-01-01T00:00:00Z",
              minimalMaxTotalChargeUsd: mode === "minimum" ? 1 : 0.001,
            },
          ],
        },
      };
    return new Response(JSON.stringify(body));
  };
  return {
    ctx,
    root,
    calls,
    service: createPublicScraper(ctx),
    setMode: (v) => (mode = v),
    setToken: (v) => (token = v),
    nextMonth: () => (time += 120000),
    request: () => ({
      requestId: randomUUID(),
      urls: [url],
      budget: 0.05,
      automatic: true,
      monthlyLimit: 1,
    }),
  };
}
test("post run uses exact URLs and preserves media without signed sources on disk", async (t) => {
  const f = fixture(t),
    req = f.request();
  const [a, b] = await Promise.all([f.service.startPosts(req), f.service.startPosts(req)]);
  assert.equal(a.id, b.id);
  const starts = f.calls.filter((c) => c.options.method === "POST");
  assert.equal(starts.length, 1);
  const input = JSON.parse(starts[0].options.body);
  assert.deepEqual(input.postURLs, [url]);
  assert.equal(input.profiles, undefined);
  assert.equal(input.scrapeRelatedVideos, false);
  const analysis = await f.service.resolvePost(a.id, "123");
  assert.equal(analysis.media.length, 2);
  assert.equal(analysis.media[1].index, 2);
  const disk = fs.readFileSync(path.join(f.root, "data/public-scraper.json"), "utf8");
  assert.equal(disk.includes("sig=secret"), false);
  assert.equal(disk.includes("server-token"), false);
  const next = createPublicScraper(f.ctx);
  assert.equal((await next.resolvePost(a.id, "123")).media.length, 2);
  assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 1);
});
test("automatic budget reserves before start and survives ambiguous response and UTC rollover", async (t) => {
  const f = fixture(t);
  f.setMode("timeout");
  const r = await f.service.startPosts(f.request());
  assert.equal(r.state, "UNKNOWN");
  assert.equal(f.service.automaticUsage("2026-12").reservedMicrousd, 50000);
  f.nextMonth();
  const next = createPublicScraper(f.ctx);
  assert.equal(next.automaticUsage("2026-12").reservedMicrousd, 50000);
  await assert.rejects(next.startPosts(f.request()), { code: "remote_unknown" });
  assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 1);
});
test("token rotation refuses hydration without starting a replacement run", async (t) => {
  const f = fixture(t);
  const r = await f.service.startPosts(f.request());
  f.setToken("other-token");
  await assert.rejects(f.service.resolvePost(r.id, "123"), { code: "api_key_changed" });
  assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 1);
});
test("automatic budget rejects unsupported pricing, minimum cost and failed persistence before start", async (t) => {
  const f = fixture(t);
  for (const mode of ["unsupported", "minimum"]) {
    f.setMode(mode);
    await assert.rejects(f.service.startPosts(f.request()), { code: "unsupported_actor_budget" });
  }
  f.setMode("ok");
  f.ctx.writeJson = () => {
    throw Error("disk full");
  };
  await assert.rejects(f.service.startPosts(f.request()), /disk full/);
  assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 0);
});
test("late cloud start is aborted after persisted gate", async (t) => {
  const f = fixture(t);
  let finish;
  const original = f.ctx.scraperFetch;
  f.ctx.scraperFetch = async (u, o) =>
    u.includes("/runs?")
      ? new Promise(
          (r) =>
            (finish = () =>
              r(new Response(JSON.stringify({ data: { id: "lateRun", status: "READY" } })))),
        )
      : original(u, o);
  const pending = f.service.startPosts(f.request());
  while (!finish) await new Promise((r) => setImmediate(r));
  await f.service.abortAutomatic();
  finish();
  const r = await pending;
  assert.equal(r.state, "ABORTED");
  assert.ok(f.calls.some((c) => c.url.includes("/lateRun/abort")));
});
test("Actor slideshow downloadLink objects preserve every photo", () => {
  const result = normalizePostUrls(
    [
      {
        id: "123",
        webVideoUrl: url,
        slideshowImageLinks: [
          {
            tiktokLink: "https://p16.tiktokcdn.com/one.webp",
            downloadLink: "https://p16.tiktokcdn.com/one.jpg",
          },
          { downloadLink: "https://p16.tiktokcdn.com/two.jpg" },
        ],
      },
    ],
    [url],
  );
  assert.equal(result.items[0].media.length, 2);
  assert.equal(result.items[0].media[0].url, "https://p16.tiktokcdn.com/one.jpg");
});
test("late billing keeps the unused reservation instead of trusting initial zero", async (t) => {
  const f = fixture(t);
  const r = await f.service.startPosts(f.request());
  await f.service.resolvePost(r.id, "123");
  assert.deepEqual(f.service.automaticUsage("2026-12"), {
    spentMicrousd: 10000,
    reservedMicrousd: 40000,
  });
});
test("token reconciliation cannot hide an active automatic run from duplicate guards", async (t) => {
  const f = fixture(t),
    base = f.ctx.scraperFetch;
  f.ctx.scraperFetch = async (u, o) =>
    u.includes("/actor-runs/") ? Response.json({ data: { status: "RUNNING" } }) : base(u, o);
  const r = await f.service.startPosts(f.request());
  f.setToken("changed-token");
  await f.service.start({
    requestId: randomUUID(),
    platform: "instagram",
    profile: "owner",
    limit: 1,
    budget: 0.05,
  });
  assert.equal(f.service.findPost(url), r.id);
  await assert.rejects(f.service.startPosts(f.request()));
  assert.equal(
    f.calls.filter((c) => c.options.method === "POST").length,
    2,
    "only initial post and unrelated profile starts",
  );
});
test("manual TikTok profile cannot cross a newly raised gate", async (t) => {
  const f = fixture(t);
  let gate = null,
    first = true;
  const original = f.ctx.apiSettings.resolveApify;
  f.ctx.tiktokRouter = { snapshot: () => ({ gate }) };
  f.ctx.apiSettings.resolveApify = async (p) => {
    const c = await original(p);
    if (first) {
      first = false;
      gate = { code: "challenge_required" };
    }
    return c;
  };
  await assert.rejects(
    f.service.start({
      requestId: randomUUID(),
      platform: "tiktok",
      profile: "owner",
      limit: 1,
      budget: 0.05,
    }),
    { code: "tiktok_paused" },
  );
  assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 0);
});
test("persisted abort is reconciled after restart before serving results", async (t) => {
  const f = fixture(t),
    r = await f.service.startPosts(f.request());
  const file = path.join(f.root, "data/public-scraper.json");
  const rows = JSON.parse(fs.readFileSync(file, "utf8"));
  rows[0].abortRequested = true;
  fs.writeFileSync(file, JSON.stringify(rows));
  const next = createPublicScraper(f.ctx);
  await next.status(r.id, true);
  assert.ok(f.calls.some((c) => c.url.includes("/remote1/abort")));
});
test("definitive credit rejection allows a later explicit request after topup", async (t) => {
  const f = fixture(t),
    base = f.ctx.scraperFetch;
  let deny = true;
  f.ctx.scraperFetch = async (u, o) =>
    u.includes("/runs?") && deny ? new Response("", { status: 402 }) : base(u, o);
  const rejected = await f.service.startPosts(f.request());
  assert.equal(rejected.code, "quota_exhausted");
  assert.equal(f.service.findPost(url), null);
  deny = false;
  assert.equal((await f.service.startPosts(f.request())).state, "READY");
});
test("monthly ceiling prevents the twenty-first full reservation even after restart", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 20; i++) {
    const r = await f.service.startPosts(f.request());
    await f.service.resolvePost(r.id, "123");
  }
  const next = createPublicScraper(f.ctx);
  await assert.rejects(next.startPosts(f.request()), { code: "routing_budget" });
  assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 20);
});
test("cloud video preview and cover use local proxy without exposing upstream sources", async (t) => {
  const f = fixture(t),
    base = f.ctx.scraperFetch,
    video = url.replace("/photo/", "/video/");
  f.ctx.scraperFetch = async (u, o) =>
    u.includes("/datasets/")
      ? Response.json([
          {
            id: "123",
            webVideoUrl: video,
            mediaUrls: ["https://v16.tiktokcdn.com/video.mp4?sig=secret"],
            videoMeta: { coverUrl: "https://p16.tiktokcdn.com/cover.jpg" },
          },
        ])
      : base(u, o);
  const r = await f.service.startPosts({ ...f.request(), urls: [video] });
  const a = await f.service.resolvePost(r.id, "123");
  const result = f.ctx.publicAnalysis(a);
  assert.match(result.media[0].preview, /^\/api\/public-scraper\/runs\//);
  assert.match(result.media[0].thumbnail, /^\/api\/public-scraper\/runs\//);
  assert.equal(JSON.stringify(result).includes("tiktokcdn"), false);
});
