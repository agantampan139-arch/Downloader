import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createTransfers } from "../server/transfers.mjs";

function fixture(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-transfers-"));
  const data = path.join(root, "data"),
    output = path.join(root, "downloads");
  fs.mkdirSync(data);
  fs.mkdirSync(output);
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  const analysis = {
    success: true,
    jobId: "analysis",
    url: "https://example.com/post",
    post: { platform: "x", postId: "post", title: "Title", author: "Author" },
    media: [
      { id: "one", type: "video" },
      { id: "two", type: "image" },
    ],
  };
  let downloading = 0,
    maxDownloading = 0,
    mode = "success";
  const ctx = {
    config: {
      root,
      data,
      output,
      get: (key, fallback) =>
        ({ BMZ_RETRIES: 0, BMZ_BACKOFF_SECONDS: 0, BMZ_CONCURRENCY: 2 })[key] ?? fallback,
    },
    error: (code, message, action, status) =>
      Object.assign(new Error(message), { code, action, status }),
    readJson: (file, fallback) => {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        return fallback;
      }
    },
    writeJson: (file, value) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + ".tmp", JSON.stringify(value));
      fs.renameSync(file + ".tmp", file);
    },
    events: new EventEmitter(),
    extractor: {
      normalizeUrl(url) {
        if (typeof url !== "string" || !url.startsWith("https://"))
          throw Object.assign(new Error("url"), { code: "invalid_url" });
        return { url, platform: "x" };
      },
      analyze: async () => analysis,
      byId(id) {
        if (id !== "analysis") throw Object.assign(new Error("expired"), { code: "expired" });
        return analysis;
      },
      async download(media, options, job, { signal, onProgress }) {
        downloading++;
        maxDownloading = Math.max(maxDownloading, downloading);
        try {
          await delay(5, null, { signal });
          onProgress("BMZ:50%|12MiB/s|1s");
          const file = path.join(job.temp, "same.mp4");
          fs.writeFileSync(file, media.id);
          return [file];
        } finally {
          downloading--;
        }
      },
    },
    zip: async (entries, target) =>
      fs.writeFileSync(
        target,
        entries.map((entry) => `${entry.name}:${fs.readFileSync(entry.path)}`).join("\n"),
      ),
    file: async (req, res, file, hooks = {}) => {
      assert.ok(fs.existsSync(file));
      if (req.method === "HEAD") return;
      if (mode === "fail") {
        hooks.onFailure?.(new Error("interrupted"));
        throw new Error("interrupted");
      }
      hooks.onComplete?.();
    },
    send: (res, value) => {
      res.value = value;
    },
    body: async (req) => req.body,
  };
  Object.assign(ctx, overrides);
  const service = createTransfers(ctx);
  t.after(async () => {
    await service.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    data,
    output,
    ctx,
    service,
    analysis,
    mode: (value) => {
      mode = value;
    },
    maxDownloading: () => maxDownloading,
  };
}
test("cloud queue resumes without a new actor run after UI eviction", async (t) => {
  const f = fixture(t);
  const ref = { kind: "apify", runId: "run", postId: "post", keyHash: "hash" };
  f.analysis.sourceRef = ref;
  const j = f.service.enqueue(f.analysis.url, {}, { analysis: f.analysis });
  f.service.control(j.id, "pause");
  await f.service.close();
  let hydrated = 0;
  f.ctx.publicScraper = {
    resolvePost: async () => {
      hydrated++;
      return f.analysis;
    },
  };
  f.ctx.extractor.analyze = async () => {
    throw Error("must not reanalyze/rerun");
  };
  const next = createTransfers(f.ctx);
  t.after(() => next.close());
  const resumed = next.control(j.id, "resume");
  await terminal(resumed);
  assert.equal(resumed.state, "ready");
  assert.equal(hydrated, 1);
  assert.deepEqual(next.get(j.id).sourceRef, ref);
  assert.equal(Object.hasOwn(next.publicJob(resumed), "sourceRef"), false);
});
test("verified completed assets are reused after partial failure and changed assets are downloaded again", async (t) => {
  const f = fixture(t);
  let failSecond = true;
  const calls = [];
  f.ctx.extractor.download = async (m, _o, j) => {
    calls.push(m.id);
    if (m.id === "two" && failSecond)
      throw Object.assign(Error("partial"), { code: "unavailable" });
    const file = path.join(j.temp, m.id + ".mp4");
    fs.writeFileSync(file, m.id);
    return [file];
  };
  const j = f.service.enqueue(
    f.analysis.url,
    {},
    { analysis: f.analysis, retainPartial: true, mediaIds: ["one", "two"] },
  );
  await terminal(j);
  assert.equal(j.state, "failed");
  failSecond = false;
  f.service.control(j.id, "retry");
  await terminal(j);
  assert.equal(j.state, "ready");
  assert.equal(calls.filter((id) => id === "one").length, 1);
  const asset = j.completedAssets.find((a) => a.mediaId === "one");
  fs.writeFileSync(asset.path, "changed");
  j.state = "failed";
  f.service.control(j.id, "retry");
  await terminal(j);
  assert.equal(calls.filter((id) => id === "one").length, 2);
});
test("explicit retry can use cloud again after a definitive credit failure", async (t) => {
  const f = fixture(t);
  let attempts = 0;
  f.ctx.extractor.download = async (m, _options, j, hooks) => {
    attempts++;
    if (attempts === 1) {
      hooks.onFallback(m.id);
      throw Object.assign(Error("top up"), { code: "quota_exhausted" });
    }
    if (j.fallbackMediaIds?.includes(m.id))
      throw Object.assign(Error("blocked old fallback"), { code: "http_forbidden" });
    const file = path.join(j.temp, "asset.mp4");
    fs.writeFileSync(file, "valid fixture");
    return [file];
  };
  const j = f.service.enqueue(f.analysis.url, {}, { analysis: f.analysis, mediaIds: ["one"] });
  await terminal(j);
  assert.equal(j.state, "paused");
  f.service.control(j.id, "resume");
  await terminal(j);
  assert.equal(j.state, "ready");
  assert.equal(attempts, 2);
});
test("provider credit failure pauses work until explicit resume", async (t) => {
  const f = fixture(t);
  let attempts = 0;
  f.ctx.extractor.analyze = async () => {
    attempts++;
    if (attempts === 1) throw Object.assign(Error("credit"), { code: "quota_exhausted" });
    return f.analysis;
  };
  const j = f.service.enqueue(f.analysis.url);
  await terminal(j);
  assert.equal(j.state, "paused");
  assert.equal(j.resumeReason, "quota_exhausted");
  assert.equal(attempts, 1);
  f.service.control(j.id, "resume");
  await terminal(j);
  assert.equal(j.state, "ready");
  assert.equal(attempts, 2);
});
async function terminal(job) {
  for (
    let i = 0;
    i < 300 && (!["ready", "failed", "paused", "canceled"].includes(job.state) || job.running);
    i++
  )
    await delay(5);
  assert.ok(["ready", "failed", "paused", "canceled"].includes(job.state), job.state);
  return job;
}

