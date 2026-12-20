import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const TECHNICAL = new Set([
  "http_forbidden",
  "extractor_timeout",
  "network",
  "upstream_extractor_failure",
  "extraction_failed",
  "empty_media_response",
  "network_schema_changed",
  "scraper_layout_changed",
  "source_unavailable",
  "browser_operation_failed",
]);
const GATES = new Set([
  "challenge_required",
  "session_expired",
  "login_required",
  "session_mismatch",
  "rate_limit",
]);
export function createTikTokRouter(ctx) {
  const file = ctx.safePath(ctx.config.data, path.join(ctx.config.data, "tiktok-routing.json"));
  const defaults = { automaticFallback: true, perRunUsd: 0.05, monthlyUsd: 1 };
  const raw = ctx.readJson(file, null);
  const valid =
    raw?.version === 1 &&
    typeof raw.settings?.automaticFallback === "boolean" &&
    Number.isFinite(raw.apiFirstUntil) &&
    Number.isFinite(raw.localFailures);
  const state = valid
    ? raw
    : {
        version: 1,
        settings: { ...defaults },
        localFailures: 0,
        lastFailureAt: 0,
        apiFirstUntil: 0,
        gate: null,
      };
  if (fs.existsSync(file) && !valid) {
    state.settings.automaticFallback = false;
    state.gate = { code: "routing_state_invalid", until: 0, requiresUser: true };
  }
  const now = () => ctx.now?.() ?? Date.now();
  const save = () => {
    state.updatedAt = now();
    ctx.writeJson(file, state);
    ctx.events.emit("change");
  };
  const fail = (code, message) => ctx.error(code, message, "Periksa status TikTok dan Settings.");
  const gateError = () =>
    fail(
      state.gate?.code || "tiktok_paused",
      state.gate?.requiresUser
        ? "TikTok dijeda; selesaikan verifikasi pada browser akun."
        : "TikTok dibatasi; tunggu lalu periksa akses kembali.",
    );
  const flights = new Map(),
    cache = new Map();
  let cloudSerial = Promise.resolve(),
    probing = false;
  function snapshot() {
    return {
      settings: { ...state.settings },
      mode: state.apiFirstUntil > now() ? "API_FIRST" : "HYBRID",
      apiFirstUntil: state.apiFirstUntil,
      gate: state.gate ? { ...state.gate } : null,
      usage: ctx.publicScraper?.automaticUsage(new Date(now()).toISOString().slice(0, 7)) || {
        reservedMicrousd: 0,
        spentMicrousd: 0,
      },
    };
  }
  function configure(settings) {
    if (
      !settings ||
      Object.keys(settings).some((k) => !Object.hasOwn(defaults, k)) ||
      typeof settings.automaticFallback !== "boolean" ||
      !Number.isFinite(settings.perRunUsd) ||
      settings.perRunUsd < 0.01 ||
      settings.perRunUsd > 0.05 ||
      !Number.isFinite(settings.monthlyUsd) ||
      settings.monthlyUsd < settings.perRunUsd ||
      settings.monthlyUsd > 1
    )
      throw fail("invalid_options", "Batas routing: USD0.01–0.05/run dan maksimal USD1/bulan.");
    const previous = state.settings;
    state.settings = { ...settings };
    try {
      save();
    } catch (e) {
      state.settings = previous;
      throw e;
    }
    return snapshot();
  }
  async function hold({ code, retryAfterMs } = {}) {
    const rate = code === "rate_limit";
    if (rate && state.gate?.requiresUser) return;
    state.gate = {
      code: code || "challenge_required",
      until: rate ? now() + Math.max(60000, Math.min(86400000, Number(retryAfterMs) || 60000)) : 0,
      requiresUser: !rate,
    };
    save();
    for (const f of flights.values()) f.controller.abort(gateError());
    await Promise.allSettled([
      ctx.transfers?.pauseTikTok?.(state.gate.code),
      ctx.publicScraper?.abortAutomatic?.(),
    ]);
  }
  let recovering = null;
  async function recoverGate({ signal } = {}) {
    if (!state.gate) return snapshot();
    if (!state.gate.requiresUser && now() < state.gate.until) throw gateError();
    if (recovering) return recovering;
    recovering = (async () => {
      const saved = state.gate;
      await ctx.accounts.validateTikTokSession({ signal });
      if (state.gate !== saved) throw gateError();
      state.gate = null;
      cache.clear();
      save();
      return snapshot();
    })().finally(() => {
      recovering = null;
    });
    return recovering;
  }
  async function cloud(url, signal) {
    const work = async () => {
      if (state.gate) throw gateError();
      if (state.apiRetryAt > now())
        throw fail("rate_limited", "Apify membatasi request; tunggu sebelum mencoba kembali.");
      if (signal.aborted) throw fail("canceled", "Resolusi dibatalkan.");
      if (!state.settings.automaticFallback)
        throw fail("routing_disabled", "Cadangan otomatis dinonaktifkan.");
      let runId = ctx.publicScraper.findPost?.(url);
      if (!runId) {
        const run = await ctx.publicScraper.startPosts({
          requestId: randomUUID(),
          urls: [url],
          budget: state.settings.perRunUsd,
          monthlyLimit: state.settings.monthlyUsd,
          automatic: true,
        });
        if (run.state === "UNKNOWN")
          throw fail(
            "remote_unknown",
            "Status start Apify belum pasti. Periksa Console sebelum mencoba lagi.",
          );
        if (run.state === "FAILED")
          throw fail(run.code || "provider_failed", run.error || "Apify menolak permintaan.");
        runId = run.id;
      }
      const deadline = Date.now() + 190000,
        postId = new URL(url).pathname.split("/").at(-1);
      for (;;) {
        if (state.gate) throw gateError();
        if (signal.aborted) throw fail("canceled", "Resolusi dibatalkan; run tetap disimpan.");
        try {
          return await ctx.publicScraper.resolvePost(runId, postId);
        } catch (e) {
          if (e.code !== "provider_pending" || Date.now() >= deadline) throw e;
        }
        await delay(1800, undefined, { signal });
      }
    };
    const p = cloudSerial.then(work).catch((e) => {
      if (e.code === "rate_limited") {
        state.apiRetryAt = Math.max(
          state.apiRetryAt || 0,
          now() + Math.max(60000, Number(e.retryAfterMs) || 60000),
        );
        save();
      }
      throw e;
    });
    cloudSerial = p.catch(() => {});
    return p;
  }
  async function work(url, options, signal) {
    if (state.gate) throw gateError();
    const apiFirst = state.settings.automaticFallback && state.apiFirstUntil > now();
    if (apiFirst || (probing && state.settings.automaticFallback)) return cloud(url, signal);
    const probe = state.apiFirstUntil > 0;
    if (probe) probing = true;
    try {
      if (options.browserResolve) {
        try {
          const a = await options.browserResolve(signal);
          if (state.gate) throw gateError();
          return a;
        } catch (e) {
          if (GATES.has(e.code)) {
            await hold({ code: e.code, retryAfterMs: e.retryAfterMs });
            throw e;
          }
          if (!TECHNICAL.has(e.code)) throw e;
        }
      }
      try {
        const a = await ctx.extractor.analyzeLocal(url, { ...options, signal });
        state.localFailures = 0;
        state.apiFirstUntil = 0;
        save();
        return a;
      } catch (e) {
        if (GATES.has(e.code)) {
          await hold({ code: e.code, retryAfterMs: e.retryAfterMs });
          throw e;
        }
        if (signal.aborted)
          throw state.gate ? gateError() : fail("canceled", "Resolusi dibatalkan.");
        if (!TECHNICAL.has(e.code)) throw e;
        state.localFailures =
          state.localFailures && now() - state.lastFailureAt <= 300000
            ? state.localFailures + 1
            : 1;
        state.lastFailureAt = now();
        if (probe || state.localFailures >= 2) state.apiFirstUntil = now() + 900000;
        save();
        if (!state.settings.automaticFallback) throw e;
        return await cloud(url, signal);
      }
    } finally {
      if (probe) probing = false;
    }
  }
  async function resolve(url, options = {}) {
    if (state.gate && !state.gate.requiresUser && now() >= state.gate.until)
      await recoverGate({ signal: options.signal });
    if (state.gate) throw gateError();
    if (options.signal?.aborted) throw fail("canceled", "Resolusi dibatalkan.");
    if (!/^https:\/\/www\.tiktok\.com\/@[A-Za-z0-9._]+\/(?:photo|video)\/\d+\/?$/.test(url))
      throw fail("invalid_url", "URL TikTok canonical tidak valid.");
    const revision = (await ctx.accounts?.sessionRevision?.("tiktok")) || "";
    if (state.gate) throw gateError();
    const key = [
      new URL(url).pathname.split("/").at(-1),
      options.scope || "downloader",
      options.contextFingerprint || "",
      revision,
    ].join(":");
    const old = cache.get(key);
    if (!options.refresh && old && old.expires > now()) return old.analysis;
    let flight = flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      flight = { controller, subscribers: new Set() };
      flights.set(key, flight);
      flight.promise = Promise.resolve()
        .then(() => work(url, options, controller.signal))
        .then((a) => {
          if (state.gate) throw gateError();
          cache.set(key, {
            analysis: a,
            expires:
              now() + Math.min(60000, ...a.media.map((m) => m.detail?._bmz_source_ttl ?? 60000)),
          });
          return a;
        })
        .finally(() => {
          if (flights.get(key) === flight) flights.delete(key);
        });
      flight.promise.catch(() => {});
    }
    const subscriber = {};
    flight.subscribers.add(subscriber);
    return new Promise((resolve, reject) => {
      const detach = () => {
        options.signal?.removeEventListener("abort", abort);
        flight.subscribers.delete(subscriber);
      };
      const abort = () => {
        detach();
        if (!flight.subscribers.size) flight.controller.abort();
        reject(state.gate ? gateError() : fail("canceled", "Resolusi dibatalkan."));
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      if (options.signal?.aborted) {
        abort();
        return;
      }
      flight.promise.then(
        (a) => {
          detach();
          resolve(a);
        },
        (e) => {
          detach();
          reject(e);
        },
      );
    });
  }
  async function refreshMedia(job, media, { signal, forceApi = false } = {}) {
    const a = forceApi
      ? await cloud(job.url, signal || new AbortController().signal)
      : await resolve(job.url, { refresh: true, signal });
    const manifest = job.mediaManifest || job.analysis?.media || [];
    if (a.post.postId !== job.analysis?.post?.postId && job.analysis?.post?.postId)
      throw fail("media_changed", "Postingan berubah; analyze ulang.");
    if (a.media.length !== manifest.length || manifest.some((m, i) => m.type !== a.media[i].type))
      throw fail("media_changed", "Daftar media berubah; analyze ulang.");
    const next = a.media.find((m) => m.index === media.index && m.type === media.type);
    const oldKey = media.detail?._bmz_media_key || media.mediaKey;
    const newKey = next?.detail?._bmz_media_key || next?.mediaKey;
    // Video post identity is stable. Images need a stable per-image identity.
    if (!next || (media.type === "image" && (!oldKey || oldKey !== newKey)))
      throw fail("media_changed", "Identitas media belum dapat dipastikan; analyze ulang.");
    if (job.options?.formats?.[media.id] && job.options.formats[media.id] !== "best")
      throw fail("media_changed", "Format pilihan perlu dipilih ulang untuk sumber cadangan.");
    return { ...next, id: media.id };
  }
  async function route(req, res, url) {
    if (url.pathname === "/api/tiktok-routing") {
      if (req.method === "GET") ctx.send(res, snapshot());
      else if (req.method === "PUT") ctx.send(res, configure(await ctx.body(req)));
      else return false;
      return true;
    }
    if (url.pathname === "/api/tiktok-routing/recover" && req.method === "POST") {
      await ctx.body(req);
      ctx.send(res, await recoverGate());
      return true;
    }
    return false;
  }
  return { resolve, refreshMedia, hold, recoverGate, configure, snapshot, route };
}
