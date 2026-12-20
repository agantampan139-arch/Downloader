import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import net from "node:net";
import { createContext, secureRequest } from "./core.mjs";
import { childEnvironment } from "./child-env.mjs";

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export async function createApplication({ root, env, context, services } = {}) {
  const ctx = context || createContext({ root, env });
  // Windows named pipes are released by the OS after a crash, unlike lock files.
  const ownerPipe =
    process.platform === "win32" ? net.createServer((socket) => socket.destroy()) : null;
  if (ownerPipe)
    await new Promise((resolve, reject) => {
      ownerPipe.once("error", () =>
        reject(ctx.error("busy", "BMZ lain sedang berjalan.", "tutup instance lain dahulu.")),
      );
      ownerPipe.listen(
        "\\\\.\\pipe\\bmz-node-" +
          createHash("sha256").update(ctx.config.root.toLowerCase()).digest("hex"),
        resolve,
      );
    });
  const lockPath = path.join(ctx.config.root, ".bmz-maintenance.lock"),
    nonce = randomUUID();
  try {
    if (fs.existsSync(lockPath)) {
      ctx.safePath(ctx.config.root, lockPath);
      const previous = ctx.readJson(lockPath, {});
      if (
        ownerPipe &&
        previous.format === "BMZ_NODE_LOCK_V1" &&
        previous.kind === "runtime" &&
        Number.isSafeInteger(previous.pid) &&
        previous.pid > 0 &&
        /^[0-9a-f-]{36}$/.test(previous.nonce) &&
        Number.isFinite(Date.parse(previous.startedAt))
      ) {
        let dead = false;
        try {
          process.kill(previous.pid, 0);
        } catch (e) {
          dead = e.code === "ESRCH";
        }
        if (dead) {
          const archive = ctx.safePath(
            ctx.config.root,
            path.join(ctx.config.root, "_trash", "runtime-locks"),
          );
          fs.mkdirSync(archive, { recursive: true });
          fs.renameSync(
            lockPath,
            path.join(archive, previous.nonce + "-" + randomUUID() + ".json"),
          );
        }
      }
    }
  } catch (e) {
    ownerPipe?.close();
    throw e;
  }
  try {
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        format: "BMZ_NODE_LOCK_V1",
        startedAt: new Date().toISOString(),
        kind: "runtime",
        nonce,
      }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (e) {
    ownerPipe?.close();
    if (e.code === "EEXIST")
      throw ctx.error(
        "busy",
        "BMZ atau maintenance lain sedang berjalan.",
        "periksa proses pemilik lock sebelum mencoba lagi.",
      );
    throw e;
  }
  const releaseLock = () => {
    try {
      if (ctx.readJson(lockPath, {}).nonce === nonce) fs.unlinkSync(lockPath);
    } catch {
      /* Never remove a replaced or unreadable lock. */
    }
    ownerPipe?.close();
  };
  try {
    if (services) Object.assign(ctx, services);
    else {
      const [{ createExtractor }, { createTransfers }, { createAccounts }, { createProfiles }] =
        await Promise.all([
          import("./extractor.mjs"),
          import("./transfers.mjs"),
          import("./accounts.mjs"),
          import("./profiles.mjs"),
        ]);
      ctx.extractor = await createExtractor(ctx);
      ctx.transfers = await createTransfers(ctx);
      ctx.accounts = await createAccounts(ctx);
      ctx.profiles = await createProfiles(ctx);
    }
    const { createApiSettings } = await import("./api-settings.mjs");
    ctx.apiSettings = createApiSettings(ctx);
    const { createPublicScraper } = await import("./public-scraper.mjs");
    ctx.publicScraper = createPublicScraper(ctx);
    const { createTikTokRouter } = await import("./tiktok-router.mjs");
    ctx.tiktokRouter = createTikTokRouter(ctx);
    await ctx.extractor.check?.();
    const streams = new Set();
    let closing;
    const staticRoot = path.join(ctx.config.root, "src/main/resources/static");
    const server = http.createServer(async (req, res) => {
      if (!secureRequest(req)) {
        res.writeHead(403).end();
        return;
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; media-src 'self' https:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      );
      try {
        let url;
        try {
          url = new URL(req.url, `http://${req.headers.host}`);
        } catch {
          throw ctx.error("invalid_input", "path tidak valid.", "", 400);
        }
        if (url.pathname.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
        if (req.method === "GET" && url.pathname === "/api/health") {
          const health = await ctx.extractor.health();
          ctx.send(res, {
            application: "bmz downlod",
            runtime: "node",
            status: "ok",
            dependencies: health.dependencies || health,
            cookies: await ctx.accounts.cookieStatus(),
            updating: ctx.extractor.updating || false,
            updateMessage: ctx.extractor.updateMessage || "",
          });
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/events") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
            Connection: "keep-alive",
          });
          streams.add(res);
          const publish = () => {
            if (!res.destroyed && !res.writableEnded && res.writableLength < 1024 * 1024)
              res.write(`event: queue\ndata: ${JSON.stringify(ctx.transfers.snapshot())}\n\n`);
          };
          publish();
          const timer = setInterval(publish, 500);
          timer.unref();
          ctx.events.on("change", publish);
          res.on("close", () => {
            clearInterval(timer);
            ctx.events.off("change", publish);
            streams.delete(res);
          });
          return;
        }
        if (req.method === "POST" && url.pathname === "/api/runtime/shutdown") {
          await ctx.body(req);
          ctx.send(res, { stopping: true });
          setImmediate(() =>
            close().catch(() => {
              console.error("Shutdown gagal; periksa penyimpanan lokal.");
              process.exitCode = 1;
            }),
          );
          return;
        }
        if (req.method === "GET" && url.pathname === "/api/browser-extension") {
          res.setHeader("Content-Type", "application/zip");
          res.setHeader("Content-Disposition", 'attachment; filename="bmz-browser-bridge.zip"');
          const entries = [
            "manifest.json",
            "content.js",
            "background.js",
            "tiktok.js",
            "bookmark-actions.js",
            "favorites-evidence.js",
          ].map((name) => ({
            path: ctx.safePath(staticRoot, path.join(staticRoot, "browser-extension", name)),
            name: `bmz-browser-bridge/${name}`,
          }));
          await ctx.zip(entries, res);
          return;
        }
        for (const service of [
          ctx.extractor,
          ctx.transfers,
          ctx.accounts,
          ctx.profiles,
          ctx.apiSettings,
          ctx.publicScraper,
          ctx.tiktokRouter,
        ])
          if (await service.route?.(req, res, url)) return;
        if (url.pathname.startsWith("/api/"))
          throw ctx.error("not_found", "endpoint tidak ditemukan.");
        if (!["GET", "HEAD"].includes(req.method))
          throw ctx.error("not_found", "halaman tidak ditemukan.");
        let pathname;
        try {
          pathname = decodeURIComponent(url.pathname);
        } catch {
          throw ctx.error("invalid_input", "path tidak valid.", "", 400);
        }
        if (pathname.includes("\0") || pathname.includes("\\"))
          throw ctx.error("not_found", "file tidak ditemukan.");
        const file = ctx.safePath(
          staticRoot,
          path.resolve(staticRoot, pathname === "/" ? "index.html" : `.${pathname}`),
        );
        let info;
        try {
          info = fs.statSync(file);
        } catch {
          throw ctx.error("not_found", "file tidak ditemukan.");
        }
        if (!info.isFile()) throw ctx.error("not_found", "file tidak ditemukan.");
        res.setHeader("Content-Type", mime[path.extname(file)] || "application/octet-stream");
        res.setHeader("Content-Length", info.size);
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        await new Promise((resolve, reject) => {
          const stream = fs.createReadStream(file);
          stream.on("error", reject);
          res.on("close", () => {
            stream.destroy();
            resolve();
          });
          res.on("finish", resolve);
          stream.pipe(res);
        });
      } catch (e) {
        if (res.destroyed || res.writableEnded) return;
        if (res.headersSent) {
          res.destroy();
          return;
        }
        const known = !!e.code && !!e.status;
        ctx.send(
          res,
          {
            success: false,
            code: known ? e.code : "internal_error",
            message: known ? e.message : "operasi lokal gagal.",
            action: known ? e.action : "periksa izin folder dan ruang disk.",
          },
          known ? e.status : 500,
        );
      }
    });
    server.requestTimeout = 300000;
    server.headersTimeout = 30000;
    async function close() {
      if (closing) return closing;
      closing = (async () => {
        for (const res of streams) res.end();
        const stopped = new Promise((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve())),
        );
        server.closeIdleConnections();
        await ctx.transfers.close?.();
        await ctx.accounts.close?.();
        await ctx.profiles.close?.();
        await stopped;
        releaseLock();
      })();
      return closing;
    }
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(ctx.config.port, "127.0.0.1", resolve);
    });
    return { ctx, server, close, url: `http://127.0.0.1:${server.address().port}` };
  } catch (e) {
    releaseLock();
    throw e;
  }
}

function openBrowser(url) {
  const command =
    process.platform === "win32"
      ? "rundll32.exe"
      : process.platform === "darwin"
        ? "open"
        : "xdg-open";
  const args = process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  const browser = spawn(command, args, {
    windowsHide: true,
    stdio: "ignore",
    detached: true,
    env: childEnvironment(process.env),
  });
  browser.on("error", () => console.error(`Buka browser ke ${url}`));
  browser.unref();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const app = await createApplication();
    console.log(`BMZ Downloader (Node) siap: ${app.url}`);
    if (app.ctx.config.get("BMZ_NO_BROWSER") !== "1") openBrowser(app.url);
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () =>
        app.close().catch(() => {
          console.error("Shutdown gagal.");
          process.exitCode = 1;
        }),
      );
  } catch (e) {
    console.error(
      e.code === "EADDRINUSE"
        ? "Port BMZ sedang dipakai. Tutup instance lama atau atur BMZ_PORT."
        : `BMZ gagal dimulai (${e.code || "internal_error"}).`,
    );
    process.exitCode = 1;
  }
}