test("selection produces primary ZIP, strips internals, delivers only on full browser finish", async (t) => {
  const f = fixture(t),
    job = f.service.selected("analysis", ["one", "two"], {});
  await terminal(job);
  assert.equal(job.state, "ready");
  assert.equal(job.mediaCount, 2);
  assert.equal(job.files.length, 3);
  assert.ok(job.files[0].endsWith(".zip"));
  assert.deepEqual(job.completedMediaIds, ["one", "two"]);
  assert.equal("analysis" in f.service.publicJob(job), false);
  assert.equal("task" in f.service.publicJob(job), false);
  assert.throws(() => f.service.assertDelivered(job), { code: "download_incomplete" });
  await f.service.transfer({ method: "HEAD" }, {}, job.id, 0);
  assert.equal(job.deliveryStatus, "READY");
  assert.ok(fs.existsSync(job.files[0]));
  f.mode("fail");
  await assert.rejects(f.service.transfer({ method: "GET" }, {}, job.id, 0), /interrupted/);
  assert.equal(job.state, "ready");
  assert.equal(job.deliveryStatus, "READY");
  assert.ok(fs.existsSync(job.files[0]));
  f.mode("success");
  await f.service.transfer({ method: "GET" }, {}, job.id, 0);
  assert.equal(job.state, "complete");
  assert.equal(job.deliveryStatus, "COMPLETED");
  assert.equal(fs.existsSync(job.files[0]), false);
  assert.equal(f.service.assertDelivered(job), true);
});

