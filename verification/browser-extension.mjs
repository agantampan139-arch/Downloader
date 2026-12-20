import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const base = "http://127.0.0.1:8772";
const settings = await (await fetch(`${base}/api/settings`)).json();
assert.match(settings.output.replaceAll("\\", "/"), /\/target\/bookmark-verification\/downloads$/);
for (const platform of ["instagram", "x", "tiktok"]) {
  const response = await fetch(`${base}/api/sessions/${platform}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stayLogin: true }),
  });
  assert.equal(response.ok, true);
}
const extension = resolve("src/main/resources/static/browser-extension");
const parent = resolve("target/browser-bridge-check");
await mkdir(parent, { recursive: true });
const profile = await mkdtemp(`${parent}/profile-`);
const context = await chromium.launchPersistentContext(profile, {
  executablePath: "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  ignoreDefaultArgs: ["--disable-extensions"],
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
const errors = [];
let challengePassed = false;
let protectedMetadataCalls = 0;
let sharedResolverCalls = 0;
const postFetches = new Map();
let blockMedia = false;
page.on("pageerror", (error) => errors.push(error.message));
function postFixture(id) {
  if (id === "1003") return "<title>Client-rendered post</title><p>No server hydration</p>";
  if (id === "1002" && !challengePassed)
    return "<title>Verify browser</title><p>Verification fixture</p>";
  const item = { id, desc: "browser media" };
  if (id === "1000")
    item.imagePost = {
      images: [1, 2, 3].map((index) => ({
        imageURL: { urlList: [`https://p16.tiktokcdn.com/${index}.jpg`] },
        imageWidth: 480,
        imageHeight: 360,
      })),
    };
  else
    item.video = {
      playAddr: "https://v16.tiktokcdn.com/clip.mp4",
      cover: "https://p16.tiktokcdn.com/cover.jpg",
      width: 240,
      height: 320,
      duration: 1,
    };
  if (id === "1004")
    return `<title>Fallback ItemModule</title><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { "webapp.video-detail": { itemInfo: { itemStruct: { id: "wrong" } } } }, ItemModule: { [id]: item } })}</script>`;
  return `<title>Post ${id}</title><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { "webapp.video-detail": { itemInfo: { itemStruct: item } } } })}</script><p>Post fixture</p>`;
}
try {
  await context.addCookies([
    {
      name: "auth_token",
      value: "fixture-x",
      domain: ".x.com",
      path: "/",
      secure: true,
      httpOnly: true,
    },
    {
      name: "sessionid",
      value: "fixture-ig",
      domain: ".instagram.com",
      path: "/",
      secure: true,
      httpOnly: true,
    },
    {
      name: "sessionid",
      value: "fixture-tt",
      domain: ".tiktok.com",
      path: "/",
      secure: true,
      httpOnly: true,
    },
    {
      name: "unrelated",
      value: "fixture-unrelated",
      domain: ".example.com",
      path: "/",
      secure: true,
    },
  ]);
  // Login navigation is fulfilled locally; no social media account is contacted in this check.
  await context.route(/https:\/\/(www\.)?(instagram\.com|x\.com|tiktok\.com)\//, async (route) => {
    const postId = route
      .request()
      .url()
      .match(/\/(?:photo|video)\/([0-9]+)/)?.[1];
    if (postId) {
      postFetches.set(postId, (postFetches.get(postId) || 0) + 1);
      // Different response times should finish when data arrives, without fixed page-load waits.
      await new Promise((resolve) => setTimeout(resolve, postId === "1001" ? 850 : 100));
    }
    return route.fulfill({
      contentType: "text/html",
      body: route.request().url().includes("tiktok.com")
        ? /\/(?:photo|video)\/([0-9]+)/.test(route.request().url())
          ? postFixture(
              route
                .request()
                .url()
                .match(/\/(?:photo|video)\/([0-9]+)/)[1],
            )
          : route.request().url().includes("/collection/")
            ? '<title>Fixture collection</title><div data-e2e="collection-item-list"><a href="/@fixture/photo/2000">collection photo</a><a href="/@fixture/video/2001">collection video</a></div>'
            : `<title>Fixture Favorites</title><button role="tab" aria-selected="true">Favorites</button><div data-e2e="favorites-item-list">${Array.from({ length: 53 }, (_, i) => `<a href="/@fixture/${i === 0 ? "photo" : "video"}/${1000 + i}" style="display:block;height:30px">Favorite ${i + 1}</a>`).join("")}</div>`
        : "<title>Fixture login tab</title><p>Fixture page</p>",
    });
  });
  await context.route("https://p16.tiktokcdn.com/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"><rect width="480" height="360" fill="#303030"/><circle cx="240" cy="180" r="90" fill="#555"/></svg>',
    }),
  );
  await context.route("https://v16.tiktokcdn.com/clip.mp4", async (route) =>
    route.fulfill({
      contentType: "video/mp4",
      body: await readFile("target/native-source-check/clip.mp4"),
    }),
  );
  // A media read must never create, remove, or navigate browser tabs.
  let worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  const guardTabMutations = () =>
    worker.evaluate(() => {
      const browser = globalThis.chrome;
      globalThis.tabMutations = 0;
      globalThis.readerInjections = 0;
      const executeScript = browser.scripting.executeScript.bind(browser.scripting);
      browser.scripting.executeScript = (...args) => {
        globalThis.readerInjections++;
        return executeScript(...args);
      };
      for (const action of ["create", "update", "remove"])
        browser.tabs[action] = () => {
          globalThis.tabMutations++;
          throw new Error("Media reading must not change tabs");
        };
    });
  await guardTabMutations();
  await page.route(/\/api\/bookmarks\/tiktok\/posts\/tiktok_[0-9]+$/, (route) => {
    protectedMetadataCalls++;
    return route.fulfill({
      status: 422,
      json: { message: "TikTok menolak permintaan extractor.", code: "challenge_required" },
    });
  });
  await page.route(/\/api\/bookmarks\/tiktok\/posts\/tiktok_[0-9]+\/resolve$/, (route) => {
    sharedResolverCalls++;
    const body = route.request().postDataJSON();
    assert.equal(
      body.nativeFailure === "challenge_required" ||
        body.nativeFailure === "upstream_extractor_failure",
      true,
    );
    assert.equal(Array.isArray(body.cookies), true);
    if (route.request().url().includes("tiktok_1002"))
      return route.fulfill({
        status: 422,
        json: {
          code: "challenge_required",
          message: "TikTok meminta verifikasi.",
          action: "selesaikan di browser lalu coba lagi.",
        },
      });
    return route.fulfill({
      json: {
        status: { tiktok: true },
        analysis: {
          success: true,
          jobId: "be2f0d8f-0dfb-4a22-91b3-43d2c6d48539",
          post: {
            platform: "tiktok",
            postId: "1003",
            author: "fixture",
            title: "shared resolver",
            mediaCount: 1,
          },
          media: [
            {
              id: "media_1",
              type: "video",
              thumbnail: "",
              preview: "https://v16.tiktokcdn.com/clip.mp4",
              width: 240,
              height: 320,
              duration: 1,
              formats: [{ id: "best", label: "original", ext: "mp4" }],
            },
          ],
        },
      },
    });
  });
  await page.route(/\/api\/bookmarks\/tiktok\/posts\/tiktok_[0-9]+\/browser$/, (route) => {
    if (blockMedia)
      return route.fulfill({
        status: 422,
        json: { message: "pengujian cache: pembacaan ulang tidak diperlukan" },
      });
    return route.continue();
  });
  await page.addInitScript(() => {
    window.bridgeMessages = [];
    window.addEventListener("message", (event) => {
      if (event.data?.type === "bmz-bridge-response") window.bridgeMessages.push(event.data);
    });
  });
  await page.goto(base);
  await page.waitForFunction(() =>
    document
      .querySelector("#scraper-bridge-status")
      .textContent.includes("penghubung browser aktif"),
  );
  await page.locator('[data-view="scraper"]').click();
  for (const platform of ["instagram", "x", "tiktok"]) {
    await page.locator(`[data-scraper-platform="${platform}"]`).click();
    await page.locator("#scraper-use-session").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#scraper-status").textContent.includes("sesi") &&
        document.querySelector("#scraper-status").textContent.includes("tersimpan"),
    );
  }
  const sessions = await (await fetch(`${base}/api/sessions`)).json();
  assert.equal(sessions.x.available, true);
  assert.equal(sessions.instagram.available, true);
  assert.equal(sessions.tiktok.available, true);
  const savedMessages = await page.evaluate(() =>
    window.bridgeMessages.filter((message) => message.status),
  );
  assert.equal(savedMessages.length, 3);
  assert.equal(JSON.stringify(savedMessages).includes("fixture-"), false);
  assert.equal(JSON.stringify(savedMessages).includes('"cookies"'), false);
  await page.locator("#scraper-stay-login").uncheck();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("stay login nonaktif"),
  );
  await page.locator('[data-scraper-platform="instagram"]').click();
  assert.equal(await page.locator("#scraper-stay-login").isChecked(), true);
  await page.reload();
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="tiktok"]').click();
  await page.waitForFunction(() => !document.querySelector("#scraper-stay-login").checked);
  await page.locator("#scraper-url").fill("https://www.tiktok.com/@fixture_user");
  const popupPromise = context.waitForEvent("page");
  await page.locator("#scraper-browser").click();
  const popup = await popupPromise;
  await popup.waitForURL("https://www.tiktok.com/@fixture_user");
  assert.equal(await popup.evaluate(() => window.opener === null), true);
  assert.equal(popup.context(), context);
  await page.bringToFront();
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(
    () => document.querySelectorAll("#scraper-media-grid .bookmark-card").length === 50,
  );
  assert.equal(await page.locator("#scraper-connection-state").textContent(), "connected");
  assert.equal(await page.locator("#scraper-download").isDisabled(), true);
  // Reproduce the real bug: reload the extension while both app and Favorites stay open.
  const reloadTabs = context.pages().map((tab) => tab.url());
  await popup.evaluate(() => {
    document.body.dataset.recoveryMarker = "preserve-favorites";
  });
  const manager = await context.newPage();
  await manager.goto("brave://extensions/");
  await manager.locator("#devMode").click();
  const bmzItem = manager.locator("extensions-item").filter({ hasText: "BMZ Browser Bridge" });
  await bmzItem.waitFor();
  await bmzItem.locator("#dev-reload-button").click();
  await manager.close();
  await page.bringToFront();
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("Ctrl+R"),
  );
  assert.equal(
    await page
      .locator("#scraper-status")
      .textContent()
      .then((text) => text.includes("Extension context invalidated")),
    false,
  );
  assert.equal(
    await page
      .locator("#scraper-bridge-status")
      .textContent()
      .then((text) => text.includes("penghubung browser aktif")),
    false,
  );
  const orphanPing = await page.evaluate(() =>
    globalThis.browserBridge("ping").then(
      () => true,
      () => false,
    ),
  );
  assert.equal(orphanPing, false);
  await page.reload();
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="tiktok"]').click();
  await page.waitForFunction(() =>
    document
      .querySelector("#scraper-bridge-status")
      .textContent.includes("penghubung browser aktif"),
  );
  // Chromium may reuse Playwright's worker handle when a reloaded worker restarts.
  worker = context.serviceWorkers().find((entry) => entry.url().endsWith("/background.js"));
  assert.ok(worker);
  await guardTabMutations();
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(
    () => document.querySelectorAll("#scraper-media-grid .bookmark-card").length === 50,
  );
  assert.deepEqual(
    context.pages().map((tab) => tab.url()),
    reloadTabs,
  );
  assert.equal(
    await popup.evaluate(() => document.body.dataset.recoveryMarker),
    "preserve-favorites",
  );
  assert.equal(await worker.evaluate(() => globalThis.readerInjections), 1);
  // Repeated injection must not duplicate listeners or discard Favorites pagination state.
  await worker.evaluate(async () => {
    const browser = globalThis.chrome;
    const [tab] = await browser.tabs.query({ url: "https://www.tiktok.com/@fixture_user" });
    await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["tiktok.js"] });
  });
  const tabsBeforeMedia = context.pages().map((tab) => tab.url());
  const firstReadStart = Date.now();
  await page.locator(".bookmark-open").first().click();
  await page.waitForFunction(
    () => document.querySelectorAll("#scraper-post-grid .media-card").length === 3,
  );
  const firstReadMs = Date.now() - firstReadStart;
  assert.equal(postFetches.get("1000"), 1);
  assert.ok(firstReadMs < 4000, `fast fixture took ${firstReadMs}ms`);
  await page.waitForFunction(() =>
    [...document.querySelectorAll("#scraper-post-grid img")].every(
      (img) => img.complete && img.naturalWidth > 0,
    ),
  );
  assert.equal(
    await page
      .locator("#scraper-post-grid img")
      .evaluateAll((images) => images.every((img) => img.complete && img.naturalWidth > 0)),
    true,
  );
  await page.locator('#scraper-post-grid [data-id="media_1"]').click();
  await page.locator('#scraper-post-grid [data-id="media_3"]').click();
  await page.screenshot({ path: "verification/artifacts/tiktok-browser-photos.png" });
  await page.locator("#scraper-post-apply").click();
  assert.equal(await page.locator(".bookmark-selection").first().innerText(), "foto 2 + video 0");
  assert.equal(
    await page
      .locator(".bookmark-open")
      .first()
      .evaluate((button) => document.activeElement === button),
    true,
  );
  // A repeat card read uses the five-minute cache, even if metadata requests would now fail.
  blockMedia = true;
  const cachedReadStart = Date.now();
  await page.locator(".bookmark-open").first().click();
  await page.locator('#scraper-post-grid [data-id="media_3"]').waitFor();
  const cachedReadMs = Date.now() - cachedReadStart;
  assert.equal(postFetches.get("1000"), 1);
  assert.equal(await page.locator("#scraper-post-count").innerText(), "2 / 3 media selected");
  await page.locator("#scraper-post-cancel").click();
  blockMedia = false;
  const videoReadStart = Date.now();
  await page.locator(".bookmark-open").nth(1).click();
  await page.locator("#scraper-post-grid video").waitFor();
  await page.waitForFunction(
    () => document.querySelector("#scraper-post-grid video").readyState >= 1,
  );
  assert.equal(
    await page.locator("#scraper-post-grid video").evaluate((video) => video.controls),
    true,
  );
  const videoReadMs = Date.now() - videoReadStart;
  assert.ok(videoReadMs >= 850 && videoReadMs < 5000, `delayed fixture took ${videoReadMs}ms`);
  assert.equal(await page.locator("#scraper-post-count").innerText(), "0 / 1 media selected");
  await page.locator(".overlay-video-select").click();
  await page.locator("#scraper-post-apply").click();
  assert.equal(await page.locator(".bookmark-selection").nth(1).innerText(), "foto 0 + video 1");
  let wholeDownload;
  await page.route("**/api/bookmarks/tiktok/download", (route) => {
    wholeDownload = route.request().postDataJSON();
    return route.fulfill({ json: [{ id: "native-ui-only-job" }] });
  });
  // Advance the application clock to prove signed-source metadata is refreshed after five minutes.
  await page.evaluate(() => {
    window.actualDateNow = Date.now;
    Date.now = () => window.actualDateNow() + 301000;
  });
  await page.locator("#scraper-download").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("antrean"),
  );
  assert.deepEqual(wholeDownload.bookmarkIds, ["tiktok_1001"]);
  assert.deepEqual(wholeDownload.mediaSelections, { tiktok_1000: ["media_1", "media_3"] });
  assert.equal(postFetches.get("1000"), 2);
  assert.equal(postFetches.get("1001"), 2);
  await page.evaluate(() => {
    Date.now = window.actualDateNow;
  });
  // Native verification is not suppressed; retry fetches new metadata without opening a tab.
  await page.locator(".bookmark-open").nth(2).click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-post-status").textContent.includes("verifikasi"),
  );
  assert.deepEqual(
    context.pages().map((tab) => tab.url()),
    tabsBeforeMedia,
  );
  challengePassed = true;
  await page.locator("#scraper-post-close").click();
  await page.locator(".bookmark-open").nth(2).click();
  await page.locator("#scraper-post-grid video").waitFor();
  await page.locator("#scraper-post-cancel").click();
  assert.equal(postFetches.get("1002"), 2);
  assert.equal(await worker.evaluate(() => globalThis.tabMutations), 0);
  await page.locator('#scraper-media-grid input[type="checkbox"]').first().check();
  assert.equal(await page.locator(".bookmark-selection").first().innerText(), "foto 3 + video 0");
  const wholeResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/bookmarks/tiktok/download"),
  );
  await page.locator("#scraper-download").click();
  await wholeResponse;
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("antrean"),
  );
  assert.deepEqual(wholeDownload.bookmarkIds.sort(), ["tiktok_1000", "tiktok_1001"]);
  assert.equal(protectedMetadataCalls, 0);
  await page.locator(".bookmark-open").nth(3).click();
  await page.locator("#scraper-post-grid video").waitFor();
  await page.locator("#scraper-post-cancel").click();
  assert.equal(sharedResolverCalls, 2);
  await page.locator(".bookmark-open").nth(4).click();
  await page.locator("#scraper-post-grid video").waitFor();
  await page.locator("#scraper-post-cancel").click();
  assert.equal(sharedResolverCalls, 2);
  assert.equal(postFetches.get("1000"), 2);
  assert.equal(postFetches.get("1001"), 2);
  assert.deepEqual(
    context.pages().map((tab) => tab.url()),
    tabsBeforeMedia,
  );
  await page.locator("#scraper-more").click();
  await page.waitForFunction(
    () => document.querySelectorAll("#scraper-media-grid .bookmark-card").length === 53,
  );
  assert.equal(
    await page.locator('#scraper-media-grid input[type="checkbox"]').first().isChecked(),
    true,
  );
  assert.equal(await page.locator("#scraper-more").isVisible(), false);
  // The extension must reject Videos and Liked instead of treating them as Favorites.
  await popup.evaluate(() => {
    document
      .querySelector('[data-e2e="favorites-item-list"]')
      .setAttribute("data-e2e", "user-post-item-list");
    const tab = document.querySelector('[role="tab"]');
    tab.textContent = "Liked";
  });
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("Videos/Liked tidak dibaca"),
  );
  await popup.evaluate(() => {
    document.querySelector('[role="tab"]').textContent = "Videos";
  });
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("Videos/Liked tidak dibaca"),
  );
  await popup.evaluate(() => {
    document.querySelector('[role="tab"]').textContent = "Favorites";
  });
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll("#scraper-media-grid .bookmark-card").length === 50 &&
      !document.querySelector("#scraper-more").disabled,
  );
  await popup.goto("https://www.tiktok.com/@fixture_user/collection/fixture-789");
  await page.locator("#scraper-more").click();
  await page.waitForFunction(() =>
    document
      .querySelector("#scraper-status")
      .textContent.includes("profil/koleksi Favorites berubah"),
  );
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(
    () => document.querySelectorAll("#scraper-media-grid .bookmark-card").length === 2,
  );
  assert.deepEqual(
    await page
      .locator("#scraper-media-grid .bookmark-card")
      .evaluateAll((cards) => cards.map((card) => card.dataset.id)),
    ["tiktok_2000", "tiktok_2001"],
  );
  await popup.close();
  await page.locator(".bookmark-open").first().click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-post-status").textContent.includes("biarkan tab TikTok"),
  );
  assert.equal(
    context.pages().some((tab) => tab.url().includes("tiktok.com")),
    false,
  );
  assert.equal(await worker.evaluate(() => globalThis.tabMutations), 0);
  await page.locator("#scraper-post-close").click();
  await page.locator('[data-scraper-platform="x"]').click();
  await page.locator("#scraper-logout").click();
  await page.waitForFunction(() =>
    document
      .querySelector("#scraper-status")
      .textContent.includes("cookies akun platform ini di browser sudah dihapus"),
  );
  assert.equal((await context.cookies("https://x.com")).length, 0);
  assert.equal(
    (await context.cookies("https://www.instagram.com")).some(
      (cookie) => cookie.name === "sessionid",
    ),
    true,
  );
  const after = await (await fetch(`${base}/api/sessions`)).json();
  assert.equal(after.x.available, false);
  assert.equal(after.instagram.available, true);
  // A forged page message without a real session-button click is denied.
  const denied = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const id = crypto.randomUUID();
        const receive = (event) => {
          if (event.data?.id === id && event.data.type === "bmz-bridge-response") {
            window.removeEventListener("message", receive);
            resolve(event.data.ok);
          }
        };
        window.addEventListener("message", receive);
        window.postMessage(
          { type: "bmz-bridge-request", id, action: "save", platform: "x" },
          location.origin,
        );
      }),
  );
  assert.equal(denied, false);
  const messages = await page.evaluate(() => JSON.stringify(window.bridgeMessages || []));
  assert.equal(messages.includes("fixture-"), false);
  assert.equal(messages.includes('"cookies"'), false);
  assert.deepEqual(errors, []);
  await page.screenshot({
    path: "verification/artifacts/browser-session-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({
    path: "verification/artifacts/browser-session-mobile.png",
    fullPage: true,
  });
  const result = {
    browser: "Brave",
    isolatedProfile: true,
    cookiesAreFixtures: true,
    sessionBridgeUsesRealApi: true,
    allThreePlatforms: true,
    favoritesReadFromNativeTab: true,
    postPhotosComeFromNativeBrowser: true,
    missingNativeHydrationUsesSharedResolver: true,
    videoPreviewIsPlayable: true,
    selectedPhotoAndVideoCounts: true,
    blockedExtractorMetadataIsNeverCalled: true,
    wholeDownloadResolvesNativeSources: true,
    nativeVerificationRetryPreservesSelection: true,
    mediaReadsNeverChangeTabs: true,
    recentMediaUsesFiveMinuteCache: true,
    expiredMediaIsRefetched: true,
    partialDownloadCanRefreshBrowserSources: true,
    responseSpeedHasNoArtificialWait: true,
    missingTikTokTabDoesNotOpenOne: true,
    realExtensionReloadReproduced: true,
    orphanAppPingDoesNotClaimActive: true,
    invalidatedMessageHasRecoveryInstructions: true,
    favoritesReaderReconnectsWithoutTikTokRefresh: true,
    repeatedReaderInjectionKeepsPagination: true,
    fixtureTimings: { firstReadMs, cachedReadMs, videoReadMs },
    favoritesPaginationKeepsSelection: true,
    favoritesCollectionCanBeRead: true,
    changingCollectionRequiresFreshRead: true,
    videosAndLikedAreRejected: true,
    stayLoginPersistsPerPlatform: true,
    logoutIsPerPlatformInAppAndBrowser: true,
    loginOpensInCurrentBrowserContext: true,
    cookieValuesNeverPostedToPage: true,
    forgedRequestWithoutClickDenied: true,
    browserErrors: errors,
  };
  await writeFile("verification/results/browser-extension.json", JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  const postTabs = await Promise.all(
    context
      .pages()
      .filter((tab) => /\/(?:video|photo)\/\d+/.test(tab.url()))
      .map(async (tab) => ({
        url: tab.url(),
        fixture: await tab.evaluate(() => ({
          title: document.title,
          hasState: !!document.querySelector("#__UNIVERSAL_DATA_FOR_REHYDRATION__"),
        })),
      })),
  );
  console.error(
    JSON.stringify({
      message: error.message,
      overlay: await page.locator("#scraper-post-status").textContent(),
      scraper: await page.locator("#scraper-status").textContent(),
      tabs: context.pages().map((tab) => tab.url()),
      postTabs,
      errors,
      bridge: await page.locator("#scraper-bridge-status").textContent(),
      workers: context.serviceWorkers().map((entry) => entry.url()),
    }),
  );
  await page.screenshot({ path: "verification/artifacts/browser-media-debug.png" });
  throw error;
} finally {
  await context.close();
  await fetch(`${base}/api/cookies`, { method: "DELETE" });
  // Keep the isolated test profile under target; Maven clean removes it after browser shutdown.
}
