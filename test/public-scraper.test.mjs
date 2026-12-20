import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createContext } from "../server/core.mjs";
import { profileInput, actorInput, normalizePosts } from "../server/scraper-adapters.mjs";
import { createPublicScraper } from "../server/public-scraper.mjs";
import { previewContentType } from "../server/scraper-media.mjs";
test("profile source reference restores cloud post without another paid start", async (t) => {
  const f = fixture(t);
  const r = await f.service.start({
    requestId: crypto.randomUUID(),
    platform: "instagram",
    profile: "user",
    limit: 1,
    budget: 0.05,
  });
  await f.service.status(r.id, true);
  const a = [...f.ctx.extractor.cache.values()][0];
  assert.equal(a.sourceRef.runId, r.id);
  assert.equal((await f.service.resolvePost(r.id, a.post.postId)).post.postId, a.post.postId);
  assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 1);
});
test("same-origin preview rejects active HTML/SVG content", () => {
  for (const type of ["text/html", "image/svg+xml", "application/javascript"])
    assert.throws(() => previewContentType(type, "image"), { code: "invalid_media_type" });
  assert.equal(previewContentType("image/png", "image"), "image/png");
});
test("queued Apify media retains its own source even after snapshot eviction", async (t) => {
  const f = fixture(t),
    run = await f.service.start({
      requestId: crypto.randomUUID(),
      platform: "instagram",
      profile: "user",
      limit: 1,
      budget: 0.05,
    });
  await f.service.status(run.id, true);
  const m = [...f.ctx.extractor.cache.values()][0].media[0];
  assert.ok(m.detail.keyHash);
  const source = path.join(f.root, "sample.png");
  const generated = await f.ctx.run("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=red:s=8x8",
    "-frames:v",
    "1",
    source,
  ]);
  assert.equal(generated.code, 0);
  f.ctx.scraperMediaFetch = async () => {
    const stream = fs.createReadStream(source);
    stream.headers = { "content-length": fs.statSync(source).size };
    return stream;
  };
  fs.writeFileSync(path.join(f.root, "data/public-scraper.json"), "[]");
  const empty = createPublicScraper(f.ctx);
  const files = await empty.mediaDownload(
    m,
    {},
    { platform: "instagram", temp: path.join(f.root, "data/test-job") },
    {},
  );
  assert.equal(path.extname(files[0]), ".png");
});

