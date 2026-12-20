import { chromium } from "playwright";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

const base = process.env.BMZ_URL || "http://127.0.0.1:8772";
assert.equal(
  new URL(base).port,
  "8772",
  "Cookie fixtures require the isolated verification server.",
);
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
for (const [platform, url] of Object.entries({
  x: "https://x.com/i/history",
  instagram: "https://www.instagram.com/fixture/saved/",
})) {
  const response = await fetch(`${base}/api/bookmarks/${platform}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  assert.equal(response.ok, true);
}
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  reducedMotion: "reduce",
});
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.goto(base);
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="tiktok"]').click();
  await page.locator("#scraper-url").fill("https://www.tiktok.com/@fixture_user");
  await page.locator("#scraper-save").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("disimpan"),
  );
  assert.equal(
    await page.locator("#scraper-url").inputValue(),
    "https://www.tiktok.com/@fixture_user",
  );
  await page.reload();
  assert.equal(await page.locator("#downloader-view").isVisible(), true);
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="tiktok"]').click();
  await page.waitForFunction(
    () => document.querySelector("#scraper-url").value === "https://www.tiktok.com/@fixture_user",
  );

  await page.locator('[data-scraper-platform="x"]').click();
  await page.locator("#scraper-url").fill("https://x.com/i/history");
  const initial = {
    id: "ui-page-1",
    platform: "x",
    url: "https://x.com/i/history",
    nextOffset: 50,
    hasMore: true,
    items: [
      { id: "x_123", author: "fixture_carousel", thumbnail: "", mediaCount: 5 },
      { id: "x_456", author: "fixture_video", thumbnail: "", mediaCount: 1 },
    ],
  };
  let completeReading;
  await page.route("**/api/bookmarks/x/read", async (route) => {
    await new Promise((resolve) => {
      completeReading = resolve;
    });
    await route.fulfill({ json: initial });
  });
  await page.locator("#scraper-connect").click();
  assert.equal(await page.locator("#scraper-loading").isVisible(), true);
  assert.equal(await page.locator("#scraper-url").isDisabled(), true);
  await page.locator('[data-scraper-platform="instagram"]').click();
  const instagramUrl = await page.locator("#scraper-url").inputValue();
  const readResponse = page.waitForResponse((response) =>
    response.url().endsWith("/bookmarks/x/read"),
  );
  completeReading();
  await readResponse;
  assert.equal(await page.locator("#scraper-url").inputValue(), instagramUrl);
  await page.locator('[data-scraper-platform="x"]').click();
  await page.locator("#scraper-results").waitFor({ state: "visible" });
  assert.equal(await page.locator("#scraper-media-grid .media-card").count(), 2);
  assert.equal(await page.locator("#scraper-download").isDisabled(), true);
  await page.locator('#scraper-media-grid input[type="checkbox"]').first().check();
  let nextOffset;
  await page.route("**/api/bookmarks/x/read", (route) => {
    nextOffset = route.request().postDataJSON().offset;
    return route.fulfill({
      json: {
        ...initial,
        id: "ui-page-2",
        hasMore: false,
        nextOffset: 100,
        items: [
          ...initial.items,
          { id: "x_789", author: "fixture_new", thumbnail: "", mediaCount: 1 },
        ],
      },
    });
  });
  await page.locator("#scraper-more").click();
  await page.waitForFunction(
    () => document.querySelectorAll("#scraper-media-grid .media-card").length === 3,
  );
  assert.equal(nextOffset, 50);
  assert.equal(await page.locator("#scraper-selected-count").innerText(), "1 posts selected");
  assert.equal(await page.locator("#scraper-more").isVisible(), false);
  let downloaded;
  await page.route("**/api/bookmarks/x/download", (route) => {
    downloaded = route.request().postDataJSON();
    return route.fulfill({ json: [{ id: "ui-bookmark-queued" }] });
  });
  await page.locator("#scraper-download").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("antrean"),
  );
  assert.equal(downloaded.listingId, "ui-page-2");
  assert.deepEqual(downloaded.bookmarkIds, ["x_123"]);

  const fixtureCookie = (domain, name) => ({
    name: "cookies.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      `# Netscape HTTP Cookie File\n.${domain}\tTRUE\t/\tTRUE\t2147483647\t${name}\tverification-only-invalid-session\n`,
    ),
  });
  await page.locator("#scraper-cookies").setInputFiles(fixtureCookie("x.com", "auth_token"));
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("diimport"),
  );
  await page.locator('[data-scraper-platform="instagram"]').click();
  await page.locator("#scraper-cookies").setInputFiles(fixtureCookie("instagram.com", "sessionid"));
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("diimport"),
  );
  const sources = await (await fetch(`${base}/api/bookmarks`)).json();
  assert.equal(sources.find((source) => source.platform === "x").importedSession, true);
  assert.equal(sources.find((source) => source.platform === "instagram").importedSession, true);
  await page.locator("#scraper-url").fill("https://x.com/i/history");
  await page.locator("#scraper-save").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("sesuai platform"),
  );
  const unchanged = await (await fetch(`${base}/api/bookmarks`)).json();
  assert.equal(unchanged.find((source) => source.platform === "instagram").url, instagramUrl);
  await page.locator("#scraper-url").fill(instagramUrl);
  let openedUrl;
  await page.route("**/api/bookmarks/instagram/browser", (route) => {
    openedUrl = route.request().postDataJSON().url;
    return route.fulfill({ json: { platform: "instagram", url: instagramUrl } });
  });
  await page
    .context()
    .route("https://www.instagram.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Login fixture</title>" }),
    );
  const popupPromise = page.waitForEvent("popup");
  await page.locator("#scraper-browser").click();
  const popup = await popupPromise;
  await popup.waitForURL(instagramUrl);
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("tab baru browser ini"),
  );
  assert.equal(openedUrl, instagramUrl);
  assert.equal(popup.context(), page.context());
  await popup.close();
  await page.locator("#scraper-use-session").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("pasang/aktifkan ekstensi"),
  );
  await page.locator("#scraper-stay-login").uncheck();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("stay login nonaktif"),
  );
  await page.locator("#scraper-logout").click();
  await page.waitForFunction(() =>
    document.querySelector("#scraper-status").textContent.includes("logout browser belum selesai"),
  );
  const afterLogout = await (await fetch(`${base}/api/sessions`)).json();
  assert.equal(afterLogout.instagram.available, false);
  assert.equal(afterLogout.x.available, true);
  assert.equal(afterLogout.instagram.stayLogin, false);
  assert.equal(await page.locator("#scraper-use-session").isDisabled(), false);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({
    path: "verification/artifacts/bookmarks-login-mobile.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({
    path: "verification/artifacts/bookmarks-login-desktop.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  const result = {
    base,
    sourcePersistenceUsesRealApi: true,
    invalidSourceDoesNotOverwriteSavedLink: true,
    pendingReadDoesNotOverwriteOtherPlatform: true,
    paginationPreservesSelection: true,
    downloadUsesLatestListing: true,
    cookieImportPreservesOtherPlatforms: true,
    loginOpensCurrentBrowserTab: true,
    missingExtensionDoesNotReportBrowserLogoutSuccess: true,
    sessionPreferenceAndAppLogoutUseRealApi: true,
    loginUrlResponseIsFixture: true,
    bookmarkResponsesAreFixtures: true,
    cookiesAreInvalidTestFixtures: true,
    browserErrors: errors,
  };
  await writeFile("verification/results/bookmarks-ui.json", JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await fetch(`${base}/api/cookies`, { method: "DELETE" });
  await browser.close();
}