test("invalid batch/selection/options/bundle causes zero additions", async (t) => {
  const { service } = fixture(t);
  assert.throws(() => service.batch(["https://example.com", "file:///private"]));
  assert.throws(() => service.selected("analysis", ["missing"], {}));
  assert.throws(() => service.selected("analysis", [], {}));
  assert.throws(() => service.enqueue("https://example.com", { audio: "invalid" }));
  const bundle = service.createBundle();
  assert.throws(() => service.sealBundle(bundle.id));
  service.abortBundle(bundle.id);
  assert.throws(() => service.enqueue("https://example.com", {}, { bundleId: bundle.id }));
  assert.equal(service.list().length, 0);
});

test("pause resume cancel retry and concurrency preserve existing files until explicit delivery", async (t) => {
  const f = fixture(t);
  const jobs = f.service.batch(
    Array.from({ length: 5 }, (_, i) => `https://example.com/${i}`),
    {},
  );
  f.service.control(jobs[0].id, "pause");
  assert.equal(jobs[0].state, "paused");
  f.service.control(jobs[0].id, "resume");
  f.service.control(jobs[1].id, "cancel");
  assert.equal(jobs[1].state, "canceled");
  f.service.control(jobs[1].id, "retry");
  await Promise.all(jobs.map(terminal));
  assert.ok(f.maxDownloading() <= 2);
  assert.ok(jobs.every((job) => job.state === "ready"));
  assert.throws(() => f.service.control(jobs[0].id, "resume"), { code: "invalid_state" });
});

test("transient errors retry, permanent errors and partial failures never authorize unmark", async (t) => {
  const f = fixture(t);
  const original = f.ctx.extractor.download;
  let calls = 0;
  f.ctx.config.get = (key, fallback) =>
    key === "BMZ_RETRIES" ? 1 : key === "BMZ_BACKOFF_SECONDS" ? 0 : fallback;
  f.ctx.extractor.download = (...args) => {
    if (!calls++) throw Object.assign(new Error("network"), { code: "network" });
    return original(...args);
  };
  const job = f.service.selected("analysis", ["one"], {});
  await terminal(job);
  assert.equal(job.state, "ready");
  assert.equal(job.attempt, 2);
  f.ctx.extractor.download = (media, ...args) => {
    if (media.id === "two") throw Object.assign(new Error("missing"), { code: "no_media" });
    return original(media, ...args);
  };
  const partial = f.service.selected("analysis", ["one", "two"], {}, { retainPartial: true });
  await terminal(partial);
  assert.equal(partial.state, "failed");
  assert.deepEqual(partial.completedMediaIds, ["one"]);
  assert.equal(partial.deliveryStatus, "READY");
  await f.service.transfer({ method: "GET" }, {}, partial.id, 0);
  assert.equal(partial.state, "failed");
  assert.throws(() => f.service.assertDelivered(partial));
});

test("queue history recovers interruption/active state, preserves malformed originals and legacy IDs", async (t) => {
  const f = fixture(t);
  await f.service.close();
  const sample = {
    ...f.service.publicJob({
      ...{
        id: "old-legacy-id",
        state: "complete",
        files: [path.join(f.output, "legacy.mp4")],
        mediaIds: [],
        completedMediaIds: [],
      },
    }),
  };
  fs.writeFileSync(path.join(f.output, "legacy.mp4"), "keep");
  const records = [
    sample,
    { ...sample, id: randomUUID(), state: "transferring", deliveryStatus: "TRANSFERRING" },
    { ...sample, id: randomUUID(), state: "downloading" },
    { invalid: true },
  ];
  fs.writeFileSync(path.join(f.data, "queue.json"), JSON.stringify(records));
  const recovered = createTransfers(f.ctx);
  t.after(() => recovered.close());
  assert.equal(recovered.list().length, 3);
  assert.equal(recovered.get("old-legacy-id").state, "complete");
  assert.equal(recovered.get(records[1].id).state, "ready");
  assert.equal(recovered.get(records[2].id).state, "paused");
  assert.equal(fs.readFileSync(path.join(f.output, "legacy.mp4"), "utf8"), "keep");
  assert.ok(fs.readdirSync(f.data).some((name) => name.startsWith("queue-corrupt-")));
});

