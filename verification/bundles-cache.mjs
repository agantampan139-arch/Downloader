import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium } from "playwright";

const root = resolve("src/main/resources/static");
const jobs = new Map(),
  actions = new Map();
let aborted = 0;
let unmarkError = "";
let failPrepare = false;
let transferred = 0,
  unmarks = 0,
  clears = 0,
  serial = 0,
  failBundle = false;
const bundles = new Map();
const events = [];
const platforms = ["x", "instagram", "tiktok"];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  try {
    if (!path.startsWith("/api/")) {
      const file = resolve(root, `.${path === "/" ? "/index.html" : path}`);
      if (!file.startsWith(root + "/") && !file.startsWith(root + "\\")) {
        res.writeHead(403).end();
        return;
      }
      res.setHeader(
        "Content-Type",
        { ".js": "text/javascript", ".css": "text/css", ".html": "text/html" }[extname(file)] ||
          "text/plain",
      );
      res.end(await readFile(file));
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = body ? JSON.parse(body) : {};
    let json = {};
    if (path === "/api/health") json = { dependencies: [], cookies: {} };
    else if (path === "/api/settings") json = { concurrency: 2 };
    else if (path === "/api/profile") json = { profile: { username: "fixture" } };
    else if (path === "/api/accounts") json = [];
    else if (path === "/api/bookmarks")
      json = platforms.map((platform) => ({ platform, importedSession: true, url: "" }));
    else if (path === "/api/sessions")
      json = Object.fromEntries(platforms.map((p) => [p, { stayLogin: true }]));
    else if (path.includes("/scraper/status/"))
      json = { state: "CONNECTED", platform: path.split("/").at(-1) };
    else if (path === "/api/accounts/tiktok/context")
      json = { contextId: "ctx", username: "owner" };
    else if (path === "/api/accounts/tiktok/bookmarks")
      json = {
        context: { contextId: "ctx", username: "owner" },
        listing: {
          id: "listing",
          url: "",
          items: [1, 2].map((n) => ({
            id: `tiktok_${n}`,
            url: `https://www.tiktok.com/@owner/video/${n}`,
            author: "owner",
            title: `fixture ${n}`,
            thumbnail: "",
            mediaCount: 1,
          })),
          hasMore: false,
        },
      };
    else if (
      path === "/api/accounts/tiktok/post" &&
      failPrepare &&
      data.bookmarkId === "tiktok_2"
    ) {
      res
        .writeHead(422, { "Content-Type": "application/json" })
        .end(JSON.stringify({ code: "expired", message: "fixture prepare second failed" }));
      return;
    } else if (path === "/api/accounts/tiktok/post")
      json = {
        jobId: "analysis",
        post: { author: "owner" },
        media: [
          {
            id: `m_${data.bookmarkId}`,
            type: data.bookmarkId.endsWith("1") ? "image" : "video",
            formats: [],
          },
        ],
      };
    else if (path === "/api/bundles") {
      json = { id: `bundle-${++serial}`, state: "OPEN", jobIds: [] };
      bundles.set(json.id, json);
    } else if (/\/bundles\/[^/]+\/abort$/.test(path)) {
      aborted++;
      json = bundles.get(path.split("/")[3]);
      json.state = "ABORTED";
    } else if (/\/bundles\/[^/]+\/seal$/.test(path)) {
      json = bundles.get(path.split("/")[3]);
      json.state = failBundle ? "FAILED" : "READY";
      json.error = failBundle ? "fixture partial failure" : "";
    } else if (/\/bundles\/[^/]+\/file$/.test(path)) {
      const bundle = bundles.get(path.split("/")[3]);
      bundle.state = "COMPLETED";
      for (const id of bundle.jobIds) {
        const job = jobs.get(id);
        job.state = "complete";
        job.deliveryStatus = "COMPLETED";
      }
      transferred++;
      events.push("zip");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="selection.zip"');
      res.end(Buffer.from("504b0506000000000000000000000000000000000000", "hex"));
      return;
    } else if (/\/bundles\/[^/]+$/.test(path)) json = bundles.get(path.split("/")[3]);
    else if (path === "/api/batcher/download") {
      const id = `job-${++serial}`;
      const job = {
        id,
        state: "ready",
        source: "BATCHER",
        platform: "tiktok",
        bundleId: data.bundleId,
        deliveryMode: "BROWSER_DOWNLOAD",
        deliveryStatus: "READY",
        files: ["fixture.mp4"],
        mediaIds: data.mediaIds,
        completedMediaIds: data.mediaIds,
        title: "fixture",
      };
      jobs.set(id, job);
      bundles.get(data.bundleId).jobIds.push(id);
      actions.set(data.requestId, {
        id: data.requestId,
        jobId: id,
        unmark: data.unmark,
        bookmarkId: data.bookmarkId,
      });
      json = { jobId: id, phase: "READY" };
      events.push("prepared");
    } else if (/\/batcher\/actions\/[^/]+$/.test(path)) {
      const action = actions.get(path.split("/").at(-1));
      const job = jobs.get(action.jobId);
      json = {
        ...action,
        phase:
          job.deliveryStatus === "COMPLETED"
            ? action.unmark
              ? "DOWNLOADED"
              : "COMPLETE"
            : "READY",
        state: action.unmark ? "DOWNLOADED" : "COMPLETE",
      };
    } else if (path.startsWith("/api/accounts/unmark/")) {
      const action = actions.get(path.split("/").at(-1));
      assert.equal(jobs.get(action.jobId).deliveryStatus, "COMPLETED");
      unmarks++;
      events.push("unmark");
      json = unmarkError
        ? { ...action, phase: "UNMARK_FAILED", state: "UNMARK_FAILED", code: unmarkError }
        : { ...action, phase: "REMOVED", state: "UNMARKED" };
    } else if (path === "/api/queue") json = [...jobs.values()];
    else if (path === "/api/media-cache") json = { token: "fixture-token", files: 2, bytes: 4096 };
    else if (path === "/api/media-cache/clear") {
      assert.equal(data.token, "fixture-token");
      clears++;
      json = { deletedFiles: 1, deletedBytes: 2048, skippedFiles: 1 };
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(json));
  } catch (error) {
    res.writeHead(500).end(JSON.stringify({ message: error.message }));
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const errors = [];
try {
  for (const scenario of ["keep", "unmark", "failed", "source-error", "prepare-error"].filter(
    (value) => !process.env.BMZ_SCENARIO || value === process.env.BMZ_SCENARIO,
  )) {
    jobs.clear();
    actions.clear();
    bundles.clear();
    events.length = 0;
    const before = transferred,
      beforeUnmark = unmarks;
    failBundle = scenario === "failed";
    failPrepare = scenario === "prepare-error";
    unmarkError = scenario === "source-error" ? "source_unavailable" : "";
    const beforeAbort = aborted;
    const page = await browser.newPage({ acceptDownloads: true });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      window.EventSource = class extends EventTarget {};
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.locator('[data-view="batcher"]').click();
    await page.locator('[data-batcher-platform="tiktok"]').click();
    await page.locator("#batcher-select-all").click();
    const transfer = ["failed", "prepare-error"].includes(scenario)
      ? null
      : page.waitForEvent("download");
    await page
      .locator(scenario === "keep" ? "#batcher-download-keep" : "#batcher-download-unmark")
      .click();
    if (transfer) assert.equal((await transfer).suggestedFilename(), "selection.zip");
    await page.waitForFunction(
      () =>
        !document.getElementById("batcher-download-keep").disabled ||
        document.getElementById("batcher-status").textContent.includes("ZIP dikirim"),
    );
    assert.equal(transferred - before, ["failed", "prepare-error"].includes(scenario) ? 0 : 1);
    assert.equal(
      unmarks - beforeUnmark,
      scenario === "unmark" ? 2 : scenario === "source-error" ? 1 : 0,
    );
    assert.equal(
      events.filter((v) => v === "prepared").length,
      scenario === "prepare-error" ? 1 : 2,
    );
    if (scenario === "prepare-error")
      assert.equal(aborted - beforeAbort, 1, "incomplete preparation must release the OPEN bundle");
    if (scenario === "unmark") assert.ok(events.indexOf("zip") < events.indexOf("unmark"));
    await page.close();
  }
  const page = await browser.newPage();
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {};
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator('[data-view="settings"]').click();
  await page.locator("#media-cache-preview").click();
  await page.locator("#media-cache-cancel").click();
  assert.equal(clears, 0);
  await page.locator("#media-cache-preview").click();
  await page.locator("#media-cache-confirm").click();
  await page.waitForFunction(() =>
    document.getElementById("media-cache-status").textContent.includes("1 file dihapus"),
  );
  assert.equal(clears, 1);
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.locator("#media-cache-preview").isVisible(), true);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      true,
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS one ZIP, mixed post selection, keep/unmark order, partial failure retained, cache OK/Cancel, responsive widths",
  );
} finally {
  await browser.close();
  await new Promise((done) => server.close(done));
}
