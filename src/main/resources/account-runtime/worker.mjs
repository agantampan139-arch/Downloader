import { createRequire } from "node:module";
import { resolve, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { platforms, belongs, authenticated, identity, validatePage } from "./platforms.mjs";
import { readFavorites, readPost, unmark } from "./tiktok.mjs";
import { sourceHealth } from "./TikTokFavoritesProvider.mjs";
const require = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require("playwright");
const root = process.env.BMZ_RUNTIME_DIRECTORY;
const contexts = new Map();
let stopping = false;
const configuredIdle = Number(process.env.BMZ_BROWSER_IDLE_SECONDS || 300);
const idleSeconds = Number.isFinite(configuredIdle) && configuredIdle > 0 ? configuredIdle : 300;
const idle = setInterval(async () => {
  for (const [platform, entry] of contexts) {
    if (
      !entry.busy &&
      Date.now() - (entry.visible ? entry.created : entry.used) >
        (entry.visible ? 300 : idleSeconds) * 1000
    )
      await closePlatform(platform);
  }
  if (!contexts.size && !processing) await shutdown();
}, 1000);
function browserExecutable() {
  if (process.env.BMZ_BROWSER_EXECUTABLE) return process.env.BMZ_BROWSER_EXECUTABLE;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  for (const base of [
    process.env.PROGRAMFILES,
    process.env["PROGRAMFILES(X86)"],
    process.env.LOCALAPPDATA,
  ].filter(Boolean))
    for (const path of [
      "Microsoft/Edge/Application/msedge.exe",
      "Google/Chrome/Application/chrome.exe",
      "BraveSoftware/Brave-Browser/Application/brave.exe",
    ]) {
      const candidate = join(base, path);
      if (existsSync(candidate)) return candidate;
    }
  throw Object.assign(new Error("browser_missing"), { code: "browser_missing" });
}
function fingerprint(platform, cookies) {
  const values = [
    ...new Set(
      cookies
        .filter(
          (cookie) =>
            platforms[platform].auth.includes(cookie.name) &&
            cookie.value &&
            !(cookie.expires > 0 && cookie.expires <= Date.now() / 1000),
        )
        .map((cookie) => `${cookie.name}:${cookie.value}`),
    ),
  ].sort();
  return createHash("sha256").update(values.join("\n")).digest("hex");
}
async function closePlatform(platform) {
  const entry = contexts.get(platform);
  if (!entry) return;
  contexts.delete(platform);
  await entry.context.close().catch(() => {});
  await entry.browser.close().catch(() => {});
}
async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(idle);
  await Promise.all([...contexts.keys()].map(closePlatform));
  process.exit(0);
}
async function open(request, visible = false) {
  const old = contexts.get(request.platform);
  if (old && old.key === request.key && old.visible === visible && old.browser.isConnected())
    return old;
  await closePlatform(request.platform);
  const browser = await chromium.launch({
    executablePath: browserExecutable(),
    // Live TikTok Favorites challenges in headless mode; keep its owned headed window off-screen.
    headless: request.platform === "tiktok" ? false : !visible,
    ...(request.platform === "tiktok" && !visible
      ? { args: ["--window-position=-32000,-32000"] }
      : {}),
  });
  try {
    const context = await browser.newContext({
      storageState: request.state || { cookies: [], origins: [] },
      viewport: { width: 1280, height: 900 },
    });
    // Existing DOM readers work unchanged in both the extension and the BMZ-owned browser.
    if (request.platform === "tiktok")
      await context.addInitScript({
        content: readFileSync(join(root, "favorites-evidence.js"), "utf8"),
      });
    await context.addInitScript({
      content: readFileSync(join(root, "bookmark-actions.js"), "utf8"),
    });
    if (request.platform === "tiktok")
      await context.addInitScript({ content: readFileSync(join(root, "tiktok.js"), "utf8") });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.setDefaultNavigationTimeout(30000);
    const entry = {
      browser,
      context,
      page,
      key: request.key,
      visible,
      used: Date.now(),
      created: Date.now(),
      busy: false,
    };
    contexts.set(request.platform, entry);
    return entry;
  } catch (error) {
    await browser.close();
    throw error;
  }
}
async function snapshot(entry, platform) {
  const state = await entry.context.storageState({ indexedDB: true });
  state.cookies = state.cookies.filter((cookie) =>
    belongs(platform, cookie.domain.replace(/^\./, "")),
  );
  state.origins = state.origins.filter((origin) =>
    belongs(platform, new URL(origin.origin).hostname),
  );
  return state;
}
async function showChallenge(platform) {
  const entry = contexts.get(platform);
  if (platform !== "tiktok" || !entry || entry.visible) return;
  const cdp = await entry.context.newCDPSession(entry.page);
  try {
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    await cdp.send("Browser.setWindowBounds", {
      windowId,
      bounds: { left: 80, top: 60, width: 1280, height: 900 },
    });
    entry.visible = true;
    entry.challenge = true;
    entry.created = entry.used = Date.now();
    await entry.page.bringToFront();
  } finally {
    await cdp.detach();
  }
}
async function run(request) {
  if (!platforms[request.platform])
    throw Object.assign(new Error("invalid_platform"), { code: "invalid_platform" });
  if (request.action === "close") {
    await closePlatform(request.platform);
    return {};
  }
  if (request.action === "status") {
    const entry = contexts.get(request.platform);
    return { runtime: entry ? (entry.visible ? "LOGIN" : "ACTIVE") : "SLEEPING" };
  }
  if (request.action === "login-status") {
    const entry = contexts.get(request.platform);
    if (!entry?.visible || !entry.browser.isConnected() || entry.page.isClosed()) {
      await closePlatform(request.platform);
      return { status: "CANCELLED" };
    }
    entry.used = Date.now();
    const cookies = await entry.context.cookies();
    if (!authenticated(request.platform, cookies)) return { status: "LOGIN_PENDING" };
    let username = await identity(entry.page, request.platform);
    const challenge =
      /captcha|challenge|verification/i.test(await entry.page.title()) ||
      (await entry.page
        .locator('iframe[src*="captcha"], [data-e2e="captcha"], #captcha-verify-container')
        .count()) > 0 ||
      (request.platform === "tiktok" &&
        (await entry.page.evaluate(
          () =>
            [
              ...document.querySelectorAll(
                '[id*="captcha"], [class*="captcha"], [data-e2e*="captcha"]',
              ),
            ].some((el) => el.getClientRects().length) ||
            /drag the slider to fit the puzzle/i.test(document.body.innerText),
        )));
    if (challenge) return { status: "LOGIN_PENDING" };
    const loginPage = /\/(accounts\/login|i\/flow\/login|login)(?:\/|$)/.test(
      new URL(entry.page.url()).pathname,
    );
    if (!username || loginPage) {
      await entry.page.goto(platforms[request.platform].root, { waitUntil: "domcontentloaded" });
      username = await identity(entry.page, request.platform);
    }
    if (!username) return { status: "LOGIN_PENDING" };
    await validatePage(entry.page, request.platform, username, request.platform === "tiktok");
    const state = await snapshot(entry, request.platform);
    await closePlatform(request.platform);
    return { status: "CONNECTED", username, state };
  }
  const challenge = contexts.get(request.platform);
  if (
    request.action === "login" &&
    challenge?.challenge &&
    challenge.browser.isConnected() &&
    fingerprint(request.platform, request.state?.cookies || []) === challenge.key.split(":").at(-1)
  ) {
    await challenge.page.bringToFront();
    return { status: "LOGIN_PENDING" };
  }
  const entry = await open(request, request.action === "login");
  entry.busy = true;
  try {
    if (request.action === "login") {
      await entry.page.goto(platforms[request.platform].login, { waitUntil: "domcontentloaded" });
      return { status: "LOGIN_PENDING" };
    }
    if (!authenticated(request.platform, await entry.context.cookies()))
      throw Object.assign(new Error("session_expired"), { code: "session_expired" });
    if (entry.page.url() === "about:blank")
      await entry.page.goto(platforms[request.platform].root, { waitUntil: "domcontentloaded" });
    // An explicit Favorites refresh replaces stale page-level rate-limit evidence.
    const username =
      request.action === "favorites" && request.username
        ? request.username
        : await validatePage(
            entry.page,
            request.platform,
            request.username,
            request.platform === "tiktok",
          );
    const validate = async () => {
      if (!authenticated(request.platform, await entry.context.cookies()))
        throw Object.assign(new Error("session_expired"), { code: "session_expired" });
      await validatePage(entry.page, request.platform, username, request.platform === "tiktok");
    };
    const remove = async (request) => {
      const result = await entry.page.evaluate(async (request) => {
        try {
          return { ok: true, ...(await globalThis.bmzRemoveBookmark(request)) };
        } catch (error) {
          return { ok: false, code: error.code || "unmark_failed" };
        }
      }, request);
      if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
      return result;
    };
    let data = {};
    if (request.action === "favorites") {
      try {
        data = await readFavorites(entry, { ...request, username });
      } catch (error) {
        if (
          ["session_expired", "session_mismatch", "login_required", "challenge_required"].includes(
            error.code,
          )
        )
          throw error;
        // Auth is checked separately, even when the Favorites source changed.
        await validate();
        data = {
          error: error.code || "source_unavailable",
          providerHealth: sourceHealth(error.code),
        };
      }
    } else if (request.action === "post") data = await readPost(entry, request);
    else if (request.action === "unmark") {
      if (request.platform === "tiktok")
        data = await unmark(entry, { ...request, username }, validate, remove);
      else if (request.platform === "x") {
        if (
          !/^[0-9]+$/.test(request.postId) ||
          new URL(request.url).pathname.match(/\/status\/([0-9]+)(?:\/|$)/)?.[1] !== request.postId
        )
          throw Object.assign(new Error("verification_required"), {
            code: "verification_required",
          });
        await entry.page.goto(request.url, { waitUntil: "domcontentloaded" });
        await validate();
        data = await remove({ platform: "x", url: request.url, postId: request.postId });
        // Java verifies against the same working authenticated Bookmarks source after this mutation.
      } else {
        await entry.page.goto(request.url, { waitUntil: "domcontentloaded" });
        await validate();
        await remove({ platform: request.platform, url: request.url });
        await entry.page.reload({ waitUntil: "domcontentloaded" });
        await validate();
        data = await remove({ platform: request.platform, url: request.url, verifyOnly: true });
      }
    } else if (request.action !== "validate")
      throw Object.assign(new Error("invalid_action"), { code: "invalid_action" });
    await validate();
    const state = await snapshot(entry, request.platform);
    entry.key = `${request.contextId || ""}:${fingerprint(request.platform, state.cookies)}`;
    return { username, data, state };
  } finally {
    entry.busy = false;
    entry.used = Date.now();
  }
}
let processing = false;
let tail = Promise.resolve();
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
  tail = tail.then(async () => {
    if (stopping) return;
    processing = true;
    let request;
    try {
      request = JSON.parse(line);
      const result = await run(request);
      process.stdout.write(JSON.stringify({ id: request.id, ok: true, ...result }) + "\n");
    } catch (error) {
      if (error.code === "challenge_required" && request?.platform === "tiktok")
        await showChallenge("tiktok").catch(() => {});
      const codes = new Set([
        "http_forbidden",
        "login_required",
        "network",
        "extractor_timeout",
        "upstream_extractor_failure",
        "unavailable",
        "invalid_platform",
        "invalid_action",
        "browser_missing",
        "session_expired",
        "session_mismatch",
        "account_identity_missing",
        "challenge_required",
        "rate_limit",
        "bookmark_state_unknown",
        "verification_required",
        "unmark_failed",
        "scraper_layout_changed",
        "verification_incomplete",
        "source_changed",
        "source_unavailable",
        "network_schema_changed",
      ]);
      const code = codes.has(error.code) ? error.code : "browser_operation_failed";
      // Never forward raw browser exceptions, response bodies or request URLs to Java/logs.
      process.stdout.write(JSON.stringify({ id: request?.id, ok: false, code }) + "\n");
    } finally {
      processing = false;
    }
  });
});
input.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdout.on("error", shutdown);
