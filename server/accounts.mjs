import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { childEnvironment } from "./child-env.mjs";

const platforms = ["instagram", "x", "tiktok"];
const roots = { instagram: ["instagram.com"], x: ["x.com", "twitter.com"], tiktok: ["tiktok.com"] };
const auth = {
  instagram: ["sessionid"],
  x: ["auth_token"],
  tiktok: ["sessionid", "sessionid_ss", "sid_tt"],
};
const control = (value) =>
  [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
export function createAccounts(ctx) {
  const directory = path.join(ctx.config.data, "cookies"),
    runtime = path.join(directory, `runtime-${randomUUID()}`);
  const preferences = ctx.readJson(path.join(directory, "preferences.json"), {}),
    materialized = new Map(),
    checked = new Map(),
    listings = new Map(),
    details = new Map(),
    reading = new Set(),
    actions = new Map(),
    provider = new Map();
  let worker = null,
    workerFolder = "",
    closing = false,
    serial = Promise.resolve();
  const pending = new Map();
  const snapshotFile = path.join(ctx.config.data, "bookmark-snapshots.json");
  const savedSnapshots = ctx.readJson(snapshotFile, { version: 1, snapshots: [] });
  const snapshots = new Map(
    (Array.isArray(savedSnapshots?.snapshots) ? savedSnapshots.snapshots : []).map((s) => [
      s.platform,
      s,
    ]),
  );
  const freshSnapshots = new Set();
  async function snapshotFingerprint(p) {
    const identity = ctx.readJson(path.join(directory, p + ".context.json"), {});
    return (identity.contextId || "") + ":" + (await authenticationFingerprint(p));
  }
  async function rememberSnapshot(p, listing) {
    const snap = {
      id: listing.id,
      platform: p,
      contextFingerprint: await snapshotFingerprint(p),
      fetchedAt: Date.now(),
      items: listing.items.map(({ id, url, title, author, mediaCount }) => ({
        id,
        url,
        title,
        author,
        mediaCount,
      })),
      nextOffset: listing.nextOffset,
      hasMore: listing.hasMore,
      complete: listing.complete === true,
    };
    const next = new Map(snapshots);
    next.set(p, snap);
    ctx.writeJson(snapshotFile, { version: 1, snapshots: [...next.values()] });
    snapshots.set(p, snap);
    freshSnapshots.add(p);
  }
  async function lastSnapshot(p) {
    platform(p);
    const s = snapshots.get(p);
    if (!s || s.contextFingerprint !== (await snapshotFingerprint(p))) return null;
    return { ...s, items: s.items.map((i) => ({ ...i })), stale: !freshSnapshots.has(p) };
  }
  const error = (code, message, action = "bookmark tetap disimpan.") =>
    ctx.error(code, message, action);
  function platform(p) {
    if (!platforms.includes(p)) throw error("invalid_platform", "platform tidak didukung.");
    return p;
  }
  function available(p) {
    platform(p);
    return (
      !fs.existsSync(path.join(directory, p + ".logged-out")) &&
      [".dpapi", ".txt"].some((ext) => fs.existsSync(path.join(directory, p + ext)))
    );
  }
  function cookieStatus() {
    return Object.fromEntries(platforms.map((p) => [p, available(p)]));
  }
  function sessions() {
    return Object.fromEntries(
      platforms.map((p) => [p, { available: available(p), stayLogin: preferences[p] ?? true }]),
    );
  }
  for (const p of platforms)
    if (preferences[p] !== undefined && typeof preferences[p] !== "boolean")
      throw error("invalid_preference", "session preference corrupt.");
  async function privatePath(target) {
    if (process.platform !== "win32") {
      fs.chmodSync(target, fs.statSync(target).isDirectory() ? 0o700 : 0o600);
      return;
    }
    // Build only a DACL: copying an existing audit descriptor can require administrator privileges.
    const script =
      "$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd();$directory=(Get-Item -LiteralPath $p).PSIsContainer;$acl=if($directory){[Security.AccessControl.DirectorySecurity]::new()}else{[Security.AccessControl.FileSecurity]::new()};$acl.SetAccessRuleProtection($true,$false);$flags=if($directory){'ContainerInherit,ObjectInherit'}else{'None'};$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl',$flags,'None','Allow');$acl.AddAccessRule($rule);if($directory){[IO.Directory]::SetAccessControl($p,$acl)}else{[IO.File]::SetAccessControl($p,$acl)}";
    const result = await ctx.run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { input: target, timeout: 20000 },
    );
    if (result.code !== 0) throw error("secure_storage_failed", "penyimpanan sesi aman gagal.");
  }
  async function crypt(bytes, protect) {
    if (ctx.sessionCrypt) return ctx.sessionCrypt(bytes, protect);
    if (process.platform !== "win32")
      throw error("secure_storage_failed", "Windows DPAPI / CurrentUser diperlukan.");
    const script = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());$result=[Security.Cryptography.ProtectedData]::${protect ? "Protect" : "Unprotect"}($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($result))`;
    const result = await ctx.run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { input: bytes.toString("base64"), timeout: 20000, maxOutput: 32 * 1024 * 1024 },
    );
    if (result.code !== 0 || !result.stdout.trim() || !/^[A-Za-z0-9+/=\s]+$/.test(result.stdout))
      throw error(
        "secure_storage_failed",
        "penyimpanan sesi aman gagal.",
        "gunakan akun Windows yang sama lalu reconnect.",
      );
    return Buffer.from(result.stdout.trim(), "base64");
  }
  async function atomic(file, bytes) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await privatePath(path.dirname(file));
    const temp = path.join(path.dirname(file), `session-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
      await privatePath(temp);
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  async function cookieFile(p) {
    platform(p);
    if (!available(p)) return "";
    const encrypted = path.join(directory, p + ".dpapi"),
      legacy = path.join(directory, p + ".txt");
    if (!fs.existsSync(encrypted)) {
      await atomic(encrypted, await crypt(fs.readFileSync(legacy), true));
      fs.unlinkSync(legacy);
    }
    let file = materialized.get(p);
    if (!file || !fs.existsSync(file)) {
      const plain = await crypt(fs.readFileSync(encrypted), false);
      try {
        fs.mkdirSync(runtime, { recursive: true });
        await privatePath(runtime);
        if (!fs.existsSync(path.join(runtime, "node-owner.json"))) markRuntime(runtime, "cookies");
        file = path.join(runtime, p + ".txt");
        await atomic(file, plain);
        materialized.set(p, file);
      } finally {
        plain.fill(0);
      }
    }
    return file;
  }
  function parseText(text) {
    return text
      .split(/\r?\n/)
      .filter((l) => (l && !l.startsWith("#")) || l.startsWith("#HttpOnly_"))
      .map((l) => {
        const fields = l.replace(/^#HttpOnly_/, "").split("\t");
        return { fields, httpOnly: l.startsWith("#HttpOnly_") };
      })
      .filter((r) => r.fields.length === 7);
  }
  function fingerprintText(p, text) {
    const values = [
      ...new Set(
        parseText(text)
          .filter((r) => auth[p].includes(r.fields[5]) && r.fields[6])
          .map((r) => `${r.fields[5]}:${r.fields[6]}`),
      ),
    ].sort();
    if (!values.length)
      throw error(
        "session_expired",
        p + " session expired.",
        "Reconnect from Settings > Connected Accounts.",
      );
    return createHash("sha256").update(values.join("\n")).digest("hex");
  }
  async function authenticationFingerprint(p) {
    const file = await cookieFile(p);
    return file ? fingerprintText(p, fs.readFileSync(file, "utf8")) : "";
  }
  function sessionRevision(p) {
    platform(p);
    if (!available(p)) return "anonymous";
    try {
      const encrypted = path.join(directory, p + ".dpapi");
      const stored = fs.readFileSync(
        fs.existsSync(encrypted) ? encrypted : path.join(directory, p + ".txt"),
      );
      return createHash("sha256").update(stored).digest("hex");
    } catch {
      return "unreadable";
    }
  }
  function processAlive(pid) {
    if (!Number.isSafeInteger(pid) || pid < 1) return true;
    try {
      process.kill(pid, 0);
      return true;
    } catch (failure) {
      return failure.code !== "ESRCH";
    }
  }
  function recoverRuntime(base, kind) {
    if (!fs.existsSync(base) || fs.lstatSync(base).isSymbolicLink()) return;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^runtime-[0-9a-f-]{36}$/.test(entry.name)) continue;
      const folder = path.join(base, entry.name),
        marker = path.join(folder, "node-owner.json");
      try {
        ctx.safePath(base, folder);
        if (!fs.lstatSync(marker).isFile() || fs.lstatSync(marker).isSymbolicLink()) continue;
        const owner = ctx.readJson(marker, null);
        if (
          owner?.format !== "BMZ_NODE_RUNTIME_V1" ||
          owner.kind !== kind ||
          owner.directory !== entry.name ||
          !/^[0-9a-f-]{36}$/.test(owner.token || "") ||
          processAlive(owner.ownerPid)
        )
          continue;
        if (
          kind === "browser" &&
          (owner.workerPid === undefined ||
            (owner.workerPid !== null && processAlive(owner.workerPid)))
        )
          continue;
        // A reused/live PID is deliberately preserved; never stop an unknown process.
        fs.rmSync(folder, { recursive: true, force: true });
      } catch {
        /* Unknown, locked, or corrupt ownership is preserved for manual inspection. */
      }
    }
  }
  function markRuntime(folder, kind, workerPid = kind === "browser" ? undefined : null) {
    ctx.writeJson(path.join(folder, "node-owner.json"), {
      format: "BMZ_NODE_RUNTIME_V1",
      kind,
      directory: path.basename(folder),
      ownerPid: process.pid,
      token: randomUUID(),
      createdAt: new Date().toISOString(),
      workerPid,
    });
  }
  recoverRuntime(directory, "cookies");
  recoverRuntime(path.join(ctx.config.data, "browser-runtime"), "browser");
  function sessionText(p, cookies) {
    platform(p);
    if (!Array.isArray(cookies) || cookies.length > 10000)
      throw error("invalid_session", "sesi browser tidak valid.");
    let logged = false;
    const rows = [];
    for (const c of cookies) {
      const domain = String(c.domain ?? ""),
        host = domain.replace(/^\./, "").toLowerCase(),
        name = String(c.name ?? ""),
        value = String(c.value ?? ""),
        cookiePath = String(c.path ?? "/"),
        expires = Math.trunc(c.expires ?? c.expirationDate ?? -1);
      if (
        !roots[p].some((r) => host === r || host.endsWith("." + r)) ||
        [domain, name, value, cookiePath].some((s) => control(s)) ||
        !name ||
        !value ||
        !cookiePath.startsWith("/") ||
        !Number.isFinite(expires) ||
        (expires > 0 && expires <= Date.now() / 1000)
      )
        continue;
      logged ||= auth[p].includes(name);
      rows.push(
        `${c.httpOnly ? "#HttpOnly_" : ""}${domain}\t${domain.startsWith(".") ? "TRUE" : "FALSE"}\t${cookiePath}\t${c.secure ? "TRUE" : "FALSE"}\t${Math.max(0, expires)}\t${name}\t${value}`,
      );
    }
    if (!logged) throw error("login_required", "akun belum login di browser ini.");
    return "# Netscape HTTP Cookie File\n" + rows.join("\n") + "\n";
  }
  function invalidate(p) {
    checked.delete(p);
    listings.delete(p);
    details.delete(p);
    provider.delete(p);
    provider.delete(p + "_mutation");
  }
  async function importText(input) {
    const text = Buffer.isBuffer(input) ? input.toString("utf8") : input;
    if (
      typeof text !== "string" ||
      Buffer.byteLength(text) > 16 * 1024 * 1024 ||
      !text.includes("HTTP Cookie File")
    )
      throw error("invalid_cookies", "file bukan cookies.txt format Netscape.");
    const groups = Object.fromEntries(platforms.map((p) => [p, []]));
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) continue;
      const row = line.replace(/^#HttpOnly_/, "").split("\t");
      if (
        row.length !== 7 ||
        !/^\d+$/.test(row[4]) ||
        !row[2].startsWith("/") ||
        !row[5] ||
        !row[6] ||
        row.some(control)
      )
        throw error("invalid_cookies", "baris cookies.txt tidak valid.");
      const host = row[0].replace(/^\./, "").toLowerCase();
      for (const p of platforms)
        if (roots[p].some((r) => host === r || host.endsWith("." + r))) groups[p].push(line);
    }
    if (!Object.values(groups).some((g) => g.length))
      throw error("invalid_cookies", "tidak ada cookies platform yang didukung.");
    for (const p of platforms) {
      if (!groups[p].length) continue;
      const value = "# Netscape HTTP Cookie File\n" + groups[p].join("\n") + "\n";
      const old = await cookieFile(p);
      if (old && fs.readFileSync(old, "utf8") === value) continue;
      await atomic(path.join(directory, p + ".dpapi"), await crypt(Buffer.from(value), true));
      if (materialized.has(p)) fs.rmSync(materialized.get(p), { force: true });
      materialized.delete(p);
      for (const suffix of [".txt", ".logged-out"])
        fs.rmSync(path.join(directory, p + suffix), { force: true });
      invalidate(p);
    }
    return cookieStatus();
  }
  async function health(p) {
    platform(p);
    let file;
    try {
      file = await cookieFile(p);
    } catch {
      return { platform: p, state: "ERROR", sessionAvailable: false, checkedAt: "" };
    }
    if (!file)
      return { platform: p, state: "DISCONNECTED", sessionAvailable: false, checkedAt: "" };
    const rows = parseText(fs.readFileSync(file, "utf8")).filter(
      (r) => auth[p].includes(r.fields[5]) && r.fields[6],
    );
    const valid = rows.some(
      (r) => Number(r.fields[4]) === 0 || Number(r.fields[4]) > Date.now() / 1000,
    );
    const stored = checked.get(p);
    return {
      platform: p,
      state: !valid ? (rows.length ? "EXPIRED" : "LOGIN_REQUIRED") : stored?.state || "UNKNOWN",
      sessionAvailable: true,
      checkedAt: stored?.checkedAt || "",
    };
  }
  function record(p, state) {
    checked.set(p, { state, checkedAt: new Date().toISOString() });
  }
  async function context(p) {
    const h = await health(p);
    if (
      ["DISCONNECTED", "EXPIRED", "LOGIN_REQUIRED", "CHALLENGE_REQUIRED", "ERROR"].includes(h.state)
    )
      throw error("session_expired", p + " session expired.");
    const saved = ctx.readJson(path.join(directory, p + ".context.json"), {});
    if (
      !/^[A-Za-z0-9._]{1,80}$/.test(saved.username ?? "") ||
      saved.fingerprint !== (await authenticationFingerprint(p))
    )
      throw error(
        "session_context_missing",
        "identity session belum tersimpan; gunakan Connect dari Settings.",
      );
    return {
      platform: p,
      username: saved.username,
      contextId: saved.contextId,
      url:
        p === "tiktok"
          ? `https://www.tiktok.com/@${saved.username}`
          : p === "instagram"
            ? `https://www.instagram.com/${saved.username}/saved/`
            : "https://x.com/i/bookmarks",
    };
  }
  async function requireContext(p, id) {
    const c = await context(p);
    if (c.contextId !== id) throw error("session_mismatch", "sesi berubah sejak bookmark dimuat.");
    return c;
  }
  async function saveIdentity(p, username, preserve = false) {
    if (!/^[A-Za-z0-9._]{1,80}$/.test(username ?? ""))
      throw error("account_identity_missing", "identitas akun aktif belum teridentifikasi.");
    const old = ctx.readJson(path.join(directory, p + ".context.json"), {});
    ctx.writeJson(path.join(directory, p + ".context.json"), {
      username,
      contextId:
        preserve && old.username?.toLowerCase() === username.toLowerCase()
          ? old.contextId
          : randomUUID(),
      fingerprint: await authenticationFingerprint(p),
    });
  }
  async function restore(p) {
    const fingerprint = await authenticationFingerprint(p);
    if (!fingerprint) throw error("session_expired", p + " session expired.");
    const stored = path.join(directory, p + ".storage.dpapi");
    if (fs.existsSync(stored)) {
      const plain = await crypt(fs.readFileSync(stored), false);
      try {
        const data = JSON.parse(plain.toString());
        if (data.fingerprint === fingerprint) return data.state;
      } finally {
        plain.fill(0);
      }
    }
    const text = fs.readFileSync(await cookieFile(p), "utf8");
    return {
      cookies: parseText(text)
        .filter((r) => Number(r.fields[4]) === 0 || Number(r.fields[4]) > Date.now() / 1000)
        .map(({ fields: f, httpOnly }) => ({
          domain: f[0],
          path: f[2],
          secure: f[3] === "TRUE",
          expires: Number(f[4]) || -1,
          name: f[5],
          value: f[6],
          httpOnly,
          sameSite: "Lax",
        })),
      origins: [],
    };
  }
  async function saveState(p, username, state, reconnect = false) {
    if (!state || !Array.isArray(state.cookies) || !Array.isArray(state.origins))
      throw error("invalid_session", "browser state tidak valid.");
    const text = sessionText(p, state.cookies),
      fingerprint = fingerprintText(p, text);
    await atomic(
      path.join(directory, p + ".storage.dpapi"),
      await crypt(Buffer.from(JSON.stringify({ fingerprint, state })), true),
    );
    await importText(text);
    preferences[p] = true;
    ctx.writeJson(path.join(directory, "preferences.json"), preferences);
    await saveIdentity(p, username, !reconnect);
    record(p, "CONNECTED");
  }
  function failPending(code = "browser_runtime_failed") {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error(code, "runtime browser BMZ berhenti."));
    }
    pending.clear();
  }
  async function stopWorker(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === "win32") {
      // Only this still-running child PID is eligible; never use recovered metadata to kill.
      await ctx.run("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { timeout: 10000 });
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (failure) {
        if (failure.code !== "ESRCH") throw failure;
      }
    }
  }
  async function startWorker() {
    if (worker && !worker.killed) return;
    if (closing) throw error("stopped", "runtime BMZ dihentikan.");
    workerFolder = path.join(ctx.config.data, "browser-runtime", `runtime-${randomUUID()}`);
    fs.mkdirSync(workerFolder, { recursive: true });
    await privatePath(workerFolder);
    markRuntime(workerFolder, "browser");
    for (const name of [
      "worker.mjs",
      "platforms.mjs",
      "tiktok.mjs",
      "TikTokFavoritesProvider.mjs",
      "tiktok.js",
      "bookmark-actions.js",
      "favorites-evidence.js",
    ]) {
      const folder = name.endsWith(".mjs") ? "account-runtime" : "static/browser-extension";
      fs.copyFileSync(
        path.join(ctx.config.root, "src/main/resources", folder, name),
        path.join(workerFolder, name),
      );
    }
    const child = spawn(
      ctx.config.get("BMZ_NODE", process.execPath),
      [path.join(workerFolder, "worker.mjs")],
      {
        cwd: ctx.config.root,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "ignore"],
        env: {
          ...childEnvironment(process.env),
          BMZ_RUNTIME_DIRECTORY: workerFolder,
          TMP: workerFolder,
          TEMP: workerFolder,
          TMPDIR: workerFolder,
        },
      },
    );
    worker = child;
    if (child.pid) markRuntime(workerFolder, "browser", child.pid);
    const folder = workerFolder;
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (line.length > 32 * 1024 * 1024) {
        void stopWorker(child).catch(() => {});
        return;
      }
      try {
        const response = JSON.parse(line),
          item = pending.get(response.id);
        if (!item) return;
        clearTimeout(item.timer);
        pending.delete(response.id);
        response.ok
          ? item.resolve(response)
          : item.reject(
              error(
                response.code || "browser_operation_failed",
                `operasi browser gagal: ${response.code || "browser_operation_failed"}.`,
              ),
            );
      } catch {
        void stopWorker(child).catch(() => {});
      }
    });
    child.on("error", () => failPending());
    child.on("exit", () => {
      if (worker === child) {
        worker = null;
        failPending();
      }
      fs.rmSync(folder, { recursive: true, force: true });
    });
  }
  function request(p, action, payload = {}) {
    platform(p);
    const operation = serial.then(async () => {
      if (ctx.runtimeRequest) return ctx.runtimeRequest(p, action, payload);
      if ((action === "status" || action === "close") && !worker) return { runtime: "SLEEPING" };
      if (action === "login-status" && !worker) return { status: "CANCELLED" };
      await startWorker();
      return new Promise((resolve, reject) => {
        const id = randomUUID();
        const timer = setTimeout(
          () => {
            pending.delete(id);
            void stopWorker(worker).catch(() => {});
            reject(
              error("browser_runtime_failed", "runtime browser timeout; operasi tidak diulang."),
            );
          },
          action === "unmark" ? 150000 : 90000,
        );
        pending.set(id, { resolve, reject, timer });
        worker.stdin.write(
          JSON.stringify({ ...payload, id, platform: p, action }) + "\n",
          (failure) => {
            if (failure) {
              clearTimeout(timer);
              pending.delete(id);
              reject(error("browser_runtime_failed", "runtime browser berhenti."));
            }
          },
        );
      });
    });
    serial = operation.catch(() => {});
    return operation;
  }
  async function use(p, action, payload = {}) {
    if (p === "tiktok" && ctx.tiktokRouter?.snapshot().gate)
      throw error("tiktok_paused", "TikTok dijeda; gunakan verifikasi akun di Settings.");
    const h = await health(p);
    if (["DISCONNECTED", "EXPIRED", "LOGIN_REQUIRED", "CHALLENGE_REQUIRED"].includes(h.state))
      throw error("session_expired", p + " session expired.");
    let c;
    try {
      c = await context(p);
    } catch (e) {
      if (e.code !== "session_context_missing") throw e;
      c = { username: "", contextId: "" };
    }
    if (action === "unmark" && payload.contextId !== c.contextId)
      throw error("session_mismatch", "account berubah sebelum mutation.");
    if (p === "tiktok" && action === "unmark" && provider.get(p) !== "HEALTHY")
      throw error("source_unavailable", "Load Favorites harus berhasil sebelum unmark.");
    const revision = await authenticationFingerprint(p);
    try {
      const result = await request(p, action, {
        ...payload,
        key: c.contextId + ":" + revision,
        username: c.username,
        contextId: c.contextId,
        state: await restore(p),
      });
      if (revision !== (await authenticationFingerprint(p)))
        throw error("session_mismatch", "session berubah saat operasi browser.");
      await saveState(p, result.username, result.state);
      const data = result.data || {};
      if (data.providerHealth) provider.set(p, data.providerHealth);
      if (data.error) throw error(data.error, "Favorites source unavailable.");
      return data;
    } catch (e) {
      if (
        p === "tiktok" &&
        [
          "session_expired",
          "login_required",
          "session_mismatch",
          "challenge_required",
          "rate_limit",
        ].includes(e.code)
      )
        await ctx.tiktokRouter?.hold({ code: e.code, retryAfterMs: e.retryAfterMs });
      if (
        ["session_expired", "login_required", "session_mismatch", "challenge_required"].includes(
          e.code,
        )
      ) {
        record(
          p,
          {
            session_expired: "EXPIRED",
            login_required: "LOGIN_REQUIRED",
            challenge_required: "CHALLENGE_REQUIRED",
            session_mismatch: "ERROR",
          }[e.code],
        );
        if (!(p === "tiktok" && e.code === "challenge_required")) await request(p, "close");
      }
      if (p === "tiktok") provider.set(p, e.code === "rate_limit" ? "RATE_LIMITED" : "UNAVAILABLE");
      throw e;
    }
  }
  async function accountContext(p) {
    try {
      return await context(p);
    } catch (e) {
      if (e.code !== "session_context_missing") throw e;
      await use(p, "validate");
      return context(p);
    }
  }
  async function disconnect(p) {
    platform(p);
    await request(p, "close");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, p + ".logged-out"), "explicit login required\n");
    for (const ext of [".dpapi", ".txt", ".storage.dpapi", ".context.json"])
      fs.rmSync(path.join(directory, p + ext), { force: true });
    if (materialized.has(p)) fs.rmSync(materialized.get(p), { force: true });
    materialized.delete(p);
    invalidate(p);
    const labels = ctx.readJson(path.join(ctx.config.data, "accounts.json"), {});
    delete labels[p];
    ctx.writeJson(path.join(ctx.config.data, "accounts.json"), labels);
  }
  async function accountList() {
    const labels = ctx.readJson(path.join(ctx.config.data, "accounts.json"), {});
    return Promise.all(
      platforms.map(async (p) => {
        const h = await health(p);
        let username = labels[p] || "";
        try {
          username = (await context(p)).username;
        } catch {
          /* Legacy or disconnected sessions may have only the saved account label. */
        }
        const status =
          {
            DISCONNECTED: "NOT_CONNECTED",
            EXPIRED: "SESSION_EXPIRED",
            LOGIN_REQUIRED: "SESSION_EXPIRED",
            CONNECTED: "CONNECTED",
            UNKNOWN: "CONNECTED",
          }[h.state] || "ERROR";
        return {
          platform: p,
          username,
          status,
          verified: h.state === "CONNECTED",
          message:
            status === "CONNECTED"
              ? h.state === "CONNECTED"
                ? "sesi terakhir berhasil digunakan."
                : "sesi tersimpan; akses platform belum diverifikasi."
              : status === "NOT_CONNECTED"
                ? "Connect dari Settings untuk login satu kali."
                : "Reconnect from Settings > Connected Accounts.",
          stayLogin: preferences[p] ?? true,
        };
      }),
    );
  }
  function normalize(p, value) {
    platform(p);
    let u;
    try {
      u = new URL(value);
    } catch {
      throw error("invalid_bookmark_url", "tautan bookmark/profil tidak sesuai platform.");
    }
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.port)
      throw error("invalid_bookmark_url", "tautan bookmark/profil tidak sesuai platform.");
    const host = u.hostname.toLowerCase(),
      s = u.pathname;
    if (
      p === "x" &&
      [
        "x.com",
        "www.x.com",
        "twitter.com",
        "www.twitter.com",
        "mobile.x.com",
        "mobile.twitter.com",
      ].includes(host)
    ) {
      if (/^\/i\/(history|bookmarks)\/?$/.test(s)) return "https://x.com" + s.replace(/\/$/, "");
      if (/^\/[A-Za-z0-9_]+\/?$/.test(s) && !/^\/(home|login|settings|explore|i)\/?$/.test(s))
        return "https://x.com/i/bookmarks";
    }
    if (
      p === "instagram" &&
      ["instagram.com", "www.instagram.com", "m.instagram.com"].includes(host) &&
      /^\/[A-Za-z0-9._]+(?:\/saved(?:\/all-posts|\/[^/?#]+\/[0-9]+)?)?\/?$/.test(s) &&
      !/^\/(accounts|explore|direct|p|reel|reels|tv|stories|\.|\.\.)(?:\/|$)/.test(s)
    ) {
      const trimmed = s.replace(/\/$/, "");
      return (
        "https://www.instagram.com" +
        trimmed +
        (/^\/[^/]+\/saved(?:\/|$)/.test(trimmed) ? "" : "/saved") +
        "/"
      );
    }
    if (
      p === "tiktok" &&
      ["tiktok.com", "www.tiktok.com", "m.tiktok.com"].includes(host) &&
      /^\/@[A-Za-z0-9._]+(?:\/(saved|favorites))?\/?$/.test(s)
    )
      return "https://www.tiktok.com" + s.replace(/\/$/, "").replace(/\/(saved|favorites)$/, "");
    throw error("invalid_bookmark_url", "tautan bookmark/profil tidak sesuai platform.");
  }
  function sources() {
    const saved = ctx.readJson(path.join(ctx.config.data, "bookmarks.json"), {});
    return ["x", "instagram", "tiktok"].map((p) => ({
      platform: p,
      url: saved[p] || "",
      importedSession: available(p),
    }));
  }
  function saveSource(p, url) {
    url = normalize(p, url);
    if (reading.has(p)) throw error("busy", "bookmark sedang dibaca.");
    const saved = ctx.readJson(path.join(ctx.config.data, "bookmarks.json"), {});
    saved[p] = url;
    ctx.writeJson(path.join(ctx.config.data, "bookmarks.json"), saved);
    if (listings.get(p)?.url !== url) {
      listings.delete(p);
      details.delete(p);
    }
    return { platform: p, url, importedSession: available(p) };
  }
  function parse(p, rows) {
    if (!Array.isArray(rows))
      throw error("bookmark_metadata_invalid", "metadata bookmark tidak valid.");
    const result = new Map(),
      files = new Map();
    for (const row of rows) {
      if (!Array.isArray(row) || ![2, 3, 6].includes(row[0])) continue;
      const meta = row.at(-1) || {};
      let author, id, url;
      if (p === "instagram") {
        author = meta.username || "";
        id = meta.post_shortcode || meta.sidecar_shortcode;
        url = meta.post_url || `https://www.instagram.com/p/${id}/`;
      } else if (p === "x") {
        author = meta.author?.name || "";
        id = String(meta.tweet_id || "");
        url = `https://x.com/${author || "i/web"}/status/${id}`;
      } else {
        author = meta.author?.uniqueId || meta.user || "";
        id = String(meta.id || "");
        url = `https://www.tiktok.com/@${author || "_"}/video/${id}`;
      }
      if (!id) continue;
      try {
        url = ctx.extractor.normalizeUrl(url).url;
      } catch {
        continue;
      }
      const key = p + "_" + id,
        old = result.get(key),
        media = files.get(key) || new Set();
      if ([3, 6].includes(row[0]) && meta.type !== "preview") media.add(row[1]);
      files.set(key, media);
      let thumbnail =
        old?.thumbnail ||
        meta.display_url ||
        meta.thumbnail ||
        meta.thumbnail_url ||
        meta.video?.cover ||
        "";
      if (!thumbnail && row[0] === 3 && ["jpg", "jpeg", "png", "webp"].includes(meta.extension))
        thumbnail = row[1];
      result.set(key, {
        id: key,
        url,
        author,
        thumbnail,
        title: meta.description || meta.content || meta.desc || "",
        mediaCount: media.size,
      });
    }
    if (rows.length && !result.size)
      throw error("bookmark_metadata_invalid", "extractor belum memberikan tautan postingan.");
    return [...result.values()];
  }
  function current(p, id) {
    platform(p);
    const listing = listings.get(p);
    if (!listing || listing.id !== id || reading.has(p))
      throw error("expired", "hasil bookmark sudah berubah atau belum dimuat.");
    return listing;
  }
  function item(p, listingId, id) {
    const found = current(p, listingId).items.find((x) => x.id === id);
    if (!found) throw error("invalid_selection", "postingan tidak tersedia.");
    return found;
  }
  function pagination(p, url, offset) {
    const previous = listings.get(p);
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 1000000 ||
      (offset !== 0 &&
        (!previous || previous.url !== url || previous.nextOffset !== offset || !previous.hasMore))
    )
      throw error("expired", "halaman bookmark tidak lagi sesuai.");
    return previous;
  }
  async function read(p, input, offset = 0) {
    if (p === "tiktok" && ctx.tiktokRouter?.snapshot().gate)
      throw error("tiktok_paused", "TikTok dijeda; verifikasi akun sebelum membaca koleksi.");
    const url = normalize(p, input);
    if (reading.has(p)) throw error("busy", "bookmark sedang dibaca.");
    const previous = pagination(p, url, offset);
    saveSource(p, url);
    const revision = await authenticationFingerprint(p);
    reading.add(p);
    try {
      const page = parse(p, await ctx.extractor.bookmarks(p, url, offset, 50));
      if (revision !== (await authenticationFingerprint(p)))
        throw error("session_changed", "session berubah saat bookmark dibaca.");
      const items = new Map((offset ? previous.items : []).map((i) => [i.id, i]));
      for (const i of page) if (i.mediaCount > 0) items.set(i.id, i);
      const listing = {
        id: randomUUID(),
        platform: p,
        url,
        items: [...items.values()],
        nextOffset: offset + 50,
        hasMore: page.length >= 50,
      };
      listings.set(p, listing);
      await rememberSnapshot(p, listing);
      if (offset === 0) details.delete(p);
      record(p, "CONNECTED");
      return listing;
    } catch (e) {
      freshSnapshots.delete(p);
      throw e;
    } finally {
      reading.delete(p);
    }
  }
  async function assertCookies(p, cookies) {
    if (fingerprintText(p, sessionText(p, cookies)) !== (await authenticationFingerprint(p)))
      throw error("session_mismatch", "sesi browser berbeda dari akun Settings.");
  }
  async function favorites(input, offset, incoming, hasMore, cookies, complete = false) {
    if (ctx.tiktokRouter?.snapshot().gate)
      throw error("tiktok_paused", "TikTok dijeda; pulihkan akses akun.");
    const url = normalize("tiktok", input),
      previous = pagination("tiktok", url, offset);
    if (!Array.isArray(incoming) || incoming.length > 50 || (!incoming.length && hasMore))
      throw error("invalid_selection", "halaman Favorites tidak valid.");
    const posts = new Map((offset ? previous.items : []).map((i) => [i.id, i]));
    for (const row of incoming) {
      const post = ctx.extractor.normalizeUrl(row.url);
      const match = new URL(post.url).pathname.match(/^\/@([^/]+)\/(video|photo)\/(\d+)\/?$/);
      if (post.platform !== "tiktok" || !match)
        throw error("invalid_selection", "tautan Favorites bukan postingan TikTok.");
      const id = "tiktok_" + match[3];
      posts.set(id, {
        id,
        url: post.url,
        author: match[1],
        thumbnail: row.thumbnail || "",
        title: row.title || "",
        mediaCount: 0,
      });
    }
    await assertCookies("tiktok", cookies);
    saveSource("tiktok", url);
    if (offset === 0) details.delete("tiktok");
    const listing = {
      id: randomUUID(),
      platform: "tiktok",
      url,
      items: [...posts.values()],
      nextOffset: offset + incoming.length,
      hasMore: Boolean(hasMore),
      complete: complete === true && !hasMore,
    };
    listings.set("tiktok", listing);
    await rememberSnapshot("tiktok", listing);
    record("tiktok", "CONNECTED");
    return listing;
  }
  function remember(p, id, analysis) {
    if (!details.has(p)) details.set(p, new Map());
    details.get(p).set(id, analysis);
    return analysis;
  }
  async function openPost(p, listingId, id) {
    const post = item(p, listingId, id),
      cached = details.get(p)?.get(id);
    if (cached && ctx.extractor.cache.has(cached.jobId) && p !== "tiktok") return cached;
    const analysis = await ctx.extractor.analyze(
      post.url,
      p === "tiktok"
        ? {
            scope: "batcher",
            browserResolve: async () => {
              const data = await use("tiktok", "post", {
                url: post.url,
                postId: id.replace(/^tiktok_/, ""),
              });
              return ctx.extractor.browserPost(post.url, data.post, data.userAgent);
            },
          }
        : {},
    );
    current(p, listingId);
    return remember(p, id, analysis);
  }
  async function validateTikTokSession({ signal } = {}) {
    if (signal?.aborted) throw error("canceled", "Validasi dibatalkan.");
    const saved = ctx.readJson(path.join(directory, "tiktok.context.json"), {});
    const revision = await authenticationFingerprint("tiktok");
    if (!saved.username || !saved.contextId || saved.fingerprint !== revision)
      throw error("session_context_missing", "Hubungkan akun TikTok melalui Settings.");
    const result = await request("tiktok", "validate", {
      key: saved.contextId + ":" + revision,
      username: saved.username,
      contextId: saved.contextId,
      state: await restore("tiktok"),
    });
    if (signal?.aborted) throw error("canceled", "Validasi dibatalkan.");
    if (
      result.username !== saved.username ||
      revision !== (await authenticationFingerprint("tiktok"))
    )
      throw error("session_mismatch", "Identitas sesi berubah.");
    await saveState("tiktok", result.username, result.state);
    return { valid: true };
  }
  async function browserPost(listingId, id, post, userAgent, cookies) {
    const url = item("tiktok", listingId, id).url;
    await assertCookies("tiktok", cookies);
    return remember("tiktok", id, await ctx.extractor.browserPost(url, post, userAgent));
  }
  function downloads(p, request, retainPartial = false) {
    const listing = current(p, request.listingId),
      ids = request.bookmarkIds || [],
      selections = request.mediaSelections || {},
      known = new Map(listing.items.map((i) => [i.id, i]));
    if (
      !Array.isArray(ids) ||
      (!ids.length && !Object.keys(selections).length) ||
      ids.some((id) => !known.has(id) || Object.hasOwn(selections, id)) ||
      Object.keys(selections).some((id) => !known.has(id))
    )
      throw error("invalid_selection", "pilihan bookmark tidak valid.");
    for (const [id, media] of Object.entries(selections)) {
      const analysis = details.get(p)?.get(id);
      if (
        !analysis ||
        !Array.isArray(media) ||
        !media.length ||
        media.some((mid) => !analysis.media.some((m) => m.id === mid))
      )
        throw error("invalid_selection", "pilihan media postingan tidak valid.");
      ctx.extractor.byId(analysis.jobId);
    }
    const extra = {
      source: retainPartial ? "BATCHER" : "SCRAPER",
      bundleId: request.bundleId,
      retainPartial,
    };
    const jobs = [];
    for (const [id, media] of Object.entries(selections))
      jobs.push(
        ctx.transfers.selected(details.get(p).get(id).jobId, media, request.options, extra),
      );
    for (const id of new Set(ids)) {
      const analysis = details.get(p)?.get(id);
      jobs.push(
        analysis && ctx.extractor.cache.has(analysis.jobId)
          ? ctx.transfers.selected(
              analysis.jobId,
              analysis.media.map((m) => m.id),
              request.options,
              extra,
            )
          : ctx.transfers.enqueue(known.get(id).url, request.options, extra),
      );
    }
    return jobs;
  }
  function action(id) {
    const a = actions.get(id);
    if (!a) throw error("not_found", "aksi Batcher tidak tersedia.");
    return a;
  }
  function result(id) {
    const a = action(id),
      j = a.job;
    if (["DOWNLOADING", "READY"].includes(a.phase)) {
      if (["ready", "transferring"].includes(j.state)) a.phase = "READY";
      if (j.state === "complete") a.phase = a.request.unmark ? "DOWNLOADED" : "COMPLETE";
      else if (["failed", "paused", "canceled"].includes(j.state)) a.phase = "PARTIAL";
    }
    return {
      id,
      platform: a.request.platform,
      bookmarkId: a.request.bookmarkId,
      jobId: j.id,
      phase: a.phase,
      total: new Set(a.request.mediaIds).size,
      downloaded: j.completedMediaIds?.length || 0,
      completedMediaIds: j.completedMediaIds || [],
      error: a.error || j.error || "",
      code: a.code || j.errorCode || "",
      deliveryStatus: j.deliveryStatus,
      state:
        {
          READY: "DOWNLOADING",
          DOWNLOADING: "DOWNLOADING",
          COMPLETE: "DOWNLOADED",
          DOWNLOADED: "DOWNLOADED",
          REMOVING: "UNMARKING",
          REMOVED: "UNMARKED",
          PARTIAL: "DOWNLOAD_FAILED",
        }[a.phase] ||
        ([
          "session_expired",
          "session_mismatch",
          "login_required",
          "session_context_missing",
        ].includes(a.code)
          ? "SESSION_EXPIRED"
          : "UNMARK_FAILED"),
    };
  }
  function readOnly() {
    return ctx.error(
      "batcher_read_only",
      "Batcher hanya membaca koleksi dan mengunduh.",
      "Bookmark dan favorite tetap disimpan.",
      409,
    );
  }
  async function start(request) {
    if (request.unmark !== undefined && request.unmark !== false) throw readOnly();
    platform(request.platform);
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        request.requestId || "",
      ) ||
      !request.bookmarkId ||
      !Array.isArray(request.mediaIds) ||
      !request.mediaIds.length ||
      request.mediaIds.some((i) => typeof i !== "string")
    )
      throw error("invalid_selection", "pilih media dari satu postingan.");
    if (request.platform === "tiktok" || request.contextId != null)
      await requireContext(request.platform, request.contextId);
    const old = actions.get(request.requestId);
    if (old) {
      if (JSON.stringify(old.request) !== JSON.stringify(request))
        throw error("invalid_selection", "request berubah.");
      return result(request.requestId);
    }
    for (const [id, a] of actions)
      if (
        a.request.platform === request.platform &&
        a.request.bookmarkId === request.bookmarkId &&
        ["DOWNLOADING", "READY", "DOWNLOADED", "REMOVING"].includes(result(id).phase)
      )
        throw error("busy", "postingan sedang diproses.");
    if (request.options?.audio && request.options.audio !== "video")
      throw error("invalid_options", "Batcher mengunduh media original.");
    await rememberSnapshot(request.platform, current(request.platform, request.listingId));
    const jobs = downloads(
      request.platform,
      { ...request, bookmarkIds: [], mediaSelections: { [request.bookmarkId]: request.mediaIds } },
      true,
    );
    const a = {
      origin: "BATCHER",
      request: structuredClone(request),
      job: jobs[0],
      phase: "DOWNLOADING",
      error: "",
      code: "",
      proof: null,
    };
    actions.set(request.requestId, a);
    if (request.unmark) a.job.bookmarkActionStatus = "PENDING";
    ctx.transfers.save();
    ctx.events.emit("change");
    return result(request.requestId);
  }
  async function prepare() {
    throw readOnly();
  }
  async function verifyX(id) {
    const a = action(id);
    if (a.request.platform !== "x" || a.phase !== "REMOVING")
      throw error("invalid_state", "X mutation belum tersedia.");
    if (a.request.contextId != null) await requireContext("x", a.request.contextId);
    const postId = a.request.bookmarkId.replace(/^x_/, "");
    if (!/^\d+$/.test(postId)) throw error("verification_required", "tweet ID tidak valid.");
    const rows = parse("x", await ctx.extractor.bookmarks("x", "https://x.com/i/bookmarks", 0, 0));
    if (a.request.contextId != null) await requireContext("x", a.request.contextId);
    a.proof = {
      postId,
      contextId: a.request.contextId,
      source: "BOOKMARKS_RELOADED",
      absent: !rows.some((r) => r.id === "x_" + postId),
      complete: true,
    };
    return a.proof;
  }
  async function finish(id, removed, code, proof) {
    const a = action(id);
    if (["REMOVED", "UNMARK_FAILED"].includes(a.phase)) return result(id);
    if (!["REMOVING", "DOWNLOADED"].includes(result(id).phase) || !a.request.unmark)
      throw error("invalid_state", "unmark belum tersedia.");
    if (removed && a.phase !== "REMOVING")
      throw error("invalid_state", "unmark belum diverifikasi.");
    if (removed && a.request.contextId != null) {
      try {
        await requireContext(a.request.platform, a.request.contextId);
      } catch (e) {
        removed = false;
        code = e.code;
      }
    }
    if (removed && ["tiktok", "x"].includes(a.request.platform)) {
      const p = a.request.platform;
      if (
        !proof ||
        (p === "x" && proof !== a.proof) ||
        proof.postId !== a.request.bookmarkId.replace(/^(tiktok|x)_/, "") ||
        proof.contextId !== a.request.contextId ||
        proof.source !== (p === "x" ? "BOOKMARKS_RELOADED" : "FAVORITES_RELOADED") ||
        !proof.absent ||
        !proof.complete
      ) {
        removed = false;
        code = "verification_required";
      }
    }
    a.phase = removed ? "REMOVED" : "UNMARK_FAILED";
    a.job.bookmarkActionStatus = removed ? "COMPLETED" : "FAILED";
    if (removed) {
      const l = listings.get(a.request.platform);
      if (l) l.items = l.items.filter((i) => i.id !== a.request.bookmarkId);
      details.get(a.request.platform)?.delete(a.request.bookmarkId);
    } else {
      a.code = typeof code === "string" && /^[a-z_]{1,80}$/.test(code) ? code : "unmark_failed";
      a.error = "file tersimpan; could not remove this post. bookmark retained.";
    }
    ctx.transfers.save();
    ctx.events.emit("change");
    return result(id);
  }
  async function unmark(id) {
    const permit = await prepare(id);
    if (permit.removed) return result(id);
    try {
      const data = await use(permit.platform, "unmark", {
        url: permit.url,
        postId: permit.postId,
        contextId: permit.contextId,
      });
      if (permit.platform === "x") {
        if (!data.requested && !data.alreadyUnmarked) return finish(id, false, "unmark_failed");
        const proof = await verifyX(id);
        provider.set("x_mutation", proof.absent && proof.complete ? "HEALTHY" : "UNAVAILABLE");
        return finish(
          id,
          proof.absent && proof.complete,
          proof.absent ? "verification_incomplete" : "unmark_failed",
          proof,
        );
      }
      return finish(id, Boolean(data.removed), data.code, data.verification);
    } catch (e) {
      return finish(id, false, e.code, null);
    }
  }
  async function route(req, res, url) {
    const snapshotMatch = url.pathname.match(
      /^\/api\/accounts\/(tiktok|instagram|x)\/bookmarks\/snapshot$/,
    );
    if (snapshotMatch && req.method === "GET") {
      ctx.send(res, { snapshot: await lastSnapshot(snapshotMatch[1]) });
      return true;
    }
    const p = url.pathname,
      m = req.method;
    let out, match;
    if (p === "/api/accounts" && m === "GET") out = await accountList();
    else if (p === "/api/sessions" && m === "GET") out = sessions();
    else if (p === "/api/cookies" && m === "POST")
      out = await importText((await ctx.multipart(req)).file.data);
    else if (p === "/api/cookies" && m === "DELETE") {
      for (const name of platforms) await disconnect(name);
      out = cookieStatus();
    } else if (p === "/api/bookmarks" && m === "GET") out = sources();
    else if (p === "/api/browser-extension" && m === "GET") {
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", "attachment; filename=bmz-browser-bridge.zip");
      await ctx.zip(
        [
          "manifest.json",
          "content.js",
          "background.js",
          "tiktok.js",
          "bookmark-actions.js",
          "favorites-evidence.js",
        ].map((name) => ({
          path: path.join(ctx.config.root, "src/main/resources/static/browser-extension", name),
          name: "bmz-browser-bridge/" + name,
        })),
        res,
      );
      return true;
    } else if (p === "/api/batcher/download" && m === "POST")
      out = await start(await ctx.body(req));
    else if ((match = p.match(/^\/api\/batcher\/actions\/([^/]+)(?:\/(unmark|result))?$/))) {
      const id = match[1];
      if (m === "GET" && !match[2]) out = result(id);
      else if (m === "POST" && match[2] === "unmark") out = await prepare(id);
      else if (m === "POST" && match[2] === "result") {
        const body = await ctx.body(req);
        out = await finish(id, body.removed, body.code, body.verification);
      } else return false;
    } else if ((match = p.match(/^\/api\/accounts\/unmark\/([^/]+)$/)) && m === "POST")
      out = await unmark(match[1]);
    else if (p === "/api/accounts/tiktok/post" && m === "POST") {
      const b = await ctx.body(req);
      out = ctx.publicAnalysis(await openPost("tiktok", b.listingId, b.bookmarkId));
    } else if (
      (match = p.match(
        /^\/api\/(accounts|sessions)\/(instagram|x|tiktok)(?:\/(connect|login|context|browser\/check|bookmarks|source-health))?$/,
      ))
    ) {
      const [, group, name, action] = match;
      platform(name);
      if (group === "sessions" && m === "PUT") {
        const b = await ctx.body(req);
        if (typeof b.stayLogin !== "boolean")
          throw error("invalid_preference", "stay login diperlukan.");
        preferences[name] = b.stayLogin;
        ctx.writeJson(path.join(directory, "preferences.json"), preferences);
        out = sessions()[name];
      } else if (m === "DELETE" && !action) {
        await disconnect(name);
        out = group === "accounts" ? await accountList() : cookieStatus();
      } else if (group === "accounts" && m === "PUT" && !action) {
        const b = await ctx.body(req),
          username = String(b.username ?? "")
            .trim()
            .replace(/^@/, "");
        if (username.length > 80 || control(username))
          throw error("invalid_username", "label akun tidak valid.");
        const labels = ctx.readJson(path.join(ctx.config.data, "accounts.json"), {});
        labels[name] = username;
        ctx.writeJson(path.join(ctx.config.data, "accounts.json"), labels);
        out = await accountList();
      } else if (action === "connect" && m === "POST") {
        const b = await ctx.body(req);
        if (name === "tiktok" && !/^[A-Za-z0-9._]{1,80}$/.test(b.username || ""))
          throw error("account_identity_missing", "identitas akun belum teridentifikasi.");
        out = await importText(sessionText(name, b.cookies));
        if (name === "tiktok") await saveIdentity(name, b.username);
      } else if (action === "login" && m === "POST") {
        let state;
        try {
          if (available(name)) state = await restore(name);
        } catch (e) {
          if (e.code !== "secure_storage_failed") throw e;
        }
        await request(name, "login", { key: "login-" + randomUUID(), ...(state ? { state } : {}) });
        out = { status: "LOGIN_PENDING" };
      } else if (action === "login" && m === "GET") {
        const data = await request(name, "login-status");
        if (data.status === "CONNECTED") {
          await saveState(name, data.username, data.state, true);
          listings.delete(name);
          details.delete(name);
        }
        out = { status: data.status || "LOGIN_PENDING" };
      } else if (action === "context" && m === "GET") out = await context(name);
      else if (action === "browser/check" && m === "POST") {
        const b = await ctx.body(req);
        out = await context(name);
        await assertCookies(name, b.cookies);
      } else if (action === "source-health" && m === "GET") {
        const h = await health(name);
        out = {
          auth:
            h.state === "CONNECTED"
              ? "VALID"
              : ["EXPIRED", "LOGIN_REQUIRED", "DISCONNECTED"].includes(h.state)
                ? "EXPIRED"
                : h.state === "CHALLENGE_REQUIRED"
                  ? "CHALLENGE"
                  : "UNKNOWN",
          provider: provider.get(name) || "UNKNOWN",
          mutation: provider.get(name + "_mutation") || "UNKNOWN",
        };
      } else if (action === "bookmarks" && m === "POST") {
        const b = await ctx.body(req),
          c = await accountContext(name),
          offset = b.offset ?? 0;
        if (name === "tiktok") {
          const data = await use(name, "favorites", { offset });
          out = {
            listing: await favorites(
              c.url,
              offset,
              data.items,
              data.hasMore,
              (await restore(name)).cookies,
              data.complete,
            ),
            context: await context(name),
          };
        } else {
          const source =
            sources().find(
              (s) => s.platform === name && s.url.toLowerCase().startsWith(c.url.toLowerCase()),
            )?.url || c.url;
          out = { listing: await read(name, source, offset), context: await context(name) };
          provider.set(name, "HEALTHY");
        }
      } else return false;
    } else if ((match = p.match(/^\/api\/scraper\/status\/(instagram|x|tiktok)(\/failure)?$/))) {
      if (m === "GET") out = await health(match[1]);
      else if (m === "POST" && match[2]) {
        const b = await ctx.body(req);
        record(
          match[1],
          {
            session_expired: "EXPIRED",
            login_required: "LOGIN_REQUIRED",
            challenge_required: "CHALLENGE_REQUIRED",
          }[b.code] || "ERROR",
        );
        out = await health(match[1]);
      } else return false;
    } else if (
      (match = p.match(
        /^\/api\/bookmarks\/(instagram|x|tiktok)(?:\/(read|download|browser|session|favorites|posts\/([^/]+)(?:\/(resolve|browser|media))?))?$/,
      ))
    ) {
      const [, name, action, id, sub] = match,
        b = m === "GET" ? {} : await ctx.body(req);
      if (!action && m === "PUT") out = saveSource(name, b.url);
      else if (action === "read" && m === "POST") out = await read(name, b.url, b.offset ?? 0);
      else if (action === "download" && m === "POST")
        out = downloads(name, b).map(ctx.transfers.publicJob);
      else if (action === "browser" && m === "POST")
        out = { platform: name, url: saveSource(name, b.url).url };
      else if (action === "session" && m === "POST")
        out = await importText(sessionText(name, b.cookies));
      else if (action === "favorites" && name === "tiktok" && m === "POST")
        out = {
          listing: await favorites(b.url, b.offset, b.items, b.hasMore, b.cookies),
          status: cookieStatus(),
        };
      else if (id && m === "POST") {
        if (sub === "browser") out = { url: item(name, b.listingId, id).url };
        else if (sub === "media")
          out = {
            analysis: ctx.publicAnalysis(
              await browserPost(b.listingId, id, b.post, b.userAgent, b.cookies),
            ),
            status: cookieStatus(),
          };
        else if (sub === "resolve") {
          await assertCookies(name, b.cookies);
          out = {
            analysis: ctx.publicAnalysis(await openPost(name, b.listingId, id)),
            status: cookieStatus(),
          };
        } else out = ctx.publicAnalysis(await openPost(name, b.listingId, id));
      } else return false;
    } else return false;
    ctx.send(res, out);
    return true;
  }
  async function close() {
    closing = true;
    if (worker) {
      const child = worker;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          void stopWorker(child).catch(() => {});
          resolve();
        }, 8000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.stdin.end();
      });
    }
    for (const file of materialized.values()) fs.rmSync(file, { force: true });
    materialized.clear();
    fs.rmSync(runtime, { recursive: true, force: true });
  }
  return {
    route,
    close,
    cookieStatus,
    sessions,
    cookieFile,
    sessionRevision,
    authenticationFingerprint,
    validateTikTokSession,
    lastSnapshot,
    health,
    context,
    requireContext,
    importText,
    sessionText,
    read,
    favorites,
    openPost,
    downloads,
    start,
    prepare,
    finish,
    unmark,
    verifyX,
    request,
  };
}
