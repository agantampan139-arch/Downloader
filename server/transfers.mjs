import fs from "node:fs";
import path from "node:path";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ACTIVE = new Set([
  "queued",
  "analyzing",
  "downloading",
  "retrying",
  "pausing",
  "canceling",
  "ready",
  "transferring",
]);
const MEDIA = new Set(
  "jpg jpeg png webp gif avif heic mp4 webm mov mkv m4a mp3 ogg wav zip".split(" "),
);
const now = () => new Date().toISOString();
function byteValue(value) {
  const match = String(value).match(/([\d.]+)\s*([kKMGT]?)/);
  return match
    ? Number(match[1]) * 1000 ** (match[2] ? "KMGT".indexOf(match[2].toUpperCase()) + 1 : 0)
    : 0;
}
const inside = (root, file) => {
  const relative = path.relative(path.resolve(root), path.resolve(file));
  return (
    relative !== "" &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== ".." &&
    !path.isAbsolute(relative)
  );
};

export function createTransfers(ctx) {
  const data = path.resolve(ctx.config.data),
    temp = path.join(data, "temp");
  fs.mkdirSync(data, { recursive: true });
  const jobs = new Map(),
    bundles = new Map();
  let closing = false,
    cachePreview = null;
  const storedSettings = ctx.readJson(path.join(data, "settings.json"), {});
  let concurrency = Math.max(
    1,
    Math.min(3, Number(storedSettings.concurrency ?? ctx.config.get("BMZ_CONCURRENCY", 2)) || 2),
  );
  let output = path.resolve(storedSettings.output || ctx.config.output);
  const fail = (code, message, action = "periksa Download Status.", status = 400) =>
    ctx.error(code, message, action, status);
  const invalid = () => fail("invalid_state", "aksi tidak tersedia untuk state item saat ini.");
  const persistentJob = (job) =>
    Object.fromEntries(
      Object.entries(job).filter(
        ([key]) =>
          !["analysis", "controller", "process", "running", "stop", "temp", "task"].includes(key),
      ),
    );
  const publicJob = (job) =>
    Object.fromEntries(
      Object.entries(persistentJob(job)).filter(
        ([k]) => !["sourceRef", "mediaManifest", "completedAssets", "fallbackMediaIds"].includes(k),
      ),
    );
  const list = () => [...jobs.values()];
  const snapshot = () => list().map(publicJob);
  function save() {
    ctx.writeJson(path.join(data, "queue.json"), list().map(persistentJob));
    ctx.events.emit("change");
  }
  function saveBundles() {
    ctx.writeJson(path.join(data, "bundles.json"), [...bundles.values()]);
    ctx.events.emit("change");
  }
  function get(id) {
    const job = jobs.get(id);
    if (!job) throw fail("not_found", "item antrean tidak ditemukan.", "refresh halaman.", 404);
    return job;
  }
  function owned(root, file, nonempty = false) {
    const absolute = path.resolve(file);
    if (!inside(root, absolute))
      throw fail("invalid_path", "file berada di luar folder milik aplikasi.");
    let current = absolute;
    while (true) {
      const stat = fs.lstatSync(current);
      if (
        stat.isSymbolicLink() ||
        path.resolve(fs.realpathSync(current)).toLowerCase() !== current.toLowerCase()
      )
        throw fail("invalid_path", "tautan folder tidak diizinkan.");
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || (nonempty && stat.size === 0))
      throw fail("not_found", "file belum tersedia.", "download kembali.", 404);
    return absolute;
  }
  function directory(root, folder) {
    const absolute = path.resolve(folder);
    if (!inside(root, absolute)) throw fail("invalid_path", "folder berada di luar data aplikasi.");
    for (let current = absolute; ; current = path.dirname(current)) {
      if (fs.existsSync(current)) {
        const stat = fs.lstatSync(current);
        if (
          !stat.isDirectory() ||
          stat.isSymbolicLink() ||
          path.resolve(fs.realpathSync(current)).toLowerCase() !== current.toLowerCase()
        )
          throw fail("invalid_path", "tautan folder tidak diizinkan.");
      }
      if (path.dirname(current) === current) break;
    }
    fs.mkdirSync(absolute, { recursive: true });
    return absolute;
  }
  function jobRoot(job) {
    if (!UUID.test(job.id)) throw fail("invalid_path", "ID folder job tidak valid.");
    return path.join(temp, job.id);
  }
  function cleanup(folder) {
    if (!inside(temp, folder)) return;
    try {
      // Verify every entry first: never traverse a redirected directory during cleanup.
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(file);
          else owned(temp, file);
        }
      };
      if (!fs.existsSync(folder)) return;
      const stat = fs.lstatSync(folder);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
      if (
        path.resolve(fs.realpathSync(folder)).toLowerCase() !== path.resolve(folder).toLowerCase()
      )
        return;
      walk(folder);
      fs.rmSync(folder, { recursive: true });
    } catch {
      /* Delivered files are safe; leave locked leftovers for cache cleanup. */
    }
  }
  function recover() {
    const file = path.join(data, "queue.json");
    let records;
    try {
      records = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
    } catch {
      records = null;
    }
    let corrupt = !Array.isArray(records);
    for (const record of Array.isArray(records) ? records : []) {
      if (
        !record ||
        typeof record.id !== "string" ||
        !record.id ||
        typeof record.state !== "string" ||
        !Array.isArray(record.files) ||
        !Array.isArray(record.mediaIds) ||
        !Array.isArray(record.completedMediaIds) ||
        [...record.files, ...record.mediaIds, ...record.completedMediaIds].some(
          (value) => typeof value !== "string",
        )
      ) {
        corrupt = true;
        continue;
      }
      const job = { ...defaults(), ...record, running: false, stop: false };
      if (job.state === "transferring") job.state = "ready";
      if (job.deliveryStatus === "TRANSFERRING") job.deliveryStatus = "READY";
      if (!["complete", "failed", "canceled", "paused", "ready"].includes(job.state)) {
        job.state = "paused";
        job.stage = "server restarted; resume to continue";
      }
      jobs.set(job.id, job);
    }
    if (corrupt && fs.existsSync(file))
      fs.copyFileSync(file, path.join(data, `queue-corrupt-${Date.now()}.json`));
    const saved = ctx.readJson(path.join(data, "bundles.json"), []);
    for (const bundle of Array.isArray(saved) ? saved : []) {
      if (!bundle || !UUID.test(bundle.id) || !Array.isArray(bundle.jobIds)) continue;
      bundles.set(bundle.id, {
        ...bundle,
        jobIds: [...new Set(bundle.jobIds)],
        state: bundle.state === "TRANSFERRING" ? "PREPARING" : bundle.state,
      });
    }
    for (const job of jobs.values())
      if (job.bundleId && UUID.test(job.bundleId)) {
        const bundle = bundles.get(job.bundleId) || {
          id: job.bundleId,
          state: "OPEN",
          jobIds: [],
          error: "",
        };
        if (!bundle.jobIds.includes(job.id)) bundle.jobIds.push(job.id);
        bundles.set(bundle.id, bundle);
      }
    for (const bundle of bundles.values())
      if (
        bundle.jobIds.length &&
        bundle.jobIds.every((id) => jobs.get(id)?.deliveryStatus === "COMPLETED")
      )
        bundle.state = "COMPLETED";
  }
  function defaults() {
    return {
      state: "queued",
      title: "",
      platform: "",
      author: "",
      source: "DOWNLOADER",
      bundleId: "",
      bookmarkActionStatus: "",
      deliveryMode: "BROWSER_DOWNLOAD",
      deliveryStatus: "PREPARING",
      deliveryError: "",
      stage: "waiting",
      speed: "",
      eta: "",
      errorCode: "",
      error: "",
      action: "",
      created: now(),
      finished: "",
      progress: 0,
      attempt: 0,
      mediaCount: 0,
      mediaIds: [],
      files: [],
      retainPartial: false,
      completedMediaIds: [],
      options: {},
      output: temp,
    };
  }
  recover();
  function options(value = {}) {
    if (value === null) value = {};
    if (typeof value !== "object" || Array.isArray(value))
      throw fail("invalid_options", "opsi tidak valid.");
    const result = {
      format: value.format || "best",
      audio: value.audio ?? "video",
      template: value.template || "{platform}_{author}_{postid}_{index}",
      formats: value.formats ?? {},
    };
    if (
      !["video", "mp3", "m4a"].includes(result.audio) ||
      typeof result.format !== "string" ||
      typeof result.template !== "string" ||
      !result.formats ||
      typeof result.formats !== "object" ||
      Array.isArray(result.formats)
    )
      throw fail("invalid_options", "output audio atau format tidak valid.");
    return result;
  }
  function requireBundle(id) {
    const bundle = bundles.get(id);
    if (!bundle) throw fail("not_found", "ZIP pilihan tidak ditemukan.", "buat pilihan baru.", 404);
    return bundle;
  }
  function validateBundle(id) {
    if (id && requireBundle(id).state !== "OPEN") throw invalid();
  }
  function enqueue(url, value = {}, extra = {}) {
    if (closing) throw fail("busy", "server sedang berhenti.");
    const normalized = ctx.extractor.normalizeUrl(url),
      opts = options(value);
    validateBundle(extra.bundleId);
    const analysis = extra.analysis;
    if (
      extra.mediaIds &&
      (!Array.isArray(extra.mediaIds) ||
        !extra.mediaIds.length ||
        !analysis ||
        extra.mediaIds.some((id) => !analysis.media.some((media) => media.id === id)))
    )
      throw fail(
        "invalid_selection",
        "pilihan media tidak valid.",
        "analyze dan pilih media kembali.",
      );
    const job = {
      ...defaults(),
      id: randomUUID(),
      url: normalized.url,
      platform: normalized.platform,
      options: opts,
      analysis,
      sourceRef: analysis?.sourceRef,
      mediaIds: [...new Set(extra.mediaIds || [])],
      source: extra.source || "DOWNLOADER",
      bundleId: extra.bundleId || "",
      retainPartial: Boolean(extra.retainPartial),
    };
    if (analysis) {
      Object.assign(job, {
        title: analysis.post.title,
        author: analysis.post.author,
        platform: analysis.post.platform,
        mediaCount: job.mediaIds.length,
      });
    }
    jobs.set(job.id, job);
    // Durable queue membership is authoritative if the subsequent bundle index write fails.
    if (job.bundleId) requireBundle(job.bundleId).jobIds.push(job.id);
    save();
    if (job.bundleId) saveBundles();
    queueMicrotask(dispatch);
    return job;
  }
  function selected(id, ids, value, extra = {}) {
    const analysis = ctx.extractor.byId(id);
    if (!Array.isArray(ids) || !ids.length)
      throw fail("invalid_selection", "pilih setidaknya satu media.");
    return enqueue(analysis.url, value, { ...extra, analysis, mediaIds: ids });
  }
  function batch(urls, value, extra = {}) {
    if (!Array.isArray(urls) || !urls.length)
      throw fail("invalid_url", "masukkan minimal satu url.");
    urls.forEach((url) => ctx.extractor.normalizeUrl(url));
    options(value);
    validateBundle(extra.bundleId);
    return urls.map((url) => enqueue(url, value, extra));
  }
  function checkpoint(job) {
    if (job.stop || closing)
      throw fail("stopped", "download dihentikan.", "resume untuk melanjutkan.");
  }
  function progress(job, line, index, count) {
    if (job.stop) return;
    if (typeof line === "number")
      job.progress = Math.min(100, Math.max(0, ((index + line / 100) * 100) / count));
    else if (line && typeof line === "object") {
      if (Number.isFinite(Number(line.progress)))
        job.progress = Math.min(
          100,
          Math.max(0, ((index + Number(line.progress) / 100) * 100) / count),
        );
      if (line.speed != null) job.speed = String(line.speed);
      if (line.eta != null) job.eta = String(line.eta);
    } else {
      const match = String(line).match(/BMZ(G?):\s*([\d.]+)%?\s*\|([^|]*)\|([^|]*)(?:\|([^|]*))?/);
      if (match) {
        job.progress = Math.min(100, ((index + Number(match[2]) / 100) * 100) / count);
        job.speed = match[3].trim() + (match[1] ? "B/s" : "");
        job.eta = match[1]
          ? byteValue(match[3]) > 0 && byteValue(match[5]) > 0
            ? `${Math.max(0, Math.floor((byteValue(match[5]) - byteValue(match[4])) / byteValue(match[3])))}s`
            : "unknown"
          : match[4].trim();
      } else {
        const percent = String(line).match(/(\d{1,3}(?:\.\d+)?)%.*?([\d.]+[kMG]?B\/s)/);
        if (percent) {
          job.progress = Math.min(100, ((index + Number(percent[1]) / 100) * 100) / count);
          job.speed = percent[2];
        }
      }
    }
    ctx.events.emit("change");
  }
  async function run(job) {
    job.controller = new AbortController();
    const signal = job.controller.signal;
    try {
      const max = Math.max(0, Math.min(10, Number(ctx.config.get("BMZ_RETRIES", 4)) || 0));
      for (let retry = 0; retry <= max; retry++) {
        try {
          checkpoint(job);
          job.attempt = retry + 1;
          job.state = "analyzing";
          job.stage = "resolving media";
          save();
          if (!job.analysis && job.sourceRef?.kind === "apify") {
            const restored = await ctx.publicScraper.resolvePost(
              job.sourceRef.runId,
              job.sourceRef.postId,
            );
            if (job.mediaManifest?.length) {
              if (
                restored.media.length !== job.mediaManifest.length ||
                job.mediaManifest.some((m, i) => m.type !== restored.media[i].type)
              )
                throw fail("media_changed", "Daftar media berubah; analyze ulang.");
              restored.media = restored.media.map((m, i) => ({
                ...m,
                id: job.mediaManifest[i].id,
              }));
            }
            job.analysis = restored;
          }
          job.analysis ||= await ctx.extractor.analyze(job.url, { signal });
          checkpoint(job);
          const analysis = job.analysis;
          job.sourceRef ||= analysis.sourceRef;
          job.mediaManifest ||= analysis.media.map((m, i) => ({
            id: m.id,
            index: m.index || i + 1,
            type: m.type,
            mediaKey: m.detail?._bmz_media_key,
          }));
          job.resolutionEngine = analysis.media[0]?.engine || "local";
          Object.assign(job, {
            platform: analysis.post.platform,
            title: analysis.post.title,
            author: analysis.post.author,
          });
          const media = analysis.media
            .filter((item) => !job.mediaIds.length || job.mediaIds.includes(item.id))
            .filter((item) => job.options.audio === "video" || item.type !== "image");
          if (!media.length)
            throw fail("no_media", "pilihan media tidak ditemukan.", "analyze kembali.");
          if (job.retainPartial && media.length !== job.mediaIds.length)
            throw fail("invalid_selection", "media terpilih telah berubah.");
          job.state = "downloading";
          job.mediaCount = media.length;
          job.temp = directory(data, jobRoot(job));
          save();
          const downloaded = [],
            completed = [];
          let partialError;
          for (let i = 0; i < media.length; i++) {
            checkpoint(job);
            job.stage = `media ${i + 1} / ${media.length}`;
            // Each media receives an isolated directory; IDs are opaque upstream input.
            const legacyMedia =
              typeof media[i].id === "string" && /^[a-zA-Z0-9_-]+$/.test(media[i].id)
                ? path.join(job.temp, media[i].id)
                : null;
            const mediaTemp = directory(
              job.temp,
              legacyMedia && fs.existsSync(legacyMedia)
                ? legacyMedia
                : path.join(job.temp, `media-${i}`),
            );
            try {
              const reusable = (job.completedAssets || []).filter((a) => a.mediaId === media[i].id);
              let reuse = reusable.length > 0;
              for (const a of reusable) {
                try {
                  const f = owned(mediaTemp, a.path, true),
                    proof = await assetProof(f);
                  if (proof.size !== a.size || proof.sha256 !== a.sha256) reuse = false;
                } catch {
                  reuse = false;
                }
              }
              const files = reuse
                ? reusable.map((a) => a.path)
                : await ctx.extractor.download(
                    media[i],
                    job.options,
                    { ...job, temp: mediaTemp },
                    {
                      signal,
                      onProgress: (line) => progress(job, line, i, media.length),
                      onSource: (ref) => {
                        job.sourceRef = ref;
                        save();
                      },
                      onFallback: (id) => {
                        job.fallbackMediaIds = [...new Set([...(job.fallbackMediaIds || []), id])];
                        save();
                      },
                    },
                  );
              checkpoint(job);
              if (!Array.isArray(files) || !files.length)
                throw fail("no_media", "file media tidak tersedia.");
              const records = [];
              for (const file of files) {
                const ownedFile = owned(mediaTemp, file, true);
                downloaded.push(ownedFile);
                records.push({
                  mediaId: media[i].id,
                  path: ownedFile,
                  ...(await assetProof(ownedFile)),
                });
              }
              job.completedAssets = [
                ...(job.completedAssets || []).filter((a) => a.mediaId !== media[i].id),
                ...records,
              ];
              completed.push(media[i].id);
              job.completedMediaIds = [...completed];
              save();
            } catch (error) {
              if (!job.retainPartial || job.stop || signal.aborted) throw error;
              partialError = error;
            }
            job.progress = ((i + 1) * 100) / media.length;
          }
          checkpoint(job);
          job.stage = "preparing files";
          const result = directory(job.temp, path.join(job.temp, `result-${randomUUID()}`));
          const finalFiles = [],
            names = new Set();
          for (const file of downloaded) {
            checkpoint(job);
            let name = path.basename(file);
            if (names.has(name)) name = `${finalFiles.length}_${name}`;
            names.add(name);
            const destination = path.join(result, name);
            await fs.promises.copyFile(file, destination, fs.constants.COPYFILE_EXCL);
            checkpoint(job);
            finalFiles.push(destination);
          }
          if (finalFiles.length > 1 && !job.bundleId) {
            const zip = path.join(result, `bmz-downlod_${job.id}.zip`);
            await ctx.zip(
              finalFiles.map((file) => ({ path: file, name: path.basename(file) })),
              zip,
            );
            checkpoint(job);
            owned(result, zip, true);
            finalFiles.unshift(zip);
          }
          Object.assign(job, {
            files: finalFiles,
            completedMediaIds: completed,
            progress: 100,
            speed: "",
            eta: "",
            stage: partialError
              ? `${completed.length} / ${job.mediaIds.length} media prepared; bookmark retained`
              : "ready to send to browser",
            finished: partialError ? now() : "",
            error: partialError?.message || "",
            errorCode: partialError?.code || (partialError ? "download_failed" : ""),
            action: partialError?.action || "",
            deliveryStatus: finalFiles.length ? "READY" : "",
            state: partialError ? "failed" : "ready",
          });
          save();
          return;
        } catch (error) {
          checkpoint(job);
          if (
            retry >= max ||
            error.automaticRetry === false ||
            ![
              "rate_limit",
              "network",
              "extractor_timeout",
              "process_failed",
              "extraction_failed",
              "unknown",
            ].includes(error.code)
          )
            throw error;
          job.state = "retrying";
          job.errorCode = error.code;
          job.error = error.message;
          job.action = error.action || "";
          job.analysis = null;
          const seconds = Math.min(
            300,
            Math.max(
              error.code === "rate_limit" ? 30 : 0,
              Number(ctx.config.get("BMZ_BACKOFF_SECONDS", 5)) * 2 ** retry,
            ),
          );
          job.stage = `retry in ${seconds}s`;
          save();
          await delay(seconds * 1000, null, { signal });
        }
      }
    } catch (error) {
      const waiting = [
        "quota_exhausted",
        "routing_budget",
        "api_key_missing",
        "api_key_changed",
        "api_access_denied",
        "remote_unknown",
        "rate_limited",
        "provider_pending",
      ].includes(error.code);
      if (!job.stop && !closing)
        Object.assign(job, {
          state: waiting ? "paused" : "failed",
          resumeReason: waiting ? error.code : "",
          errorCode: error.code || "download_failed",
          error: error.message || "download gagal.",
          action: error.action || "periksa koneksi dan ruang disk, lalu retry.",
          stage: waiting ? "menunggu pemulihan akses atau anggaran" : "failed",
          finished: waiting ? "" : now(),
        });
    } finally {
      job.running = false;
      job.controller = null;
      job.analysis = null;
      if (job.state === "pausing") job.state = "paused";
      if (job.state === "canceling") job.state = "canceled";
      save();
      if (!closing) queueMicrotask(dispatch);
    }
  }
  async function assetProof(file) {
    const before = fs.statSync(file),
      hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    const after = fs.statSync(file);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw fail("file_changed", "File berubah saat diverifikasi.");
    return { size: after.size, sha256: hash.digest("hex") };
  }
  function dispatch() {
    if (closing) return;
    let active = list().filter((job) => job.running).length;
    for (const job of jobs.values()) {
      if (active >= concurrency) break;
      if (job.state !== "queued") continue;
      if (
        ctx.tiktokRouter?.snapshot().gate &&
        (job.platform === "tiktok" || job.url?.includes("tiktok.com/"))
      ) {
        job.state = "paused";
        job.resumeReason = "TikTok memerlukan pemulihan akses.";
        save();
        continue;
      }
      job.running = true;
      job.stop = false;
      job.state = "analyzing";
      active++;
      job.task = run(job).catch((error) => {
        job.running = false;
        job.state = "failed";
        job.errorCode = "storage_error";
        job.error = error.message || "status antrean gagal disimpan.";
        job.action = "periksa ruang disk dan izin folder; file sementara dipertahankan.";
        ctx.events.emit("change");
      });
    }
  }
  function control(id, operation) {
    const job = get(id);
    if (
      ["resume", "retry"].includes(operation) &&
      ctx.tiktokRouter?.snapshot().gate &&
      (job.platform === "tiktok" || job.url?.includes("tiktok.com/"))
    )
      throw fail("tiktok_paused", "Pulihkan akses TikTok sebelum melanjutkan.");
    if (job.deliveryStatus === "TRANSFERRING") throw invalid();
    if (operation === "pause") {
      if (!["queued", "analyzing", "downloading", "retrying"].includes(job.state)) throw invalid();
      job.stop = true;
      job.state = job.running ? "pausing" : "paused";
      job.controller?.abort();
    } else if (operation === "cancel") {
      if (["complete", "canceled", "canceling"].includes(job.state)) throw invalid();
      job.stop = true;
      job.state = job.running ? "canceling" : "canceled";
      job.deliveryStatus = "CANCELED";
      job.controller?.abort();
    } else if (operation === "resume" || operation === "retry") {
      if (
        job.running ||
        (operation === "resume"
          ? job.state !== "paused"
          : !["failed", "canceled"].includes(job.state))
      )
        throw invalid();
      if (!job.sourceRef) job.fallbackMediaIds = [];
      Object.assign(job, {
        stop: false,
        resumeReason: "",
        state: "queued",
        analysis: null,
        deliveryMode: "BROWSER_DOWNLOAD",
        deliveryStatus: "PREPARING",
        deliveryError: "",
        files: [],
        completedMediaIds: [],
        finished: "",
      });
      if (operation === "retry")
        Object.assign(job, { error: "", errorCode: "", action: "", progress: 0 });
    } else throw invalid();
    save();
    queueMicrotask(dispatch);
    return job;
  }
  function assertDelivered(job) {
    if (typeof job === "string") job = get(job);
    const complete =
      job.mediaCount > 0 &&
      job.completedMediaIds.length === job.mediaCount &&
      (!job.mediaIds.length || job.mediaIds.every((id) => job.completedMediaIds.includes(id)));
    let delivered = job.deliveryMode === "BROWSER_DOWNLOAD" && job.deliveryStatus === "COMPLETED";
    if (job.deliveryMode !== "BROWSER_DOWNLOAD" && job.state === "complete" && job.files.length) {
      try {
        delivered = job.files.every((file) => {
          const stat = fs.lstatSync(file);
          return stat.isFile() && !stat.isSymbolicLink() && stat.size > 0;
        });
      } catch {
        delivered = false;
      }
    }
    if (!complete || !delivered)
      throw fail(
        "download_incomplete",
        "media belum selesai dikirim.",
        "selesaikan seluruh download sebelum unmark.",
      );
    return true;
  }
  function filePath(id, index) {
    const job = get(id);
    if (job.bundleId)
      throw fail(
        "invalid_state",
        "media ini termasuk satu ZIP pilihan.",
        "unduh ZIP dari Download Status.",
      );
    if (
      (!["complete", "ready", "transferring"].includes(job.state) &&
        !(job.retainPartial && job.state === "failed")) ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= job.files.length
    )
      throw fail("not_found", "file belum tersedia.", "tunggu download selesai.", 404);
    const root = job.deliveryMode === "BROWSER_DOWNLOAD" ? jobRoot(job) : output;
    return owned(root, job.files[index], true);
  }
  async function transfer(req, res, id, index) {
    const job = get(id),
      file = filePath(id, index),
      browser = job.deliveryMode === "BROWSER_DOWNLOAD";
    if (req.method === "HEAD") return ctx.file(req, res, file, {});
    if (browser && index !== 0) throw fail("invalid_selection", "gunakan file/ZIP utama.");
    if (browser && job.deliveryStatus !== "READY") throw invalid();
    const readyState = job.state;
    let settled = false;
    const finish = (success) => {
      if (!browser || settled) return;
      settled = true;
      job.deliveryStatus = success ? "COMPLETED" : "READY";
      if (job.state === "transferring") job.state = success ? "complete" : "ready";
      job.deliveryError = success
        ? ""
        : "browser transfer interrupted; download the prepared file again.";
      if (success) {
        job.stage = "download sent to browser";
        job.finished = now();
      }
      try {
        save();
      } catch (error) {
        job.state = readyState;
        job.deliveryStatus = "READY";
        job.finished = "";
        job.deliveryError = "status pengiriman gagal disimpan; file dipertahankan.";
        throw error;
      }
      if (success && job.state === "complete") cleanup(jobRoot(job));
    };
    try {
      if (browser) {
        job.deliveryStatus = "TRANSFERRING";
        job.deliveryError = "";
        if (job.state === "ready") job.state = "transferring";
        save();
      }
      await ctx.file(req, res, file, {
        onComplete: () => finish(true),
        onFailure: () => finish(false),
      });
    } catch (error) {
      finish(false);
      throw error;
    }
  }
  function createBundle() {
    const bundle = { id: randomUUID(), state: "OPEN", jobIds: [], error: "" };
    bundles.set(bundle.id, bundle);
    saveBundles();
    return { ...bundle, jobIds: [...bundle.jobIds] };
  }
  function getBundle(id) {
    const bundle = requireBundle(id);
    if (!["OPEN", "COMPLETED", "TRANSFERRING", "ABORTED"].includes(bundle.state)) {
      const items = bundle.jobIds.map((id) => jobs.get(id));
      bundle.error = items.some((job) => !job)
        ? "item antrean tidak ditemukan."
        : items.find((job) => ["failed", "canceled", "paused"].includes(job.state))?.error ||
          (items.some((job) => ["failed", "canceled", "paused"].includes(job?.state))
            ? "job belum selesai; gunakan retry/resume di Download Status."
            : "");
      bundle.state = bundle.error
        ? "FAILED"
        : items.length && items.every((job) => job.deliveryStatus === "COMPLETED")
          ? "COMPLETED"
          : items.length &&
              items.every((job) => job.state === "ready" && job.deliveryStatus === "READY")
            ? "READY"
            : "PREPARING";
    }
    return { ...bundle, jobIds: [...bundle.jobIds] };
  }
  function sealBundle(id) {
    const bundle = requireBundle(id);
    if (bundle.state !== "OPEN") return getBundle(id);
    if (!bundle.jobIds.length) throw invalid();
    bundle.state = "PREPARING";
    saveBundles();
    return getBundle(id);
  }
  function abortBundle(id) {
    const bundle = requireBundle(id);
    if (["TRANSFERRING", "COMPLETED"].includes(bundle.state)) throw invalid();
    if (bundle.state === "ABORTED") return getBundle(id);
    const items = bundle.jobIds.map(get);
    if (
      items.some(
        (job) =>
          job.bundleId !== id || job.state === "complete" || job.deliveryStatus === "TRANSFERRING",
      )
    )
      throw invalid();
    for (const job of items) {
      if (!["canceled", "canceling"].includes(job.state)) control(job.id, "cancel");
      job.bundleId = "";
    }
    bundle.state = "ABORTED";
    bundle.error = "persiapan ZIP dibatalkan; file sementara dipertahankan untuk retry.";
    save();
    saveBundles();
    return getBundle(id);
  }
  async function transferBundle(req, res, id) {
    const bundle = requireBundle(id);
    if (getBundle(id).state !== "READY") throw invalid();
    const items = bundle.jobIds.map(get),
      entries = [];
    for (const job of items) {
      if (job.bundleId !== id || job.state !== "ready" || job.deliveryStatus !== "READY")
        throw invalid();
      for (const file of job.files) {
        const valid = owned(jobRoot(job), file, true);
        if (!valid.toLowerCase().endsWith(".zip"))
          entries.push({ path: valid, name: `${job.id}/${path.basename(valid)}` });
      }
    }
    if (!entries.length) throw invalid();
    const zipDirectory = directory(data, path.join(data, "bundle-temp"));
    const zip = path.join(zipDirectory, `${id}-${randomUUID()}.zip`);
    if (req.method === "HEAD") {
      try {
        await ctx.zip(entries, zip);
        return await ctx.file(req, res, owned(zipDirectory, zip, true), {
          type: "application/zip",
          name: `bmz-selection-${id}.zip`,
        });
      } finally {
        try {
          fs.unlinkSync(zip);
        } catch {
          /* Retain original transfer/storage error; cleanup is best effort. */
        }
      }
    }
    let settled = false;
    const finish = (success) => {
      if (settled) return;
      settled = true;
      for (const job of items) {
        job.deliveryStatus = success ? "COMPLETED" : "READY";
        job.state = success ? "complete" : "ready";
        job.deliveryError = success
          ? ""
          : "transfer ZIP terputus; unduh ulang ZIP dari Download Status.";
        if (success) {
          job.stage = "download sent to browser";
          job.finished = now();
        }
      }
      bundle.state = success ? "COMPLETED" : "READY";
      bundle.error = success ? "" : "transfer ZIP terputus; coba ulang.";
      try {
        save();
        saveBundles();
      } catch (error) {
        for (const job of items) {
          job.state = "ready";
          job.deliveryStatus = "READY";
          job.finished = "";
          job.deliveryError = "status ZIP gagal disimpan; file dipertahankan.";
        }
        bundle.state = "READY";
        bundle.error = "status ZIP gagal disimpan; coba ulang.";
        try {
          save();
          saveBundles();
        } catch {
          /* Retain original transfer/storage error; cleanup is best effort. */
        }
        throw error;
      }
      if (success) {
        for (const job of items) cleanup(jobRoot(job));
        try {
          fs.unlinkSync(zip);
        } catch {
          /* Retain original transfer/storage error; cleanup is best effort. */
        }
      }
    };
    for (const job of items) {
      job.deliveryStatus = "TRANSFERRING";
      job.state = "transferring";
    }
    bundle.state = "TRANSFERRING";
    try {
      save();
      saveBundles();
      await ctx.zip(entries, zip);
      await ctx.file(req, res, owned(zipDirectory, zip, true), {
        type: "application/zip",
        name: `bmz-selection-${id}.zip`,
        onComplete: () => finish(true),
        onFailure: () => finish(false),
      });
    } catch (error) {
      finish(false);
      throw error;
    } finally {
      try {
        fs.unlinkSync(owned(zipDirectory, zip));
      } catch {
        /* Retain original transfer/storage error; cleanup is best effort. */
      }
    }
  }
  function settings(value) {
    if (value !== undefined) {
      if (!Number.isInteger(value.concurrency) || value.concurrency < 1 || value.concurrency > 3)
        throw fail("invalid_options", "concurrency harus antara 1 dan 3.");
      if (value.output != null && typeof value.output !== "string")
        throw fail("invalid_output", "folder output tidak valid.");
      const candidate = value.output?.trim() ? path.resolve(value.output) : output;
      if (candidate === path.parse(candidate).root || candidate === data || inside(data, candidate))
        throw fail("invalid_output", "folder output tidak boleh root disk atau data internal.");
      if (value.output?.trim()) {
        fs.mkdirSync(candidate, { recursive: true });
        const probe = path.join(candidate, `.bmz-write-test-${randomUUID()}.tmp`);
        fs.writeFileSync(probe, "", { flag: "wx" });
        fs.unlinkSync(probe);
      }
      output = candidate;
      concurrency = value.concurrency;
      ctx.writeJson(path.join(data, "settings.json"), {
        output,
        concurrency,
        downloadMode: "BROWSER_DOWNLOAD",
      });
      queueMicrotask(dispatch);
    }
    return { output, concurrency, downloadMode: "BROWSER_DOWNLOAD" };
  }
  function safeCache(file) {
    try {
      return owned(ctx.config.root, file);
    } catch {
      return null;
    }
  }
  function eligible(file) {
    return (
      !list().some(
        (job) =>
          job.state !== "complete" &&
          (inside(path.join(temp, job.id), file) ||
            job.files.some((saved) => path.resolve(saved) === path.resolve(file))),
      ) &&
      !list().some(
        (job) =>
          job.bundleId &&
          job.deliveryStatus !== "COMPLETED" &&
          inside(path.join(temp, job.id), file),
      )
    );
  }
  function previewCache() {
    const candidates = [],
      project = path.resolve(ctx.config.root);
    const collect = (directory, mediaOnly) => {
      if (!inside(project, directory) || !fs.existsSync(directory)) return;
      const walk = (dir) => {
        const stat = fs.lstatSync(dir);
        if (
          stat.isSymbolicLink() ||
          path.resolve(fs.realpathSync(dir)).toLowerCase() !== dir.toLowerCase()
        )
          return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) walk(file);
          else if (
            entry.isFile() &&
            safeCache(file) &&
            eligible(file) &&
            (!mediaOnly ||
              (!inside(data, file) && MEDIA.has(path.extname(file).slice(1).toLowerCase())))
          ) {
            const stat = fs.statSync(file, { bigint: true });
            candidates.push({
              file,
              size: stat.size,
              mtime: stat.mtimeNs,
              ctime: stat.ctimeNs,
              birth: stat.birthtimeNs,
              ino: stat.ino,
              dev: stat.dev,
            });
          }
        }
      };
      walk(path.resolve(directory));
    };
    // Only application-owned project folders are eligible; never scan a foreign output override.
    if (
      fs.existsSync(path.join(project, "src")) &&
      (fs.existsSync(path.join(project, "pom.xml")) ||
        fs.existsSync(path.join(project, "package.json")))
    ) {
      if (
        fs.existsSync(temp) &&
        fs.lstatSync(temp).isDirectory() &&
        !fs.lstatSync(temp).isSymbolicLink()
      )
        for (const entry of fs.readdirSync(temp, { withFileTypes: true })) {
          if (entry.isDirectory() && UUID.test(entry.name)) {
            const job = jobs.get(entry.name);
            if (
              !job ||
              (job.state === "complete" && (!job.bundleId || job.deliveryStatus === "COMPLETED"))
            )
              collect(path.join(temp, entry.name), false);
          }
        }
      const downloads = path.join(project, "downloads");
      if (path.resolve(ctx.config.output) === downloads) collect(downloads, true);
    }
    cachePreview = { token: randomUUID(), expires: Date.now() + 60_000, candidates };
    return {
      token: cachePreview.token,
      files: candidates.length,
      bytes: Number(candidates.reduce((sum, item) => sum + item.size, 0n)),
    };
  }
  function clearCache(token) {
    if (
      !cachePreview ||
      !token ||
      token !== cachePreview.token ||
      Date.now() > cachePreview.expires
    )
      throw fail(
        "invalid_state",
        "pratinjau cache kedaluwarsa atau tidak valid.",
        "periksa cache kembali.",
      );
    if (list().some((job) => job.running || ACTIVE.has(job.state)))
      throw fail(
        "busy",
        "antrean masih aktif atau hasil belum dikirim.",
        "selesaikan download sebelum hapus cache.",
      );
    const { candidates } = cachePreview;
    cachePreview = null;
    const result = { deletedFiles: 0, deletedBytes: 0, skippedFiles: 0 };
    for (const item of candidates) {
      try {
        if (!safeCache(item.file) || !eligible(item.file)) throw invalid();
        const stat = fs.lstatSync(item.file, { bigint: true });
        if (
          !stat.isFile() ||
          stat.size !== item.size ||
          stat.mtimeNs !== item.mtime ||
          stat.ctimeNs !== item.ctime ||
          stat.birthtimeNs !== item.birth ||
          stat.ino !== item.ino ||
          stat.dev !== item.dev
        )
          throw invalid();
        fs.unlinkSync(item.file);
        result.deletedFiles++;
        result.deletedBytes += Number(item.size);
      } catch {
        result.skippedFiles++;
      }
    }
    return result;
  }

  const historyPreviews = new Map();
  const historyIdentity = (file) =>
    process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
  function historyEligible(job) {
    return (
      job &&
      ["complete", "failed", "canceled"].includes(job.state) &&
      !job.running &&
      !["READY", "TRANSFERRING"].includes(job.deliveryStatus) &&
      !["PENDING", "REMOVING"].includes(job.bookmarkActionStatus) &&
      !(job.retainPartial && job.state === "failed" && job.deliveryStatus !== "COMPLETED")
    );
  }
  function historyPath(file) {
    const project = path.resolve(ctx.config.root),
      absolute = path.resolve(file);
    if (!inside(project, absolute)) throw invalid();
    for (let current = absolute; ; current = path.dirname(current)) {
      if (
        fs.existsSync(current) ||
        (() => {
          try {
            fs.lstatSync(current);
            return true;
          } catch {
            return false;
          }
        })()
      ) {
        const stat = fs.lstatSync(current);
        if (
          stat.isSymbolicLink() ||
          path.resolve(fs.realpathSync(current)).toLowerCase() !== current.toLowerCase()
        )
          throw invalid();
      }
      if (path.dirname(current) === current) break;
    }
    return absolute;
  }
  function historyOutput(file) {
    const project = ctx.config.root;
    return (
      inside(project, output) &&
      inside(output, file) &&
      MEDIA.has(path.extname(file).slice(1).toLowerCase()) &&
      ![
        data,
        "src",
        "docs",
        "tools",
        "node_modules",
        "verification",
        "target",
        "_trash",
        ".agents",
        ".git",
      ].some((name) => {
        const protectedRoot = path.isAbsolute(name) ? name : path.join(project, name);
        return (
          historyIdentity(file) === historyIdentity(protectedRoot) || inside(protectedRoot, file)
        );
      })
    );
  }
  function historyFiles(job) {
    const files = new Set();
    const walk = (dir) => {
      historyPath(dir);
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = historyPath(path.join(dir, entry.name));
        if (entry.isDirectory()) walk(file);
        else if (entry.isFile()) files.add(file);
        else throw invalid();
      }
    };
    const root = jobRoot(job);
    walk(root);
    for (const file of job.files) {
      const absolute = path.resolve(file);
      if (!inside(root, absolute) && !historyOutput(absolute)) continue;
      historyPath(absolute);
      if (fs.existsSync(absolute)) files.add(absolute);
    }
    return [...files];
  }
  const fileStamp = (file) => {
    const stat = fs.lstatSync(historyPath(file), { bigint: true });
    if (!stat.isFile()) throw invalid();
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].join(":");
  };
  function testMediaCandidates(skipped) {
    const result = [];
    const target = historyPath(path.join(ctx.config.root, "target"));
    if (!fs.existsSync(target)) return result;
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (!/^(browser-download-|delete-history-)|^update-runtime$/.test(entry.name)) continue;
      const folder = path.join(target, entry.name);
      try {
        historyPath(folder);
        let legacyStopped = false;
        let marker = ctx.readJson(historyPath(path.join(folder, ".bmz-test-media.json")), {});
        if (marker.format !== "BMZ_TEST_MEDIA_V1") {
          // Legacy verifiers did not leave a PID marker. Only known proof outputs
          // qualify, and uncertainty about any other Node/Java runtime blocks them.
          if (process.platform !== "win32") throw invalid();
          const processes = JSON.parse(
            childProcess.execFileSync(
              "powershell.exe",
              [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "ConvertTo-Json -Compress -InputObject @(Get-Process -Name node,java,javaw,python,pythonw,yt-dlp,gallery-dl,ffmpeg,ffprobe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)",
              ],
              { encoding: "utf8", windowsHide: true, timeout: 5000 },
            ),
          );
          if (!Array.isArray(processes) || processes.some((pid) => pid !== process.pid))
            throw invalid();
          let files = [];
          if (entry.name.startsWith("browser-download-")) {
            const report = ctx.readJson(
              historyPath(path.join(ctx.config.root, "verification/results/browser-download.json")),
              {},
            );
            if (
              path.resolve(report.runtime || "") !== folder ||
              report.fixturesOnly !== true ||
              !Array.isArray(report.errors) ||
              report.errors.length
            )
              throw invalid();
            const saves = historyPath(path.join(folder, "browser-saves"));
            if (fs.existsSync(saves))
              files = fs
                .readdirSync(saves)
                .filter((name) => MEDIA.has(path.extname(name).slice(1).toLowerCase()))
                .map((name) => "browser-saves/" + name);
          } else if (entry.name === "update-runtime") {
            const report = ctx.readJson(
              historyPath(path.join(folder, "proof/live-result.json")),
              {},
            );
            if (report.browserDownload !== "PASS" || report.analyze !== "PASS") throw invalid();
            files = ["proof/tiktok-owner-case.mp4", "proof/selection.zip"];
          } else throw invalid();
          // System inventory above proves no separate verifier/runtime is alive.
          legacyStopped = true;
          marker = { format: "BMZ_TEST_MEDIA_V1", completed: true, pid: null, files };
        }
        if (
          marker.format !== "BMZ_TEST_MEDIA_V1" ||
          marker.completed !== true ||
          (!legacyStopped && (!Number.isSafeInteger(marker.pid) || marker.pid <= 0))
        )
          throw invalid();
        let dead = marker.pid === null;
        if (!dead)
          try {
            process.kill(marker.pid, 0);
          } catch (e) {
            dead = e.code === "ESRCH";
          }
        if (!dead || fs.existsSync(path.join(folder, ".bmz-maintenance.lock"))) throw invalid();
        const queue = ctx.readJson(historyPath(path.join(folder, "data/queue.json")), null);
        if (!Array.isArray(queue) || queue.some((j) => !historyEligible(j))) throw invalid();
        if (!Array.isArray(marker.files)) throw invalid();
        for (const relative of marker.files) {
          if (typeof relative !== "string") throw invalid();
          const file = path.resolve(folder, relative);
          if (path.relative(folder, file).replaceAll("\\", "/") !== relative.replaceAll("\\", "/"))
            throw invalid();
          if (
            !inside(folder, file) ||
            !/^(browser-saves|proof|data[\\/]temp)[\\/]/.test(relative) ||
            !MEDIA.has(path.extname(file).slice(1).toLowerCase())
          )
            throw invalid();
          if (fs.existsSync(historyPath(file))) result.push({ file, folder });
        }
      } catch {
        skipped.push({ id: entry.name, reason: "hasil tes belum terbukti selesai/aman; dilewati" });
      }
    }
    return result;
  }
  function previewHistory(options = {}) {
    if (
      !options ||
      typeof options !== "object" ||
      Array.isArray(options) ||
      (options.includeTestMedia !== undefined && typeof options.includeTestMedia !== "boolean") ||
      (options.ids !== undefined &&
        (!Array.isArray(options.ids) ||
          options.ids.length === 0 ||
          options.ids.some((id) => typeof id !== "string" || !UUID.test(id))))
    )
      throw invalid();
    const selected = new Set(options.ids || list().map((j) => j.id)),
      skipped = [],
      records = [],
      candidates = new Map();
    for (const id of selected) {
      const job = jobs.get(id);
      if (!historyEligible(job)) {
        skipped.push({ id, reason: "item belum selesai atau masih dilindungi" });
        continue;
      }
      if (job.bundleId) {
        const bundle = bundles.get(job.bundleId);
        // Completed bundle membership stays intact; delete all its members together.
        if (
          !bundle ||
          bundle.state !== "COMPLETED" ||
          bundle.jobIds.some((id) => !selected.has(id) || !historyEligible(jobs.get(id)))
        ) {
          skipped.push({ id, reason: "pilih seluruh anggota bundle selesai" });
          continue;
        }
      }
      try {
        if (
          job.files.some((file) =>
            list().some(
              (other) =>
                other.id !== id &&
                other.files.some((saved) => historyIdentity(saved) === historyIdentity(file)),
            ),
          )
        )
          throw invalid();
        for (const file of job.files) {
          const absolute = path.resolve(file);
          if (!inside(jobRoot(job), absolute) && !historyOutput(absolute))
            skipped.push({ id, reason: "file di luar cakupan aman dipertahankan" });
        }
        const files = historyFiles(job);
        if (
          files.some((file) =>
            list().some(
              (other) =>
                other.id !== id &&
                (inside(path.join(temp, other.id), file) ||
                  other.files.some((f) => historyIdentity(f) === historyIdentity(file))),
            ),
          )
        )
          throw invalid();
        const items = files.map((file) => ({
          file,
          stamp: fileStamp(file),
          size: fs.statSync(file).size,
        }));
        records.push({ id, signature: JSON.stringify(publicJob(job)), files });
        for (const item of items) candidates.set(item.file, item);
      } catch {
        skipped.push({ id, reason: "file berubah, dipakai bersama, atau path tidak aman" });
      }
    }
    // A rejected member protects the complete bundle as a unit.
    for (let i = records.length - 1; i >= 0; i--) {
      const job = jobs.get(records[i].id);
      if (
        job.bundleId &&
        bundles.get(job.bundleId).jobIds.some((id) => !records.some((r) => r.id === id))
      ) {
        for (const file of records[i].files) candidates.delete(file);
        skipped.push({ id: job.id, reason: "anggota bundle dilindungi" });
        records.splice(i, 1);
      }
    }
    const testFiles = [];
    if (options.includeTestMedia)
      for (const item of testMediaCandidates(skipped)) {
        try {
          const candidate = {
            ...item,
            stamp: fileStamp(item.file),
            size: fs.statSync(item.file).size,
          };
          testFiles.push(candidate);
          candidates.set(item.file, candidate);
        } catch {
          skipped.push({ id: path.basename(item.file), reason: "file tes tidak aman" });
        }
      }
    for (const [key, value] of historyPreviews)
      if (value.expires < Date.now()) historyPreviews.delete(key);
    if (historyPreviews.size >= 20) historyPreviews.delete(historyPreviews.keys().next().value);
    const token = randomUUID();
    historyPreviews.set(token, {
      expires: Date.now() + 300000,
      records,
      candidates,
      testFiles,
      skipped,
    });
    return {
      token,
      histories: records.length,
      files: candidates.size,
      bytes: [...candidates.values()].reduce((n, i) => n + i.size, 0),
      skipped,
      testFiles: testFiles.length,
      testBytes: testFiles.reduce((n, i) => n + i.size, 0),
    };
  }
  function deleteHistory(token) {
    const preview = historyPreviews.get(token);
    if (!preview || preview.expires < Date.now()) throw invalid();
    historyPreviews.delete(token);
    const result = {
      deletedHistories: 0,
      deletedFiles: 0,
      deletedBytes: 0,
      skipped: [...preview.skipped],
      failures: [],
    };
    const records = preview.records;
    const unchanged = (record) =>
      historyEligible(jobs.get(record.id)) &&
      JSON.stringify(publicJob(jobs.get(record.id))) === record.signature;
    const remove = (file) => {
      historyPath(file);
      if (!fs.existsSync(file)) return;
      const item = preview.candidates.get(file);
      if (!item || fileStamp(file) !== item.stamp) throw invalid();
      fs.unlinkSync(file);
      result.deletedFiles++;
      result.deletedBytes += item.size;
    };
    const deleted = [];
    for (const record of records) {
      const job = jobs.get(record.id);
      try {
        if (!unchanged(record)) throw invalid();
        const currentFiles = historyFiles(job);
        if (currentFiles.some((file) => !record.files.includes(file))) throw invalid();
        const members = job.bundleId
          ? records.filter((r) => jobs.get(r.id)?.bundleId === job.bundleId)
          : [record];
        if (members.some((r) => !unchanged(r))) throw invalid();
        for (const file of record.files) {
          if (
            list().some(
              (other) =>
                other.id !== record.id &&
                other.files.some((f) => historyIdentity(f) === historyIdentity(file)),
            )
          )
            throw invalid();
          // Check the entire snapshot before deleting the first file.
          if (fs.existsSync(file) && fileStamp(file) !== preview.candidates.get(file)?.stamp)
            throw invalid();
        }
        for (const file of record.files) remove(file);
        deleted.push(job);
      } catch {
        result.failures.push({
          id: record.id,
          reason: "cleanup gagal atau item berubah; history dipertahankan",
        });
      }
    }
    // Do not remove only part of a bundle after an I/O failure.
    const safe = deleted.filter(
      (job) =>
        !job.bundleId ||
        bundles.get(job.bundleId).jobIds.every((id) => deleted.some((j) => j.id === id)),
    );
    const oldBundles = [...bundles.values()].map((b) => ({ ...b, jobIds: [...b.jobIds] }));
    try {
      for (const job of safe) jobs.delete(job.id);
      for (const job of safe) if (job.bundleId) bundles.delete(job.bundleId);
      if (safe.some((j) => j.bundleId)) saveBundles();
      save();
    } catch {
      for (const job of safe) jobs.set(job.id, job);
      bundles.clear();
      for (const b of oldBundles) bundles.set(b.id, b);
      try {
        saveBundles();
        save();
      } catch {
        /* Keep restored memory; retry accepts missing media. */
      }
      throw fail(
        "storage_error",
        "history gagal disimpan; catatan dipertahankan, sebagian file mungkin sudah terhapus.",
      );
    }
    result.deletedHistories = safe.length;
    for (const item of preview.testFiles) {
      try {
        const allowed = testMediaCandidates([]).some((i) => i.file === item.file);
        if (!allowed) throw invalid();
        remove(item.file);
      } catch {
        result.failures.push({
          id: path.basename(item.file),
          reason: "file tes berubah/aktif; dilewati",
        });
      }
    }
    return result;
  }

  async function route(req, res, url) {
    const p = url.pathname,
      method = req.method;
    if (p === "/api/history/preview" && method === "POST") {
      ctx.send(res, previewHistory(await ctx.body(req)));
      return true;
    }
    if (p === "/api/history/delete" && method === "POST") {
      ctx.send(res, deleteHistory((await ctx.body(req)).token));
      return true;
    }
    if (p === "/api/queue" && method === "GET") {
      ctx.send(res, snapshot());
      return true;
    }
    if (p === "/api/queue" && method === "POST") {
      const body = await ctx.body(req);
      ctx.send(res, batch(body.urls, body.options, { bundleId: body.bundleId }).map(publicJob));
      return true;
    }
    const queue = p.match(/^\/api\/queue\/([^/]+)(?:\/([^/]+))?$/);
    if (queue && ((method === "GET" && !queue[2]) || (method === "POST" && queue[2]))) {
      ctx.send(res, publicJob(queue[2] ? control(queue[1], queue[2]) : get(queue[1])));
      return true;
    }
    if (p === "/api/download" && method === "POST") {
      const body = await ctx.body(req),
        job = selected(body.jobId, body.mediaIds, body.options);
      if (url.searchParams.get("async") === "true") ctx.send(res, publicJob(job));
      else {
        while (!["ready", "failed", "canceled", "paused"].includes(job.state) && !res.destroyed)
          await delay(100);
        if (job.state !== "ready")
          throw fail(job.errorCode || "download_failed", job.error || "download belum selesai.");
        await transfer(req, res, job.id, 0);
      }
      return true;
    }
    const file = p.match(/^\/api\/files\/([^/]+)\/(\d+)$/);
    if (file && ["GET", "HEAD"].includes(method)) {
      await transfer(req, res, file[1], Number(file[2]));
      return true;
    }
    if (p === "/api/settings" && ["GET", "PUT"].includes(method)) {
      ctx.send(res, settings(method === "PUT" ? await ctx.body(req) : undefined));
      return true;
    }
    if (p === "/api/bundles" && method === "POST") {
      ctx.send(res, createBundle());
      return true;
    }
    const bundle = p.match(/^\/api\/bundles\/([^/]+)(?:\/(seal|abort|file))?$/);
    if (
      bundle &&
      ((method === "GET" && !bundle[2]) ||
        (method === "POST" && ["seal", "abort"].includes(bundle[2])) ||
        (["GET", "HEAD"].includes(method) && bundle[2] === "file"))
    ) {
      if (bundle[2] === "file") await transferBundle(req, res, bundle[1]);
      else
        ctx.send(
          res,
          bundle[2] === "seal"
            ? sealBundle(bundle[1])
            : bundle[2] === "abort"
              ? abortBundle(bundle[1])
              : getBundle(bundle[1]),
        );
      return true;
    }
    if (p === "/api/media-cache" && method === "GET") {
      ctx.send(res, previewCache());
      return true;
    }
    if (p === "/api/media-cache/clear" && method === "POST") {
      ctx.send(res, clearCache((await ctx.body(req)).token));
      return true;
    }
    return false;
  }
  async function close() {
    if (closing) return;
    closing = true;
    for (const job of jobs.values())
      if (job.running) {
        job.stop = true;
        job.state = "paused";
        job.controller?.abort();
      }
    save();
    await Promise.allSettled(
      list()
        .map((job) => job.task)
        .filter(Boolean),
    );
  }
  return {
    enqueue,
    selected,
    batch,
    get,
    list,
    snapshot,
    publicJob,
    pauseTikTok(code) {
      for (const j of jobs.values())
        if (
          (j.platform === "tiktok" || j.url?.includes("tiktok.com/")) &&
          ["queued", "analyzing", "downloading", "retrying"].includes(j.state)
        ) {
          j.resumeReason = code;
          j.stop = true;
          j.state = j.running ? "pausing" : "paused";
          j.controller?.abort();
        }
      save();
    },
    save,
    close,
    route,
    control,
    settings,
    assertDelivered,
    createBundle,
    getBundle,
    sealBundle,
    abortBundle,
    transfer,
    transferBundle,
    previewHistory,
    deleteHistory,
    previewCache,
    clearCache,
    file: filePath,
  };
}
