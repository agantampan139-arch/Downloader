import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { zip } from "./zip.mjs";
import { childEnvironment } from "./child-env.mjs";

export function error(code, message, action = "", status) {
  return Object.assign(new Error(message || code), {
    code,
    action,
    status:
      status || (code === "not_found" ? 404 : ["busy", "invalid_state"].includes(code) ? 409 : 422),
  });
}

export function secureRequest(req) {
  try {
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) return false;
    const host = new URL(`http://${req.headers.host}`);
    if (
      !["127.0.0.1", "localhost", "[::1]"].includes(host.hostname) ||
      host.username ||
      host.password ||
      host.pathname !== "/" ||
      Number(host.port || 80) !== req.socket.localPort
    )
      return false;
    if (req.headers["sec-fetch-site"] === "cross-site") return false;
    if (req.headers.origin) {
      const origin = new URL(req.headers.origin);
      if (
        origin.protocol !== "http:" ||
        !["127.0.0.1", "localhost"].includes(origin.hostname) ||
        Number(origin.port || 80) !== req.socket.localPort ||
        origin.username ||
        origin.password
      )
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function createContext({
  root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  env = process.env,
} = {}) {
  root = fs.realpathSync(root);
  const defaults = {};
  const envFile = path.join(root, ".env");
  if (fs.existsSync(envFile))
    for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
      const match = line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (match && !line.trim().startsWith("#"))
        defaults[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  const get = (key, fallback = "") => env[key] ?? defaults[key] ?? fallback;
  const config = {
    root,
    get,
    data: path.resolve(root, get("BMZ_DATA", "data")),
    output: path.resolve(root, get("BMZ_OUTPUT", "downloads")),
    port: Number(get("BMZ_PORT", "8765")),
  };
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535)
    throw error("invalid_config", "BMZ_PORT tidak valid.");
  config.executable = (tool) => {
    const key = {
      "yt-dlp": "YTDLP",
      "gallery-dl": "GALLERYDL",
      ffmpeg: "FFMPEG",
      ffprobe: "FFPROBE",
      node: "NODE",
    }[tool];
    const configured = get(`BMZ_${key}`);
    if (configured)
      return path.isAbsolute(configured)
        ? configured
        : configured.includes("/") || configured.includes("\\")
          ? path.resolve(root, configured)
          : configured;
    if (tool === "node") return process.execPath;
    const exe = process.platform === "win32" ? ".exe" : "";
    const candidates =
      tool === "yt-dlp"
        ? [path.join(root, "tools", tool + exe)]
        : tool.startsWith("ff")
          ? [path.join(root, "tools/ffmpeg/bin", tool + exe)]
          : [];
    if (tool.startsWith("ff")) {
      const base = path.join(root, "tools/ffmpeg");
      if (fs.existsSync(base)) {
        const nested = fs
          .readdirSync(base, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile() && e.name === tool + exe);
        for (const entry of nested) candidates.push(path.join(entry.parentPath, entry.name));
      }
    }
    candidates.push(
      path.join(root, ".venv", process.platform === "win32" ? "Scripts" : "bin", tool + exe),
    );
    return candidates.find((p) => fs.existsSync(p)) || tool;
  };
  function readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch (e) {
      if (e.code === "ENOENT") return structuredClone(fallback);
      throw error(
        "storage_invalid",
        "data lokal tidak dapat dibaca.",
        "pulihkan file valid dari backup; jangan mengosongkan data.",
      );
    }
  }
  function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(value, null, 2), {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      fs.renameSync(temp, file);
    } catch {
      try {
        fs.unlinkSync(temp);
      } catch {
        /* Preserve the original storage error if temp cleanup fails. */
      }
      throw error(
        "storage_failed",
        "penyimpanan data lokal gagal.",
        "periksa izin folder dan ruang disk.",
        500,
      );
    }
  }
  function safePath(base, file) {
    base = path.resolve(base);
    file = path.resolve(file);
    if (file !== base && !file.startsWith(base + path.sep))
      throw error("invalid_path", "path di luar folder aplikasi.");
    for (let cursor = file; ; cursor = path.dirname(cursor)) {
      try {
        if (fs.lstatSync(cursor).isSymbolicLink())
          throw error("invalid_path", "symlink/junction tidak diizinkan.");
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      if (cursor === path.dirname(cursor)) break;
    }
    return file;
  }
  function send(res, value, status = 200) {
    if (res.destroyed || res.writableEnded) return;
    const text = JSON.stringify(value);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(text),
      "Cache-Control": "no-store",
    });
    res.end(text);
  }
  async function bytes(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit)
        throw error("invalid_input", "ukuran unggahan terlalu besar.", "periksa ukuran file.", 413);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }
  async function body(req) {
    if (req.bmzBody !== undefined) return req.bmzBody;
    const raw = await bytes(req, 4 * 1024 * 1024);
    try {
      const data = raw.length ? JSON.parse(raw.toString("utf8")) : {};
      if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
      req.bmzBody = data;
      return data;
    } catch {
      throw error("invalid_input", "input JSON tidak valid.", "periksa nilai input.", 400);
    }
  }
  async function multipart(req) {
    const match = req.headers["content-type"]?.match(
      /^multipart\/form-data\s*;\s*boundary=(?:"([^"\r\n]+)"|([^;\s\r\n]+))/i,
    );
    const boundary = match?.[1] || match?.[2];
    if (!boundary || boundary.length > 200)
      throw error("invalid_input", "format unggahan tidak valid.", "gunakan form-data.", 400);
    const raw = await bytes(req, 65 * 1024 * 1024),
      marker = Buffer.from(`--${boundary}`),
      fields = {};
    let file;
    let pos = raw.indexOf(marker);
    if (pos !== 0) throw error("invalid_input", "form-data tidak valid.");
    while (pos >= 0) {
      const start = pos + marker.length;
      if (raw.subarray(start, start + 2).equals(Buffer.from("--"))) break;
      if (!raw.subarray(start, start + 2).equals(Buffer.from("\r\n")))
        throw error("invalid_input", "form-data tidak valid.");
      const headEnd = raw.indexOf(Buffer.from("\r\n\r\n"), start);
      const next = raw.indexOf(Buffer.from(`\r\n--${boundary}`), headEnd + 4);
      if (headEnd < 0 || headEnd - start > 8192 || next < 0)
        throw error("invalid_input", "form-data tidak lengkap.");
      const header = raw.subarray(start + 2, headEnd).toString("utf8"),
        name = header.match(/\bname="([^"\r\n]+)"/i)?.[1];
      const filename = header.match(/\bfilename="([^"\r\n]*)"/i)?.[1],
        data = raw.subarray(headEnd + 4, next);
      if (filename !== undefined) {
        if (file || name !== "file") throw error("invalid_input", "pilih satu file.");
        file = {
          data,
          filename: path.basename(filename),
          contentType:
            header.match(/content-type:\s*([^\r\n]+)/i)?.[1] || "application/octet-stream",
        };
      } else if (name) {
        if (data.length > 65536) throw error("invalid_input", "field terlalu besar.");
        fields[name] = data.toString("utf8");
      }
      pos = next + 2;
    }
    if (!file) throw error("invalid_input", "file diperlukan.");
    return { file, fields };
  }
  const children = new Set();
  function stopChild(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === "win32") {
      const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
        env: childEnvironment(process.env),
        windowsHide: true,
        stdio: "ignore",
      });
      killer.on("error", () => child.kill());
    } else child.kill("SIGTERM");
  }
  async function run(executable, args = [], options = {}) {
    const { signal, timeout = 60000, onLine, input, maxOutput = 64 * 1024 * 1024 } = options;
    if (signal?.aborted) throw error("canceled", "operasi dibatalkan.");
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(executable, args.map(String), {
          cwd: options.cwd || root,
          env: childEnvironment(process.env, env, options.env),
          windowsHide: true,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch {
        reject(error("dependency_missing", "utility tidak dapat dijalankan."));
        return;
      }
      children.add(child);
      let stdout = "",
        stderr = "",
        total = 0,
        problem = null;
      const decoders = [new StringDecoder("utf8"), new StringDecoder("utf8")],
        lines = ["", ""];
      const abort = () => {
        problem = error("canceled", "operasi dibatalkan.");
        stopChild(child);
      };
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => {
        problem = error("extractor_timeout", "utility melewati batas waktu.");
        stopChild(child);
      }, timeout);
      timer.unref();
      const consume = (chunk, index) => {
        total += chunk.length;
        if (total > maxOutput) {
          problem = error("extractor_output_limit", "respons utility terlalu besar.");
          stopChild(child);
          return;
        }
        const text = decoders[index].write(chunk);
        if (index === 0) stdout += text;
        else stderr = (stderr + text).slice(-65536);
        lines[index] += text;
        const split = lines[index].split(/[\r\n]+/);
        lines[index] = split.pop();
        if (onLine)
          for (const line of split) {
            try {
              onLine(line);
            } catch {
              problem = error("download_failed", "gagal memproses progress.");
              stopChild(child);
            }
          }
      };
      child.stdout.on("data", (chunk) => consume(chunk, 0));
      child.stderr.on("data", (chunk) => consume(chunk, 1));
      child.on("error", () => {
        problem = error(
          "dependency_missing",
          "utility tidak ditemukan atau tidak bisa dijalankan.",
          "periksa path utility di .env.",
        );
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        children.delete(child);
        if (problem) reject(problem);
        else resolve({ code, stdout, stderr });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input === undefined ? undefined : input);
    });
  }
  async function file(
    req,
    res,
    filePath,
    {
      name = path.basename(filePath),
      type = "application/octet-stream",
      inline = false,
      onComplete,
      onFailure,
    } = {},
  ) {
    let succeeded = false;
    try {
      const info = fs.lstatSync(filePath);
      if (!info.isFile() || info.isSymbolicLink()) throw error("not_found", "file tidak tersedia.");
      const disposition = `${inline ? "inline" : "attachment"}; filename="${name.replace(/[^\x20-\x7e]|["\\\r\n]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;
      res.setHeader("Content-Type", type);
      res.setHeader("Content-Length", info.size);
      res.setHeader("Content-Disposition", disposition);
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      await pipeline(fs.createReadStream(filePath), res);
      if (res.writableFinished) {
        succeeded = true;
        await onComplete?.();
      }
    } catch (e) {
      if (!succeeded) await onFailure?.(e);
      throw e;
    }
  }
  function publicAnalysis(analysis) {
    if (!analysis) return analysis;
    const { success, jobId, post, postType } = analysis;
    return {
      success,
      jobId,
      post,
      ...(postType ? { postType } : {}),
      media: (analysis.media || []).map((m) => ({
        id: m.id,
        type: m.type,
        thumbnail: m.thumbnail || "",
        width: m.width ?? null,
        height: m.height ?? null,
        duration: m.duration ?? null,
        formats: m.formats || [],
        preview:
          m.preview || (m.type === "video" && m.detail?._bmz_browser ? m.detail.url || "" : ""),
      })),
    };
  }
  return {
    config,
    error,
    readJson,
    writeJson,
    safePath,
    send,
    body,
    multipart,
    run,
    file,
    publicAnalysis,
    zip,
    events: new EventEmitter(),
    children,
    stopChild,
  };
}
