import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createContext } from "../server/core.mjs";
import { createAccounts } from "../server/accounts.mjs";
import { createExtractor } from "../server/extractor.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-accounts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = createContext({ root, env: {} });
  ctx.run = async () => ({ code: 0, stdout: "", stderr: "" });
  ctx.sessionCrypt = async (b, protect) =>
    protect
      ? Buffer.from("encrypted:" + b.toString("base64"))
      : Buffer.from(b.toString().slice(10), "base64");
  const cache = new Map();
  ctx.extractor = {
    cache,
    byId: (id) => {
      if (!cache.has(id)) throw Error("expired");
      return cache.get(id);
    },
    normalizeUrl: (url) => ({
      url,
      platform: url.includes("tiktok.com")
        ? "tiktok"
        : url.includes("instagram.com")
          ? "instagram"
          : "x",
    }),
    bookmarks: async () => [],
  };
  ctx.transfers = {
    save() {},
    assertDelivered(j) {
      if (j.state !== "complete" || j.deliveryStatus !== "COMPLETED")
        throw ctx.error("invalid_state", "not delivered");
    },
    selected(id, ids) {
      return {
        id: randomUUID(),
        url: cache.get(id).url,
        state: "complete",
        completedMediaIds: ids,
        deliveryStatus: "COMPLETED",
        files: ["mock"],
      };
    },
  };
  return { ctx, accounts: createAccounts(ctx), root };
}
const cookie = (platform = "tiktok", value = "secret") => ({
  domain: "." + (platform === "x" ? "x.com" : platform + ".com"),
  name: platform === "x" ? "auth_token" : "sessionid",
  value,
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: true,
});

test("startup reclaims only proven dead Node-owned runtime plaintext", async (t) => {
  const { ctx, accounts: a, root } = fixture(t);
  const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  assert.equal(dead.status, 0);
  const cases = [
    ["cookies", "cookies", dead.pid, true],
    ["cookies", "cookies", process.pid, false],
    ["cookies", null, dead.pid, false],
    ["browser-runtime", "browser", dead.pid, true],
    ["browser-runtime", "browser", process.pid, false],
  ];
  for (const [base, kind, ownerPid, removed] of cases) {
    const folder = path.join(root, "data", base, "runtime-" + randomUUID());
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "tiktok.txt"), "fixture plaintext");
    if (kind)
      ctx.writeJson(path.join(folder, "node-owner.json"), {
        format: "BMZ_NODE_RUNTIME_V1",
        kind,
        directory: path.basename(folder),
        token: randomUUID(),
        ownerPid,
        workerPid: null,
      });
    const replacement = createAccounts(ctx);
    assert.equal(fs.existsSync(folder), !removed);
    await replacement.close();
  }
  // A dead parent does not authorize deletion while its recorded worker is alive.
  const active = path.join(root, "data/browser-runtime", "runtime-" + randomUUID());
  fs.mkdirSync(active, { recursive: true });
  ctx.writeJson(path.join(active, "node-owner.json"), {
    format: "BMZ_NODE_RUNTIME_V1",
    kind: "browser",
    directory: path.basename(active),
    token: randomUUID(),
    ownerPid: dead.pid,
    workerPid: process.pid,
  });
  const replacement = createAccounts(ctx);
  assert.equal(fs.existsSync(active), true);
  await replacement.close();
  await a.close();
});

test("opaque cache revisions permit anonymous extraction with nonauth or unreadable stored cookies", async (t) => {
  const { ctx, accounts: a, root } = fixture(t);
  ctx.accounts = a;
  await a.importText(
    "# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tTRUE\t0\tpreference\tfixture\n",
  );
  assert.match(a.sessionRevision("x"), /^[a-f0-9]{64}$/);
  await assert.rejects(a.context("x"), { code: "session_expired" });
  const response = {
    id: "123",
    uploader_id: "owner",
    formats: [{ format_id: "mp4", ext: "mp4", vcodec: "h264", acodec: "aac", height: 720 }],
  };
  ctx.run = async () => ({ code: 0, stdout: JSON.stringify(response), stderr: "" });
  const engine = createExtractor(ctx);
  assert.equal((await engine.analyze("https://x.com/owner/status/123")).success, true);
  await a.close();
  fs.writeFileSync(path.join(root, "data/cookies/x.dpapi"), "unreadable encrypted bytes");
  const broken = createAccounts(ctx);
  ctx.accounts = broken;
  ctx.sessionCrypt = async () => {
    throw ctx.error("secure_storage_failed", "fixture unavailable");
  };
  assert.match(broken.sessionRevision("x"), /^[a-f0-9]{64}$/);
  const engine2 = createExtractor(ctx);
  assert.equal((await engine2.analyze("https://x.com/owner/status/124")).success, true);
  await assert.rejects(broken.context("x"), { code: "session_expired" });
  await broken.close();
});

