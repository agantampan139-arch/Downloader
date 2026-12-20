import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { normalizeOutput } from "./media-output.mjs";

const HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "t.co",
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
]);
const CDNS = [
  "tiktok.com",
  "tiktokv.com",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "tiktokcdn-eu.com",
  "byteoversea.com",
  "ibytedtos.com",
  "ibyteimg.com",
  "byteimg.com",
  "byteimgcdn.com",
  "muscdn.com",
];
const IMAGES = new Set(["jpg", "jpeg", "png", "webp", "avif", "heic"]);
const FALLBACK = new Set([
  "extraction_failed",
  "extractor_outdated",
  "upstream_extractor_failure",
  "empty_media_response",
  "INSTAGRAM_EMPTY_RESPONSE",
  "browser_session_unreadable",
  "unknown",
]);
const EXPIRED = new Set([
  "http_unauthorized",
  "http_forbidden",
  "unavailable",
  "expired_media_url",
]);
const text = (o, ...keys) =>
  keys
    .map((k) => o?.[k])
    .find((v) => ["string", "number"].includes(typeof v) && String(v).trim())
    ?.toString() || "";
const clean = (o) => {
  if (!o || typeof o !== "object") return o;
  for (const k of Object.keys(o)) {
    if (
      /^(cookie|cookies|authorization|proxy-authorization|auth_token|access_token|refresh_token|browser_session)$/i.test(
        k,
      )
    )
      delete o[k];
    else clean(o[k]);
  }
  return o;
};
export function filename(template, post, index) {
  let value = (template || "{platform}_{author}_{postid}_{index}").replace(
    /\{(platform|author|postid|title|index)\}/g,
    (_, k) =>
      ({
        platform: post.platform,
        author: post.author || "user",
        postid: post.postId,
        title: post.title,
        index: String(index).padStart(2, "0"),
      })[k] || "",
  );
  value =
    Array.from(value, (c) => (c.charCodeAt(0) < 32 ? "_" : c))
      .join("")
      .replace(/[<>:"/\\|?*%{}]/g, "_")
      .replace(/[. ]+$/, "") || "media";
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i.test(value)) value = "_" + value;
  return value.slice(0, 130);
}
export function watermarked(f) {
  return (
    !!(f.has_watermark || f.watermarked) ||
    ["format_note", "format_id", "format"].some((k) =>
      String(f[k] || "")
        .toLowerCase()
        .replace(/non-watermarked|non watermarked|not watermarked|unwatermarked/g, "")
        .includes("watermarked"),
    )
  );
}

export function createExtractor(ctx) {
  const { config } = ctx,
    cache = new Map(),
    direct = new Map(),
    compatibility = {};
  const revisions = new Map();
  let dependencies = {};
  const fail = (code, message, action = "", status = 400) =>
    ctx.error(code, message, action, status);
  async function browserAllowed(platform) {
    const sessions = await ctx.accounts?.sessions?.();
    return (
      sessions?.[platform]?.stayLogin !== false &&
      !fs.existsSync(path.join(config.data, "cookies", `${platform}.logged-out`))
    );
  }
  function validate(value) {
    let u;
    try {
      u = new URL(String(value).trim());
    } catch {
      throw fail("invalid_url", "tautan tidak valid atau tidak didukung.");
    }
    if (
      !["https:", "http:"].includes(u.protocol) ||
      !HOSTS.has(u.hostname) ||
      u.username ||
      u.password ||
      (u.port && !["80", "443"].includes(u.port))
    )
      throw fail("invalid_url", "tautan tidak valid atau tidak didukung.");
    return u;
  }
  function normalizeUrl(value) {
    const u = validate(value);
    let host = u.hostname,
      p = u.pathname.replace(/\/+/g, "/");
    const platform = host.includes("instagram")
      ? "instagram"
      : host.includes("tiktok")
        ? "tiktok"
        : "x";
    let valid = true;
    if (platform === "instagram") {
      host = "www.instagram.com";
      valid =
        /^\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?$/.test(p) ||
        /^\/stories\/[A-Za-z0-9._]+(?:\/[0-9]+)?\/?$/.test(p) ||
        /^\/[A-Za-z0-9._]+(?:\/avatar)?\/?$/.test(p) ||
        p.startsWith("/share/");
      valid &&= !/^\/(accounts|explore|direct|stories|p|reel|reels|tv|share|\.|\.\.)\/?$/.test(p);
      p = p
        .replace(/^\/[A-Za-z0-9._]+\/((?:p|reel|reels|tv)\/)/, "/$1")
        .replace("/reels/", "/reel/");
    } else if (platform === "x" && host !== "t.co") {
      host = "x.com";
      valid = /^\/(?:[A-Za-z0-9_]+|i\/web)\/status\/[0-9]+(?:\/(?:photo|video)\/[0-9]+)?\/?$/.test(
        p,
      );
      p = p.replace(/\/(photo|video)\/[0-9]+\/?$/, "");
    } else if (platform === "tiktok" && !["vm.tiktok.com", "vt.tiktok.com"].includes(host)) {
      host = "www.tiktok.com";
      p = p.replace(/^\/share\/video\/([0-9]+)\/?$/, "/@_/video/$1");
      valid = /^\/@[^/]+\/(video|photo)\/[0-9]+\/?$/.test(p) || /^\/t\/[A-Za-z0-9]+\/?$/.test(p);
    }
    if (!valid) throw fail("invalid_url", "tautan tidak valid atau tidak didukung.");
    return { url: `https://${host}${p}`, platform };
  }
  async function resolve(value, signal) {
    let u = validate(value);
    if (
      !["vm.tiktok.com", "vt.tiktok.com", "t.co"].includes(u.hostname) &&
      !/^\/(t|share)\//.test(u.pathname)
    )
      return normalizeUrl(value);
    for (let i = 0; i < 10; i++) {
      validate(u.href);
      let r;
      try {
        r = await (ctx.fetch || fetch)(u, {
          redirect: "manual",
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(25000)])
            : AbortSignal.timeout(25000),
          headers: { "User-Agent": "Mozilla/5.0" },
        });
      } catch {
        if (signal?.aborted)
          throw fail("stopped", "download dihentikan.", "resume untuk melanjutkan.");
        throw fail(
          "network",
          "gagal membuka tautan pendek.",
          "buka di browser dan tempel url lengkapnya.",
        );
      }
      await r.body?.cancel();
      if (r.status < 300 || r.status >= 400) return normalizeUrl(u.href);
      const location = r.headers.get("location");
      if (!location) break;
      u = new URL(location, u);
      validate(u.href);
    }
    throw fail("invalid_url", "tautan tidak valid atau tidak didukung.");
  }
  function classify(platform, raw = "") {
    const s = String(raw).toLowerCase();
    let code = "unknown";
    const has = (...a) => a.some((v) => s.includes(v));
    if (
      platform === "tiktok" &&
      has(
        "url has expired",
        "expired url",
        "signature expired",
        "invalid signature",
        "signature mismatch",
      )
    )
      code = "expired_media_url";
    else if (
      platform === "tiktok" &&
      has("unable to extract webpage video data", "failed to parse json")
    )
      code = "upstream_extractor_failure";
    else if (platform === "tiktok" && has("requested format is not available"))
      code = "format_unavailable";
    else if (has("drm", "encrypted media")) code = "drm";
    else if (/\b429\b/.test(s) || has("rate limit", "too many requests")) code = "rate_limit";
    else if (has("private", "protected account", "protected tweet", "protected post"))
      code = "private";
    else if (
      has("impersonat") &&
      has(
        "not available",
        "not supported",
        "unavailable",
        "curl_cffi",
        "no such option",
        "unrecognized arguments",
      )
    )
      code = "impersonation_unavailable";
    else if (
      has(
        "cookie database",
        "cookies database",
        "dpapi",
        "decrypt cookies",
        "failed to decrypt",
        "could not copy chrome",
      )
    )
      code = "browser_session_unreadable";
    else if (
      !has("your country", "your region", "not available in") &&
      (/\b404\b/.test(s) ||
        has(
          "deleted",
          "notfound",
          "post not found",
          "tweet not found",
          "video not found",
          "media not found",
          "does not exist",
          "unavailable",
        ))
    )
      code = "unavailable";
    else if (
      has(
        "geo-block",
        "geo block",
        "geo restricted",
        "georestricted",
        "your country",
        "your region",
        "not available in",
      )
    )
      code = "geo_block";
    else if (has("timed out", "timeout")) code = "extractor_timeout";
    else if (
      has(
        "network",
        "connection",
        "resolve host",
        "name resolution",
        "ssl",
        "certificate",
        "connect to",
      )
    )
      code = "network";
    else if (platform === "x" && has("csrf", "ct0")) code = "csrf_failed";
    else if (platform === "x" && has("guest token", "guest_token", "guest session"))
      code = "guest_token_failed";
    else if (
      has(
        "challenge",
        "captcha",
        "checkpoint",
        "browser verification",
        "unexpected response from webpage",
      )
    )
      code = "challenge_required";
    else if (
      has(
        "login",
        "log in",
        "sign in",
        "authentication required",
        "authenticationerror",
        "cookies required",
        "cookie required",
      )
    )
      code = "login_required";
    else if (/\b401\b/.test(s)) code = "http_unauthorized";
    else if (/\b403\b/.test(s) || has("forbidden")) code = "http_forbidden";
    else if (has("empty media response", "empty response", "no media metadata", "no media found"))
      code = platform === "instagram" ? "INSTAGRAM_EMPTY_RESPONSE" : "empty_media_response";
    else if (has("ffmpeg", "ffprobe")) code = "ffmpeg_missing";
    else if (has("no audio", "does not contain any stream", "unable to obtain file audio codec"))
      code = "no_audio";
    else if (has("outdated", "extractor is not supported")) code = "extractor_outdated";
    else if (
      has(
        "unsupported url",
        "unable to extract",
        "failed to extract",
        "extractor error",
        "no video formats",
        "extraction",
      )
    )
      code = "extraction_failed";
    const label =
      platform === "x"
        ? "X"
        : platform === "instagram"
          ? "Instagram"
          : platform === "tiktok"
            ? "TikTok"
            : "platform";
    const copy = {
      drm: [
        "media dilindungi DRM/enkripsi.",
        "pilih media yang tidak dilindungi; bypass tidak didukung.",
      ],
      rate_limit: [
        label + " membatasi permintaan sementara.",
        "tunggu beberapa saat lalu coba lagi; kurangi concurrency.",
      ],
      private: [
        "post ini privat atau akses tidak diizinkan.",
        "gunakan akun yang berhak; akses privat tidak dibypass.",
      ],
      impersonation_unavailable: [
        "Chrome impersonation tidak tersedia pada yt-dlp ini.",
        "jalankan npm run check atau pasang yt-dlp[default,curl-cffi].",
      ],
      browser_session_unreadable: [
        "sesi browser tidak dapat dibaca oleh extractor.",
        "buka download options > import cookies.txt dari akun Anda yang sudah login, lalu analyze ulang. Alternatif: atur BMZ_EXTRACTOR_BROWSER=firefox; menutup Chrome hanya membantu jika database terkunci.",
      ],
      unavailable: [
        "post ini dihapus atau tidak tersedia.",
        "periksa ketersediaan tautan di browser.",
      ],
      geo_block: [
        "media tidak tersedia di wilayah Anda.",
        "pilih sumber yang diizinkan di wilayah Anda.",
      ],
      extractor_timeout: ["proses media melewati batas waktu.", "periksa koneksi dan coba lagi."],
      network: [
        "tidak dapat terhubung ke " + label + ".",
        "periksa koneksi internet lalu coba lagi.",
      ],
      challenge_required: [
        label + " mengembalikan halaman challenge/verifikasi.",
        "selesaikan verifikasi di browser milik Anda, gunakan kembali sesi browser, lalu coba lagi.",
      ],
      login_required: [
        "post ini memerlukan sesi browser yang terautentikasi.",
        "login di browser milik Anda, lalu coba lagi.",
      ],
      http_unauthorized: [
        label + " mengembalikan HTTP 401 untuk sesi saat ini.",
        "periksa akses post dalam browser milik Anda, lalu retry.",
      ],
      http_forbidden: [
        label + " menolak permintaan dengan HTTP 403.",
        platform === "tiktok"
          ? "Jalur lokal ditolak; periksa status cadangan Apify dan akses postingan. 403 bukan bukti extractor perlu diperbarui."
          : "403 tidak selalu berarti login; update extractor dan periksa akses di browser Anda.",
      ],
      empty_media_response: [
        label + " tidak mengembalikan metadata media.",
        "extractor mungkin memerlukan sesi terautentikasi atau belum kompatibel dengan post ini; update dan periksa di browser.",
      ],
      ffmpeg_missing: [
        "FFmpeg diperlukan untuk merge atau konversi.",
        "jalankan npm run check atau atur BMZ_FFMPEG di .env.",
      ],
      no_audio: [
        "sumber ini tidak memiliki audio yang dapat dibaca.",
        "pilih video dengan audio atau gunakan output original.",
      ],
      extractor_outdated: [
        "extractor mungkin belum kompatibel dengan versi platform saat ini.",
        "update extractor lalu analyze ulang.",
      ],
      extraction_failed: [
        "extractor belum berhasil membaca media " + label + ".",
        "update extractor; platform mungkin berubah. periksa tautan di browser lalu coba lagi.",
      ],
      unknown: [
        "extractor gagal dengan penyebab yang belum dikenali.",
        "update extractor, periksa tautan dan koneksi, lalu coba lagi.",
      ],
      csrf_failed: [
        "sesi X tidak lolos pemeriksaan CSRF.",
        "gunakan kembali sesi browser X yang sudah login.",
      ],
      guest_token_failed: [
        "sesi guest X tidak dapat dibuat atau digunakan.",
        "coba sesi browser milik Anda; kegagalan guest tidak membuktikan post memerlukan login.",
      ],
      expired_media_url: [
        "tautan sumber media sudah kedaluwarsa.",
        "sumber postingan akan diperbarui sekali; jika tetap gagal, muat kartu kembali.",
      ],
      upstream_extractor_failure: [
        "extractor saat ini tidak dapat membaca metadata post TikTok ini.",
        "coba media dari sesi browser di Scraper; update hanya melalui npm run update-extractor.",
      ],
      format_unavailable: [
        "format TikTok yang dipilih tidak lagi tersedia atau kini ditandai watermarked.",
        "analyze ulang; aplikasi tidak beralih diam-diam ke sumber watermarked.",
      ],
    };
    copy.INSTAGRAM_EMPTY_RESPONSE = copy.empty_media_response;
    return fail(code, ...(copy[code] || copy.unknown));
  }
  const noClean = () =>
    fail(
      "NO_CLEAN_SOURCE",
      "clean TikTok source is not available for this post.",
      "aplikasi tidak memilih sumber watermarked diam-diam.",
    );
  const usable = (n) =>
    (n.formats || (!("formats" in n) && n.url ? [n] : [])).filter(
      (f) => !f.has_drm && !watermarked(f),
    );
  function bestVideo(n) {
    const videos = (n.formats || []).filter((f) => f.vcodec !== "none");
    if (videos.length && videos.every((f) => f.has_drm)) throw classify("tiktok", "drm");
    const rank = (f) =>
      /download/i.test(`${f.format_id} ${f.format_note}`)
        ? 0
        : /play|direct/i.test(`${f.format_id} ${f.format_note}`)
          ? 2
          : 1;
    const quality = (f) => [
      rank(f),
      (f.width || 0) * (f.height || 0),
      f.height || 0,
      f.tbr || 0,
      /^(h264|avc.*)$/i.test(f.vcodec) || 0,
      f.acodec !== "none" ? 1 : 0,
    ];
    const list = usable(n)
      .filter((f) => f.vcodec !== "none")
      .sort((a, b) => {
        const aa = quality(a),
          bb = quality(b);
        for (let i = 0; i < aa.length; i++) if (aa[i] !== bb[i]) return aa[i] - bb[i];
        return 0;
      });
    if (!list.length) throw noClean();
    return list.at(-1);
  }
  function choose(n, requested, audio, pinned) {
    const list = usable(n);
    let chosen =
      requested === "best"
        ? list.find((f) => f.format_id === n._bmz_best_video) || bestVideo(n)
        : list.find((f) => f.format_id === requested);
    if (!chosen)
      throw fail("invalid_format", "format TikTok tidak tersedia atau ditandai watermarked.");
    let selected = [chosen];
    const audios = list
      .filter((f) => f.vcodec === "none" && f.acodec !== "none")
      .sort((a, b) => (a.abr || a.tbr || 0) - (b.abr || b.tbr || 0));
    if (audio) {
      chosen = audios.at(-1) || chosen;
      if (chosen.acodec === "none") throw fail("no_audio", "sumber ini tidak memiliki audio.");
      selected = [chosen];
    } else if (chosen.vcodec !== "none" && chosen.acodec === "none" && audios.length)
      selected.push(audios.at(-1));
    if (pinned)
      selected = pinned.split("+").map((id) => {
        const f = list.find((x) => x.format_id === id);
        if (!f)
          throw fail(
            "format_unavailable",
            "format TikTok tersimpan sudah tidak tersedia atau ditandai watermarked.",
          );
        return f;
      });
    const guard = (f) => {
      const id = f.format_id;
      if (!/^[A-Za-z0-9_.:-]+$/.test(id || ""))
        throw fail("extraction_failed", "ID format TikTok tidak dapat digunakan dengan aman.");
      const label = "(?i)(?<!non-)(?<!non )(?<!not )(?<!un)watermarked";
      return `${id}[format_id='${id}'][format_note!~=?'${label}'][format_id!~=?'${label}'][format!~=?'${label}'][has_watermark!=?1][watermarked!=?1]`;
    };
    return {
      formatId: selected.map((f) => f.format_id).join("+"),
      selector: selected.map(guard).join("+"),
      watermarkStatus: "not_marked",
    };
  }
  function base(tool, platform) {
    const args =
      tool === "yt-dlp"
        ? [
            "--ignore-config",
            "--no-warnings",
            "--socket-timeout",
            "30",
            "--retries",
            "3",
            "--fragment-retries",
            "5",
            "--retry-sleep",
            "http:exp=5:120",
            "--no-check-formats",
            "--no-cache-dir",
          ]
        : [
            "--config-ignore",
            "--no-input",
            "--no-colors",
            "--no-postprocessors",
            "--http-timeout",
            "30",
            "--retries",
            "3",
            "--sleep-retries",
            "exp=5-120",
            "--sleep-429",
            "exp=30-300",
            "-o",
            "cache.file=null",
          ];
    if (platform === "instagram") {
      if (tool === "yt-dlp")
        args.push("--plugin-dirs", path.join(config.root, "src/main/resources/extractor-plugins"));
      else args.push("-o", "extractor.instagram.include=avatar");
    }
    if (platform === "tiktok" && tool === "yt-dlp") args.push("--no-playlist");
    return args;
  }
  const insert = (args, opts) => {
    let i = args.indexOf("--");
    return [...args.slice(0, i < 0 ? args.length : i), ...opts, ...(i < 0 ? [] : args.slice(i))];
  };
  function metadataResult(r, args, photo) {
    if (r.code !== 0) return r;
    try {
      const n = JSON.parse(r.stdout);
      let issue = "";
      if (args.includes("--resolve-json")) {
        if (Array.isArray(n) && !n.length) issue = r.stderr || "empty media response";
        const partial = photo && n.some?.((row) => row[0] === 3 && row[2]?.type === "image");
        if (!partial) {
          const bad = n.find?.((row) => row[0] === -1);
          if (bad) issue = `${bad[1]?.error} ${bad[1]?.message}`;
        }
      } else if (
        args.includes("--dump-single-json") &&
        !n.has_drm &&
        !n.url &&
        !n.formats?.length &&
        !n.entries?.length &&
        !n.imagePost?.images?.length &&
        !n.image_post_info?.images?.length
      )
        issue = r.stderr || "empty media response";
      if (issue) return { ...r, code: 1, stderr: issue };
    } catch {
      /* The parser below returns a safe structured error. */
    }
    return r;
  }
  async function run(tool, platform, args, options = {}, attempt = {}) {
    if (
      attempt.sessionOptions?.length &&
      !args.includes("--cookies") &&
      !args.includes("--cookies-from-browser")
    )
      args = insert(args, attempt.sessionOptions);
    const once = async (a) =>
      metadataResult(
        await ctx.run(config.executable(tool), a, {
          timeout:
            options.timeout ||
            Number(config.get("BMZ_ANALYZE_TIMEOUT", platform === "tiktok" ? 60 : 120)) * 1000,
          signal: options.signal,
          onLine: options.onLine,
          maxOutput: 32 * 1024 * 1024,
        }),
        a,
        options.photo,
      );
    let r = await once(args);
    if (!r.code || options.signal?.aborted) return r;
    let e = classify(platform, r.stderr);
    if (platform === "tiktok" && ["challenge_required", "rate_limit"].includes(e.code)) return r;
    if (args.includes("--load-info-json") && EXPIRED.has(e.code)) return r;
    if (
      platform === "tiktok" &&
      tool === "yt-dlp" &&
      !attempt.impersonation &&
      ["challenge_required", "http_forbidden"].includes(e.code)
    ) {
      attempt.impersonation = true;
      const imp = insert(args, ["--impersonate", "chrome"]),
        retry = await once(imp);
      if (classify(platform, retry.stderr).code !== "impersonation_unavailable") {
        r = retry;
        args = imp;
      }
      if (!r.code || options.signal?.aborted) return r;
      e = classify(platform, r.stderr);
    }
    if (platform === "tiktok" && ["challenge_required", "rate_limit"].includes(e.code)) return r;
    const eligible = [
      "login_required",
      "challenge_required",
      "http_unauthorized",
      ...(platform === "tiktok" ? ["http_forbidden"] : []),
      ...(platform === "instagram" ? ["INSTAGRAM_EMPTY_RESPONSE"] : []),
      ...(platform === "x" ? ["guest_token_failed", "csrf_failed", "private"] : []),
    ].includes(e.code);
    if (
      !attempt.session &&
      eligible &&
      !(options.allowEmptySession === false && e.code === "INSTAGRAM_EMPTY_RESPONSE")
    ) {
      const imported = await ctx.accounts?.cookieFile(platform);
      const browser = config.get(
        platform === "tiktok" ? "BMZ_TIKTOK_BROWSER" : "BMZ_EXTRACTOR_BROWSER",
        platform === "tiktok" ? config.get("BMZ_EXTRACTOR_BROWSER", "") : "",
      );
      if (
        imported ||
        (browser && (await browserAllowed(platform)) && !(platform === "x" && e.code === "private"))
      ) {
        attempt.session = true;
        attempt.sessionOptions = imported
          ? ["--cookies", imported]
          : ["--cookies-from-browser", browser];
        r = await once(insert(args, attempt.sessionOptions));
        if (r.code && classify(platform, r.stderr).code === "browser_session_unreadable")
          attempt.sessionOptions = [];
      }
    }
    return r;
  }
  const parse = (r, platform) => {
    if (r.code) throw classify(platform, r.stderr);
    try {
      return clean(JSON.parse(r.stdout));
    } catch {
      throw fail("extraction_failed", "hasil metadata extractor tidak dapat dibaca.");
    }
  };
  function mediaItem(n, type, engine, index, source = "") {
    return {
      id: `media_${index}`,
      type,
      thumbnail:
        type === "image"
          ? source || n.thumbnail || ""
          : text(n, "thumbnail", "thumbnail_url", "display_url"),
      width: typeof n.width === "number" ? n.width : null,
      height: typeof n.height === "number" ? n.height : null,
      duration: typeof n.duration === "number" ? n.duration : null,
      formats: [
        {
          id: "best",
          label: "original / best available",
          ext: text(n, "extension", "ext"),
          height: n.height || null,
          videoCodec: "",
          audioCodec: "",
        },
      ],
      engine,
      detail: n,
      index,
      preview: "",
    };
  }
  function collectYt(n, out, platform) {
    if (n.has_drm) throw classify(platform, "drm");
    if (n.entries) {
      for (const e of n.entries) if (e) collectYt(e, out, platform);
      return;
    }
    const image =
      n._bmz_media_type === "image" || n._bmz_photo || ["image", "photo"].includes(n.type);
    if (platform === "tiktok" && n.formats?.length && !n.formats.some((f) => f.vcodec !== "none"))
      return;
    let best = n;
    if (platform === "tiktok" && !image && (n.formats?.length || n.url)) {
      best = bestVideo(n);
      n._bmz_best_video = best.format_id;
    }
    const m = mediaItem(n, image ? "image" : "video", "yt-dlp", out.length + 1, image ? n.url : "");
    m.width = best.width || null;
    m.height = best.height || null;
    m.formats = [
      {
        id: "best",
        label: platform === "tiktok" ? "best clean source (automatic)" : "best quality (automatic)",
        ext: "",
        height: null,
        videoCodec: "",
        audioCodec: "",
      },
      ...(n.formats || [])
        .filter((f) => !f.has_drm && (platform !== "tiktok" || !watermarked(f)))
        .map((f) => ({
          id: f.format_id,
          label: text(f, "format", "format_note") || "source",
          ext: f.ext || "",
          height: f.height || null,
          videoCodec: f.vcodec || "",
          audioCodec: f.acodec || "",
        })),
    ];
    if (m.formats.length > 1 || n.url) out.push(m);
  }
  function browserMediaUrl(value) {
    let u;
    try {
      u = new URL(value);
    } catch {
      throw fail("invalid_media_url", "tautan media browser bukan CDN TikTok yang didukung.");
    }
    if (
      u.protocol !== "https:" ||
      u.username ||
      u.password ||
      u.hash ||
      u.port ||
      !CDNS.some((root) => u.hostname === root || u.hostname.endsWith("." + root))
    )
      throw fail("invalid_media_url", "tautan media browser bukan CDN TikTok yang didukung.");
    return u.href;
  }
  function photoItem(url, n, source, index, engine) {
    source = browserMediaUrl(source);
    const pathname = new URL(source).pathname;
    let ext = text(n, "extension", "ext").toLowerCase();
    if (!IMAGES.has(ext))
      ext = pathname.match(/\.(jpe?g|png|webp|avif|heic)(?:~.*)?$/i)?.[1]?.toLowerCase() || "jpg";
    const detail = clean({
      extractor: "generic",
      extractor_key: "Generic",
      id: new URL(url).pathname.split("/").filter(Boolean).at(-1) + "_" + index,
      title: text(n, "title", "desc", "description"),
      url: source,
      ext,
      _bmz_photo: true,
      _bmz_media_key: pathname.split("/").at(-1).replace(/~.*$/, ""),
      webpage_url: url,
      http_headers: n.http_headers || {},
    });
    return {
      ...mediaItem(detail, "image", engine, index, source),
      width: n.width || null,
      height: n.height || null,
    };
  }
  function analysis(link, root, media, browser = false) {
    const postId =
      text(root, "display_id", "id", "post_id", "tweet_id", "shortcode") ||
      new URL(link.url).pathname.split("/").filter(Boolean).at(-1);
    const author =
      text(root, "uploader_id", "username", "uploader", "author", "user") ||
      text(root.user, "username", "name", "screen_name") ||
      text(root.author, "uniqueId", "unique_id", "nickname", "username") ||
      new URL(link.url).pathname.match(/\/@([^/]+)\//)?.[1] ||
      "";
    const a = {
      success: true,
      jobId: randomUUID(),
      url: link.url,
      post: {
        platform: link.platform,
        postId,
        author,
        title: text(root, "title", "description", "caption", "content", "desc"),
        mediaCount: media.length,
      },
      media,
    };
    a.postType =
      link.platform === "tiktok"
        ? media.some((m) => m.type === "video")
          ? "VIDEO"
          : media.filter((m) => m.type === "image").length > 1
            ? "SLIDESHOW"
            : media.some((m) => m.type === "image")
              ? "PHOTO"
              : "UNKNOWN"
        : "";
    const now = Date.now(),
      ttl = browser ? 300000 : 900000;
    for (const m of media)
      Object.assign(m.detail, {
        _bmz_source_at: now,
        _bmz_source_ttl: ttl,
        ...(revisions.has(link.platform)
          ? { _bmz_source_session: revisions.get(link.platform) }
          : {}),
      });
    cache.set(a.jobId, a);
    direct.set(link.url.replace(/\/$/, ""), a);
    for (const [id, v] of cache)
      if (now - v.media[0].detail._bmz_source_at >= 3600000) cache.delete(id);
    while (cache.size > 500) cache.delete(cache.keys().next().value);
    while (direct.size > 500) direct.delete(direct.keys().next().value);
    return a;
  }
  function collectPhotoYt(url, n, out) {
    const images = n.imagePost?.images || n.image_post_info?.images;
    if (images?.length) {
      images.forEach((image, i) => {
        const sources = image.imageURL?.urlList || image.display_image?.url_list || [];
        if (sources[0])
          try {
            out.push(
              photoItem(
                url,
                {
                  ...n,
                  width: image.imageWidth || image.display_image?.width,
                  height: image.imageHeight || image.display_image?.height,
                },
                sources[0],
                i + 1,
                "yt-dlp",
              ),
            );
          } catch {
            /* Invalid CDN entries cannot become download sources. */
          }
      });
    } else if (n.entries) n.entries.filter(Boolean).forEach((e) => collectPhotoYt(url, e, out));
    else if (
      n.url &&
      (n._bmz_photo ||
        ["image", "photo"].includes(n.type) ||
        (!n.formats?.length && IMAGES.has(n.ext)))
    )
      out.push(photoItem(url, n, n.url, out.length + 1, "yt-dlp"));
  }
  async function photo(link, known, attempt, options) {
    let root = {},
      images = [],
      primary;
    try {
      const args = [
        ...base("gallery-dl", "tiktok"),
        "--retries",
        "0",
        ...[
          "photos=true",
          "audio=false",
          "videos=false",
          "covers=false",
          "subtitles=false",
        ].flatMap((k) => ["-o", "extractor.tiktok." + k]),
        "--resolve-json",
        "--",
        link.url,
      ];
      const rows = parse(
        await run("gallery-dl", "tiktok", args, { ...options, photo: true }, attempt),
        "tiktok",
      );
      for (const row of rows)
        if (
          row[0] === 3 &&
          (["image", "photo"].includes(row[2]?.type) || row[2]?.post_type === "image") &&
          !["audio", "cover", "subtitle", "video"].includes(row[2]?.type)
        ) {
          try {
            const n = row[2];
            images.push(
              photoItem(link.url, n, row[1], n.num > 0 ? n.num : images.length + 1, "gallery-dl"),
            );
            if (!Object.keys(root).length) root = n;
          } catch {
            /* Skip a rejected CDN entry, retain valid images. */
          }
        }
      if (!images.length)
        throw fail(
          "photo_extraction_failed",
          "extractor belum berhasil membaca daftar foto TikTok ini.",
        );
    } catch (e) {
      if (["challenge_required", "rate_limit", "login_required"].includes(e.code)) throw e;
      primary = e;
    }
    if (!images.length) {
      if (
        ["unavailable", "private", "drm", "geo_block", "dependency_missing", "stopped"].includes(
          primary?.code,
        )
      )
        throw primary;
      try {
        root =
          known ||
          parse(
            await run(
              "yt-dlp",
              "tiktok",
              [
                ...base("yt-dlp", "tiktok"),
                "--dump-single-json",
                "--skip-download",
                "--",
                link.url.replace("/photo/", "/video/"),
              ],
              options,
              attempt,
            ),
            "tiktok",
          );
        collectPhotoYt(link.url, root, images);
        if (!images.length) throw primary;
      } catch (e) {
        if (["challenge_required", "rate_limit", "login_required"].includes(e.code)) throw e;
        if (FALLBACK.has(e.code)) throw primary;
        throw e;
      }
    }
    images.sort((a, b) => a.index - b.index);
    const canonicalId = new URL(link.url).pathname.split("/").filter(Boolean).at(-1);
    return analysis(link, { ...root, id: canonicalId, display_id: canonicalId }, images);
  }
  async function analyze(input, options = {}) {
    const link = await resolve(input, options.signal);
    if (link.platform === "tiktok" && ctx.tiktokRouter)
      return ctx.tiktokRouter.resolve(link.url, options);
    return analyzeLocal(link.url, options);
  }
  async function analyzeLocal(input, options = {}) {
    const link = await resolve(input, options.signal),
      key = link.url.replace(/\/$/, "");
    const revision = await ctx.accounts?.sessionRevision?.(link.platform);
    if (revisions.has(link.platform) && revisions.get(link.platform) !== revision)
      for (const [k, a] of direct) if (a.post.platform === link.platform) direct.delete(k);
    revisions.set(link.platform, revision);
    const old = direct.get(key);
    if (
      !options.refresh &&
      old &&
      old.media.every((m) => Date.now() - m.detail._bmz_source_at < m.detail._bmz_source_ttl)
    )
      return old;
    const attempt = {},
      yt = [],
      gallery = [];
    let root = {},
      first,
      last;
    try {
      if (link.platform === "tiktok" && /\/photo\/[0-9]+\/?$/.test(link.url))
        return await photo(link, null, attempt, options);
      const profile =
        link.platform === "instagram" &&
        /^\/[A-Za-z0-9._]+(?:\/avatar)?\/?$/.test(new URL(link.url).pathname);
      if (!profile)
        try {
          root = parse(
            await run(
              "yt-dlp",
              link.platform,
              [
                ...base("yt-dlp", link.platform),
                "--dump-single-json",
                "--skip-download",
                "--",
                link.url,
              ],
              options,
              attempt,
            ),
            link.platform,
          );
          if (
            link.platform === "tiktok" &&
            (root.imagePost?.images?.length ||
              root.image_post_info?.images?.length ||
              ["image", "photo", "slideshow"].includes(root.post_type))
          )
            return await photo(link, root, attempt, options);
          collectYt(root, yt, link.platform);
        } catch (e) {
          if (
            link.platform === "tiktok" &&
            ["challenge_required", "login_required", "session_expired", "rate_limit"].includes(
              e.code,
            )
          )
            throw e;
          if (!FALLBACK.has(e.code)) throw e;
          first = e;
        }
      if (
        !(link.platform === "instagram" && root._bmz_complete && yt.length) &&
        (link.platform !== "tiktok" || !yt.length)
      )
        try {
          const rows = parse(
            await run(
              "gallery-dl",
              link.platform,
              [...base("gallery-dl", link.platform), "--resolve-json", "--", link.url],
              { ...options, allowEmptySession: !yt.length },
              attempt,
            ),
            link.platform,
          );
          if (!Array.isArray(rows))
            throw fail("extraction_failed", "hasil metadata gallery tidak dapat dibaca.");
          for (const row of rows)
            if (row[0] === 3 && row.length > 2) {
              const n = row[2];
              n._source = row[1];
              const ext = n.extension || "";
              const type =
                ["mp3", "m4a", "aac", "ogg"].includes(ext) || n.type === "audio"
                  ? "audio"
                  : ["mp4", "webm", "mov", "gif"].includes(ext)
                    ? "video"
                    : "image";
              if (link.platform === "tiktok" && type === "video" && watermarked(n)) throw noClean();
              gallery.push(mediaItem(n, type, "gallery-dl", gallery.length + 1, row[1]));
              if (!Object.keys(root).length) root = n;
            }
        } catch (e) {
          if (
            (!FALLBACK.has(e.code) && !yt.length) ||
            ["drm", "private", "unavailable", "NO_CLEAN_SOURCE"].includes(e.code)
          )
            throw e;
          last = e;
        }
      if (gallery.length && gallery.filter((m) => m.type === "video").length === yt.length) {
        let i = 0;
        gallery.forEach((g, j) => {
          if (g.type === "video") {
            const y = yt[i++];
            gallery[j] = { ...y, id: g.id, index: g.index, thumbnail: y.thumbnail || g.thumbnail };
          }
        });
      }
      const media = gallery.length ? gallery : yt;
      if (!media.length) throw last || first || classify(link.platform, "empty media response");
      compatibility[link.platform] = {
        ...(compatibility[link.platform] || {}),
        analyze: { result: "OK", checkedAt: new Date().toISOString() },
      };
      return analysis(link, root, media);
    } catch (e) {
      if (["private", "unavailable"].includes(e.code)) direct.delete(key);
      compatibility[link.platform] = {
        analyze: { result: e.code || "unknown", checkedAt: new Date().toISOString() },
      };
      throw e;
    }
  }
  function browserPost(input, post, userAgent) {
    const link = normalizeUrl(input);
    if (link.platform !== "tiktok")
      throw fail("invalid_platform", "media browser ini hanya untuk TikTok.");
    const id = new URL(link.url).pathname.split("/").filter(Boolean).at(-1);
    if (
      !post ||
      String(post.id) !== id ||
      !Array.isArray(post.media) ||
      !post.media.length ||
      post.media.length > 100 ||
      typeof userAgent !== "string" ||
      userAgent.length > 1024 ||
      Array.from(userAgent).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
    )
      throw fail("invalid_browser_media", "media browser tidak sesuai postingan.");
    const media = post.media.map((e, i) => {
      if (!["video", "image"].includes(e.type))
        throw fail("invalid_browser_media", "jenis media tidak valid.");
      if (e.watermarked) throw noClean();
      const source = browserMediaUrl(e.source),
        thumb = e.thumbnail ? browserMediaUrl(e.thumbnail) : "";
      const ext =
        e.type === "video"
          ? "mp4"
          : new URL(source).pathname.match(/\.(webp|png)(?:~.*)?$/i)?.[1]?.toLowerCase() || "jpg";
      const n = {
        extractor: "generic",
        extractor_key: "Generic",
        webpage_url: link.url,
        title: post.title || `TikTok ${id}`,
        id: id + "_" + (i + 1),
        url: source,
        ext,
        _bmz_browser: true,
        http_headers: { Referer: link.url, "User-Agent": userAgent },
        width: e.width,
        height: e.height,
        duration: e.duration,
      };
      if (e.type === "video") {
        n.formats = [
          {
            format_id: "browser-play",
            format_note: "browser playback",
            url: source,
            ext,
            vcodec: "h264",
            acodec: "aac",
          },
        ];
        n._bmz_best_video = "browser-play";
      }
      const m = mediaItem(n, e.type, "yt-dlp", i + 1, e.type === "image" ? source : "");
      m.width = e.width > 0 ? e.width : null;
      m.height = e.height > 0 ? e.height : null;
      m.duration = e.duration > 0 ? e.duration : null;
      m.thumbnail = e.type === "image" ? source : thumb;
      m.preview = e.type === "video" ? source : "";
      return m;
    });
    return analysis(
      link,
      { id, username: new URL(link.url).pathname.split("/")[1].slice(1), title: post.title || "" },
      media,
      true,
    );
  }
  function byId(id) {
    const a = cache.get(id);
    if (!a || Date.now() - a.media[0].detail._bmz_source_at >= 3600000)
      throw fail("analysis_expired", "hasil analyze sudah kedaluwarsa.", "analyze ulang.");
    return a;
  }
  async function sourceFor(media, job, refresh = false, signal) {
    if (job.platform === "tiktok" && !media.detail._bmz_browser && !media.detail._bmz_photo)
      return media;
    const revision = await ctx.accounts?.sessionRevision?.(job.platform);
    const sessionChanged =
      "_bmz_source_session" in media.detail && media.detail._bmz_source_session !== revision;
    if (
      !refresh &&
      !sessionChanged &&
      (!media.detail._bmz_source_at ||
        Date.now() - media.detail._bmz_source_at < media.detail._bmz_source_ttl)
    )
      return media;
    const a = await analyze(job.analysis?.url || job.url, { refresh: true, signal });
    const current = a.media.find(
      (m) =>
        m.id === media.id &&
        m.index === media.index &&
        m.type === media.type &&
        (!media.detail._bmz_media_key || m.detail._bmz_media_key === media.detail._bmz_media_key),
    );
    if (!current)
      throw fail(
        "media_changed",
        "daftar media postingan telah berubah.",
        "buka kartu atau analyze ulang.",
      );
    return current;
  }
  async function download(media, options = {}, job, hooks = {}) {
    if (job.platform === "tiktok" && ctx.tiktokRouter?.snapshot().gate)
      throw fail("tiktok_paused", "TikTok dijeda; pulihkan akses sebelum melanjutkan.");
    try {
      return await downloadLocal(media, options, job, hooks);
    } catch (e) {
      if (job.platform !== "tiktok" || !ctx.tiktokRouter) throw e;
      if (
        ["challenge_required", "login_required", "session_expired", "rate_limit"].includes(e.code)
      ) {
        await ctx.tiktokRouter.hold({ code: e.code, retryAfterMs: e.retryAfterMs });
        throw e;
      }
      if (
        media.engine === "apify" ||
        hooks.signal?.aborted ||
        !["http_forbidden", "network", "extractor_timeout"].includes(e.code) ||
        job.fallbackMediaIds?.includes(media.id)
      )
        throw e;
      job.fallbackMediaIds = [...(job.fallbackMediaIds || []), media.id];
      hooks.onFallback?.(media.id);
      const next = await ctx.tiktokRouter.refreshMedia(job, media, {
        signal: hooks.signal,
        forceApi: true,
      });
      job.sourceRef = {
        kind: "apify",
        runId: next.detail.runId,
        postId: next.detail.postId,
        keyHash: next.detail.keyHash,
      };
      hooks.onSource?.(job.sourceRef);
      job.analysis.media = job.analysis.media.map((m) => (m.id === media.id ? next : m));
      ctx.transfers?.save();
      return downloadLocal(next, options, job, hooks);
    }
  }
  async function downloadLocal(media, options = {}, job, hooks = {}) {
    if (media.engine === "apify")
      return ctx.publicScraper.mediaDownload(media, options, job, hooks);
    options = {
      format: "best",
      audio: "video",
      template: "{platform}_{author}_{postid}_{index}",
      formats: {},
      ...options,
    };
    if (!["video", "mp3", "m4a"].includes(options.audio))
      throw fail("invalid_options", "output audio tidak valid.");
    const directory = path.resolve(job.temp);
    fs.mkdirSync(directory, { recursive: true });
    if (fs.lstatSync(directory).isSymbolicLink())
      throw fail("invalid_path", "folder job tidak valid.");
    const directSource =
      (media.engine === "yt-dlp" &&
        !(job.platform === "tiktok" && !media.detail._bmz_browser && !media.detail._bmz_photo)) ||
      (job.platform === "tiktok" && media.type === "image" && media.detail._bmz_photo);
    let source = directSource ? await sourceFor(media, job, false, hooks.signal) : media;
    const execute = async (m) => {
      if (m.type === "image" && options.audio !== "video")
        throw fail("no_audio", "gambar tidak memiliki audio.", "pilih output original.");
      const stem = filename(
        options.template,
        job.analysis?.post || {
          platform: job.platform,
          postId: new URL(job.url).pathname.split("/").filter(Boolean).at(-1),
          author: job.author || "",
          title: job.title || "",
        },
        m.index,
      );
      const photoSource = job.platform === "tiktok" && m.type === "image" && m.detail._bmz_photo,
        tool = photoSource ? "yt-dlp" : m.engine;
      let args = base(tool, job.platform);
      const requested = options.formats[m.id] || options.format;
      if (requested !== "best" && !m.formats.some((f) => f.id === requested))
        throw fail("invalid_format", "format tidak tersedia untuk item ini.");
      if (tool === "yt-dlp") {
        const reextract =
          job.platform === "tiktok" && !m.detail._bmz_browser && !m.detail._bmz_photo;
        const info = path.join(directory, "source.info.json");
        if (!reextract) fs.writeFileSync(info, JSON.stringify(clean(structuredClone(m.detail))));
        let selection = requested === "best" ? "bv*+ba/b" : requested;
        const chosen = m.formats.find((f) => f.id === requested);
        if (chosen?.audioCodec === "none" && chosen.videoCodec !== "none")
          selection = requested + "+ba/" + requested;
        if (options.audio !== "video") selection = "ba/b";
        if (m.type === "image" && (photoSource || m.detail._bmz_browser)) selection = "best";
        if (job.platform === "tiktok" && m.type === "video") {
          const decision = path.join(directory, "selection.json");
          let saved;
          try {
            saved = JSON.parse(fs.readFileSync(decision, "utf8"));
          } catch {
            /* A missing prior decision uses the validated current selection. */
          }
          const choice = choose(
            m.detail,
            requested,
            options.audio !== "video",
            saved?.requested === requested && saved.audio === options.audio
              ? saved.formatId
              : undefined,
          );
          fs.writeFileSync(
            decision,
            JSON.stringify({
              ...choice,
              mediaId: m.id,
              platform: job.platform,
              extractor: m.engine,
              requested,
              audio: options.audio,
            }),
          );
          selection = choice.selector;
        }
        args.push(
          "--continue",
          "--newline",
          "--progress",
          "--progress-template",
          "download:BMZ:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
          "--print",
          "after_move:BMZ_FILE:%(filepath)s",
          "--ffmpeg-location",
          config.executable("ffmpeg"),
          "--windows-filenames",
          "--merge-output-format",
          "mp4/mkv",
          "-f",
          selection,
          "-o",
          path.join(directory, stem + ".%(ext)s"),
        );
        if (options.audio !== "video")
          args.push("-x", "--audio-format", options.audio, "--audio-quality", "0");
        args.push(
          ...(reextract ? ["--", job.analysis?.url || job.url] : ["--load-info-json", info]),
        );
      } else {
        if (requested !== "best")
          throw fail("invalid_format", "media gallery hanya memiliki sumber original.");
        const progressConfig = path.join(directory, "gallery-config.json");
        fs.writeFileSync(
          progressConfig,
          JSON.stringify({
            output: {
              mode: {
                start: "",
                success: "",
                skip: "",
                "progress-total": "\rBMZG:{3}|{1}|{0}|{2}\n",
                progress: "\rBMZG:0|{1}|{0}|0\n",
              },
            },
          }),
        );
        args.push(
          "--windows-filenames",
          "-D",
          directory,
          "-f",
          stem + ".{extension}",
          "--range",
          String(m.index),
          "--config-json",
          progressConfig,
          "--",
          job.analysis?.url || job.url,
        );
      }
      const r = await run(
        tool,
        job.platform,
        args,
        {
          signal: hooks.signal,
          timeout: Number(config.get("BMZ_DOWNLOAD_TIMEOUT", 21600)) * 1000,
          allowEmptySession: false,
          onLine: (line) => {
            if (/^(BMZ:|BMZG:)/.test(line)) hooks.onProgress?.(line);
          },
        },
        {},
      );
      if (hooks.signal?.aborted || job.stop)
        throw fail("stopped", "download dihentikan.", "resume untuk melanjutkan.");
      if (r.code) throw classify(job.platform, r.stderr);
      const reported =
        tool === "yt-dlp"
          ? [
              ...new Set(
                (r.stdout || "")
                  .split(/\r?\n/)
                  .filter((line) => line.startsWith("BMZ_FILE:"))
                  .map((line) => path.resolve(line.slice(9).trim())),
              ),
            ]
          : [];
      for (const file of reported) {
        if (
          path.dirname(file) !== directory ||
          !fs.existsSync(file) ||
          fs.lstatSync(file).isSymbolicLink()
        )
          throw fail("invalid_path", "extractor melaporkan file di luar folder media.");
      }
      let files = reported.length
        ? reported
        : fs
            .readdirSync(directory, { withFileTypes: true })
            .filter((e) => e.isFile() && !/\.(json|part|ytdl)$/.test(e.name))
            .map((e) => path.join(directory, e.name));
      if (!files.length) throw fail("no_media", "extractor tidak menghasilkan file.");
      if (tool === "gallery-dl" && options.audio !== "video") {
        const converted = path.join(directory, stem + "." + options.audio),
          source =
            files.find((f) => f === path.join(directory, stem + "." + m.detail.extension)) ||
            files[0];
        if (source !== converted) {
          const r = await ctx.run(
            config.executable("ffmpeg"),
            [
              "-y",
              "-i",
              source,
              "-vn",
              "-c:a",
              options.audio === "mp3" ? "libmp3lame" : "aac",
              "-b:a",
              "320k",
              converted,
            ],
            { signal: hooks.signal, timeout: 7200000 },
          );
          if (r.code) throw fail("conversion_failed", "FFmpeg gagal mengonversi audio.");
        }
        files = [converted];
      }
      if (job.source === "DOWNLOADER" && options.audio === "video")
        files = await normalizeOutput(ctx, files, m.type, hooks.signal);
      return files;
    };
    try {
      return await execute(source);
    } catch (e) {
      if (!directSource || !EXPIRED.has(e.code) || hooks.signal?.aborted) throw e;
      try {
        source = await sourceFor(source, job, true, hooks.signal);
        return await execute(source);
      } catch (retry) {
        retry.automaticRetry = false;
        throw retry;
      }
    }
  }
  async function check() {
    const entries = await Promise.all(
      ["yt-dlp", "gallery-dl", "ffmpeg", "ffprobe"].map(async (tool) => {
        let r;
        try {
          r = await ctx.run(
            config.executable(tool),
            [tool.startsWith("ff") ? "-version" : "--version"],
            { timeout: 15000 },
          );
        } catch {
          /* Diagnostics report a missing executable as unavailable. */
        }
        const version =
          (r?.stdout || "").match(
            /^(?:(?:ffmpeg|ffprobe)\s+version\s+)?([0-9][A-Za-z0-9_.+@-]*)/i,
          )?.[1] || "";
        return [
          tool,
          {
            available: r?.code === 0,
            version,
            install: "jalankan npm run check atau konfigurasi executable di .env",
          },
        ];
      }),
    );
    dependencies = Object.fromEntries(entries);
    let targets;
    try {
      targets = await ctx.run(
        config.executable("yt-dlp"),
        ["--ignore-config", "--list-impersonate-targets"],
        { timeout: 15000 },
      );
    } catch {
      /* Optional impersonation is reported as unavailable. */
    }
    const chrome =
      targets?.code === 0 &&
      (targets.stdout || "")
        .split(/\r?\n/)
        .some((s) => /^\s*chrome/i.test(s) && !/unavailable/i.test(s));
    dependencies.impersonation = {
      available: chrome,
      version: chrome ? "chrome" : "",
      install: "jalankan npm run check atau pasang yt-dlp[default,curl-cffi]",
    };
    return dependencies;
  }
  const diagnostics = () => ({
    ytDlp: dependencies["yt-dlp"],
    galleryDl: dependencies["gallery-dl"],
    ffmpeg: dependencies.ffmpeg,
    impersonation: dependencies.impersonation,
    compatibility,
  });
  const health = () => ({
    application: "bmz downlod",
    status: "ok",
    dependencies,
    cookies: ctx.accounts?.cookieStatus?.() || {},
    updating: false,
    updateMessage: "",
  });
  const update = () => {
    throw fail(
      "controlled_update_required",
      "update extractor dilakukan lewat npm run update-extractor.",
      "hentikan aplikasi lalu jalankan utility tersebut; kandidat diuji sebelum digunakan.",
    );
  };
  function unsafeSavedDiagnostic(diagnostic, rows) {
    return diagnostic.split(/\r?\n/).some((line) => {
      if (!line.trim() || /\[info\]/i.test(line)) return false;
      const m = line.match(
        /\[twitter\]\[warning\] (?:Media unavailable \(([0-9]+) - '.*'\)|'.*' \(([0-9]+)\)|u([0-9]+): '.*')$/i,
      );
      if (!m) return true;
      return !rows.some((row) => {
        const n = row.at(-1);
        return m[3]
          ? /^\d+$/.test(String(n?.tweet_id)) &&
              ["author", "source_user", "user"].some((k) => String(n?.[k]?.id) === m[3])
          : String(n?.tweet_id) === (m[1] || m[2]);
      });
    });
  }
  async function bookmarks(platform, url, offset = 0, limit = 50) {
    if (!["instagram", "x", "tiktok"].includes(platform))
      throw fail("invalid_platform", "platform tidak didukung.");
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 0 ||
      limit > 500
    )
      throw fail("invalid_range", "rentang bookmark tidak valid.");
    const u = validate(url);
    if (
      (platform === "instagram" && !u.hostname.includes("instagram")) ||
      (platform === "x" &&
        !["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(u.hostname)) ||
      (platform === "tiktok" && !u.hostname.endsWith("tiktok.com"))
    )
      throw fail("invalid_url", "tautan bookmark tidak sesuai platform.");
    const imported = await ctx.accounts?.cookieFile(platform),
      browser = config.get(
        platform === "tiktok" ? "BMZ_TIKTOK_BROWSER" : "BMZ_EXTRACTOR_BROWSER",
        config.get("BMZ_EXTRACTOR_BROWSER", ""),
      );
    if (!imported && (!browser || !(await browserAllowed(platform))))
      throw fail("login_required", "sesi aplikasi platform ini sudah dihapus atau belum disimpan.");
    let args = [...base("gallery-dl", platform), "--dump-json"];
    if (limit > 0) args.push("--post-range", `${offset + 1}-${offset + limit}`);
    args.push("-o", "extractor.cookies-update=false");
    if (platform === "x")
      args.push(
        "-o",
        "extractor.twitter.ratelimit=abort",
        "-o",
        "extractor.twitter.previews=true",
        ...(limit === 0 ? ["-o", "extractor.twitter.text-tweets=true"] : []),
      );
    if (platform === "tiktok") args.push("-o", `extractor.tiktok.tiktok-range=1-${offset + limit}`);
    const attempt = { session: !!imported || platform !== "tiktok" };
    if (attempt.session)
      args.push(...(imported ? ["--cookies", imported] : ["--cookies-from-browser", browser]));
    args.push("--", platform === "tiktok" && !url.endsWith("/saved") ? url + "/saved" : url);
    const r = await run(
      "gallery-dl",
      platform,
      args,
      {
        timeout:
          (limit === 0
            ? Math.min(120, Number(config.get("BMZ_BOOKMARK_TIMEOUT", 180)))
            : Number(config.get("BMZ_BOOKMARK_TIMEOUT", 180))) * 1000,
      },
      attempt,
    );
    const rows = parse(r, platform);
    if (!Array.isArray(rows))
      throw fail("bookmark_metadata_invalid", "hasil bookmark tidak dapat dibaca.");
    for (const row of rows)
      if (row[0] === -1) throw classify(platform, `${row[1]?.error} ${row[1]?.message}`);
    if (
      (platform === "x" && limit === 0 && unsafeSavedDiagnostic(r.stderr || "", rows)) ||
      (limit > 0 && !rows.length && r.stderr?.trim())
    )
      throw classify(platform, r.stderr);
    return rows;
  }
  async function route(req, res, url) {
    const p = url.pathname.replace(/^\/api/, "");
    let result;
    if (req.method === "POST" && p === "/analyze") {
      const body = await ctx.body(req);
      result = ctx.publicAnalysis(await analyze(body.url, { refresh: body.refresh === true }));
    } else if (req.method === "GET" && p === "/health") result = health();
    else if (req.method === "GET" && p === "/diagnostics/extractors") result = diagnostics();
    else if (req.method === "POST" && p === "/dependencies/check") result = await check();
    else if (req.method === "POST" && p === "/dependencies/update") result = update();
    else return false;
    ctx.send(res, result);
    return true;
  }
  return {
    normalizeUrl,
    analyze,
    analyzeLocal,
    download,
    browserPost,
    bookmarks,
    cache,
    byId,
    health,
    diagnostics,
    check,
    update,
    route,
    classify,
  };
}