test("bundle membership survives index loss; seal, interrupted stream, restart and completed ZIP gate children", async (t) => {
  const f = fixture(t),
    bundle = f.service.createBundle();
  const jobs = f.service.batch(
    ["https://example.com/1", "https://example.com/2"],
    {},
    { bundleId: bundle.id },
  );
  assert.throws(() => f.service.file(jobs[0].id, 0));
  await Promise.all(jobs.map(terminal));
  assert.equal(f.service.getBundle(bundle.id).state, "OPEN");
  f.service.sealBundle(bundle.id);
  assert.equal(f.service.getBundle(bundle.id).state, "READY");
  f.mode("fail");
  await assert.rejects(f.service.transferBundle({ method: "GET" }, {}, bundle.id));
  assert.equal(f.service.getBundle(bundle.id).state, "READY");
  assert.ok(jobs.every((job) => job.state === "ready" && fs.existsSync(job.files[0])));
  await f.service.transferBundle({ method: "HEAD" }, {}, bundle.id);
  assert.ok(jobs.every((job) => job.deliveryStatus === "READY"));
  f.mode("success");
  await f.service.transferBundle({ method: "GET" }, {}, bundle.id);
  assert.equal(f.service.getBundle(bundle.id).state, "COMPLETED");
  assert.ok(jobs.every((job) => f.service.assertDelivered(job)));
  const recovered = createTransfers(f.ctx);
  t.after(() => recovered.close());
  assert.equal(recovered.getBundle(bundle.id).state, "COMPLETED");
});

test("bundle abort validates whole membership and retains prepared files", async (t) => {
  const f = fixture(t),
    bundle = f.service.createBundle();
  const job = f.service.enqueue("https://example.com", {}, { bundleId: bundle.id });
  await terminal(job);
  const files = [...job.files];
  const result = f.service.abortBundle(bundle.id);
  assert.equal(result.state, "ABORTED");
  assert.equal(job.state, "canceled");
  assert.equal(job.bundleId, "");
  assert.ok(files.every((file) => fs.existsSync(file)));
});

test("cache token snapshot skips changed/new files and excludes unfinished/foreign outputs", async (t) => {
  const f = fixture(t),
    original = path.join(f.output, "old.mp4"),
    changed = path.join(f.output, "changed.jpg"),
    secret = path.join(f.output, "cookies.txt");
  fs.writeFileSync(original, "original");
  fs.writeFileSync(changed, "old");
  fs.writeFileSync(secret, "secret");
  const preview = f.service.previewCache();
  assert.equal(preview.files, 2);
  fs.writeFileSync(changed, "changed");
  const newFile = path.join(f.output, "new.mp4");
  fs.writeFileSync(newFile, "new");
  assert.throws(() => f.service.clearCache("tampered"), { code: "invalid_state" });
  assert.deepEqual(f.service.clearCache(preview.token), {
    deletedFiles: 1,
    deletedBytes: 8,
    skippedFiles: 1,
  });
  assert.ok(fs.existsSync(changed));
  assert.ok(fs.existsSync(newFile));
  assert.ok(fs.existsSync(secret));
  assert.throws(() => f.service.clearCache(preview.token));
  const job = f.service.enqueue("https://example.com");
  await terminal(job);
  const activePreview = f.service.previewCache();
  assert.throws(() => f.service.clearCache(activePreview.token), { code: "busy" });
  assert.ok(job.files.every((file) => fs.existsSync(file)));
});

test("download rejects extractor foreign paths and symlink cache folders", async (t) => {
  const f = fixture(t),
    foreign = path.join(f.root, "foreign.mp4");
  fs.writeFileSync(foreign, "private");
  f.ctx.extractor.download = async () => [foreign];
  const job = f.service.enqueue("https://example.com");
  await terminal(job);
  assert.equal(job.state, "failed");
  assert.equal(job.errorCode, "invalid_path");
  assert.equal(fs.readFileSync(foreign, "utf8"), "private");
  const linked = path.join(f.output, "link");
  try {
    fs.symlinkSync(path.dirname(foreign), linked, "junction");
  } catch (error) {
    if (error.code === "EPERM") return;
    throw error;
  }
  const preview = f.service.previewCache();
  assert.equal(preview.files, 0);
});

