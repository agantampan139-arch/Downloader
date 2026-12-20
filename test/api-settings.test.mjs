import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createContext } from "../server/core.mjs";
import { createApiSettings } from "../server/api-settings.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-api-settings-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = createContext({ root, env: {} });
  ctx.apiCrypt = async (bytes, protect) =>
    protect ? Buffer.from(bytes.toString("base64")) : Buffer.from(bytes.toString(), "base64");
  return { ctx, service: createApiSettings(ctx), root };
}
test("one saved Apify token resolves all three actors without exporting the token", async (t) => {
  const { ctx, service } = fixture(t);
  const row = await service.add({ provider: "apify", key: "saved-apify-token-1234" });
  const expected = {
    tiktok: "harshmaur~tiktok-scraper",
    instagram: "automation_craft~instagram-posts-scraper",
    x: "scrapysocial~x-twitter-scraper",
  };
  for (const platform of Object.keys(expected)) {
    const resolved = await service.resolveApify(platform);
    assert.equal(resolved.token, "saved-apify-token-1234");
    assert.equal(resolved.actor, expected[platform]);
  }
  assert.equal(JSON.stringify(await service.list()).includes("saved-apify-token"), false);
  await service.setApifyActors({ ...expected, x: "owner~replacement" });
  assert.equal((await createApiSettings(ctx).resolveApify("x")).actor, "owner~replacement");
  await assert.rejects(service.setApifyActors({ ...expected, x: "https://evil.test/actor" }), {
    code: "invalid_options",
  });
  await service.update(row.id, { enabled: false });
  assert.equal((await service.resolveApify("x")).token, "");
});
test("environment token is a fallback; encrypted token and saved actor mapping take priority", async (t) => {
  const { ctx, service } = fixture(t);
  const original = ctx.config.get;
  ctx.config.get = (key, fallback) =>
    ({ APIFY_API_TOKEN: "env-apify-token-1234", X_ACTOR: "envowner~x-actor" })[key] ??
    original(key, fallback);
  assert.equal((await service.resolveApify("x")).token, "env-apify-token-1234");
  assert.equal((await service.resolveApify("x")).actor, "envowner~x-actor");
  await service.add({ provider: "apify", key: "saved-apify-token-1234" });
  assert.equal((await service.resolveApify("x")).token, "saved-apify-token-1234");
  const state = await service.list();
  assert.equal(state.apify.tokenSource, "settings");
  assert.equal(JSON.stringify(state).includes("env-apify-token"), false);
});
test("invalid environment actor does not hide keys and can be corrected in Settings", async (t) => {
  const { ctx, service } = fixture(t);
  const original = ctx.config.get;
  ctx.config.get = (key, fallback) =>
    key === "X_ACTOR" ? "invalid/actor/url" : original(key, fallback);
  await service.add({ provider: "apify", key: "test-token-123456" });
  const state = await service.list();
  assert.equal(state.entries.length, 1);
  assert.deepEqual(state.apify.actorWarnings, ["x"]);
  await assert.rejects(service.resolveApify("x"), { code: "invalid_options" });
  await service.setApifyActors(state.apify.actors);
  assert.equal((await service.resolveApify("x")).actor, "scrapysocial~x-twitter-scraper");
});
test("API settings persist masked keys, edits and deletion without plaintext storage", async (t) => {
  const { ctx, service, root } = fixture(t);
  const entry = await service.add({
    provider: "tikwm",
    label: "My key",
    key: "secret-example-123456",
  });
  assert.equal(entry.provider, "tikwm");
  assert.equal(JSON.stringify(entry).includes("secret-example"), false);
  assert.equal(
    fs.readFileSync(path.join(root, "data/api-settings.dpapi"), "utf8").includes("secret-example"),
    false,
  );
  await service.update(entry.id, { label: "Renamed", enabled: false });
  const reloaded = createApiSettings(ctx);
  assert.equal((await reloaded.list()).entries[0].label, "Renamed");
  assert.equal((await reloaded.list()).entries[0].enabled, false);
  await reloaded.remove(entry.id);
  assert.deepEqual((await createApiSettings(ctx).list()).entries, []);
});
test("API validation, duplicate keys and concurrent max count are enforced", async (t) => {
  const { service } = fixture(t);
  await assert.rejects(service.add({ provider: "evil", key: "abcdefgh" }), {
    code: "invalid_options",
  });
  await assert.rejects(service.add({ provider: "tikwm", key: "bad\nkey" }), {
    code: "invalid_options",
  });
  await service.add({ provider: "apify", key: "abcdefgh" });
  await assert.rejects(service.add({ provider: "apify", key: "abcdefgh" }), {
    code: "duplicate_key",
  });
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, (_, i) =>
      service.add({ provider: "tikwm", key: `example-key-${i}` }),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 9);
  assert.equal((await service.list()).entries.length, 10);
});
test("checks use only fixed hosts, redact errors and distinguish auth/rate limits", async (t) => {
  const { ctx, service } = fixture(t);
  const row = await service.add({ provider: "tikwm", key: "secret-example-123456" });
  ctx.apiFetch = async (url, options) => {
    assert.equal(url, "https://api.tikwmapi.com/dashboard_api/user/info");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["x-tikwmapi-key"], "secret-example-123456");
    return new Response(
      JSON.stringify({
        code: 0,
        data: { plan_name: "BASIC", quota_remaining: 100, email: "private@example.com" },
      }),
    );
  };
  const result = await service.check(row.id);
  assert.equal(result.status, "connected");
  assert.equal(result.quotaRemaining, 100);
  assert.equal(JSON.stringify(result).includes("private@example"), false);
  ctx.apiFetch = async () => new Response("secret-example-123456", { status: 401 });
  assert.equal((await service.check(row.id)).status, "invalid_key");
  ctx.apiFetch = async () => new Response("", { status: 429 });
  assert.equal((await service.check(row.id)).status, "limited");
  let cancelled = false;
  ctx.apiFetch = async () =>
    new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      { status: 403 },
    );
  await service.check(row.id);
  assert.equal(cancelled, true, "denied responses must release their stream");
  ctx.apiFetch = async () => {
    throw new Error("secret-example-123456");
  };
  assert.equal(JSON.stringify(await service.check(row.id)).includes("secret-example"), false);
});
test("corrupt encrypted state is preserved instead of overwritten", async (t) => {
  const { ctx, root } = fixture(t);
  const file = path.join(root, "data/api-settings.dpapi");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "invalid");
  const service = createApiSettings(ctx);
  await assert.rejects(service.list(), { code: "secure_storage_failed" });
  assert.equal(fs.readFileSync(file, "utf8"), "invalid");
});
test("encryption failure preserves previous configuration and does not write plaintext", async (t) => {
  const { ctx, service, root } = fixture(t);
  await service.add({ provider: "tikwm", key: "original-key-123456" });
  const file = path.join(root, "data/api-settings.dpapi");
  const original = fs.readFileSync(file);
  const crypt = ctx.apiCrypt;
  ctx.apiCrypt = async (bytes, protect) => {
    if (protect) throw Error("failed");
    return crypt(bytes, protect);
  };
  await assert.rejects(service.add({ provider: "apify", key: "new-secret-123456" }));
  assert.deepEqual(fs.readFileSync(file), original);
  assert.equal((await service.list()).entries.length, 1);
});
