import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createExtractor, filename, watermarked } from "../server/extractor.mjs";

const video = {
  id: "123",
  uploader_id: "user",
  formats: [{ format_id: "720", ext: "mp4", vcodec: "h264", acodec: "aac", height: 720 }],
};
const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
const bad = (stderr) => ({ code: 1, stdout: "", stderr });
test("Downloader image output passes through PNG normalization while bookmark output stays original", async (t) => {
  const f = fixture(t);
  const media = {
    id: "photo",
    index: 1,
    type: "image",
    engine: "gallery-dl",
    detail: { extension: "webp" },
    formats: [],
  };
  f.ctx.run = async (tool, args) => {
    if (tool === "ffmpeg") {
      assert.ok(args.includes("png"));
      fs.writeFileSync(args.at(-1), "converted PNG");
    } else fs.writeFileSync(path.join(args[args.indexOf("-D") + 1], "photo.webp"), "original");
    return { code: 0, stdout: "", stderr: "" };
  };
  for (const source of ["DOWNLOADER", "BATCHER", "SCRAPER"]) {
    const files = await f.engine.download(
      media,
      {},
      {
        source,
        platform: "instagram",
        url: "https://www.instagram.com/p/abc/",
        temp: path.join(f.temp, source),
      },
    );
    assert.equal(path.extname(files[0]), source === "DOWNLOADER" ? ".png" : ".webp");
  }
});
test("download delivers the final yt-dlp output rather than leftover intermediate streams", async (t) => {
  const f = fixture(t, [
    ok(video),
    (_tool, args) => {
      const target = args[args.indexOf("-o") + 1].replace("%(ext)s", "mp4");
      fs.writeFileSync(target, "final");
      fs.writeFileSync(target.replace(".mp4", ".f137.mp4"), "partial video");
      fs.writeFileSync(target.replace(".mp4", ".f140.m4a"), "partial audio");
      return { code: 0, stdout: "BMZ_FILE:" + target + "\n", stderr: "" };
    },
  ]);
  const a = await f.engine.analyze("https://www.tiktok.com/@user/video/123");
  const files = await f.engine.download(
    a.media[0],
    {},
    { platform: "tiktok", url: a.url, analysis: a, temp: path.join(f.temp, "job") },
  );
  assert.equal(files.length, 1);
  assert.equal(fs.readFileSync(files[0], "utf8"), "final");
});
function fixture(t, results = [], env = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-extractor-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const calls = [];
  let cookieReads = 0,
    revision = "one";
  const ctx = {
    config: {
      root: path.resolve("."),
      data: temp,
      output: temp,
      get: (k, d) => env[k] ?? d,
      executable: (k) => k,
    },
    error: (code, message, action, status) =>
      Object.assign(new Error(message), { code, action, status }),
    accounts: {
      cookieFile: async () => {
        cookieReads++;
        return env.cookie || "";
      },
      sessionRevision: async () => revision,
    },
    run: async (tool, args, options) => {
      calls.push({ tool, args, options });
      const result = results.shift();
      return typeof result === "function" ? result(tool, args, options) : result || ok([]);
    },
  };
  return {
    ctx,
    engine: createExtractor(ctx),
    calls,
    temp,
    cookieReads: () => cookieReads,
    revision: (v) => {
      revision = v;
    },
  };
}
test("both entrypoints share router without recursion", async (t) => {
  const f = fixture(t);
  let calls = 0;
  f.ctx.tiktokRouter = {
    resolve: async (url) => {
      calls++;
      return { url, post: { platform: "tiktok" }, media: [] };
    },
  };
  await f.engine.analyze("https://www.tiktok.com/@owner/video/123");
  assert.equal(calls, 1);
  assert.equal(typeof f.engine.analyzeLocal, "function");
  assert.equal(f.calls.length, 0);
});
test("challenge is not an extractor update and stops additional extractor requests", async (t) => {
  const f = fixture(t, [
    { code: 1, stderr: "captcha challenge verification required", stdout: "" },
  ]);
  await assert.rejects(f.engine.analyze("https://www.tiktok.com/@owner/video/123"), {
    code: "challenge_required",
  });
  assert.equal(f.calls.length, 1);
  assert.equal(
    /update/i.test(f.engine.classify("tiktok", "HTTP Error 403: Forbidden").action),
    false,
  );
});
test("challenge after impersonation stops before reading another session", async (t) => {
  const f = fixture(
    t,
    [
      { code: 1, stderr: "HTTP Error 403: Forbidden", stdout: "" },
      { code: 1, stderr: "captcha challenge", stdout: "" },
    ],
    { cookie: "cookie-file" },
  );
  await assert.rejects(f.engine.analyze("https://www.tiktok.com/@owner/video/123"), {
    code: "challenge_required",
  });
  assert.equal(f.calls.length, 2);
  assert.equal(f.cookieReads(), 0);
});
test("normalizes canonical URLs and refuses unsupported hosts, credentials, ports and paths", (t) => {
  const { engine } = fixture(t);
  for (const [input, url] of [
    ["http://mobile.twitter.com/user/status/123/video/1?x=y", "https://x.com/user/status/123"],
    ["https://instagram.com/user/reels/Ab_12/?secret=x", "https://www.instagram.com/reel/Ab_12/"],
    ["https://m.tiktok.com/share/video/123", "https://www.tiktok.com/@_/video/123"],
  ])
    assert.equal(engine.normalizeUrl(input).url, url);
  for (const input of [
    "file:///etc/passwd",
    "https://127.0.0.1/a",
    "https://instagram.com.evil.test/p/a",
    "https://user:pass@x.com/u/status/1",
    "https://x.com:3000/u/status/1",
    "https://x.com/home",
    "https://tiktok.com/@user",
    "https://instagram.com/explore/",
  ])
    assert.throws(() => engine.normalizeUrl(input), { code: "invalid_url" });
});
test("filename cannot traverse and protects Windows reserved names", () => {
  assert.equal(filename("CON", {}, 1), "_CON");
  assert.ok(
    !/[\\/%]/.test(filename("{title}_{postid}", { title: "../../evil", postId: "../a" }, 1)),
  );
});
test("short link rejects an off-platform redirect before making its request", async (t) => {
  const { ctx, engine } = fixture(t);
  let requests = 0;
  ctx.fetch = async () => {
    requests++;
    return { status: 302, headers: new Headers({ location: "http://127.0.0.1/admin" }) };
  };
  await assert.rejects(engine.analyze("https://vm.tiktok.com/ABC/?required=1"), {
    code: "invalid_url",
  });
  assert.equal(requests, 1);
});
test("anonymous success preserves formats, strips secrets and caches metadata", async (t) => {
  const n = structuredClone(video);
  n.http_headers = { Cookie: "secret", Authorization: "secret", Referer: "safe" };
  const f = fixture(t, [ok(n)]);
  const a = await f.engine.analyze("https://tiktok.com/@user/video/123?x=1");
  assert.equal(a.media[0].formats[1].id, "720");
  assert.ok(!JSON.stringify(a).includes("secret"));
  assert.equal(f.cookieReads(), 0);
  assert.equal(await f.engine.analyze(a.url), a);
  assert.equal(f.calls.length, 1);
  assert.equal(f.engine.byId(a.jobId), a);
});
test("IG bundled plugin provides a complete mixed carousel without gallery fallback", async (t) => {
  const f = fixture(t, [
    ok({
      _bmz_complete: true,
      entries: [
        { url: "https://cdn.test/a.jpg", _bmz_media_type: "image" },
        { url: "https://cdn.test/a.mp4" },
      ],
    }),
  ]);
  const a = await f.engine.analyze("https://instagram.com/p/ABC/");
  assert.deepEqual(
    a.media.map((m) => m.type),
    ["image", "video"],
  );
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].args.includes("--plugin-dirs"));
  const plugin = f.calls[0].args[f.calls[0].args.indexOf("--plugin-dirs") + 1];
  assert.ok(fs.existsSync(path.join(plugin, "bmz/yt_dlp_plugins/extractor/bmz_instagram.py")));
});
test("gallery fills mixed tweet while preserving yt formats and stable IDs", async (t) => {
  const f = fixture(t, [
    ok(video),
    ok([
      [3, "https://cdn.test/a.jpg", { extension: "jpg" }],
      [3, "https://cdn.test/a.mp4", { extension: "mp4" }],
    ]),
  ]);
  const a = await f.engine.analyze("https://x.com/user/status/123");
  assert.deepEqual(
    a.media.map((m) => m.id),
    ["media_1", "media_2"],
  );
  assert.equal(a.media[1].index, 2);
  assert.equal(a.media[1].engine, "yt-dlp");
  assert.equal(a.media[1].formats[1].id, "720");
});
test("login fallback reads imported cookies once and carries them to gallery", async (t) => {
  const f = fixture(
    t,
    [bad("login required"), ok(video), ok([[3, "https://cdn.test/a.mp4", { extension: "mp4" }]])],
    { cookie: "owned-cookie.txt" },
  );
  await f.engine.analyze("https://x.com/user/status/123");
  assert.equal(f.cookieReads(), 1);
  assert.ok(!f.calls[0].args.includes("--cookies"));
  assert.ok(f.calls[1].args.includes("owned-cookie.txt"));
  assert.ok(f.calls[2].args.includes("owned-cookie.txt"));
});
test("plain IG forbidden is terminal; TikTok optionally tries impersonation before session", async (t) => {
  const ig = fixture(t, [bad("HTTP 403 Forbidden")], { BMZ_EXTRACTOR_BROWSER: "chrome" });
  await assert.rejects(ig.engine.analyze("https://instagram.com/p/ABC/"), {
    code: "http_forbidden",
  });
  assert.equal(ig.calls.length, 1);
  assert.equal(ig.cookieReads(), 0);
  const tt = fixture(
    t,
    [bad("HTTP 403 Forbidden"), bad("impersonation not available"), ok(video)],
    { cookie: "owned.txt" },
  );
  await tt.engine.analyze("https://tiktok.com/@user/video/123");
  assert.equal(tt.calls.length, 3);
  assert.ok(tt.calls[1].args.includes("--impersonate"));
  assert.ok(!tt.calls[2].args.includes("--impersonate"));
  assert.ok(tt.calls[2].args.includes("--cookies"));
});
test("DRM and private errors never fall through to another extractor", async (t) => {
  for (const [result, code] of [
    [ok({ has_drm: true }), "drm"],
    [bad("private post"), "private"],
  ]) {
    const f = fixture(t, [result]);
    await assert.rejects(f.engine.analyze("https://instagram.com/p/ABC/"), { code });
    assert.equal(f.calls.length, 1);
  }
});
test("TikTok photo pipeline filters music and cover; retains valid partial images", async (t) => {
  const f = fixture(t, [
    ok([
      [3, "https://p16.tiktokcdn.com/a.jpg", { type: "image", num: 2 }],
      [3, "https://p16.tiktokcdn.com/b.jpg", { type: "image", num: 1 }],
      [3, "https://p16.tiktokcdn.com/music.mp3", { type: "audio" }],
      [-1, { error: "HttpError", message: "403" }],
    ]),
  ]);
  const a = await f.engine.analyze("https://tiktok.com/@user/photo/123");
  assert.equal(a.postType, "SLIDESHOW");
  assert.deepEqual(
    a.media.map((m) => m.index),
    [1, 2],
  );
  assert.ok(f.calls[0].args.includes("extractor.tiktok.audio=false"));
  assert.equal(a.media[0].detail._bmz_photo, true);
});
test("TikTok photo yt fallback uses canonical photo URL in resulting analysis", async (t) => {
  const f = fixture(t, [
    bad("extraction failed"),
    ok({
      imagePost: {
        images: [
          {
            imageURL: { urlList: ["https://p16.tiktokcdn.com/a.jpg"] },
            imageWidth: 120,
            imageHeight: 240,
          },
        ],
      },
    }),
  ]);
  const a = await f.engine.analyze("https://tiktok.com/@user/photo/123");
  assert.equal(a.postType, "PHOTO");
  assert.match(a.url, /\/photo\/123$/);
  assert.match(f.calls[1].args.at(-1), /\/video\/123$/);
  assert.equal(a.media[0].width, 120);
});
test("browser fallback validates post identity, CDN, watermark and user-agent headers", (t) => {
  const { engine } = fixture(t);
  const url = "https://tiktok.com/@user/video/123";
  const post = { id: "123", media: [{ type: "video", source: "https://v16.tiktokcdn.com/a.mp4" }] };
  const a = engine.browserPost(url, post, "Fixture/1");
  assert.equal(a.media[0].preview, post.media[0].source);
  assert.equal(a.media[0].detail.http_headers["User-Agent"], "Fixture/1");
  assert.throws(() => engine.browserPost(url, { ...post, id: "456" }, "Fixture"), {
    code: "invalid_browser_media",
  });
  assert.throws(() => engine.browserPost(url, post, "bad\r\nCookie: secret"), {
    code: "invalid_browser_media",
  });
  for (const source of [
    "https://127.0.0.1/a",
    "https://tiktokcdn.com.evil.test/a",
    "https://user:pass@tiktokcdn.com/a",
  ])
    assert.throws(
      () => engine.browserPost(url, { ...post, media: [{ type: "video", source }] }, "Fixture"),
      { code: "invalid_media_url" },
    );
  assert.throws(
    () =>
      engine.browserPost(
        url,
        { ...post, media: [{ ...post.media[0], watermarked: true }] },
        "Fixture",
      ),
    { code: "NO_CLEAN_SOURCE" },
  );
});
test("TikTok clean selector pins playback and separate audio, refusing explicit watermarks", async (t) => {
  for (const label of ["non-watermarked", "non watermarked", "not watermarked", "unwatermarked"])
    assert.equal(watermarked({ format_note: label }), false);
  const n = {
    formats: [
      {
        format_id: "download",
        format_note: "watermarked",
        vcodec: "h264",
        acodec: "aac",
        height: 2160,
      },
      {
        format_id: "play",
        format_note: "Direct video",
        vcodec: "h264",
        acodec: "none",
        height: 1080,
      },
      { format_id: "audio", vcodec: "none", acodec: "aac", abr: 256 },
    ],
  };
  const f = fixture(t, [
    ok(n),
    (_tool, args) => {
      const output = args[args.indexOf("-o") + 1].replace("%(ext)s", "mp4");
      fs.writeFileSync(output, "media");
      return ok({});
    },
  ]);
  const a = await f.engine.analyze("https://tiktok.com/@user/video/123");
  assert.ok(!a.media[0].formats.some((v) => v.id === "download"));
  await f.engine.download(
    a.media[0],
    {},
    { platform: "tiktok", url: a.url, analysis: a, temp: path.join(f.temp, "job") },
  );
  const args = f.calls[1].args,
    selector = args[args.indexOf("-f") + 1];
  assert.match(selector, /^play\[/);
  assert.ok(selector.includes("+audio["));
  assert.ok(!selector.includes("bv*"));
  assert.ok(args.includes(a.url));
  assert.ok(!args.includes("--load-info-json"));
});
test("gallery download uses file JSON progress config and delivers no JSON or partials", async (t) => {
  const f = fixture(t, [
    ok([[3, "https://cdn.test/a.jpg", { extension: "jpg" }]]),
    (_tool, args, opts) => {
      const dir = args[args.indexOf("-D") + 1];
      const cfg = JSON.parse(fs.readFileSync(args[args.indexOf("--config-json") + 1]));
      assert.equal(cfg.output.mode["progress-total"], "\rBMZG:{3}|{1}|{0}|{2}\n");
      fs.writeFileSync(path.join(dir, "a.jpg"), "image");
      fs.writeFileSync(path.join(dir, "a.part"), "partial");
      opts.onLine("Cookie: secret");
      opts.onLine("BMZG:100|10|10|0");
      return ok({});
    },
  ]);
  const a = await f.engine.analyze("https://instagram.com/user/");
  const progress = [];
  const files = await f.engine.download(
    a.media[0],
    {},
    { platform: "instagram", url: a.url, analysis: a, temp: path.join(f.temp, "job") },
    { onProgress: (s) => progress.push(s) },
  );
  assert.equal(files.length, 1);
  assert.match(files[0], /a\.jpg$/);
  assert.deepEqual(progress, ["BMZG:100|10|10|0"]);
});
test("signed URL failure refreshes exactly once and refuses changed media", async (t) => {
  const n = { _bmz_complete: true, url: "https://cdn.test/old.mp4", id: "123" };
  const f = fixture(t, [
    ok(n),
    bad("HTTP 403 Forbidden"),
    ok({ ...n, url: "https://cdn.test/fresh.mp4" }),
    (_tool, args) => {
      const info = JSON.parse(fs.readFileSync(args[args.indexOf("--load-info-json") + 1]));
      assert.equal(info.url, "https://cdn.test/fresh.mp4");
      fs.writeFileSync(args[args.indexOf("-o") + 1].replace("%(ext)s", "mp4"), "media");
      return ok({});
    },
  ]);
  const a = await f.engine.analyze("https://instagram.com/p/ABC/");
  await f.engine.download(
    a.media[0],
    {},
    { platform: "instagram", url: a.url, analysis: a, temp: path.join(f.temp, "job") },
  );
  assert.equal(f.calls.length, 4);
});
test("images refuse audio before starting tool, and unsafe custom formats cannot reach CLI", async (t) => {
  const f = fixture(t);
  const a = f.engine.browserPost(
    "https://tiktok.com/@user/photo/123",
    { id: "123", media: [{ type: "image", source: "https://p16.tiktokcdn.com/a.jpg" }] },
    "Fixture",
  );
  const job = { platform: "tiktok", url: a.url, analysis: a, temp: path.join(f.temp, "job") };
  await assert.rejects(f.engine.download(a.media[0], { audio: "mp3" }, job), { code: "no_audio" });
  await assert.rejects(f.engine.download(a.media[0], { format: "best;evil" }, job), {
    code: "invalid_format",
  });
  assert.equal(f.calls.length, 0);
});
test("account revision invalidates cached direct URLs", async (t) => {
  const f = fixture(t, [ok(video), ok(video)]);
  const url = "https://tiktok.com/@user/video/123";
  await f.engine.analyze(url);
  f.revision("two");
  await f.engine.analyze(url);
  assert.equal(f.calls.length, 2);
});
test("X saved verification reaches EOF and rejects incomplete or unrepresented warnings", async (t) => {
  const f = fixture(
    t,
    [
      {
        ...ok([[2, { tweet_id: "123", author: { id: "12" } }]]),
        stderr: "[twitter][warning] Media unavailable (123 - 'unavailable')",
      },
      { ...ok([]), stderr: "[twitter][warning] incomplete source" },
    ],
    { cookie: "owned.txt" },
  );
  const rows = await f.engine.bookmarks("x", "https://x.com/i/bookmarks", 0, 0);
  assert.equal(rows.length, 1);
  assert.ok(!f.calls[0].args.includes("--post-range"));
  assert.equal(f.calls[0].options.timeout, 120000);
  await assert.rejects(f.engine.bookmarks("x", "https://x.com/i/bookmarks", 0, 0));
});
test("saved metadata uses owner session and offset, without media resolution", async (t) => {
  const f = fixture(t, [ok([])], { cookie: "owned.txt" });
  assert.deepEqual(
    await f.engine.bookmarks("instagram", "https://instagram.com/owner/saved/", 50, 50),
    [],
  );
  assert.ok(f.calls[0].args.includes("51-100"));
  assert.ok(f.calls[0].args.includes("--dump-json"));
  assert.ok(!f.calls[0].args.includes("--resolve-json"));
});
test("persisted TikTok choice cannot switch to a newly introduced best source", async (t) => {
  const f = fixture(t, [
    ok(video),
    (_tool, args) => {
      fs.writeFileSync(args[args.indexOf("-o") + 1].replace("%(ext)s", "mp4"), "media");
      return ok({});
    },
    (_tool, args) => {
      assert.match(args[args.indexOf("-f") + 1], /^720\[/);
      return ok({});
    },
  ]);
  const a = await f.engine.analyze("https://tiktok.com/@user/video/123"),
    m = a.media[0],
    job = { platform: "tiktok", url: a.url, analysis: a, temp: path.join(f.temp, "job") };
  await f.engine.download(m, {}, job);
  m.detail.formats.push({ format_id: "play_new", height: 2160, vcodec: "h264", acodec: "aac" });
  m.detail._bmz_best_video = "play_new";
  await f.engine.download(m, {}, job);
  m.detail.formats[0].watermarked = true;
  await assert.rejects(f.engine.download(m, {}, job), { code: "format_unavailable" });
  assert.equal(f.calls.length, 3);
});
test("repeated expired direct source is attempted twice, then marked nonautomatic", async (t) => {
  const n = { _bmz_complete: true, id: "123", url: "https://cdn.test/a.mp4" };
  const f = fixture(t, [ok(n), bad("403 Forbidden"), ok(n), bad("403 Forbidden")]);
  const a = await f.engine.analyze("https://instagram.com/p/ABC/");
  await assert.rejects(
    f.engine.download(
      a.media[0],
      {},
      { platform: "instagram", url: a.url, analysis: a, temp: path.join(f.temp, "job") },
    ),
    (e) => e.code === "http_forbidden" && e.automaticRetry === false,
  );
  assert.equal(f.calls.length, 4);
});
test("cancelled download never reports existing bytes as completed", async (t) => {
  const f = fixture(t, [ok(video), () => bad("stopped")]);
  const a = await f.engine.analyze("https://tiktok.com/@user/video/123");
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    f.engine.download(
      a.media[0],
      {},
      { platform: "tiktok", url: a.url, analysis: a, temp: path.join(f.temp, "job") },
      { signal: controller.signal },
    ),
    { code: "stopped" },
  );
});
test("stayLogin false prevents configured browser fallback without blocking explicit imported session", async (t) => {
  const f = fixture(t, [bad("login required")], { BMZ_EXTRACTOR_BROWSER: "chrome" });
  f.ctx.accounts.sessions = () => ({ x: { stayLogin: false } });
  await assert.rejects(f.engine.analyze("https://x.com/user/status/123"), {
    code: "login_required",
  });
  assert.equal(f.calls.length, 1);
  await assert.rejects(f.engine.bookmarks("x", "https://x.com/i/bookmarks", 0, 50), {
    code: "login_required",
  });
  assert.equal(f.calls.length, 1);
  const imported = fixture(t, [bad("login required"), ok(video)], {
    cookie: "explicit.txt",
    BMZ_EXTRACTOR_BROWSER: "chrome",
  });
  imported.ctx.accounts.sessions = () => ({ tiktok: { stayLogin: false } });
  await imported.engine.analyze("https://tiktok.com/@user/video/123");
  assert.ok(imported.calls[1].args.includes("explicit.txt"));
});
test("classified errors preserve Java message and action text", (t) => {
  const { engine } = fixture(t);
  const error = engine.classify("instagram", "HTTP 403 Forbidden");
  assert.equal(error.message, "Instagram menolak permintaan dengan HTTP 403.");
  assert.equal(
    error.action,
    "403 tidak selalu berarti login; update extractor dan periksa akses di browser Anda.",
  );
  assert.equal(
    engine.classify("x", "private post").message,
    "post ini privat atau akses tidak diizinkan.",
  );
});
test("expired source refresh receives download cancellation signal", async (t) => {
  const controller = new AbortController();
  const n = { _bmz_complete: true, id: "123", url: "https://cdn.test/a.mp4" };
  const f = fixture(t, [
    ok(n),
    async (_tool, _args, options) => {
      assert.equal(options.signal, controller.signal);
      controller.abort();
      throw Object.assign(new Error("cancelled"), { code: "stopped" });
    },
  ]);
  const a = await f.engine.analyze("https://instagram.com/p/ABC/");
  a.media[0].detail._bmz_source_at = Date.now() - 1000000;
  await assert.rejects(
    f.engine.download(
      a.media[0],
      {},
      { platform: "instagram", url: a.url, analysis: a, temp: path.join(f.temp, "job") },
      { signal: controller.signal },
    ),
    { code: "stopped" },
  );
  assert.equal(f.calls.length, 2);
});
test("failed signed URL refresh disables automatic whole-job retries", async (t) => {
  const n = { _bmz_complete: true, id: "123", url: "https://cdn.test/a.mp4" };
  const f = fixture(t, [ok(n), bad("403 Forbidden"), bad("connection refused")]);
  const a = await f.engine.analyze("https://instagram.com/p/ABC/");
  await assert.rejects(
    f.engine.download(
      a.media[0],
      {},
      { platform: "instagram", url: a.url, analysis: a, temp: path.join(f.temp, "job") },
    ),
    (e) => e.code === "network" && e.automaticRetry === false,
  );
  assert.equal(f.calls.length, 3);
});