test("routes retain queue/settings/download/bundle/cache contracts", async (t) => {
  const f = fixture(t),
    response = {};
  assert.equal(
    await f.service.route({ method: "GET" }, response, new URL("http://localhost/api/settings")),
    true,
  );
  assert.equal(response.value.downloadMode, "BROWSER_DOWNLOAD");
  await f.service.route(
    { method: "POST", body: { jobId: "analysis", mediaIds: ["one"], options: {} } },
    response,
    new URL("http://localhost/api/download?async=true"),
  );
  const id = response.value.id;
  assert.equal(response.value.source, "DOWNLOADER");
  await terminal(f.service.get(id));
  await f.service.route({ method: "GET" }, response, new URL(`http://localhost/api/queue/${id}`));
  assert.equal(response.value.state, "ready");
  assert.equal(
    await f.service.route({ method: "GET" }, response, new URL("http://localhost/not-ours")),
    false,
  );
  assert.throws(() => f.service.settings({ output: f.data, concurrency: 2 }), {
    code: "invalid_output",
  });
});

test("preexisting redirected job directory never receives extractor writes", async (t) => {
  const f = fixture(t),
    foreign = path.join(f.root, "foreign");
  fs.mkdirSync(foreign);
  const job = f.service.enqueue("https://example.com");
  fs.mkdirSync(path.join(f.data, "temp"), { recursive: true });
  try {
    fs.symlinkSync(foreign, path.join(f.data, "temp", job.id), "junction");
  } catch (error) {
    if (error.code === "EPERM") {
      f.service.control(job.id, "cancel");
      return;
    }
    throw error;
  }
  let called = false;
  f.ctx.extractor.download = async () => {
    called = true;
    return [];
  };
  await terminal(job);
  assert.equal(job.state, "failed");
  assert.equal(job.errorCode, "invalid_path");
  assert.equal(called, false);
  assert.deepEqual(fs.readdirSync(foreign), []);
});

test("persistence failure before bundle streaming restores READY without deleting media", async (t) => {
  const f = fixture(t),
    bundle = f.service.createBundle();
  const job = f.service.enqueue("https://example.com", {}, { bundleId: bundle.id });
  await terminal(job);
  f.service.sealBundle(bundle.id);
  const write = f.ctx.writeJson;
  let failed = false;
  f.ctx.writeJson = (file, value) => {
    if (file.endsWith("bundles.json") && !failed) {
      failed = true;
      throw new Error("disk full");
    }
    return write(file, value);
  };
  await assert.rejects(f.service.transferBundle({ method: "GET" }, {}, bundle.id), /disk full/);
  assert.equal(job.deliveryStatus, "READY");
  assert.equal(job.state, "ready");
  assert.equal(f.service.getBundle(bundle.id).state, "READY");
  assert.ok(job.files.every((file) => fs.existsSync(file)));
});

test("persistence failure after browser finish keeps files and forbids unmark", async (t) => {
  const f = fixture(t),
    job = f.service.selected("analysis", ["one"], {});
  await terminal(job);
  const write = f.ctx.writeJson;
  f.ctx.writeJson = (file, value) => {
    if (file.endsWith("queue.json") && value.some((item) => item.deliveryStatus === "COMPLETED"))
      throw new Error("disk full");
    return write(file, value);
  };
  await assert.rejects(f.service.transfer({ method: "GET" }, {}, job.id, 0), /disk full/);
  assert.equal(job.state, "ready");
  assert.equal(job.deliveryStatus, "READY");
  assert.ok(fs.existsSync(job.files[0]));
  assert.throws(() => f.service.assertDelivered(job));
});

test("durable membership repairs bundle index lost before its write", async (t) => {
  const f = fixture(t),
    bundle = f.service.createBundle(),
    job = f.service.enqueue("https://example.com", {}, { bundleId: bundle.id });
  await terminal(job);
  await f.service.close();
  fs.writeFileSync(path.join(f.data, "bundles.json"), "[]");
  const recovered = createTransfers(f.ctx);
  assert.deepEqual(recovered.getBundle(bundle.id).jobIds, [job.id]);
  assert.equal(recovered.getBundle(bundle.id).state, "OPEN");
  await recovered.close();
});