test("profile validation binds platform/host, refuses collections, private URLs and malformed input", () => {
  assert.equal(profileInput("x", "https://twitter.com/NASA").username, "NASA");
  assert.equal(profileInput("instagram", "@natgeo").username, "natgeo");
  assert.equal(profileInput("tiktok", "https://www.tiktok.com/@tiktok").username, "tiktok");
  for (const v of [
    "https://127.0.0.1/test",
    "https://x.com.evil.test/NASA",
    "https://user:pass@x.com/NASA",
    "https://x.com/i/bookmarks",
    "https://x.com/NASA/status/123",
    "https://x.com:555/NASA",
  ])
    assert.throws(() => profileInput("x", v));
  assert.deepEqual(actorInput("instagram", "natgeo", 3), {
    usernames: ["natgeo"],
    maxPostsPerProfile: 3,
    maxPosts: 3,
  });
  assert.equal(actorInput("tiktok", "tiktok", 2).shouldDownloadVideos, true);
  assert.equal(
    actorInput("tiktok", "tiktok", 1).maxItems,
    undefined,
    "Actor counts the profile row against maxItems; per-profile resultsPerPage bounds videos instead",
  );
  assert.equal(actorInput("x", "NASA", 2).endpoint, "user-posts");
});
test("adapters normalize multi-media, skip text and reject private data", () => {
  const ig = normalizePosts(
    "instagram",
    "natgeo",
    [
      {
        id: "1",
        shortCode: "abc",
        type: "Sidecar",
        carousel: [
          { type: "Image", displayUrl: "https://scontent.cdninstagram.com/1.jpg" },
          { type: "Video", videoUrl: "https://scontent.cdninstagram.com/2.mp4" },
        ],
      },
    ],
    10,
  );
  assert.equal(ig.items[0].media.length, 2);
  const tt = normalizePosts(
    "tiktok",
    "tiktok",
    [
      {
        id: "123",
        webVideoUrl: "https://www.tiktok.com/@tiktok/video/123",
        mediaUrls: ["https://api.apify.com/v2/key-value-stores/abc/records/video.mp4?token=secret"],
        videoMeta: { width: 100 },
      },
    ],
    2,
  );
  assert.equal(tt.items[0].media[0].type, "video");
  assert.equal(JSON.stringify(tt).includes("token=secret"), false);
  const photos = normalizePosts(
    "tiktok",
    "tiktok",
    [
      {
        id: "456",
        slideshowImageLinks: [
          "https://p16.tiktokcdn.com/a.jpg",
          "https://p16.tiktokcdn.com/b.webp",
        ],
      },
    ],
    1,
  );
  assert.equal(photos.items[0].media.length, 2);
  assert.ok(photos.items[0].media.every((m) => m.type === "image"));
  const x = normalizePosts(
    "x",
    "NASA",
    [
      {
        id: "123",
        media: [
          {
            type: "video",
            variants: [
              { content_type: "video/mp4", bitrate: 100, url: "https://video.twimg.com/low.mp4" },
              { content_type: "video/mp4", bitrate: 200, url: "https://video.twimg.com/high.mp4" },
            ],
          },
        ],
      },
      { id: "124", text: "no media" },
    ],
    2,
  );
  assert.equal(x.items[0].media[0].url, "https://video.twimg.com/high.mp4");
  assert.throws(() => normalizePosts("instagram", "user", [{ isPrivate: true }], 1), {
    code: "private_profile",
  });
});
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-public-scraper-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = createContext({ root, env: {} });
  ctx.apiSettings = {
    resolveApify: async () => ({ token: "test-server-token", actor: "owner~actor" }),
  };
  ctx.extractor = { cache: new Map(), normalizeUrl: (url) => ({ url, platform: "instagram" }) };
  ctx.transfers = {
    enqueue: (url, options, extra) => ({
      id: "job",
      url,
      options,
      source: extra.source,
      mediaIds: extra.mediaIds,
    }),
  };
  const calls = [];
  ctx.scraperFetch = async (url, options) => {
    calls.push({ url, options });
    const body = url.endsWith("/abort")
      ? { data: { status: "ABORTED" } }
      : url.includes("/runs?")
        ? { data: { id: "remoteRun", status: "READY" } }
        : url.includes("/actor-runs/")
          ? {
              data: {
                id: "remoteRun",
                status: "SUCCEEDED",
                defaultDatasetId: "dataset",
                usageTotalUsd: 0.001,
              },
            }
          : [
              {
                id: "1",
                shortCode: "abc",
                displayUrl: "https://scontent.cdninstagram.com/a.jpg",
                type: "Image",
              },
            ];
    return new Response(JSON.stringify(body));
  };
  return { ctx, service: createPublicScraper(ctx), calls, root };
}
test("Apify run is explicit, bounded, deduplicated and reused by media selection", async (t) => {
  const f = fixture(t),
    request = {
      requestId: crypto.randomUUID(),
      platform: "instagram",
      profile: "natgeo",
      limit: 2,
      budget: 0.05,
    };
  const [a, b] = await Promise.all([f.service.start(request), f.service.start(request)]);
  assert.equal(a.id, b.id);
  assert.equal(f.calls.filter((c) => c.options.method === "POST").length, 1);
  assert.match(f.calls[0].url, /maxTotalChargeUsd=0.05/);
  assert.equal(f.calls[0].options.redirect, "error");
  const state = await f.service.status(a.id, true);
  assert.equal(state.state, "SUCCEEDED");
  assert.equal(state.items.length, 1);
  assert.equal(JSON.stringify(state).includes("test-server-token"), false);
  const jobs = await f.service.download(a.id, {
    selections: [{ postId: state.items[0].id, mediaIds: ["media_1"] }],
  });
  assert.equal(jobs[0].source, "SCRAPER");
  assert.equal(
    f.calls.filter((c) => c.options.method === "POST").length,
    1,
    "download must not rerun paid extraction",
  );
  await assert.rejects(
    f.service.download(a.id, { selections: [{ postId: "foreign", mediaIds: ["media_1"] }] }),
  );
  assert.ok(fs.existsSync(path.join(f.root, "data/public-scraper.json")));
});
test("missing credentials, upstream rejection and token changes are explicit and never leak upstream bodies", async (t) => {
  const f = fixture(t);
  f.ctx.apiSettings.resolveApify = async () => ({ token: "", actor: "owner~actor" });
  await assert.rejects(
    f.service.start({
      requestId: crypto.randomUUID(),
      platform: "x",
      profile: "NASA",
      limit: 1,
      budget: 0.05,
    }),
    { code: "api_key_missing" },
  );
  assert.equal(f.calls.length, 0);
  const h = fixture(t);
  const run = await h.service.start({
    requestId: crypto.randomUUID(),
    platform: "instagram",
    profile: "user",
    limit: 1,
    budget: 0.05,
  });
  assert.equal((await h.service.cancel(run.id)).state, "ABORTED");
  assert.ok(h.calls.some((c) => c.url.endsWith("/abort") && c.options.method === "POST"));
  const next = await h.service.start({
    requestId: crypto.randomUUID(),
    platform: "instagram",
    profile: "other",
    limit: 1,
    budget: 0.05,
  });
  h.ctx.apiSettings.resolveApify = async () => ({ token: "different-token", actor: "owner~actor" });
  const count = h.calls.length;
  await assert.rejects(h.service.status(next.id, true), { code: "api_key_changed" });
  assert.equal(h.calls.length, count);
});
test("empty and rejected datasets become terminal without repeated fetches", async (t) => {
  const f = fixture(t),
    original = f.ctx.scraperFetch;
  f.ctx.scraperFetch = async (url, options) =>
    url.includes("/datasets/") ? new Response("[]") : original(url, options);
  const run = await f.service.start({
    requestId: crypto.randomUUID(),
    platform: "instagram",
    profile: "user",
    limit: 1,
    budget: 0.05,
  });
  await f.service.status(run.id, true);
  const n = f.calls.length;
  await f.service.status(run.id, true);
  assert.equal(f.calls.length, n);
  const second = await f.service.start({
    requestId: crypto.randomUUID(),
    platform: "instagram",
    profile: "privateuser",
    limit: 1,
    budget: 0.05,
  });
  f.ctx.scraperFetch = async (url, options) =>
    url.includes("/datasets/") ? new Response('[{"isPrivate":true}]') : original(url, options);
  assert.equal((await f.service.status(second.id, true)).state, "FAILED");
  assert.equal((await f.service.status(second.id, true)).code, "private_profile");
});
test("uncertain paid start is not silently retried with a new request identity", async (t) => {
  const f = fixture(t);
  let posts = 0;
  f.ctx.scraperFetch = async () => {
    posts++;
    throw Error("socket disconnected after acceptance");
  };
  const request = {
    platform: "x",
    profile: "NASA",
    limit: 1,
    budget: 0.05,
    requestId: crypto.randomUUID(),
  };
  const run = await f.service.start(request);
  assert.equal(run.state, "UNKNOWN");
  const next = await f.service.start({ ...request, requestId: crypto.randomUUID() });
  assert.equal(next.id, run.id);
  assert.equal(posts, 1);
});
test("orphaned active runs are reconciled before the active limit is enforced", async (t) => {
  const f = fixture(t);
  for (const profile of ["one", "two", "three"])
    await f.service.start({
      requestId: crypto.randomUUID(),
      platform: "instagram",
      profile,
      limit: 1,
      budget: 0.05,
    });
  const run = await f.service.start({
    requestId: crypto.randomUUID(),
    platform: "instagram",
    profile: "four",
    limit: 1,
    budget: 0.05,
  });
  assert.equal(run.state, "READY");
});
