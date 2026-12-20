/* global batcherState, scraperState */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const base = process.env.BMZ_URL || "http://127.0.0.1:8781";
assert.equal(new URL(base).port, "8781", "Use isolated TikTok verification server.");
const storage = await (await fetch(`${base}/api/profile/storage`)).json();
assert.match(
  storage.profileDirectory.replaceAll("\\", "/"),
  /target\/tiktok-session-verification\/data\/profile$/,
);
await mkdir("target/tiktok-session-browser", { recursive: true });
await mkdir("verification/artifacts", { recursive: true });
const userData = await mkdtemp(resolve("target/tiktok-session-browser/fixture-"));
const extension = resolve("src/main/resources/static/browser-extension");
const context = await chromium.launchPersistentContext(userData, {
  executablePath: "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  headless: true,
  ignoreDefaultArgs: ["--disable-extensions"],
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  viewport: { width: 1440, height: 950 },
  acceptDownloads: true,
});
const page = await context.newPage();
const errors = [],
  checks = [];
page.on("pageerror", (error) => errors.push(error.message));
let favoriteIds = new Set(["101", "102", "103"]);
let scenario = "success",
  mutations = 0,
  favoriteReloads = 0,
  downloadTransfers = 0;
const actions = new Map();
const mutationOrder = [];
await page.exposeBinding("fixtureTransfer", async (_source, href) => {
  const id = new URL(href).pathname.match(/\/api\/files\/job-([^/]+)\/0$/)?.[1];
  if (!id) return;
  const action = actions.get(id);
  assert.ok(action);
  action.delivered = true;
  downloadTransfers++;
  await writeFile(resolve(`target/tiktok-session-browser/download-${id}.bin`), "fixture download");
});
await page.addInitScript(() => {
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (...args) {
    if (this.pathname.startsWith("/api/files/job-")) {
      window.fixtureTransfer(this.href);
      return;
    }
    return click.apply(this, args);
  };
});
let activeMutations = 0,
  maxActiveMutations = 0;