test("cache revalidates job state between preview and confirmation", async (t) => {
  const f = fixture(t),
    job = f.service.enqueue("https://example.com");
  await terminal(job);
  job.state = "complete";
  job.deliveryStatus = "COMPLETED";
  f.service.save();
  const preview = f.service.previewCache();
  assert.ok(preview.files > 0);
  job.state = "paused";
  f.service.save();
  const result = f.service.clearCache(preview.token);
  assert.equal(result.deletedFiles, 0);
  assert.ok(result.skippedFiles > 0);
  assert.ok(job.files.every((file) => fs.existsSync(file)));
});

test("resumed Java history reuses validated media ID directory and preserves partial selection", async (t) => {
  const f = fixture(t);
  f.analysis.media[0].id = "media_1";
  const job = f.service.selected("analysis", ["media_1"], {});
  f.service.control(job.id, "pause");
  await f.service.close();
  const legacy = path.join(f.data, "temp", job.id, "media_1");
  fs.mkdirSync(legacy, { recursive: true });
  const partial = path.join(legacy, "video.mp4.part"),
    decision = path.join(legacy, "selection.json");
  fs.writeFileSync(partial, "existing partial bytes");
  fs.writeFileSync(decision, '{"pinned":"watermark-fallback"}');
  let passedDirectory;
  f.ctx.extractor.download = async (media, options, passedJob) => {
    passedDirectory = passedJob.temp;
    assert.equal(fs.readFileSync(partial, "utf8"), "existing partial bytes");
    assert.equal(fs.readFileSync(decision, "utf8"), '{"pinned":"watermark-fallback"}');
    const result = path.join(passedJob.temp, "video.mp4");
    fs.writeFileSync(result, "finished media");
    return [result];
  };
  const recovered = createTransfers(f.ctx),
    resumed = recovered.control(job.id, "resume");
  await terminal(resumed);
  assert.equal(resumed.state, "ready");
  assert.equal(passedDirectory, legacy);
  assert.equal(fs.readFileSync(partial, "utf8"), "existing partial bytes");
  assert.equal(fs.readFileSync(decision, "utf8"), '{"pinned":"watermark-fallback"}');
  assert.equal(fs.existsSync(path.join(f.data, "temp", job.id, "media-0")), false);
  await recovered.close();
});

test("history delete previews, removes files and persists while protecting pending work", async (t) => {
  const f = fixture(t);
  const job = f.service.enqueue("https://example.com/post");
  await terminal(job);
  await f.service.transfer({ method: "GET" }, {}, job.id, 0);
  const file = path.join(f.data, "temp", job.id, "left.mp4");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "leftover");
  const paused = f.service.enqueue("https://example.com/other");
  await terminal(paused);
  const preview = f.service.previewHistory({ ids: [job.id], includeTestMedia: false });
  assert.equal(preview.histories, 1);
  assert.equal(preview.files, 1);
  const result = f.service.deleteHistory(preview.token);
  assert.equal(result.deletedHistories, 1);
  assert.equal(fs.existsSync(file), false);
  assert.ok(f.service.get(paused.id));
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(f.data, "queue.json"))).some((j) => j.id === job.id),
    false,
  );
  assert.throws(() => f.service.deleteHistory(preview.token));
});

