import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createContext } from "../server/core.mjs";
const url = "https://www.tiktok.com/@owner/video/123";
async function fixture(t) {
  const { createTikTokRouter } = await import("../server/tiktok-router.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-router-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = createContext({ root, env: {} });
  let time = 10000,
    local = 0,
    cloud = 0,
    broken = true;
  ctx.now = () => time;
  const analysis = {
    jobId: "a",
    url,
    post: { platform: "tiktok", postId: "123" },
    media: [
      { id: "m1", type: "video", index: 1, detail: { _bmz_source_at: time, _bmz_source_ttl: 0 } },
    ],
  };
  ctx.extractor = {
    analyzeLocal: async () => {
      local++;
      if (broken) throw ctx.error("http_forbidden", "403");
      return analysis;
    },
  };
  ctx.accounts = { sessionRevision: async () => "rev1", validateTikTokSession: async () => {} };
  ctx.publicScraper = {
    automaticUsage: () => ({ reservedMicrousd: 0, spentMicrousd: 0 }),
    findPost: () => null,
    abortAutomatic: async () => {},
    startPosts: async () => {
      cloud++;
      return { id: "run1", state: "SUCCEEDED" };
    },
    resolvePost: async () => analysis,
  };
  const router = createTikTokRouter(ctx);
  ctx.tiktokRouter = router;
  return {
    ctx,
    router,
    root,
    analysis,
    local: () => local,
    cloud: () => cloud,
    advance: (n) => (time += n),
    healthy: () => (broken = false),
    createTikTokRouter,
  };
}
test("hybrid selects one public fallback and shares duplicate resolution", async (t) => {
  const f = await fixture(t);
  const [a, b] = await Promise.all([f.router.resolve(url), f.router.resolve(url)]);
  assert.equal(a, b);
  assert.equal(f.local(), 1);
  assert.equal(f.cloud(), 1);
});
test("two failures open api-first then a single probe restores local", async (t) => {
  const f = await fixture(t);
  await f.router.resolve(url, { refresh: true });
  f.advance(299999);
  await f.router.resolve(url, { refresh: true });
  assert.equal(f.router.snapshot().mode, "API_FIRST");
  await f.router.resolve(url, { refresh: true });
  assert.equal(f.local(), 2);
  const restored = f.createTikTokRouter(f.ctx);
  f.ctx.tiktokRouter = restored;
  assert.equal(restored.snapshot().mode, "API_FIRST");
  f.advance(900001);
  f.healthy();
  await Promise.all([
    restored.resolve(url, { refresh: true }),
    restored.resolve(url, { refresh: true }),
  ]);
  assert.equal(f.local(), 3);
  assert.equal(restored.snapshot().mode, "HYBRID");
});
test("gate takes precedence over cache and api-first and requires validation", async (t) => {
  const f = await fixture(t);
  await f.router.resolve(url);
  await f.router.hold({ code: "challenge_required" });
  await assert.rejects(f.router.resolve(url), { code: "challenge_required" });
  assert.equal(f.cloud(), 1);
  f.ctx.accounts.validateTikTokSession = async () => {
    throw f.ctx.error("challenge_required", "captcha");
  };
  await assert.rejects(f.router.recoverGate(), { code: "challenge_required" });
  assert.ok(f.router.snapshot().gate);
  f.ctx.accounts.validateTikTokSession = async () => {};
  await f.router.recoverGate();
  assert.equal(f.router.snapshot().gate, null);
});
test("one subscriber cancellation preserves shared resolve", async (t) => {
  const f = await fixture(t);
  let release;
  f.ctx.extractor.analyzeLocal = () => new Promise((r) => (release = r));
  const a = new AbortController();
  const first = f.router.resolve(url, { signal: a.signal });
  const second = f.router.resolve(url);
  while (!release) await new Promise((r) => setImmediate(r));
  a.abort();
  await assert.rejects(first, { code: "canceled" });
  release(f.analysis);
  assert.equal((await second).post.postId, "123");
});
test("routing settings survive restart and preserve transfer settings", async (t) => {
  const f = await fixture(t);
  f.ctx.writeJson(path.join(f.root, "data/settings.json"), { concurrency: 3 });
  f.router.configure({ automaticFallback: false, perRunUsd: 0.02, monthlyUsd: 0.2 });
  const next = f.createTikTokRouter(f.ctx);
  assert.equal(next.snapshot().settings.automaticFallback, false);
  assert.equal(f.ctx.readJson(path.join(f.root, "data/settings.json")).concurrency, 3);
  await assert.rejects(next.resolve(url), { code: "http_forbidden" });
  assert.equal(f.cloud(), 0);
});
test("late rate limit cannot downgrade a CAPTCHA gate", async (t) => {
  const f = await fixture(t);
  let validations = 0;
  f.ctx.accounts.validateTikTokSession = async () => validations++;
  await f.router.hold({ code: "challenge_required" });
  await f.router.hold({ code: "rate_limit", retryAfterMs: 60000 });
  f.advance(60001);
  await assert.rejects(f.router.resolve(url), { code: "challenge_required" });
  assert.equal(validations, 0);
  assert.equal(f.router.snapshot().gate.requiresUser, true);
});
test("Apify rate limit pauses only cloud and prevents immediate retries", async (t) => {
  const f = await fixture(t);
  let starts = 0;
  f.ctx.publicScraper.startPosts = async () => {
    starts++;
    throw f.ctx.error("rate_limited", "Apify 429");
  };
  await assert.rejects(f.router.resolve(url, { refresh: true }), { code: "rate_limited" });
  await assert.rejects(f.router.resolve(url, { refresh: true }), { code: "rate_limited" });
  assert.equal(starts, 1);
  assert.equal(f.router.snapshot().gate, null);
});
test("browser media schema change can use the existing local public resolver", async (t) => {
  const f = await fixture(t);
  f.healthy();
  const a = await f.router.resolve(url, {
    scope: "batcher",
    browserResolve: async () => {
      throw f.ctx.error("network_schema_changed", "media schema");
    },
  });
  assert.equal(a.post.postId, "123");
  assert.equal(f.local(), 1);
  assert.equal(f.cloud(), 0);
});
