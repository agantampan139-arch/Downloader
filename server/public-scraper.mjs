import path from "node:path";
import fs from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import {
  profileInput,
  actorInput,
  normalizePosts,
  postActorInput,
  normalizePostUrls,
} from "./scraper-adapters.mjs";
import { fetchMedia, saveMedia, previewContentType } from "./scraper-media.mjs";
import { normalizeOutput } from "./media-output.mjs";

const active = (r) =>
  ["STARTING", "READY", "RUNNING", "TIMING-OUT", "ABORTING", "NEEDS_TOKEN"].includes(r.state);
const fingerprint = (token) => createHash("sha256").update(token).digest("hex");
export function createPublicScraper(ctx) {
  const file = ctx.safePath(ctx.config.data, path.join(ctx.config.data, "public-scraper.json"));
  const runs = new Map(
    ctx
      .readJson(file, [])
      .map((r) => [r.id, r.kind === "post" ? { ...r, items: [], normalized: false } : r]),
  );
  const clock = () => ctx.now?.() ?? Date.now();
  let serial = Promise.resolve();
  const exclusive = (fn) => {
    const p = serial.then(fn);
    serial = p.catch(() => {});
    return p;
  };
  const fail = (code, msg) => ctx.error(code, msg);
  const save = () =>
    ctx.writeJson(
      file,
      [...runs.values()].map((r) =>
        r.kind === "post"
          ? {
              ...r,
              items: [],
              manifest:
                (r.items?.length
                  ? r.items.map((p) => ({
                      id: p.id,
                      url: p.url,
                      media: p.media.map((m) => ({ id: m.id, type: m.type })),
                    }))
                  : r.manifest) || [],
              normalized: false,
            }
          : r,
      ),
    );
  function get(id) {
    const r = runs.get(id);
    if (!r) throw fail("not_found", "Hasil scraping tidak ditemukan.");
    return r;
  }
  function snapshot(r) {
    return {
      id: r.id,
      platform: r.platform,
      username: r.username,
      state: r.state,
      limit: r.limit,
      budget: r.budget,
      cost: r.cost ?? null,
      notice: r.notice || "",
      error: r.error || "",
      code: r.code || "",
      items: (r.items || []).map((p) => ({
        id: p.id,
        title: p.title,
        author: p.author,
        url: p.url,
        media: p.media.map((m) => ({
          id: m.id,
          type: m.type,
          width: m.width,
          height: m.height,
          duration: m.duration,
          thumbnail: m.thumbnail
            ? `/api/public-scraper/runs/${r.id}/posts/${encodeURIComponent(p.id)}/media/${m.id}?thumbnail=1`
            : "",
          preview:
            m.type === "video"
              ? `/api/public-scraper/runs/${r.id}/posts/${encodeURIComponent(p.id)}/media/${m.id}`
              : "",
        })),
      })),
    };
  }
  async function credentials(r) {
    const c = await ctx.apiSettings.resolveApify(r.platform);
    if (!c.token) throw fail("api_key_missing", "Tambahkan dan aktifkan token Apify di Settings.");
    if (r.keyHash && fingerprint(c.token) !== r.keyHash)
      throw fail(
        "api_key_changed",
        "Token Apify berubah sejak run dimulai. Aktifkan kembali token asal untuk mengakses hasilnya.",
      );
    return c;
  }
  async function request(token, endpoint, body) {
    let response;
    try {
      response = await (ctx.scraperFetch || fetch)("https://api.apify.com/v2/" + endpoint, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(25000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const rejection = fail(
          response.status === 402
            ? "quota_exhausted"
            : [401, 403].includes(response.status)
              ? "api_access_denied"
              : response.status === 429
                ? "rate_limited"
                : "provider_failed",
          response.status === 402
            ? "Kredit Apify tidak tersedia."
            : [401, 403].includes(response.status)
              ? "Apify menolak token atau izin Actor."
              : response.status === 429
                ? "Apify membatasi permintaan; tunggu lalu periksa kembali."
                : `Apify gagal merespons (HTTP ${response.status}).`,
        );
        if (response.status === 429) {
          const header = response.headers.get("retry-after");
          const wait = /^\d+$/.test(header || "")
            ? Number(header) * 1000
            : Date.parse(header || "") - clock();
          rejection.retryAfterMs = Math.max(
            60000,
            Math.min(86400000, Number.isFinite(wait) ? wait : 60000),
          );
        }
        throw rejection;
      }
      const reader = response.body.getReader(),
        chunks = [];
      let bytes = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.length;
          if (bytes > 8 * 1024 * 1024)
            throw fail("provider_response", "Hasil Apify terlalu besar.");
          chunks.push(Buffer.from(value));
        }
      } finally {
        await reader.cancel();
      }
      return JSON.parse(Buffer.concat(chunks).toString());
    } catch (e) {
      if (e.status && e.code) throw e;
      throw fail(
        "provider_unavailable",
        "Koneksi ke Apify gagal. Run baru tidak dicoba ulang otomatis untuk mencegah biaya ganda.",
      );
    }
  }
  function identity(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(value))
      throw fail("provider_response", "Referensi run Apify tidak valid.");
    return value;
  }
  function analysis(r, p) {
    const jobId = (p.jobId ||= randomUUID());
    const a = {
      success: true,
      jobId,
      url: p.url,
      post: {
        platform: r.platform,
        postId: p.id,
        author: p.author,
        title: p.title,
        mediaCount: p.media.length,
      },
      sourceRef: { kind: "apify", runId: r.id, postId: p.id, keyHash: r.keyHash },
      media: p.media.map((m, i) => ({
        ...m,
        engine: "apify",
        thumbnail: m.thumbnail
          ? `/api/public-scraper/runs/${r.id}/posts/${encodeURIComponent(p.id)}/media/${m.id}?thumbnail=1`
          : "",
        preview:
          m.type === "video"
            ? `/api/public-scraper/runs/${r.id}/posts/${encodeURIComponent(p.id)}/media/${m.id}`
            : "",
        index: i + 1,
        formats: [{ id: "best", label: "Apify media", ext: m.type === "image" ? "png" : "mp4" }],
        detail: {
          url: m.url,
          runId: r.id,
          postId: p.id,
          mediaId: m.id,
          keyHash: r.keyHash,
          _bmz_source_at: r.updatedAt || Date.now(),
        },
      })),
    };
    ctx.extractor.cache?.set(jobId, a);
    return a;
  }
  for (const r of runs.values()) for (const p of r.items || []) analysis(r, p);
  function automaticUsage(month) {
    let reservedMicrousd = 0,
      spentMicrousd = 0;
    for (const r of runs.values())
      if (r.automatic && r.billingMonth === month) {
        if (r.noCharge) continue;
        const spent = Number.isFinite(r.cost) ? Math.ceil(r.cost * 1e6) : 0;
        spentMicrousd += spent;
        reservedMicrousd += Math.max(0, (r.reservedMicrousd || 50000) - spent);
      }
    return { reservedMicrousd, spentMicrousd };
  }
  function assertTikTokGate() {
    if (ctx.tiktokRouter?.snapshot().gate)
      throw fail("tiktok_paused", "TikTok dijeda. Pulihkan akses sebelum melanjutkan.");
  }
  const startPosts = (body) =>
    exclusive(async () => {
      if (!body || !/^[a-f0-9-]{36}$/i.test(body.requestId || ""))
        throw fail("invalid_options", "Identitas request tidak valid.");
      const input = postActorInput(body.urls),
        budget = Number(body.budget),
        monthly = Number(body.monthlyLimit);
      if (
        body.automatic !== true ||
        !Number.isFinite(budget) ||
        budget < 0.01 ||
        budget > 0.05 ||
        !Number.isFinite(monthly) ||
        monthly < budget ||
        monthly > 1
      )
        throw fail("invalid_options", "Batas routing otomatis tidak valid.");
      const old = [...runs.values()].find((r) => r.requestId === body.requestId);
      if (old) {
        if (JSON.stringify(old.urls) !== JSON.stringify(input.postURLs))
          throw fail("invalid_options", "Request sudah dipakai URL lain.");
        return snapshot(old);
      }
      assertTikTokGate();
      if ([...runs.values()].some((r) => r.automatic && ["STARTING", "UNKNOWN"].includes(r.state)))
        throw fail("remote_unknown", "Run sebelumnya belum pasti; periksa Apify Console.");
      if ([...runs.values()].some((r) => r.automatic && active(r)))
        throw fail("busy", "Tunggu run routing sebelumnya.");
      const month = new Date(clock()).toISOString().slice(0, 7),
        usage = automaticUsage(month);
      if (
        usage.reservedMicrousd + usage.spentMicrousd + Math.ceil(budget * 1e6) >
        Math.floor(monthly * 1e6)
      )
        throw fail("routing_budget", "Anggaran routing bulanan tidak cukup.");
      const c = await credentials({ platform: "tiktok" });
      const meta = await request(c.token, `acts/${encodeURIComponent(c.actor)}`);
      const pricing =
        meta.data?.currentPricingInfo ||
        (meta.data?.pricingInfos || [])
          .filter((p) => !p.startedAt || Date.parse(p.startedAt) <= clock())
          .sort((a, b) => Date.parse(b.startedAt || 0) - Date.parse(a.startedAt || 0))[0];
      if (
        pricing?.pricingModel !== "PAY_PER_EVENT" ||
        pricing.isChargeForPlatformUsage === true ||
        Number(pricing.minimalMaxTotalChargeUsd || 0) > budget
      )
        throw fail(
          "unsupported_actor_budget",
          "Model harga atau minimum Actor tidak sesuai batas otomatis.",
        );
      assertTikTokGate();
      const r = {
        id: randomUUID(),
        kind: "post",
        requestId: body.requestId,
        platform: "tiktok",
        username: "",
        urls: input.postURLs,
        limit: input.postURLs.length,
        budget,
        automatic: true,
        billingMonth: month,
        reservedMicrousd: Math.ceil(budget * 1e6),
        actor: c.actor,
        keyHash: fingerprint(c.token),
        state: "STARTING",
        items: [],
        createdAt: clock(),
      };
      runs.set(r.id, r);
      try {
        save();
      } catch (e) {
        runs.delete(r.id);
        throw e;
      }
      try {
        const result = await request(
          c.token,
          `acts/${encodeURIComponent(c.actor)}/runs?maxTotalChargeUsd=${budget}&timeout=180&restartOnError=false`,
          input,
        );
        r.remoteId = identity(result.data?.id);
        r.state = result.data.status || "READY";
        if (r.abortRequested || ctx.tiktokRouter?.snapshot().gate) {
          await abortRun(r, c.token);
        }
      } catch (e) {
        r.state = ["provider_unavailable", "provider_response", "provider_failed"].includes(e.code)
          ? "UNKNOWN"
          : "FAILED";
        r.code = e.code;
        r.error = e.message;
        r.noCharge =
          !r.remoteId && ["quota_exhausted", "api_access_denied", "rate_limited"].includes(e.code);
      }
      save();
      return snapshot(r);
    });
  async function resolvePost(runId, postId) {
    return exclusive(async () => {
      const r = get(runId);
      await credentials(r);
      if (
        r.kind === "post"
          ? !r.urls.some((u) => new URL(u).pathname.split("/").at(-1) === postId)
          : !r.items?.some((p) => p.id === postId)
      )
        throw fail("invalid_selection", "Postingan tidak sesuai run.");
      if (r.state === "UNKNOWN" || r.state === "ACKNOWLEDGED")
        throw fail("remote_unknown", "Run belum dapat dipastikan.");
      if (r.state === "FAILED" && r.code === "provider_response" && r.remoteId) {
        r.state = "READY";
        r.normalized = false;
      }
      await updateStatus(r, true);
      if (r.state !== "SUCCEEDED")
        throw fail(
          active(r) ? "provider_pending" : r.code || "provider_failed",
          r.error || "Menunggu hasil Apify.",
        );
      const p = r.items.find((p) => p.id === postId);
      if (!p) throw fail("media_unavailable", "Media belum tersedia.");
      return analysis(r, p);
    });
  }
  async function abortAutomatic() {
    // Mark STARTING before waiting for the serial request: a late response must be aborted.
    const pending = [...runs.values()].filter(
      (r) => r.platform === "tiktok" && (active(r) || (r.state === "UNKNOWN" && r.remoteId)),
    );
    for (const r of pending) r.abortRequested = true;
    if (pending.length) save();
    await Promise.all(pending.filter((r) => r.remoteId).map((r) => cancel(r.id)));
  }
  function findPost(url) {
    const id = new URL(url).pathname.split("/").at(-1);
    const token = ctx.tiktokRouter?.snapshot();
    if (token?.gate) return null;
    return (
      [...runs.values()]
        .reverse()
        .find(
          (r) =>
            r.kind === "post" &&
            r.urls?.some((u) => new URL(u).pathname.split("/").at(-1) === id) &&
            [
              "SUCCEEDED",
              "READY",
              "RUNNING",
              "STARTING",
              "UNKNOWN",
              "FAILED",
              "NEEDS_TOKEN",
            ].includes(r.state) &&
            !r.noCharge,
        )?.id || null
    );
  }
  const start = (body) =>
    exclusive(async () => {
      if (!body || !/^[a-f0-9-]{36}$/.test(body.requestId))
        throw fail("invalid_options", "Identitas permintaan scraping tidak valid.");
      const profile = profileInput(body.platform, body.profile),
        limit = Number(body.limit),
        budget = Number(body.budget);
      if (profile.platform === "tiktok") assertTikTokGate();
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isFinite(budget) ||
        budget < 0.01 ||
        budget > 1
      )
        throw fail("invalid_options", "Batas scraping: 1–100 postingan dan USD0.01–1 per run.");
      const previous = [...runs.values()].find((r) => r.requestId === body.requestId);
      if (previous) {
        if (
          previous.platform !== profile.platform ||
          previous.username !== profile.username ||
          previous.limit !== limit ||
          previous.budget !== budget
        )
          throw fail("invalid_options", "Identitas permintaan sudah dipakai untuk profil lain.");
        return snapshot(previous);
      }
      const uncertain = [...runs.values()].find(
        (r) =>
          r.state === "UNKNOWN" &&
          r.platform === profile.platform &&
          r.username === profile.username,
      );
      if (uncertain) return snapshot(uncertain);
      for (const existing of [...runs.values()].filter(active)) {
        try {
          await updateStatus(existing, true);
        } catch (e) {
          if (e.code === "api_key_changed" || e.code === "api_key_missing") {
            existing.state = "NEEDS_TOKEN";
            existing.error =
              "Token asal run tidak aktif. Aktifkan token asal dan periksa run di Apify Console.";
            save();
          } else throw e;
        }
      }
      if ([...runs.values()].filter(active).length >= 3)
        throw fail("busy", "Maksimal tiga run aktif. Tunggu atau batalkan run sebelumnya.");
      const c = await credentials(profile);
      if (profile.platform === "tiktok") assertTikTokGate();
      while ([...runs.values()].filter((r) => !r.automatic).length >= 30) {
        const old = [...runs.values()].find(
          (r) =>
            !r.automatic &&
            !active(r) &&
            !ctx.transfers.list?.().some((j) => j.sourceRef?.runId === r.id),
        );
        if (!old) throw fail("busy", "Run aktif belum selesai.");
        runs.delete(old.id);
      }
      const r = {
        id: randomUUID(),
        requestId: body.requestId,
        ...profile,
        limit,
        budget,
        actor: c.actor,
        keyHash: fingerprint(c.token),
        state: "STARTING",
        items: [],
        createdAt: Date.now(),
      };
      runs.set(r.id, r);
      save();
      try {
        const result = await request(
          c.token,
          `acts/${encodeURIComponent(c.actor)}/runs?maxTotalChargeUsd=${budget}&timeout=180&restartOnError=false`,
          actorInput(r.platform, r.username, limit),
        );
        r.remoteId = identity(result.data?.id);
        r.state = result.data.status || "READY";
        if (r.platform === "tiktok" && (r.abortRequested || ctx.tiktokRouter?.snapshot().gate))
          await abortRun(r, c.token);
      } catch (e) {
        r.state = ["provider_unavailable", "provider_response", "provider_failed"].includes(e.code)
          ? "UNKNOWN"
          : "FAILED";
        r.code = e.code;
        r.error =
          r.state === "UNKNOWN"
            ? "Status pengiriman run belum pasti. Periksa Apify Console sebelum mengizinkan run baru agar tidak terkena biaya ganda."
            : e.message;
      }
      save();
      return snapshot(r);
    });
  async function updateStatus(r, force = false) {
    if (r.abortRequested && r.remoteId) {
      const c = await credentials(r);
      await abortRun(r, c.token);
      return snapshot(r);
    }
    if (
      r.normalized ||
      r.items?.length ||
      (!active(r) && r.state !== "SUCCEEDED") ||
      (!force && Date.now() - (r.lastPoll || 0) < 1800)
    )
      return snapshot(r);
    if (!r.remoteId) {
      r.state = "UNKNOWN";
      r.error = "Run terputus saat dimulai. Periksa Apify Console sebelum memulai run baru.";
      save();
      return snapshot(r);
    }
    const c = await credentials(r);
    const result = await request(c.token, `actor-runs/${identity(r.remoteId)}`);
    r.lastPoll = Date.now();
    r.state = result.data?.status || "FAILED";
    r.cost = typeof result.data?.usageTotalUsd === "number" ? result.data.usageTotalUsd : null;
    if (r.state === "SUCCEEDED") {
      const rows = await request(
        c.token,
        `datasets/${identity(result.data.defaultDatasetId)}/items?clean=true&limit=${Math.min(1000, r.limit * 3 + 10)}`,
      );
      let normalized;
      try {
        normalized =
          r.kind === "post"
            ? normalizePostUrls(rows, r.urls)
            : normalizePosts(r.platform, r.username, rows, r.limit);
      } catch (e) {
        r.state = "FAILED";
        r.code = e.code || "provider_response";
        r.error = e.status ? e.message : "Hasil Actor tidak valid.";
        r.normalized = true;
        save();
        return snapshot(r);
      }
      r.items = normalized.items;
      r.normalized = true;
      r.updatedAt = clock();
      r.notice = `Snapshot selesai: ${r.items.length} postingan dengan media. ${normalized.skipped} baris tanpa media valid/dilewati. Hasil dibatasi ${r.limit}; bukan jaminan seluruh profil.`;
      for (const p of r.items) analysis(r, p);
    } else if (!active(r))
      r.error =
        "Run Apify tidak selesai. Periksa kredit, izin Actor, dan profil publik di Apify Console.";
    save();
    return snapshot(r);
  }
  const status = (id, force = false) => exclusive(() => updateStatus(get(id), force));
  async function abortRun(r, token) {
    r.abortRequested = true;
    save();
    const result = await request(token, `actor-runs/${identity(r.remoteId)}/abort`, {});
    const status = result.data?.status;
    r.state = ["ABORTED", "SUCCEEDED", "FAILED", "TIMED-OUT"].includes(status)
      ? status
      : "ABORTING";
    if (r.state !== "ABORTING") r.abortRequested = false;
    save();
  }
  const cancel = (id) =>
    exclusive(async () => {
      const r = get(id);
      if (active(r) && r.remoteId) {
        const c = await credentials(r);
        await abortRun(r, c.token);
        r.notice = "Run dibatalkan; pekerjaan yang sudah dilakukan mungkin memakai kredit.";
        save();
      }
      return snapshot(r);
    });
  const acknowledge = (id) =>
    exclusive(async () => {
      const r = get(id);
      if (r.state !== "UNKNOWN")
        throw fail("invalid_state", "Run ini tidak memerlukan pemeriksaan manual.");
      r.state = "ACKNOWLEDGED";
      r.notice =
        "Status tidak pasti telah diakui setelah pemeriksaan Console. Run baru dapat dimulai secara eksplisit.";
      save();
      return snapshot(r);
    });
  const download = (id, body) =>
    exclusive(async () => {
      const r = get(id);
      if (r.state !== "SUCCEEDED") throw fail("invalid_state", "Tunggu hasil scraping selesai.");
      const selections = body?.selections;
      if (!Array.isArray(selections) || !selections.length || selections.length > 100)
        throw fail("invalid_selection", "Pilih media untuk diunduh.");
      const validated = selections.map((s) => {
        const p = r.items.find((p) => p.id === s.postId);
        if (
          !p ||
          !Array.isArray(s.mediaIds) ||
          !s.mediaIds.length ||
          s.mediaIds.some((id) => !p.media.some((m) => m.id === id))
        )
          throw fail("invalid_selection", "Pilihan media tidak sesuai hasil scraping.");
        return { p, ids: [...new Set(s.mediaIds)] };
      });
      // Validate every selection and bundle before enqueueing any work.
      if (body.bundleId && ctx.transfers.getBundle(body.bundleId).state !== "OPEN")
        throw fail("invalid_state", "ZIP pilihan sudah ditutup.");
      return validated.map(({ p, ids }) => {
        const a = analysis(r, p);
        const job = ctx.transfers.enqueue(
          p.url,
          { audio: "video", format: "best" },
          { analysis: a, mediaIds: ids, source: "SCRAPER", bundleId: body.bundleId },
        );
        return ctx.transfers.publicJob ? ctx.transfers.publicJob(job) : job;
      });
    });
  async function mediaDownload(m, _options, job, hooks) {
    const r = { platform: job.platform, keyHash: m.detail.keyHash };
    if (!m.detail.url || !r.keyHash)
      throw fail("media_unavailable", "Hasil media tidak tersedia. Jalankan ulang scraping.");
    const c = await credentials(r),
      dir = ctx.safePath(ctx.config.data, path.resolve(job.temp));
    fs.mkdirSync(dir, { recursive: true });
    const source = path.join(dir, "apify-source" + (m.type === "image" ? ".image" : ".video"));
    await saveMedia(ctx, m.detail.url, c.token, source, hooks.signal, hooks.onProgress);
    return normalizeOutput(ctx, [source], m.type, hooks.signal);
  }
  async function route(req, res, url) {
    if (url.pathname === "/api/public-scraper/runs" && req.method === "POST") {
      ctx.send(res, await start(await ctx.body(req)));
      return true;
    }
    const match = url.pathname.match(
      /^\/api\/public-scraper\/runs\/([a-f0-9-]{36})(?:\/(cancel|download|acknowledge)|\/posts\/([^/]+)\/media\/(media_\d+))?$/,
    );
    if (!match) return false;
    if (req.method === "GET" && match[3]) {
      const r = get(match[1]),
        p = r.items.find((p) => p.id === decodeURIComponent(match[3])),
        m = p?.media.find((m) => m.id === match[4]);
      if (r.platform === "tiktok") assertTikTokGate();
      if (!m) throw fail("not_found", "Media tidak ditemukan.");
      const c = await credentials(r);
      const response = await fetchMedia(
        ctx,
        url.searchParams.has("thumbnail") ? m.thumbnail : m.url,
        c.token,
        undefined,
        req.headers.range,
      );
      let contentType;
      try {
        contentType = previewContentType(
          response.headers["content-type"],
          url.searchParams.has("thumbnail") ? "image" : m.type,
        );
      } catch (e) {
        response.destroy();
        throw e;
      }
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      for (const h of ["content-length", "content-range", "accept-ranges"])
        if (response.headers[h]) res.setHeader(h, response.headers[h]);
      res.writeHead(response.statusCode);
      res.on("close", () => response.destroy());
      await pipeline(response, res);
      return true;
    }
    if (req.method === "POST" && match[2] === "acknowledge") {
      await ctx.body(req);
      ctx.send(res, await acknowledge(match[1]));
    } else if (req.method === "GET" && !match[2]) ctx.send(res, await status(match[1]));
    else if (req.method === "POST" && match[2] === "cancel") {
      await ctx.body(req);
      ctx.send(res, await cancel(match[1]));
    } else if (req.method === "POST" && match[2] === "download")
      ctx.send(res, await download(match[1], await ctx.body(req)));
    else return false;
    return true;
  }
  return {
    start,
    status,
    cancel,
    download,
    mediaDownload,
    route,
    startPosts,
    resolvePost,
    automaticUsage,
    abortAutomatic,
    findPost,
  };
}
