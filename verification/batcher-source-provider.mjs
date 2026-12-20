import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import {
  nativeFavorites,
  TikTokFavoritesProvider,
} from "../src/main/resources/account-runtime/TikTokFavoritesProvider.mjs";
import { validatePage } from "../src/main/resources/account-runtime/platforms.mjs";
const checks = [];
const item = (id) => ({
  id,
  author: { uniqueId: "creator" },
  video: { playAddr: { urlList: [`https://media.test/${id}.mp4`] } },
});
assert.throws(() => nativeFavorites({ itemList: [], hasMore: true }), {
  code: "network_schema_changed",
});
assert.throws(() => nativeFavorites({ itemList: [{ id: "1" }], hasMore: false }), {
  code: "network_schema_changed",
});
checks.push("Unknown schema, missing cursor/media/author fail closed");
const browser = await chromium.launch({
  executablePath: "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  headless: true,
});
try {
  const context = await browser.newContext();
  await context.addInitScript({
    content: await readFile("src/main/resources/static/browser-extension/tiktok.js", "utf8"),
  });
  await context.addInitScript({
    content: await readFile(
      "src/main/resources/static/browser-extension/bookmark-actions.js",
      "utf8",
    ),
  });
  let pages = 0,
    mode = "native",
    saved = true,
    clicks = 0;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "media.test") return route.abort();
    if (url.pathname === "/fixture/favorites") {
      pages++;
      return route.fulfill({
        json:
          mode === "schema"
            ? { unexpected: true }
            : {
                itemList:
                  pages === 1
                    ? Array.from({ length: 50 }, (_, i) => item(String(i + 1)))
                    : [item("50"), item("51")],
                hasMore: pages === 1,
                cursor: pages === 1 ? "native-next" : "native-end",
              },
      });
    }
    if (url.hostname.includes("tiktok") && mode === "empty")
      return route.fulfill({
        contentType: "text/html",
        body: '<title>Own account</title><a data-e2e="profile-icon" href="/@owner">Profile</a><button role="tab" aria-selected="true">Favorites</button><section role="tabpanel">No favorites</section>',
      });
    if (url.hostname.includes("tiktok"))
      return route.fulfill({
        contentType: "text/html",
        body: `<title>Own account</title><a data-e2e="profile-icon" href="/@owner">Profile</a><button onclick="fetch('/fixture/favorites')">Load more</button><script>fetch('/fixture/favorites')</script>`,
      });
    const id = url.pathname.match(/status\/([0-9]+)/)?.[1];
    const instagram = url.hostname.includes("instagram");
    if (!id && !instagram) return route.abort();
    const owner = instagram
      ? '<a aria-label="Profile" href="/owner/">Profile</a>'
      : '<a data-testid="AppTabBar_Profile_Link" href="/owner">Profile</a>';
    const control = instagram
      ? `<button><svg aria-label="${saved ? "Remove" : "Save"}"></svg></button>`
      : `<button data-testid="${saved ? "removeBookmark" : "bookmark"}">Bookmark</button>`;
    return route.fulfill({
      contentType: "text/html",
      body: `<title>Post</title>${owner}<article ${instagram ? "" : 'data-testid="tweet"'}><a href="${instagram ? "/p/ABC/" : `/owner/status/${id}`}"><time>now</time></a>${control}</article>`,
    });
  });
  const page = await context.newPage();
  const provider = new TikTokFavoritesProvider(page);
  const first = await provider.read("owner", 0, true);
  assert.equal(first.items.length, 50);
  assert.equal(first.hasMore, true);
  assert.equal(await page.locator('[role="tab"], [data-e2e="favorites-item-list"]').count(), 0);
  assert.equal(await validatePage(page, "tiktok", "owner", true), "owner");
  const second = await provider.read("owner", 50);
  assert.deepEqual(
    second.items.map((row) => row.id),
    ["tiktok_51"],
  );
  assert.equal(second.complete, true);
  assert.equal(pages, 2);
  checks.push(
    "Native cursor feed with no Favorites tab/panel loads, deduplicates exact IDs, completes pagination in two native requests",
  );
  mode = "schema";
  pages = 0;
  await assert.rejects(provider.read("owner", 0, true), { code: "network_schema_changed" });
  assert.equal(await validatePage(page, "tiktok", "owner", true), "owner");
  checks.push("Changed feed schema does not expire independently validated auth");
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.textContent = "Drag the slider to fit the puzzle";
    document.body.append(dialog);
  });
  await assert.rejects(validatePage(page, "tiktok", "owner", true), { code: "challenge_required" });
  checks.push(
    "Native slider challenge without old captcha IDs/title is identified separately from source failure",
  );
  mode = "empty";
  await assert.rejects(provider.read("owner", 0, true), { code: "source_changed" });
  checks.push(
    "DOM empty text without an authoritative terminal feed cannot fake empty Favorites success",
  );
  await page.exposeFunction("fixtureMutation", () => {
    clicks++;
    saved = false;
  });
  for (const platform of ["instagram", "x"]) {
    saved = true;
    const url =
      platform === "x" ? "https://x.com/owner/status/123" : "https://www.instagram.com/p/ABC/";
    await page.goto(url);
    await page.evaluate(() =>
      document
        .querySelector("article button")
        .addEventListener("click", () => window.fixtureMutation()),
    );
    const before = clicks;
    const result = await page.evaluate((request) => window.bmzRemoveBookmark(request), {
      platform,
      url,
    });
    assert.equal(result.requested, true);
    assert.equal(clicks, before + 1);
    await page.reload();
    const after = await page.evaluate((request) => window.bmzRemoveBookmark(request), {
      platform,
      url,
      verifyOnly: true,
    });
    if (platform === "instagram") assert.equal(after.removed, true);
    else {
      assert.equal(after.removed, false);
      assert.equal(after.alreadyUnmarked, true);
    }
    checks.push(
      platform === "instagram"
        ? "Protected Instagram native Save/Unsave flow still mutates once and verifies after refresh"
        : "X native mutation clicks exact tweet once; post state alone never claims remote verification",
    );
  }
  await context.close();
} finally {
  await browser.close();
}
await mkdir("verification/results", { recursive: true });
await writeFile(
  "verification/results/batcher-source-provider.json",
  JSON.stringify(
    { scope: "offline native browser fixtures; not live account proof", checks },
    null,
    2,
  ),
);
console.log(`${checks.length} provider/native regression checks passed`);