await context.route("https://www.tiktok.com/**", async (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === "/fixture/favorites")
    return route.fulfill({
      json: {
        itemList: [...favoriteIds].map((id) => ({ id })),
        hasMore: scenario === "incomplete_evidence",
        status_code: 0,
      },
    });
  if (url.pathname === "/fixture/feed")
    return route.fulfill({ json: { itemList: [], hasMore: false, status_code: 0 } });
  if (url.pathname === "/fixture/favorite/remove") {
    activeMutations++;
    maxActiveMutations = Math.max(maxActiveMutations, activeMutations);
    const id = route.request().postDataJSON().id;
    mutations++;
    mutationOrder.push(id);
    if (!["refused", "rate_limit"].includes(scenario)) favoriteIds.delete(id);
    await route.fulfill({ json: { accepted: true } });
    activeMutations--;
    return;
  }
  const id = url.pathname.match(/\/(?:video|photo)\/([0-9]+)/)?.[1];
  const ownNavigation = '<a data-e2e="profile-icon" href="/@owner">Profile</a>';
  let body;
  if (id) {
    const item = {
      id,
      collected: false,
      imagePost: {
        images: [
          {
            imageURL: { urlList: [`https://p16.tiktokcdn.com/${id}.jpg`] },
            imageWidth: 360,
            imageHeight: 240,
          },
        ],
      },
    };
    // Deliberately stale SSR says collected=false while server Favorites still contain the ID.
    body = `<title>Fixture post ${id}</title>${ownNavigation}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ ItemModule: { [id]: item } })}</script>
      <button data-e2e="browse-collect-icon" ${scenario === "unknown-control-state" ? "" : `aria-pressed="${favoriteIds.has(id)}"`}>Favorite</button>
      <div id="notice"></div><script>document.querySelector('[data-e2e="browse-collect-icon"]').addEventListener('click',async event=>{
        const control=event.currentTarget; await fetch('/fixture/favorite/remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:${JSON.stringify(id)}})});
        control.setAttribute('aria-pressed','false');
        ${scenario === "rate_limit" ? "document.getElementById('notice').innerHTML='<p role=\"alert\">Too many requests. Try again later.</p>';" : ""}
      });</script>`;
  } else {
    favoriteReloads++;
    body = `<title>Fixture owner Favorites</title>${ownNavigation}<button role="tab" aria-selected="true">Favorites</button><div data-e2e="favorites-item-list">${favoriteIds.size ? [...favoriteIds].map((id) => `<a href="/@creator/photo/${id}">Post ${id}</a>`).join("") : "No favorites"}</div><script>fetch('/fixture/favorites').then(() => ${scenario === "incomplete_evidence" ? "fetch('/fixture/feed')" : "undefined"});</script>`;
  }
  return route.fulfill({ contentType: "text/html", body });
});
await context.route("https://p16.tiktokcdn.com/**", (route) =>
  route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="240"><rect width="360" height="240" fill="#303030"/></svg>',
  }),
);
// Only file preparation/transport are mocked. Settings/session checks, Favorites parsing,
// native extension click, refreshed server fixture list, and UI are real application code.
await context.route("**/api/**", async (route) => {
  const url = new URL(route.request().url());
  const method = route.request().method();
  const data =
    method === "GET" || !route.request().postData() ? {} : route.request().postDataJSON();
  const reply = (json) => route.fulfill({ json });
  if (url.pathname === "/api/events")
    return route.fulfill({ contentType: "text/event-stream", body: "" });
  if (url.pathname === "/api/queue") return reply([]);
  if (url.pathname === "/api/batcher/download") {
    assert.equal(data.platform, "tiktok");
    assert.ok(data.contextId);
    assert.deepEqual(data.mediaIds, ["media_1"]);
    if (!actions.has(data.requestId))
      actions.set(data.requestId, { ...data, readyAt: Date.now() + 600, delivered: false });
    return reply(result(actions.get(data.requestId)));
  }
  const actionPath = url.pathname.match(/^\/api\/batcher\/actions\/([^/]+)(?:\/(unmark|result))?$/);
  if (actionPath) {
    const action = actions.get(actionPath[1]);
    assert.ok(action);
    if (actionPath[2] === "unmark") {
      assert.equal(action.delivered, true, "No mutation before completed browser transfer");
      action.phase = "REMOVING";
      return reply({
        platform: "tiktok",
        url: `https://www.tiktok.com/@creator/photo/${action.bookmarkId.slice(7)}`,
        postId: action.bookmarkId.slice(7),
        contextId: action.contextId,
        favoritesUrl: "https://www.tiktok.com/@owner",
        removed: false,
      });
    }
    if (actionPath[2] === "result") {
      if (data.removed) {
        assert.equal(data.verification.source, "FAVORITES_RELOADED");
        assert.equal(data.verification.contextId, action.contextId);
        assert.equal(data.verification.postId, action.bookmarkId.slice(7));
        assert.equal(data.verification.complete, true);
        assert.equal(
          favoriteIds.has(data.verification.postId),
          false,
          "Fresh server Favorites really excludes post",
        );
      }
      action.phase = data.removed ? "REMOVED" : "UNMARK_FAILED";
      action.code = data.code;
    }
    return reply(result(action));
  }
  const file = url.pathname.match(/^\/api\/files\/job-([^/]+)\/0$/);
  if (file) {
    const action = actions.get(file[1]);
    assert.ok(action);
    action.delivered = true;
    downloadTransfers++;
    return route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      headers: { "Content-Disposition": 'attachment; filename="fixture.bin"' },
      body: Buffer.from("fixture download"),
    });
  }
  const job = url.pathname.match(/^\/api\/queue\/job-([^/]+)$/);
  if (job) return reply({ deliveryStatus: actions.get(job[1]).delivered ? "COMPLETED" : "READY" });
  return route.continue();
});
function result(action) {
  const phase =
    action.phase ||
    (Date.now() < action.readyAt
      ? "DOWNLOADING"
      : scenario === "download_failed"
        ? "PARTIAL"
        : action.delivered
          ? action.unmark
            ? "DOWNLOADED"
            : "COMPLETE"
          : "READY");
  return {
    id: action.requestId,
    platform: "tiktok",
    bookmarkId: action.bookmarkId,
    jobId: `job-${action.requestId}`,
    phase,
    total: 1,
    downloaded: phase === "PARTIAL" ? 0 : 1,
    completedMediaIds: ["media_1"],
    code: action.code || "",
    deliveryStatus: action.delivered ? "COMPLETED" : phase === "PARTIAL" ? "" : "READY",
    state:
      {
        REMOVING: "UNMARKING",
        REMOVED: "UNMARKED",
        UNMARK_FAILED: "UNMARK_FAILED",
        PARTIAL: "DOWNLOAD_FAILED",
        COMPLETE: "DOWNLOADED",
      }[phase] || phase,
  };
}
async function reloadFavorites() {
  await page.locator("#batcher-connect").click();
  await page.waitForFunction(() => scraperState.platforms.tiktok.operation === "");
  assert.equal(await page.locator("#batcher-selected-count").textContent(), "0 selected");
}
async function finishBatch() {
  await page.waitForFunction(() => !batcherState.tiktok.running, null, { timeout: 120000 });
}
try {
  await context.addCookies([
    {
      domain: ".tiktok.com",
      path: "/",
      name: "sessionid",
      value: "fixture-owner-secret",
      secure: true,
      httpOnly: true,
      expires: 2147483647,
    },
  ]);
  const remote = await context.newPage();
  await remote.goto("https://www.tiktok.com/@owner");
  await page.goto(base);
  await page.waitForFunction(() =>
    document.querySelector("#scraper-bridge-status").textContent.includes("v1.7.0"),
  );
  await page.locator('[data-view="settings"]').click();
  await page.locator('[data-account-action="save"][data-account-platform="tiktok"]').click();
  await page.waitForFunction(
    () =>
      document.querySelector('.account-card[data-platform="tiktok"] .account-status')?.dataset
        .status === "CONNECTED",
  );
  const account = (await (await fetch(`${base}/api/accounts`)).json()).find(
    (account) => account.platform === "tiktok",
  );
  assert.equal(
    account.username,
    "owner",
    "Identity comes from authenticated browser, not creator/profile form",
  );
  await page.locator('[data-view="batcher"]').click();
  await page.locator('[data-batcher-platform="tiktok"]').click();
  assert.equal(await page.locator("#batcher-url").isVisible(), false);
  assert.equal(await page.locator("#batcher-session").count(), 0);
  await reloadFavorites();
  assert.equal(await page.locator("#batcher-media-grid .bookmark-card").count(), 3);
  await page.locator("#batcher-select-all").click();
  await page.locator("#batcher-unselect-all").click();
  assert.equal(await page.locator("#batcher-selected-count").textContent(), "0 selected");
  await page.locator('.bookmark-card[data-id="tiktok_101"] .batcher-check input').check();
  await page.locator('.bookmark-card[data-id="tiktok_102"] .batcher-check input').check();
  await page.locator("#batcher-download-unmark").click();
  await page.waitForFunction(() => batcherState.tiktok.running);
  await page.evaluate(() => batcherState.tiktok.selected.clear());
  await finishBatch();
  assert.equal(favoriteIds.has("101"), false);
  assert.equal(favoriteIds.has("102"), false);
  assert.equal(favoriteIds.has("103"), true);
  assert.deepEqual(mutationOrder, ["101", "102"]);
  assert.equal(maxActiveMutations, 1);
  assert.equal(downloadTransfers, 2);
  assert.match(await page.locator("#batcher-item-results").innerText(), /UNMARKED/);
  await reloadFavorites();
  assert.equal(await page.locator('.bookmark-card[data-id="tiktok_101"]').count(), 0);
  checks.push(
    "Settings identity/shared session; no TikTok profile URL/auth consumer UI; zero default selection; immutable multi-item snapshot; sequential download, native mutation and fresh Favorites verification",
  );

  scenario = "refused";
  favoriteIds = new Set(["201"]);
  await reloadFavorites();
  await page.locator("#batcher-select-all").click();
  await page.locator("#batcher-download-unmark").click();
  await finishBatch();
  assert.equal(favoriteIds.has("201"), true);
  assert.match(
    await page.locator("#batcher-item-results").innerText(),
    /UNMARK_FAILED.*Downloaded/,
  );
  assert.equal(await page.locator('.bookmark-card[data-id="tiktok_201"]').count(), 1);
  await reloadFavorites();
  assert.equal(await page.locator('.bookmark-card[data-id="tiktok_201"]').count(), 1);
  checks.push(
    "HTTP 200 + optimistic post toggle + stale SSR collected=false cannot fake UNMARKED; refreshed Favorites still contains ID; download retained",
  );

  scenario = "unknown-control-state";
  favoriteIds = new Set(["301"]);
  await reloadFavorites();
  await page.locator("#batcher-select-all").click();
  await page.locator("#batcher-download-unmark").click();
  await finishBatch();
  assert.equal(favoriteIds.has("301"), false);
  checks.push(
    "Fresh source membership authorizes unique Favorite control when ARIA/hydration state is absent or stale",
  );

  scenario = "incomplete_evidence";
  favoriteIds = new Set(["351"]);
  await reloadFavorites();
  await page.locator("#batcher-select-all").click();
  await page.locator("#batcher-download-unmark").click();
  await finishBatch();
  assert.equal(favoriteIds.has("351"), false);
  assert.match(
    await page.locator("#batcher-item-results").innerText(),
    /UNMARK_FAILED.*verification_incomplete/,
  );
  assert.equal(
    await page.locator('.bookmark-card[data-id="tiktok_351"]').count(),
    1,
    "No positive declaration without complete native-response proof",
  );
  checks.push(
    "Absence in a settled DOM and unrelated terminal feed response cannot fake completed Favorites pagination; missing native terminal evidence retains UNMARK_FAILED",
  );

  scenario = "success";
  favoriteIds = new Set(["401"]);
  await reloadFavorites();
  const previousMutations = mutations;
  await page.locator("#batcher-select-all").click();
  await page.locator("#batcher-download-keep").click();
  await finishBatch();
  assert.equal(favoriteIds.has("401"), true);
  assert.equal(mutations, previousMutations);
  scenario = "download_failed";
  await reloadFavorites();
  await page.locator("#batcher-select-all").click();
  await page.locator("#batcher-download-unmark").click();
  await finishBatch();
  assert.equal(mutations, previousMutations);
  assert.equal(favoriteIds.has("401"), true);
  checks.push("Keep Marked and failed download never mutate Favorites");

  scenario = "rate_limit";
  favoriteIds = new Set(["501", "502"]);
  await reloadFavorites();
  await page.locator("#batcher-select-all").click();
  const beforeLimited = mutations;
  await page.locator("#batcher-download-unmark").click();
  await finishBatch();
  assert.equal(mutations, beforeLimited + 1);
  assert.equal(favoriteIds.has("501"), true);
  assert.equal(favoriteIds.has("502"), true);
  assert.match(
    await page.locator("#batcher-item-results").innerText(),
    /UNMARK_FAILED.*rate_limit/,
  );
  checks.push("Rate limit stops subsequent per-item mutations without bypass/retry");

  scenario = "success";
  await reloadFavorites();
  await context.addCookies([
    {
      domain: ".tiktok.com",
      path: "/",
      name: "sessionid",
      value: "fixture-other-account",
      secure: true,
      httpOnly: true,
      expires: 2147483647,
    },
  ]);
  const beforeMismatch = mutations;
  await page.locator("#batcher-select-all").click();
  await page.locator("#batcher-download-unmark").click();
  await finishBatch();
  assert.equal(mutations, beforeMismatch);
  assert.match(
    await page.locator("#batcher-item-results").innerText(),
    /SESSION_EXPIRED.*Settings/,
  );
  assert.equal(await page.locator("#batcher-open-settings").isVisible(), true);
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="tiktok"]').click();
  for (const id of [
    "scraper-browser",
    "scraper-use-session",
    "scraper-logout",
    "scraper-stay-login",
    "scraper-cookies",
  ])
    assert.equal(await page.locator(`#${id}`).count(), 0);
  assert.equal(await page.locator("#scraper-url").isVisible(), false);
  assert.equal(await page.locator("#scraper-selected-count").textContent(), "0 posts selected");
  checks.push(
    "Wrong active browser account stops before mutation, retains cards, directs to Settings; Scraper has no duplicate auth UI",
  );
  await page.locator('[data-view="batcher"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({
    path: "verification/artifacts/tiktok-session-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  const report = {
    checks,
    mutations,
    favoriteReloads,
    downloadTransfers,
    maxActiveMutations,
    errors,
    liveTikTokAccountTested: false,
    fixturesOnly: true,
  };
  await writeFile(
    "verification/results/tiktok-session-unmark.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await page.screenshot({
    path: "verification/artifacts/tiktok-session-failure.png",
    fullPage: true,
  });
  console.error(
    "Sanitized UI diagnostics:",
    await page.locator("#settings-status").textContent(),
    await page.locator("#batcher-status").textContent(),
    errors,
  );
  throw error;
} finally {
  await context.close();
}
