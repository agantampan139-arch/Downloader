/* global scraperState */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const base = process.env.BMZ_URL || "http://127.0.0.1:8779";
assert.equal(new URL(base).port, "8779", "Profile fixtures require isolated verification server.");
const storage = await (await fetch(`${base}/api/profile/storage`)).json();
assert.match(
  storage.profileDirectory.replaceAll("\\", "/"),
  /target\/profile-verification\/data\/profile$/,
);
await fetch(`${base}/api/profile`, {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "bmz", avatar: null, banner: null }),
});
for (const platform of ["instagram", "x", "tiktok"])
  await fetch(`${base}/api/accounts/${platform}`, { method: "DELETE" });
await mkdir("target/profile-fixtures", { recursive: true });
const ffmpegFile = (await readdir("tools/ffmpeg", { recursive: true })).find((file) =>
  file.endsWith("ffmpeg.exe"),
);
assert.ok(ffmpegFile, "Run setup.bat to install FFmpeg first.");
for (const extension of ["png", "jpg", "webp", "gif", "mp4", "webm"]) {
  const args = ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=360x240:rate=8"];
  args.push(...(["png", "jpg", "webp"].includes(extension) ? ["-frames:v", "1"] : ["-t", "1.5"]));
  if (extension === "mp4")
    args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart");
  if (extension === "webm") args.push("-c:v", "libvpx-vp9");
  execFileSync(
    resolve("tools/ffmpeg", ffmpegFile),
    [...args, resolve(`target/profile-fixtures/sample.${extension}`)],
    { windowsHide: true },
  );
}
await mkdir("target/profile-browser", { recursive: true });
await mkdir("verification/artifacts", { recursive: true });
const browserProfile = await mkdtemp(resolve("target/profile-browser/session-"));
const context = await chromium.launchPersistentContext(browserProfile, {
  executablePath: "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
  headless: true,
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
const errors = [];
const checks = [];
page.on("pageerror", (error) => errors.push(error.message));
let socialRequests = 0;
await context.route(
  /https:\/\/(www\.)?(instagram\.com|x\.com|twitter\.com|tiktok\.com)\//,
  (route) => {
    socialRequests += 1;
    return route.fulfill({
      contentType: "text/html",
      body: '<title>Account fixture</title><a data-e2e="profile-icon" href="/@owner">Profile</a><div data-e2e="favorites-item-list">No favorites</div>',
    });
  },
);
const saved = async () => (await (await fetch(`${base}/api/profile`)).json()).profile;
async function upload(kind, file) {
  const payload = new FormData();
  payload.append(
    "file",
    new Blob([await readFile(resolve(`target/profile-fixtures/sample.${file}`))]),
    `sample.${file}`,
  );
  const response = await fetch(`${base}/api/profile/media/${kind}`, {
    method: "POST",
    body: payload,
  });
  const body = await response.json();
  assert.equal(response.ok, true, body.message);
  return body;
}
async function geometry(id) {
  return page.locator(id).evaluate((frame) => {
    const child = frame.firstElementChild;
    const bounds = frame.getBoundingClientRect();
    const width = bounds.width - frame.clientLeft * 2,
      height = bounds.height - frame.clientTop * 2;
    return {
      ratio: width / height,
      x: parseFloat(child.style.left) / width,
      y: parseFloat(child.style.top) / height,
      w: parseFloat(child.style.width) / width,
      h: parseFloat(child.style.height) / height,
    };
  });
}
function sameCrop(left, right) {
  for (const key of ["x", "y", "w", "h"])
    assert.ok(Math.abs(left[key] - right[key]) < 0.035, `${key}: consistent normalized crop`);
}
try {
  await page.goto(base);
  await page.waitForFunction(() => window.BmzApp?.api);
  assert.equal(await page.locator(".view-nav button").count(), 3);
  await page.locator("#url").fill("https://www.instagram.com/p/ABC/");
  const original = await saved();
  await page.locator("#sidebar-profile").click();
  await page.locator("#edit-profile").click();
  await page.locator("#avatar-file").setInputFiles(resolve("target/profile-fixtures/sample.png"));
  await page.locator("#profile-media-dialog").waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector("#crop-apply").disabled);
  assert.equal(await page.locator("#crop-grid").isVisible(), true);
  assert.equal(
    await page.locator("#crop-frame").evaluate((el) => el.classList.contains("avatar-crop")),
    true,
  );
  await page.locator("#crop-zoom").fill("1.75");
  await page.locator("#crop-x").fill("0.3");
  await page.locator("#crop-y").fill("0.7");
  sameCrop(await geometry("#crop-source"), await geometry("#crop-preview"));
  const frame = await page.locator("#crop-frame").boundingBox();
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
  await page.mouse.down();
  await page.mouse.move(frame.x + frame.width / 2 + 18, frame.y + frame.height / 2 + 12);
  await page.mouse.up();
  assert.notEqual(await page.locator("#crop-x").inputValue(), "0.3");
  await page.locator("#crop-center").click();
  assert.equal(await page.locator("#crop-x").inputValue(), "0.5");
  await page.locator("#crop-reset").click();
  assert.equal(await page.locator("#crop-zoom").inputValue(), "1");
  await page.locator("#crop-zoom").fill("1.75");
  await page.locator("#crop-x").fill("0.3");
  await page.locator("#crop-y").fill("0.7");
  const avatarGeometry = await geometry("#crop-preview");
  await page.screenshot({ path: "verification/artifacts/profile-avatar-editor.png" });
  await page.locator("#crop-apply").click();
  assert.deepEqual(await saved(), original, "Apply changes draft only");
  await page.locator("#profile-name").fill("  bmz-local-fixture  ");
  await page.locator("#save-profile").click();
  await page.waitForFunction(
    () => document.querySelector("#sidebar-username").textContent === "@bmz-local-fixture",
  );
  assert.equal((await saved()).avatar.positionX, 0.3);
  sameCrop(avatarGeometry, await geometry("#sidebar-avatar"));
  sameCrop(avatarGeometry, await geometry("#profile-avatar"));
  await page.reload();
  await page.locator("#sidebar-profile").click();
  assert.equal(await page.locator("#profile-username").innerText(), "@bmz-local-fixture");
  await page.locator("#edit-profile").click();
  await page.locator('[data-edit-media="avatar"]').click();
  assert.equal(await page.locator("#crop-zoom").inputValue(), "1.75");
  await page.locator("#crop-cancel").click();
  await page.locator("#avatar-file").setInputFiles(resolve("target/profile-fixtures/sample.jpg"));
  await page.locator("#profile-media-dialog").waitFor({ state: "visible" });
  await page.locator("#crop-cancel").click();
  await page.locator("#profile-name").fill("cancelled-profile");
  await page.locator("#cancel-profile").click();
  await page.locator("#profile-form").waitFor({ state: "hidden" });
  assert.equal((await saved()).username, "bmz-local-fixture");
  checks.push(
    "avatar drag/zoom/grid/center/reset; identical editor/final/sidebar crop; Apply/Cancel atomicity; persistence and restored metadata",
  );

  for (const file of ["jpg", "webp"]) {
    const media = await upload("avatar", file);
    assert.equal(media.mediaType, "image");
    await fetch(`${base}/api/profile/media/${media.source}`, { method: "DELETE" });
  }
  for (const file of ["gif", "mp4", "webm"]) {
    await page.locator("#edit-profile").click();
    await page
      .locator("#banner-file")
      .setInputFiles(resolve(`target/profile-fixtures/sample.${file}`));
    await page.locator("#profile-media-dialog").waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.querySelector("#crop-apply").disabled);
    await page.locator("#crop-ratio").selectOption("4:1");
    await page.locator("#crop-zoom").fill("1.2");
    await page.locator("#crop-y").fill("0.65");
    sameCrop(await geometry("#crop-source"), await geometry("#crop-preview"));
    if (file === "mp4") {
      await page.locator("#crop-ratio").selectOption("Free");
      await page.locator("#crop-free").fill("2.5");
      assert.equal(Number(await page.locator("#crop-free").inputValue()), 2.5);
      await page.locator("#crop-ratio").selectOption("16:9");
      await page.locator("#crop-play").click();
      assert.equal(await page.locator("#crop-source video").evaluate((v) => v.paused), true);
      await page.locator("#crop-play").click();
    }
    if (file === "gif") {
      const before = await page.locator("#crop-preview").screenshot();
      await page.waitForTimeout(250);
      assert.notDeepEqual(
        await page.locator("#crop-preview").screenshot(),
        before,
        "GIF stays animated",
      );
    }
    const crop = await geometry("#crop-preview");
    await page.locator("#crop-apply").click();
    await page.locator("#save-profile").click();
    await page.locator("#profile-form").waitFor({ state: "hidden" });
    const banner = (await saved()).banner;
    assert.deepEqual(
      Buffer.from(await (await fetch(`${base}/api/profile/media/${banner.source}`)).arrayBuffer()),
      await readFile(resolve(`target/profile-fixtures/sample.${file}`)),
      "source bytes preserved",
    );
    sameCrop(crop, await geometry("#profile-banner"));
    sameCrop(crop, await geometry("#sidebar-banner"));
    if (file !== "gif") {
      assert.equal(
        await page
          .locator("#sidebar-banner video")
          .evaluate((v) => v.muted && v.loop && v.autoplay && !v.controls),
        true,
      );
      await page.waitForFunction(
        () => document.querySelector("#profile-banner video").currentTime > 0.05,
      );
      await page.locator('[data-view="downloader"]').click();
      assert.equal(await page.locator("#profile-banner video").evaluate((v) => v.paused), true);
      await page.locator("#sidebar-profile").click();
    }
  }
  checks.push(
    "JPG/PNG/WEBP validation; GIF animation; MP4/WEBM muted looping playback; ratio presets/Free; source bytes preserved; hidden video paused",
  );

  await page.locator("#edit-profile").click();
  await page.locator("#avatar-url").fill("https://127.0.0.1/image.png");
  await page.locator('[data-load-url="avatar"]').click();
  await page.waitForFunction(() =>
    document.querySelector("#profile-status").textContent.includes("publik"),
  );
  await page.locator("#cancel-profile").click();
  await page.locator('[data-view="downloader"]').click();
  await page.locator("#url").fill("https://www.instagram.com/p/PRESERVE/");
  await page.locator('[data-view="settings"]').click();
  await page.locator(".account-card").first().waitFor();
  assert.equal(await page.locator(".account-card").count(), 3);
  assert.equal(socialRequests, 0, "opening settings never crawls accounts");
  assert.equal(await page.locator('[data-account-action="connect"]').count(), 3);
  assert.equal(await page.locator('[data-account-action="save"]').count(), 0);
  assert.equal(await page.locator('.account-card input[type="checkbox"]').count(), 0);
  await page.evaluate(() => {
    scraperState.platforms.x.selected.add("preserved-selection");
    scraperState.platforms.x.items = [
      { id: "preserved-selection", author: "fixture", title: "fixture" },
    ];
  });
  await page.locator('.account-card[data-platform="x"] summary').click();
  assert.equal(
    await page.evaluate(() => scraperState.platforms.x.selected.has("preserved-selection")),
    true,
  );
  await page.screenshot({
    path: "verification/artifacts/profile-settings-desktop.png",
    fullPage: true,
  });
  await page.locator('[data-view="downloader"]').click();
  assert.equal(await page.locator("#url").inputValue(), "https://www.instagram.com/p/PRESERVE/");
  checks.push(
    "central Settings Connect UI requires no extension/import/stay-login setup; opening Manage preserves existing Scraper selections and Downloader input; no social crawl",
  );
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator("#sidebar-profile").click();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      "no mobile horizontal overflow",
    );
    assert.equal(await page.locator('[data-view="downloader"]').isVisible(), true);
    // ResizeObserver applies media geometry on the next rendering cycle.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    sameCrop(await geometry("#profile-banner"), await geometry("#sidebar-banner"));
  }
  await page.screenshot({ path: "verification/artifacts/profile-mobile.png", fullPage: true });
  assert.deepEqual(errors, []);
  checks.push("320px/390px responsive navigation, matching crop and no browser JS errors");
  await writeFile(
    "verification/results/profile-settings.json",
    JSON.stringify({ checks, errors, socialRequests, liveSocialLoginTested: false }, null, 2),
  );
  console.log(JSON.stringify({ checks, errors, socialRequests }, null, 2));
} catch (error) {
  await page.screenshot({ path: "verification/artifacts/profile-failure.png", fullPage: true });
  console.error(
    "UI status:",
    await page.locator("#profile-status").textContent(),
    await page.locator("#settings-status").textContent(),
    "JS errors:",
    errors,
  );
  throw error;
} finally {
  await context.close();
}
