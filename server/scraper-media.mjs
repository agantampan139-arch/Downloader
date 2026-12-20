import https from "node:https";
import dns from "node:dns/promises";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { publicAddress } from "./profiles.mjs";
export function previewContentType(value, type) {
  const mime = String(value || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const allowed =
    type === "image"
      ? ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/heic"]
      : ["video/mp4", "video/webm", "video/quicktime", "video/x-matroska"];
  if (mime === "application/octet-stream") return type === "image" ? "image/jpeg" : "video/mp4";
  if (!allowed.includes(mime))
    throw Object.assign(new Error("Respons preview bukan media yang didukung."), {
      code: "invalid_media_type",
      status: 422,
    });
  return mime;
}

export function safeMediaUrl(value) {
  const url = new URL(value);
  const roots = [
    "cdninstagram.com",
    "fbcdn.net",
    "twimg.com",
    "tiktok.com",
    "tiktokcdn.com",
    "tiktokcdn-us.com",
    "tiktokcdn-eu.com",
    "tiktokv.com",
    "tiktokv.us",
    "byteoversea.com",
    "ibytedtos.com",
    "ibyteimg.com",
    "byteimg.com",
    "byteimgcdn.com",
    "muscdn.com",
  ];
  const apify =
    url.hostname === "api.apify.com" &&
    /^\/v2\/key-value-stores\/[A-Za-z0-9]+\/records\/.+/.test(url.pathname);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    (!apify && !roots.some((r) => url.hostname === r || url.hostname.endsWith("." + r)))
  )
    throw Error("Unsupported media URL");
  url.searchParams.delete("token");
  url.hash = "";
  return url.href;
}
export async function fetchMedia(ctx, value, token, signal, range) {
  let url = new URL(safeMediaUrl(value));
  if (ctx.scraperMediaFetch) return ctx.scraperMediaFetch(url.href, token, signal, range);
  for (let redirects = 0; redirects < 5; redirects++) {
    url = new URL(safeMediaUrl(url.href));
    const addresses = await dns.lookup(url.hostname, { all: true });
    if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
      throw ctx.error("invalid_media_url", "Alamat media tidak publik.");
    const headers = { Accept: "image/*,video/*,application/octet-stream" };
    if (url.hostname === "api.apify.com") headers.Authorization = `Bearer ${token}`;
    if (range && /^bytes=\d*-\d*$/.test(range)) headers.Range = range;
    const response = await new Promise((resolve, reject) => {
      const req = https.get(
        url,
        {
          headers,
          signal,
          lookup: (_host, options, callback) =>
            options.all
              ? callback(null, [addresses[0]])
              : callback(null, addresses[0].address, addresses[0].family),
        },
        resolve,
      );
      req.setTimeout(30000, () => req.destroy(Error("Media timeout")));
      req.on("error", () =>
        reject(
          ctx.error(
            "media_unavailable",
            "Media tidak dapat diakses. Coba ulang scraping untuk URL yang kedaluwarsa.",
          ),
        ),
      );
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
      const next = new URL(response.headers.location, url);
      response.resume();
      url = next;
      continue;
    }
    if (![200, 206].includes(response.statusCode)) {
      response.resume();
      throw ctx.error(
        "media_unavailable",
        `Media gagal diakses (HTTP ${response.statusCode}). Jalankan ulang scraping bila URL kedaluwarsa.`,
      );
    }
    return response;
  }
  throw ctx.error("media_unavailable", "Redirect media terlalu banyak.");
}
export async function saveMedia(ctx, url, token, file, signal, onProgress) {
  const response = await fetchMedia(ctx, url, token, signal);
  const max = 1024 * 1024 * 1024,
    expected = Number(response.headers["content-length"]) || 0;
  let size = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > max) return callback(ctx.error("media_too_large", "Media melampaui batas 1 GB."));
      if (expected) onProgress?.(Math.min(99, (size / expected) * 100));
      callback(null, chunk);
    },
  });
  await pipeline(response, meter, fs.createWriteStream(file), { signal });
  if (!size || (expected && size !== expected))
    throw ctx.error("media_unavailable", "Unduhan media tidak lengkap.");
}
