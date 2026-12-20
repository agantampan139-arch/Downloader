import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { createContext } from "../server/core.mjs";
import { createApplication } from "../server/server.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-api-ui-"));
fs.cpSync("src/main/resources/static", path.join(root, "src/main/resources/static"), {
  recursive: true,
});
const ctx = createContext({ root, env: { BMZ_PORT: "0" } });
const checks = [];
ctx.apiFetch = async (url, options) => {
  checks.push({ url, redirect: options.redirect });
  return new Response(
    JSON.stringify(
      url.includes("tikwm")
        ? { code: 0, data: { quota_remaining: 100 } }
        : url.includes("apify")
          ? { data: { id: "fixture" } }
          : [],
    ),
  );
};
const app = await createApplication({
  context: ctx,
  services: {
    extractor: { health: () => ({}) },
    accounts: { cookieStatus: () => ({}) },
    profiles: {},
    transfers: { snapshot: () => [] },
  },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage();
const errors = [],
  responses = [];
let rejectNextList = false;
let staleBackend = true;
page.on("pageerror", (error) => errors.push(error.message));
page.on("response", async (response) => {
  if (response.url().includes("/api/api-settings")) responses.push(await response.text());
});
await page.route("**/api/**", async (route) => {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname.startsWith("/api/api-settings")) {
    if (staleBackend)
      return route.fulfill({
        status: 404,
        json: { code: "not_found", message: "endpoint tidak ditemukan." },
      });
    if (pathname === "/api/api-settings" && route.request().method() === "GET" && rejectNextList) {
      rejectNextList = false;
      return route.fulfill({ status: 503, json: { message: "Daftar key belum dapat dimuat" } });
    }
    return route.continue();
  }
  if (pathname === "/api/events")
    return route.fulfill({ contentType: "text/event-stream", body: "" });
  const map = {
    "/api/health": { dependencies: [], cookies: {} },
    "/api/settings": { concurrency: 2 },
    "/api/queue": [],
    "/api/accounts": [],
    "/api/profile": { profile: { username: "fixture" } },
    "/api/profile/storage": {},
    "/api/bookmarks": [],
    "/api/sessions": {},
  };
  await route.fulfill({ json: map[pathname] || {} });
});
try {
  await page.goto(app.url);
  await page.locator('[data-view="settings"]').first().click();
  await page.getByText(/Restart aplikasi BMZ/).waitFor({ timeout: 1500 });
  staleBackend = false;
  await page.reload();
  await page.waitForFunction(() =>
    document.querySelector("#api-key-count").textContent.startsWith("0 /"),
  );
  assert.equal(checks.length, 0);
  assert.equal(await page.locator("#apify-actor-tiktok").inputValue(), "harshmaur~tiktok-scraper");
  assert.equal(
    await page.locator("#apify-actor-instagram").inputValue(),
    "automation_craft~instagram-posts-scraper",
  );
  assert.equal(await page.locator("#apify-actor-x").inputValue(), "scrapysocial~x-twitter-scraper");
  await page.locator("#apify-actor-x").fill("owner~test-actor");
  await page.locator("#apify-actors-save").click();
  await page.getByText("Pemetaan Actor Apify tersimpan.", { exact: true }).waitFor();
  await page.reload();
  await page.waitForFunction(
    () => document.querySelector("#apify-actor-x").value === "owner~test-actor",
  );
  for (const provider of ["tikwm", "brightdata", "apify"]) {
    await page.locator("#api-provider").selectOption(provider);
    await page.locator("#api-label").fill(`${provider} test`);
    await page.locator("#api-secret").fill(`fixture-secret-${provider}-123456`);
    await page.locator("#api-save").click();
    await page.getByRole("heading", { name: new RegExp(`${provider} test`) }).waitFor();
    await page.waitForFunction(() => !document.querySelector("#api-settings-fields").disabled);
    assert.equal(await page.locator("#api-secret").inputValue(), "");
  }
  assert.equal(checks.length, 0, "saving must not contact providers");
  const file = path.join(root, "data/api-settings.dpapi");
  assert.equal(
    fs.readFileSync(file).includes(Buffer.from("fixture-secret")),
    false,
    "real DPAPI must encrypt saved values",
  );
  await page.reload();
  await page.waitForFunction(() =>
    document.querySelector("#api-key-count").textContent.startsWith("3 /"),
  );
  const cards = page.locator("[data-api-key-id]");
  assert.equal(await cards.count(), 3);
  for (let i = 0; i < 3; i++) {
    await cards.nth(i).getByRole("button", { name: "Test koneksi" }).click();
    await cards
      .nth(i)
      .getByText(/Akses akun berhasil/)
      .waitFor();
    await page.waitForFunction(() => !document.querySelector("#api-settings-fields").disabled);
  }
  assert.equal(checks.length, 3);
  assert.ok(checks.every((c) => c.redirect === "error"));
  await cards.first().getByRole("button", { name: "Edit", exact: true }).click();
  assert.equal(await page.locator("#api-secret").inputValue(), "");
  await page.locator("#api-label").fill("Renamed");
  await page.locator("#api-save").click();
  await page.getByRole("heading", { name: /Renamed/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector("#api-settings-fields").disabled);
  await cards.first().getByRole("button", { name: "Nonaktifkan", exact: true }).click();
  await cards.first().getByRole("button", { name: "Aktifkan", exact: true }).waitFor();
  await page.reload();
  await cards.first().getByRole("button", { name: "Aktifkan", exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  rejectNextList = true;
  await cards.first().getByRole("button", { name: "Hapus key" }).click();
  await page.getByText("Daftar key belum dapat dimuat", { exact: true }).waitFor();
  assert.equal(await cards.count(), 0, "failed refresh must clear stale controls");
  await page.reload();
  await page.waitForFunction(() =>
    document.querySelector("#api-key-count").textContent.startsWith("2 /"),
  );
  assert.equal(
    responses.some((text) => text.includes("fixture-secret")),
    false,
  );
  assert.equal(
    await page.evaluate(() =>
      JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }).includes(
        "fixture-secret",
      ),
    ),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS API Settings UI + real HTTP/Windows DPAPI: add all providers, no automatic external calls, test, edit, disable, reload, delete, no secret readback/storage, mobile width",
  );
} finally {
  await browser.close();
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
}
