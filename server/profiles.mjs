import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export function publicAddress(address) {
  let ip = address.toLowerCase();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  return net.isIP(ip) === 6 && ip !== "::" && ip !== "::1" && !/^(fc|fd|fe[89ab]|ff)/.test(ip);
}

export function createProfiles(ctx) {
  const directory = path.join(ctx.config.data, "profile"),
    staged = new Map();
  let warning = "";
  const invalid = (message) =>
    ctx.error("invalid_profile", message, "periksa pilihan profil lalu coba kembali.");
  function file(source) {
    if (typeof source !== "string" || !/^[0-9a-f-]{36}\.(jpg|png|webp|gif|mp4|webm)$/.test(source))
      throw invalid("media reference tidak valid.");
    for (const folder of ["avatar", "banner", "staging"]) {
      const target = path.join(directory, folder, source);
      if (
        fs.existsSync(target) &&
        fs.lstatSync(target).isFile() &&
        !fs.lstatSync(target).isSymbolicLink()
      )
        return ctx.safePath(directory, target);
    }
    throw invalid("media profil tidak ditemukan. pilih file kembali.");
  }
  function validate(value) {
    if (!value || typeof value.username !== "string") throw invalid("username tidak boleh kosong.");
    const username = value.username.trim().replace(/^@/, "").trim();
    if (
      !username ||
      username.length > 80 ||
      [...username].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    )
      throw invalid("username harus berisi 1–80 karakter.");
    for (const kind of ["avatar", "banner"]) {
      const m = value[kind];
      if (m == null) continue;
      file(m.source);
      if (
        !["local", "url"].includes(m.sourceType) ||
        !["image", "gif", "video"].includes(m.mediaType) ||
        (kind === "avatar" && m.mediaType !== "image") ||
        !Number.isInteger(m.width) ||
        !Number.isInteger(m.height) ||
        m.width < 1 ||
        m.height < 1 ||
        !Number.isFinite(m.scale) ||
        m.scale < 1 ||
        m.scale > 5 ||
        !Number.isFinite(m.positionX) ||
        m.positionX < 0 ||
        m.positionX > 1 ||
        !Number.isFinite(m.positionY) ||
        m.positionY < 0 ||
        m.positionY > 1 ||
        !Number.isFinite(m.ratio) ||
        m.ratio < 1 ||
        m.ratio > 6 ||
        !["1:1", "16:9", "3:1", "4:1", "Free"].includes(m.aspectRatio) ||
        (kind === "avatar" && (m.aspectRatio !== "1:1" || m.ratio !== 1))
      )
        throw invalid("crop metadata tidak valid.");
      const expected = { "1:1": 1, "16:9": 16 / 9, "3:1": 3, "4:1": 4, Free: m.ratio }[
        m.aspectRatio
      ];
      if (Math.abs(expected - m.ratio) > 0.0001) throw invalid("aspect ratio tidak sesuai crop.");
    }
    return { username, avatar: value.avatar ?? null, banner: value.banner ?? null };
  }
  function read() {
    if (!fs.existsSync(path.join(directory, "profile.json")))
      return { profile: { username: "bmz", avatar: null, banner: null }, warning };
    try {
      return {
        profile: validate(ctx.readJson(path.join(directory, "profile.json"), null)),
        warning,
      };
    } catch {
      warning =
        "profile config corrupt atau media hilang. profil bawaan ditampilkan; edit dan Save untuk memulihkan.";
      return { profile: { username: "bmz", avatar: null, banner: null }, warning };
    }
  }
  function save(value) {
    const profile = validate(value),
      previous = read().profile;
    // Validate every reference before moving either file.
    for (const kind of ["avatar", "banner"]) {
      const m = profile[kind];
      if (!m) continue;
      const original = staged.get(m.source) || previous[kind];
      if (
        !original ||
        ["source", "width", "height", "mediaType", "sourceType"].some((k) => original[k] !== m[k])
      )
        throw invalid("media reference tidak valid; pilih media kembali.");
    }
    for (const kind of ["avatar", "banner"]) {
      const m = profile[kind];
      if (!m) continue;
      const source = file(m.source),
        target = path.join(directory, kind, m.source);
      if (source !== target) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.renameSync(source, target);
      }
    }
    ctx.writeJson(path.join(directory, "profile.json"), profile);
    for (const kind of ["avatar", "banner"]) if (profile[kind]) staged.delete(profile[kind].source);
    warning = "";
    return profile;
  }
  async function stage(kind, data, sourceType = "local") {
    if (!["avatar", "banner"].includes(kind)) throw invalid("jenis media tidak valid.");
    if (
      !Buffer.isBuffer(data) ||
      !data.length ||
      data.length > (kind === "avatar" ? 16 : 64) * 1024 * 1024
    )
      throw invalid("media kosong atau terlalu besar. avatar maksimal 16MB; banner maksimal 64MB.");
    fs.mkdirSync(path.join(directory, "staging"), { recursive: true });
    const temp = path.join(directory, "staging", `upload-${randomUUID()}.part`);
    fs.writeFileSync(temp, data, { flag: "wx" });
    try {
      const probe = await ctx.run(
        ctx.config.executable("ffprobe"),
        [
          "-v",
          "error",
          "-protocol_whitelist",
          "file,pipe",
          "-show_streams",
          "-show_format",
          "-of",
          "json",
          temp,
        ],
        { timeout: 20000 },
      );
      if (probe.code !== 0) throw invalid("media gagal decode atau file corrupt.");
      const parsed = JSON.parse(probe.stdout),
        stream = parsed.streams?.find((s) => s.codec_type === "video");
      if (!stream) throw invalid("URL/file tidak berisi gambar atau video.");
      const format = parsed.format?.format_name || "",
        codec = stream.codec_name;
      const ext =
        format === "gif"
          ? "gif"
          : format.includes("image2") || format.endsWith("_pipe")
            ? { mjpeg: "jpg", png: "png", webp: "webp" }[codec] || ""
            : format.includes("mp4")
              ? "mp4"
              : format.includes("webm") && ["vp8", "vp9", "av1"].includes(codec)
                ? "webm"
                : "";
      if (!ext || (kind === "avatar" && ["gif", "mp4", "webm"].includes(ext)))
        throw invalid(
          "format unsupported. avatar: JPG/PNG/WEBP; banner: JPG/PNG/WEBP/GIF/MP4/WEBM.",
        );
      let { width, height } = stream;
      if (stream.side_data_list?.some((s) => Math.abs(s.rotation) % 180 === 90))
        [width, height] = [height, width];
      if (
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width < 1 ||
        height < 1 ||
        width * height > 50000000
      )
        throw invalid("dimensi media tidak valid atau terlalu besar (maksimal 50 megapixel).");
      const decode = await ctx.run(
        ctx.config.executable("ffmpeg"),
        [
          "-v",
          "error",
          "-protocol_whitelist",
          "file,pipe",
          "-i",
          temp,
          "-map",
          "0:v:0",
          "-frames:v",
          "1",
          "-f",
          "null",
          "-",
        ],
        { timeout: 20000 },
      );
      if (decode.code !== 0) throw invalid("media gagal decode atau file corrupt.");
      const source = `${randomUUID()}.${ext}`;
      fs.renameSync(temp, path.join(directory, "staging", source));
      const media = {
        source,
        sourceType,
        mediaType: ext === "gif" ? "gif" : ["mp4", "webm"].includes(ext) ? "video" : "image",
        width,
        height,
        scale: 1,
        positionX: 0.5,
        positionY: 0.5,
        aspectRatio: kind === "avatar" ? "1:1" : "3:1",
        ratio: kind === "avatar" ? 1 : 3,
      };
      staged.set(source, media);
      return media;
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  async function stageUrl(kind, value) {
    if (typeof value !== "string" || value.length > 4096)
      throw invalid("Image URL tidak valid; gunakan HTTP/HTTPS publik.");
    let url;
    try {
      url = new URL(value.trim());
    } catch {
      throw invalid("Image URL tidak valid.");
    }
    for (let redirects = 0; redirects < 5; redirects++) {
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        (url.port && !["80", "443"].includes(url.port))
      )
        throw invalid("Image URL tidak valid; gunakan HTTP/HTTPS publik.");
      const hostname = url.hostname.replace(/^\[|\]$/g, "");
      const addresses = await dns.lookup(hostname, { all: true });
      if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
        throw invalid("Image URL harus memakai server publik.");
      // Pin the validated address to this connection, including every redirect.
      const result = await new Promise((resolve, reject) => {
        const request = (url.protocol === "https:" ? https : http).get(
          url,
          {
            headers: { Accept: "image/*,video/*" },
            lookup: (_host, options, callback) =>
              options.all
                ? callback(null, [addresses[0]])
                : callback(null, addresses[0].address, addresses[0].family),
          },
          (response) => {
            if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
              response.resume();
              resolve({ location: response.headers.location });
              return;
            }
            if (response.statusCode !== 200) {
              response.resume();
              reject(invalid(`media remote gagal diakses (HTTP ${response.statusCode}).`));
              return;
            }
            const chunks = [];
            let size = 0;
            response.on("data", (chunk) => {
              size += chunk.length;
              if (size > (kind === "avatar" ? 16 : 64) * 1024 * 1024)
                response.destroy(invalid("media terlalu besar."));
              else chunks.push(chunk);
            });
            response.on("end", () => resolve({ data: Buffer.concat(chunks) }));
            response.on("error", reject);
          },
        );
        request.setTimeout(10000, () => request.destroy(invalid("media remote timeout.")));
        const deadline = setTimeout(
          () => request.destroy(invalid("media terlalu lama dimuat.")),
          45000,
        );
        deadline.unref();
        request.on("close", () => clearTimeout(deadline));
        request.on("error", reject);
      });
      if (result.data) return stage(kind, result.data, "url");
      if (!result.location) throw invalid("redirect media tidak valid.");
      url = new URL(result.location, url);
    }
    throw invalid("terlalu banyak redirect media.");
  }
  function storage() {
    let size = 0;
    function walk(dir) {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        const target = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(target);
        else if (entry.isFile()) size += fs.statSync(target).size;
      }
    }
    walk(directory);
    return {
      profileDirectory: directory,
      profileBytes: size,
      sessionDirectory: path.join(ctx.config.data, "cookies"),
      secureStorage: "Windows DPAPI / CurrentUser",
      avatarLimitMB: 16,
      bannerLimitMB: 64,
    };
  }
  async function route(req, res, url) {
    const p = url.pathname,
      m = req.method;
    if (p === "/api/profile" && m === "GET") ctx.send(res, read());
    else if (p === "/api/profile" && m === "PUT") ctx.send(res, save(await ctx.body(req)));
    else if (p === "/api/profile/storage" && m === "GET") ctx.send(res, storage());
    else {
      const match = p.match(/^\/api\/profile\/media\/([^/]+)(\/url)?$/);
      if (!match) return false;
      const name = decodeURIComponent(match[1]);
      if (m === "POST") {
        if (match[2]) ctx.send(res, await stageUrl(name, (await ctx.body(req)).url));
        else ctx.send(res, await stage(name, (await ctx.multipart(req)).file.data));
      } else if (m === "DELETE") {
        if (staged.delete(name)) fs.rmSync(path.join(directory, "staging", name), { force: true });
        ctx.send(res, { success: true });
      } else if (m === "GET" || m === "HEAD") {
        const ext = path.extname(name).slice(1);
        await ctx.file(req, res, file(name), {
          inline: true,
          type: {
            jpg: "image/jpeg",
            png: "image/png",
            webp: "image/webp",
            gif: "image/gif",
            mp4: "video/mp4",
            webm: "video/webm",
          }[ext],
        });
      } else return false;
    }
    return true;
  }
  return { route, read, save, stage, stageUrl, file, storage };
}