test("history revalidates state, file changes, shared references and persistence failures", async (t) => {
  const f = fixture(t);
  const job = f.service.enqueue("https://example.com/post");
  await terminal(job);
  assert.equal(f.service.previewHistory({ includeTestMedia: false }).histories, 0);
  await f.service.transfer({ method: "GET" }, {}, job.id, 0);
  job.bookmarkActionStatus = "PENDING";
  assert.equal(f.service.previewHistory({}).histories, 0);
  job.bookmarkActionStatus = "";
  let p = f.service.previewHistory({});
  job.state = "paused";
  assert.equal(f.service.deleteHistory(p.token).deletedHistories, 0);
  job.state = "complete";
  const file = path.join(f.data, "temp", job.id, "left.mp4");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "old");
  p = f.service.previewHistory({});
  fs.writeFileSync(file, "changed");
  assert.equal(f.service.deleteHistory(p.token).deletedHistories, 0);
  assert.ok(fs.existsSync(file));
  p = f.service.previewHistory({});
  const write = f.ctx.writeJson;
  f.ctx.writeJson = () => {
    throw Error("disk full");
  };
  assert.throws(() => f.service.deleteHistory(p.token), /persist|disimpan/);
  assert.ok(f.service.get(job.id));
  f.ctx.writeJson = write;
  assert.equal(f.service.deleteHistory(f.service.previewHistory({}).token).deletedHistories, 1);
});

test("history protects completed bundle membership and removes the whole selected bundle", async (t) => {
  const f = fixture(t),
    b = f.service.createBundle();
  const jobs = f.service.batch(
    ["https://example.com/1", "https://example.com/2"],
    {},
    { bundleId: b.id },
  );
  await Promise.all(jobs.map(terminal));
  f.service.sealBundle(b.id);
  await f.service.transferBundle({ method: "GET" }, {}, b.id);
  assert.equal(f.service.previewHistory({ ids: [jobs[0].id] }).histories, 0);
  assert.equal(f.service.deleteHistory(f.service.previewHistory({}).token).deletedHistories, 2);
  assert.equal(f.service.list().length, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.data, "bundles.json"))), []);
});

test("history rejects traversal and redirected paths and does not delete shared files", async (t) => {
  const f = fixture(t),
    j = f.service.enqueue("https://example.com/1");
  await terminal(j);
  await f.service.transfer({ method: "GET" }, {}, j.id, 0);
  assert.throws(() => f.service.previewHistory({ ids: ["../data"] }));
  const dir = path.join(f.data, "temp", j.id),
    foreign = path.join(f.root, "protected");
  fs.mkdirSync(foreign);
  fs.writeFileSync(path.join(foreign, "keep.mp4"), "safe");
  fs.symlinkSync(foreign, dir, "junction");
  assert.equal(f.service.previewHistory({}).histories, 0);
  assert.equal(fs.readFileSync(path.join(foreign, "keep.mp4"), "utf8"), "safe");
  fs.unlinkSync(dir);
  const other = f.service.enqueue("https://example.com/2");
  await terminal(other);
  j.files = [other.files[0]];
  assert.equal(f.service.previewHistory({ ids: [j.id] }).histories, 0);
});

test("test media cleanup requires a stopped marked runtime, excludes archives and revalidates", async (t) => {
  const f = fixture(t);
  const { execFileSync } = await import("node:child_process");
  const dead = Number(
    execFileSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).trim(),
  );
  const dir = path.join(f.root, "target/browser-download-fixture");
  fs.mkdirSync(path.join(dir, "browser-saves"), { recursive: true });
  fs.mkdirSync(path.join(dir, "data"));
  const media = path.join(dir, "browser-saves/video.mp4");
  fs.writeFileSync(media, "test");
  fs.writeFileSync(path.join(dir, "data/queue.json"), "[]");
  const marker = {
    format: "BMZ_TEST_MEDIA_V1",
    completed: true,
    pid: dead,
    files: ["browser-saves/video.mp4"],
  };
  const mark = () =>
    fs.writeFileSync(path.join(dir, ".bmz-test-media.json"), JSON.stringify(marker));
  mark();
  assert.equal(f.service.previewHistory({}).testFiles, 0);
  let p = f.service.previewHistory({ includeTestMedia: true });
  assert.equal(p.testFiles, 1);
  marker.pid = process.pid;
  mark();
  assert.equal(f.service.deleteHistory(p.token).deletedFiles, 0);
  assert.ok(fs.existsSync(media));
  marker.pid = dead;
  mark();
  p = f.service.previewHistory({ includeTestMedia: true });
  assert.equal(f.service.deleteHistory(p.token).deletedFiles, 1);
  const archive = path.join(f.root, "verification/checkpoints/backup.zip");
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(archive, "keep");
  marker.files = ["proof/../../../verification/checkpoints/backup.zip"];
  mark();
  assert.equal(f.service.previewHistory({ includeTestMedia: true }).testFiles, 0);
  assert.ok(fs.existsSync(archive));
});