test("Netscape import keeps unrelated sessions and encrypted persisted jars", async (t) => {
  const { accounts: a, root } = fixture(t);
  await a.importText(a.sessionText("x", [cookie("x")]));
  await a.importText(a.sessionText("tiktok", [cookie()]));
  assert.deepEqual(a.cookieStatus(), { instagram: false, x: true, tiktok: true });
  assert.match(fs.readFileSync(path.join(root, "data/cookies/x.dpapi"), "utf8"), /^encrypted:/);
  assert.match(fs.readFileSync(await a.cookieFile("x"), "utf8"), /auth_token\tsecret/);
  await assert.rejects(
    a.importText("# Netscape HTTP Cookie File\n.x.com\tTRUE\t/\tinvalid\tauth_token\tsecret"),
    { code: "invalid_cookies" },
  );
  await a.close();
});
test("browser cookies require auth and reject session changes", async (t) => {
  const { accounts: a } = fixture(t);
  assert.throws(() => a.sessionText("x", [cookie("tiktok")]), { code: "login_required" });
  await a.importText(a.sessionText("tiktok", [cookie()]));
  await assert.rejects(
    a.favorites("https://www.tiktok.com/@owner", 0, [], false, [cookie("tiktok", "other")]),
    { code: "session_mismatch" },
  );
  assert.throws(() => a.sessionText("other", []), { code: "invalid_platform" });
  await a.close();
});
test("native login persists full encrypted browser state and Favorites preserves identity binding", async (t) => {
  const { accounts: a, ctx, root } = fixture(t);
  const state = {
    cookies: [cookie()],
    origins: [
      { origin: "https://www.tiktok.com", localStorage: [{ name: "fixture", value: "retained" }] },
    ],
  };
  let sent;
  ctx.send = (_res, value) => {
    sent = value;
  };
  ctx.runtimeRequest = async (_platform, action, payload) => {
    if (action === "login-status") return { status: "CONNECTED", username: "owner", state };
    if (action === "validate") {
      assert.deepEqual(payload.state.origins, state.origins);
      return { username: "owner", state, data: {} };
    }
    if (action === "favorites") {
      assert.deepEqual(payload.state.origins, state.origins);
      return {
        username: "owner",
        state,
        data: {
          providerHealth: "HEALTHY",
          items: [{ url: "https://www.tiktok.com/@owner/video/123", title: "post" }],
          hasMore: false,
        },
      };
    }
    return {};
  };
  await a.route({ method: "GET" }, {}, new URL("http://localhost/api/accounts/tiktok/login"));
  assert.equal(sent.status, "CONNECTED");
  const before = await a.context("tiktok");
  await a.route(
    { method: "POST", bmzBody: { offset: 0 } },
    {},
    new URL("http://localhost/api/accounts/tiktok/bookmarks"),
  );
  assert.equal(sent.listing.items[0].id, "tiktok_123");
  assert.equal(sent.context.contextId, before.contextId);
  assert.equal(
    fs
      .readFileSync(path.join(root, "data/cookies/tiktok.storage.dpapi"), "utf8")
      .startsWith("encrypted:"),
    true,
  );
  await a.close();
  const next = createAccounts(ctx);
  assert.equal((await next.validateTikTokSession()).valid, true);
  await next.close();
});

for (const platform of ["x", "instagram"]) {
  test(`batcher ${platform} download is idempotent and cannot clean up`, async (t) => {
    const { accounts: a, ctx } = fixture(t);
    await a.importText(a.sessionText(platform, [cookie(platform)]));
    ctx.extractor.bookmarks = async () => [
      [
        3,
        "https://cdn.example/a.jpg",
        {
          tweet_id: "123",
          author: { name: "owner" },
          post_shortcode: "ABC",
          username: "owner",
          extension: "jpg",
        },
      ],
    ];
    const listing = await a.read(
      platform,
      platform === "x" ? "https://x.com/i/bookmarks" : "https://www.instagram.com/owner/saved/",
    );
    const snap = await a.lastSnapshot(platform);
    assert.equal(snap.stale, false);
    assert.equal(snap.complete, false);
    const second = createAccounts(ctx);
    assert.equal((await second.lastSnapshot(platform)).stale, true);
    await second.close();
    const id = listing.items[0].id;
    const analysis = { jobId: "analysis", url: listing.items[0].url, media: [{ id: "media" }] };
    ctx.extractor.analyze = async () => {
      ctx.extractor.cache.set(analysis.jobId, analysis);
      return analysis;
    };
    await a.openPost(platform, listing.id, id);
    const request = {
      requestId: randomUUID(),
      platform,
      listingId: listing.id,
      bookmarkId: id,
      mediaIds: ["media"],
      unmark: false,
    };
    const first = await a.start(request);
    assert.equal(first.phase, "COMPLETE");
    assert.equal((await a.start(request)).jobId, first.jobId);
    await assert.rejects(a.start({ ...request, unmark: true }), { code: "batcher_read_only" });
    await assert.rejects(a.unmark(first.id), { code: "batcher_read_only" });
    assert.equal((await a.start(request)).phase, "COMPLETE");
    await a.close();
  });
}
