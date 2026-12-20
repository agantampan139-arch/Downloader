import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const urls = {
  tiktok: "https://www.tiktok.com/@patroxofficial/video/6742501081818877190",
  instagram: "https://www.instagram.com/reel/Chunk8-jurw/",
  x: "https://x.com/captainamerica/status/719944021058060289",
};
const hosts = {
  tiktok: ["tiktok.com", "www.tiktok.com"],
  instagram: ["instagram.com", "www.instagram.com"],
  x: ["x.com", "www.x.com", "twitter.com", "www.twitter.com"],
};
const caches = [
  "verification/__pycache__",
  "verification/probe-plugins",
  "src/main/resources/extractor-plugins/bmz/yt_dlp_plugins/extractor/__pycache__",
];

export async function runMaintenance(ctx, args, { fetch: request = globalThis.fetch } = {}) {
  const [command, ...options] = args;
  const values = {};
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    if (["--apply", "--skip-network-update"].includes(option)) values[option] = true;
    else if (
      ["--candidate", "--channel", "--tiktok", "--instagram", "--x"].includes(option) &&
      options[i + 1] &&
      !options[i + 1].startsWith("--")
    )
      values[option] = options[++i];
    else throw Error(`Opsi tidak valid: ${option}`);
  }
  if (!["check", "clean-cache", "update-extractor"].includes(command))
    throw Error("Gunakan check, clean-cache [--apply], atau update-extractor [--candidate PATH].");
  const allowed =
    command === "check"
      ? []
      : command === "clean-cache"
        ? ["--apply"]
        : ["--candidate", "--channel", "--skip-network-update", "--tiktok", "--instagram", "--x"];
  if (Object.keys(values).some((key) => !allowed.includes(key)))
    throw Error("Opsi tidak sesuai perintah.");
  if (command === "check")
    return { node: process.versions.node, dependencies: await ctx.extractor.check() };
  const root = fs.realpathSync(ctx.config.root);
  function safe(relative) {
    const target = path.resolve(root, relative);
    if (target === root || !target.startsWith(root + path.sep))
      throw Error("Path di luar proyek ditolak.");
    for (let current = target; current !== root; current = path.dirname(current)) {
      try {
        if (fs.lstatSync(current).isSymbolicLink()) throw Error("Symlink/junction ditolak.");
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
    }
    return target;
  }
  function tree(file) {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw Error("Symlink/junction ditolak.");
    if (stat.isDirectory())
      return fs.readdirSync(file).reduce((sum, name) => sum + tree(path.join(file, name)), 0);
    if (!stat.isFile()) throw Error("Jenis file ditolak.");
    return stat.size;
  }
  async function stopped() {
    let response;
    try {
      response = await request(`http://127.0.0.1:${ctx.config.port}/api/health`, {
        signal: AbortSignal.timeout(2000),
      });
    } catch (e) {
      if (e.cause?.code === "ECONNREFUSED" || e.code === "ECONNREFUSED") return;
      throw Error("Status BMZ tidak dapat dipastikan; hentikan aplikasi dahulu.");
    }
    if (response) throw Error("Port BMZ masih aktif; hentikan aplikasi dahulu.");
  }
  function targets() {
    // shortcut: user data caches are preserved during migration; only fixed development caches are archived.
    const protectedRoots = [
      ctx.config.data,
      ctx.config.output,
      path.join(root, "data"),
      path.join(root, "downloads"),
      path.join(root, "sessions"),
    ]
      .filter(Boolean)
      .map((p) => path.resolve(p));
    return caches
      .map(safe)
      .filter(
        (file) =>
          !protectedRoots.some(
            (p) => file === p || file.startsWith(p + path.sep) || p.startsWith(file + path.sep),
          ),
      )
      .filter((file) => fs.existsSync(file))
      .map((file) => ({ path: path.relative(root, file), bytes: tree(file) }));
  }
  if (command === "clean-cache" && !values["--apply"])
    return { action: "preview", preserved: "data, downloads, .env, sessions", files: targets() };
  const lock = safe(".bmz-maintenance.lock");
  const nonce = randomUUID();
  let handle;
  try {
    handle = fs.openSync(lock, "wx", 0o600);
  } catch (e) {
    if (e.code === "EEXIST")
      throw Error("Maintenance terkunci; periksa proses sebelum memulihkan lock.");
    throw e;
  }
  try {
    fs.writeFileSync(
      handle,
      JSON.stringify({
        pid: process.pid,
        startedAt: new Date().toISOString(),
        kind: "maintenance",
        nonce,
      }),
    );
    await stopped();
    const id = randomUUID();
    if (command === "clean-cache") {
      const files = targets(),
        archive = safe(`_trash/cache-${id}`);
      for (const entry of files) {
        const from = safe(entry.path),
          to = safe(path.join(archive, entry.path));
        tree(from);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.renameSync(from, to);
      }
      return { action: "archived", archive, files, preserved: "data, downloads, .env, sessions" };
    }
    const channel = values["--channel"] || "nightly";
    if (!/^(stable|nightly)(@[0-9.]+)?$/.test(channel))
      throw Error("Channel harus stable/nightly, opsional @versi.");
    const smokeUrls = Object.fromEntries(
      Object.entries(urls).map(([platform, fallback]) => {
        const value = values[`--${platform}`] || fallback,
          u = new URL(value);
        if (
          u.protocol !== "https:" ||
          u.username ||
          u.password ||
          !hosts[platform].includes(u.hostname) ||
          (u.port && u.port !== "443")
        )
          throw Error("URL smoke harus HTTPS sesuai platform.");
        return [platform, value];
      }),
    );
    const binary = safe(ctx.config.executable("yt-dlp"));
    tree(binary);
    const stage = safe(`tools/update-stage/${id}`),
      candidate = path.join(stage, path.basename(binary));
    const backup = safe(`tools/backup/yt-dlp-${id}${path.extname(binary)}`);
    async function execute(file, arguments_) {
      const result = await ctx.run(file, arguments_, { timeout: 90000, cwd: root });
      if (result.code !== 0) throw Error("Extractor gagal; output mentah disembunyikan.");
      return result.stdout;
    }
    const currentVersion = (await execute(binary, ["--ignore-config", "--version"])).trim();
    const source = values["--candidate"] ? safe(values["--candidate"]) : binary;
    if (!fs.lstatSync(source).isFile()) throw Error("Candidate harus file lokal proyek.");
    fs.mkdirSync(stage, { recursive: true });
    fs.copyFileSync(source, candidate, fs.constants.COPYFILE_EXCL);
    let replaced = false;
    try {
      if (!values["--candidate"] && !values["--skip-network-update"])
        await execute(candidate, ["--ignore-config", "--update-to", channel]);
      for (const [platform, url] of Object.entries(smokeUrls)) {
        const base = [
          "--ignore-config",
          "--no-cache-dir",
          "--no-warnings",
          "--socket-timeout",
          "15",
          "--retries",
          "0",
        ];
        if (platform === "instagram")
          base.push("--plugin-dirs", safe("src/main/resources/extractor-plugins"));
        const data = JSON.parse(
          await execute(candidate, [...base, "--dump-single-json", "--skip-download", "--", url]),
        );
        const entries = (data.entries || [data]).filter(Boolean);
        if (!entries.length || entries.some((e) => e.has_drm || (!e.url && !e.formats?.length)))
          throw Error("Smoke analyze tidak menghasilkan media bebas DRM.");
        const directory = safe(path.join(stage, platform));
        fs.mkdirSync(directory);
        const info = path.join(directory, "source.info.json");
        fs.writeFileSync(info, JSON.stringify(data), { flag: "wx" });
        await execute(candidate, [
          ...base,
          "--ffmpeg-location",
          safe("tools/ffmpeg/bin"),
          "-f",
          "b",
          "-o",
          path.join(directory, "media_%(id)s.%(ext)s"),
          "--load-info-json",
          info,
        ]);
        const files = fs
          .readdirSync(directory)
          .filter((name) => /\.(mp4|webm|jpg|png|mkv|webp)$/i.test(name));
        if (!files.length || files.some((name) => tree(safe(path.join(directory, name))) === 0))
          throw Error("Smoke download tidak menghasilkan media berisi.");
      }
      await stopped();
      tree(candidate);
      safe(binary);
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(binary, backup, fs.constants.COPYFILE_EXCL);
      replaced = true;
      fs.copyFileSync(candidate, binary);
      const version = (await execute(binary, ["--ignore-config", "--version"])).trim();
      return {
        action: "updated",
        currentVersion,
        version,
        backup,
        smoke: ["tiktok", "instagram", "x"],
      };
    } catch (e) {
      if (replaced) fs.copyFileSync(backup, safe(binary));
      throw e;
    }
  } finally {
    fs.closeSync(handle);
    if (fs.existsSync(safe(lock)) && JSON.parse(fs.readFileSync(lock, "utf8")).nonce === nonce)
      fs.unlinkSync(lock);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const { createContext } = await import("./core.mjs");
    const { createExtractor } = await import("./extractor.mjs");
    const ctx = createContext();
    ctx.extractor = createExtractor(ctx);
    console.log(JSON.stringify(await runMaintenance(ctx, process.argv.slice(2)), null, 2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