test("history locked files retain rows, expired tokens fail, new files prevent stale deletion", async (t) => {
  const f = fixture(t),
    j = f.service.enqueue("https://example.com/1");
  await terminal(j);
  await f.service.transfer({ method: "GET" }, {}, j.id, 0);
  const file = path.join(f.data, "temp", j.id, "one.mp4");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "one");
  let p = f.service.previewHistory({});
  const unlink = fs.unlinkSync;
  t.mock.method(fs, "unlinkSync", (target) => {
    if (target === file) throw Object.assign(Error("locked"), { code: "EBUSY" });
    return unlink(target);
  });
  assert.equal(f.service.deleteHistory(p.token).deletedHistories, 0);
  assert.ok(fs.existsSync(file));
  t.mock.restoreAll();
  p = f.service.previewHistory({});
  fs.writeFileSync(path.join(path.dirname(file), "new.mp4"), "new");
  assert.equal(f.service.deleteHistory(p.token).deletedHistories, 0);
  assert.ok(fs.existsSync(file));
  p = f.service.previewHistory({});
  const clock = Date.now;
  t.mock.method(Date, "now", () => clock() + 300001);
  assert.throws(() => f.service.deleteHistory(p.token));
  t.mock.restoreAll();
  // A file that disappears after preview is harmless on retry.
  p = f.service.previewHistory({});
  fs.unlinkSync(file);
  assert.equal(f.service.deleteHistory(p.token).deletedHistories, 1);
});

test("history shared references respect Windows casing and outside paths are reported", async (t) => {
  const f = fixture(t),
    a = f.service.enqueue("https://example.com/1"),
    b = f.service.enqueue("https://example.com/2");
  await Promise.all([terminal(a), terminal(b)]);
  await f.service.transfer({ method: "GET" }, {}, a.id, 0);
  const file = path.join(f.output, "shared.mp4");
  fs.writeFileSync(file, "keep");
  a.files = [file];
  b.files = [process.platform === "win32" ? file.toUpperCase() : file];
  assert.equal(f.service.previewHistory({ ids: [a.id] }).histories, 0);
  b.files = [];
  a.files = [path.resolve(f.root, "../foreign.mp4")];
  const p = f.service.previewHistory({ ids: [a.id] });
  assert.ok(p.skipped.some((i) => i.reason.includes("luar cakupan")));
  assert.equal(f.service.deleteHistory(p.token).deletedHistories, 1);
  assert.ok(fs.existsSync(file));
});

test(
  "legacy proof cleanup gates runtime inventory and preserves backups",
  { skip: process.platform !== "win32" },
  async (t) => {
    const f = fixture(t);
    const childProcess = (await import("node:child_process")).default;
    const dir = path.join(f.root, "target/update-runtime");
    fs.mkdirSync(path.join(dir, "proof"), { recursive: true });
    fs.mkdirSync(path.join(dir, "data"));
    fs.writeFileSync(path.join(dir, "data/queue.json"), "[]");
    fs.writeFileSync(
      path.join(dir, "proof/live-result.json"),
      JSON.stringify({ analyze: "PASS", browserDownload: "PASS" }),
    );
    const file = path.join(dir, "proof/tiktok-owner-case.mp4");
    fs.writeFileSync(file, "media");
    const backup = path.join(dir, "proof/backup.zip");
    fs.writeFileSync(backup, "keep");
    t.mock.method(childProcess, "execFileSync", () => JSON.stringify([process.pid]));
    let p = f.service.previewHistory({ includeTestMedia: true });
    assert.equal(p.testFiles, 1);
    t.mock.method(childProcess, "execFileSync", () => JSON.stringify([process.pid, 123]));
    assert.equal(f.service.deleteHistory(p.token).deletedFiles, 0);
    assert.ok(fs.existsSync(file));
    t.mock.method(childProcess, "execFileSync", () => JSON.stringify([process.pid]));
    p = f.service.previewHistory({ includeTestMedia: true });
    assert.equal(f.service.deleteHistory(p.token).deletedFiles, 1);
    assert.ok(fs.existsSync(backup));
  },
);
