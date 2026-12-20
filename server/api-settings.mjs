import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const providers = ["tikwm", "brightdata", "apify"];
const defaultActors = {
  tiktok: "harshmaur~tiktok-scraper",
  instagram: "automation_craft~instagram-posts-scraper",
  x: "scrapysocial~x-twitter-scraper",
};
const actorVariables = { tiktok: "TIKTOK_ACTOR", instagram: "INSTAGRAM_ACTOR", x: "X_ACTOR" };
const validActors = (actors) =>
  actors &&
  typeof actors === "object" &&
  !Array.isArray(actors) &&
  Object.keys(actors).length === 3 &&
  Object.keys(defaultActors).every(
    (p) =>
      typeof actors[p] === "string" &&
      /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}~[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(actors[p]),
  );
const endpoints = {
  tikwm: "https://api.tikwmapi.com/dashboard_api/user/info",
  brightdata: "https://api.brightdata.com/zone/get_active_zones",
  apify: "https://api.apify.com/v2/users/me",
};

export function createApiSettings(ctx) {
  let serial = Promise.resolve();
  const file = ctx.safePath(ctx.config.data, path.join(ctx.config.data, "api-settings.dpapi"));
  const fail = (code, message) => ctx.error(code, message);
  const exclusive = (fn) => {
    const result = serial.then(fn);
    serial = result.catch(() => {});
    return result;
  };
  async function crypt(bytes, protect) {
    if (ctx.apiCrypt) return ctx.apiCrypt(bytes, protect);
    if (process.platform !== "win32")
      throw fail("secure_storage_failed", "Penyimpanan API memerlukan Windows DPAPI.");
    const script = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());$r=[Security.Cryptography.ProtectedData]::${protect ? "Protect" : "Unprotect"}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($r))`;
    const result = await ctx.run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { input: bytes.toString("base64"), timeout: 20000 },
    );
    if (result.code !== 0 || !/^[A-Za-z0-9+/=\s]+$/.test(result.stdout || ""))
      throw fail(
        "secure_storage_failed",
        "Konfigurasi API tidak dapat dibuka dengan akun Windows ini.",
      );
    return Buffer.from(result.stdout.trim(), "base64");
  }
  const validKey = (key) => typeof key === "string" && /^[\x21-\x7e]{8,512}$/.test(key);
  const validLabel = (label) =>
    typeof label === "string" &&
    label.length <= 60 &&
    ![...label].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  async function read() {
    if (!fs.existsSync(file)) return { version: 1, entries: [] };
    try {
      ctx.safePath(ctx.config.data, file);
      const state = JSON.parse((await crypt(fs.readFileSync(file), false)).toString());
      if (
        state.version !== 1 ||
        (state.apifyActors !== undefined && !validActors(state.apifyActors)) ||
        !Array.isArray(state.entries) ||
        state.entries.length > 10 ||
        state.entries.some(
          (e) =>
            !e ||
            !/^[a-f0-9-]{36}$/.test(e.id) ||
            !providers.includes(e.provider) ||
            !validKey(e.key) ||
            !validLabel(e.label) ||
            typeof e.enabled !== "boolean",
        )
      )
        throw Error();
      return state;
    } catch {
      throw fail(
        "secure_storage_failed",
        "Konfigurasi API tidak dapat dibaca. File asli tetap disimpan; periksa akun Windows atau backup.",
      );
    }
  }
  async function write(state) {
    const bytes = await crypt(Buffer.from(JSON.stringify(state)), true);
    ctx.safePath(ctx.config.data, file);
    fs.mkdirSync(ctx.config.data, { recursive: true });
    const temp = ctx.safePath(
      ctx.config.data,
      path.join(ctx.config.data, `api-${randomUUID()}.tmp`),
    );
    try {
      fs.writeFileSync(temp, bytes, { flag: "wx", mode: 0o600 });
      fs.renameSync(temp, file);
    } catch {
      throw fail("storage_failed", "Konfigurasi API gagal disimpan.");
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  const publicEntry = (e) => ({
    id: e.id,
    provider: e.provider,
    label: e.label,
    enabled: e.enabled,
    maskedKey: "••••" + e.key.slice(-4),
  });
  function actorConfig(state) {
    const actors = state.apifyActors
      ? { ...state.apifyActors }
      : Object.fromEntries(
          Object.entries(defaultActors).map(([p, fallback]) => [
            p,
            ctx.config.get(actorVariables[p], "") || fallback,
          ]),
        );
    const actorWarnings = [];
    for (const platform of Object.keys(defaultActors)) {
      if (!validActors({ ...defaultActors, [platform]: actors[platform] })) {
        actorWarnings.push(platform);
        actors[platform] = defaultActors[platform];
      }
    }
    return { actors, actorWarnings };
  }
  function tokenFor(state) {
    const saved = state.entries.find((e) => e.provider === "apify" && e.enabled);
    if (saved) return { token: saved.key, source: "settings" };
    const token = ctx.config.get("APIFY_API_TOKEN", "");
    return {
      token: validKey(token) ? token : "",
      source: validKey(token) ? "environment" : "none",
    };
  }
  const list = () =>
    exclusive(async () => {
      const state = await read(),
        selected = tokenFor(state);
      return {
        entries: state.entries.map(publicEntry),
        maxKeys: 10,
        apify: {
          ...actorConfig(state),
          tokenConfigured: !!selected.token,
          tokenSource: selected.source,
        },
      };
    });
  const setApifyActors = (actors) =>
    exclusive(async () => {
      if (!validActors(actors))
        throw fail("invalid_options", "Isi ketiga Actor dengan format owner~actor-name.");
      const state = await read();
      state.apifyActors = { ...actors };
      await write(state);
      return { actors: state.apifyActors };
    });
  // Server-only resolver. Never expose this object through an HTTP response.
  const resolveApify = (platform) =>
    exclusive(async () => {
      if (!Object.hasOwn(defaultActors, platform))
        throw fail("invalid_platform", "Platform Apify tidak didukung.");
      const state = await read();
      const config = actorConfig(state);
      if (config.actorWarnings.includes(platform))
        throw fail(
          "invalid_options",
          "Actor di environment tidak valid. Perbaiki dan simpan pemetaan di Settings.",
        );
      return { ...tokenFor(state), actor: config.actors[platform] };
    });
  function validate(input, existing) {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some((k) => !["provider", "label", "key", "enabled"].includes(k))
    )
      throw fail("invalid_options", "Konfigurasi API tidak valid.");
    const entry = { ...existing, ...input };
    entry.label ??= "";
    entry.enabled ??= true;
    if (
      !providers.includes(entry.provider) ||
      !validKey(entry.key) ||
      !validLabel(entry.label) ||
      typeof entry.enabled !== "boolean" ||
      (existing && entry.provider !== existing.provider)
    )
      throw fail(
        "invalid_options",
        "Penyedia, label, atau API key tidak valid (key 8–512 karakter tanpa spasi).",
      );
    return entry;
  }
  const add = (input) =>
    exclusive(async () => {
      const state = await read(),
        entry = validate(input);
      if (state.entries.length >= 10) throw fail("key_limit", "Maksimal 10 API key.");
      if (state.entries.some((e) => e.provider === entry.provider && e.key === entry.key))
        throw fail("duplicate_key", "Key ini sudah disimpan untuk penyedia tersebut.");
      entry.id = randomUUID();
      state.entries.push(entry);
      await write(state);
      return publicEntry(entry);
    });
  const update = (id, input) =>
    exclusive(async () => {
      const state = await read(),
        index = state.entries.findIndex((e) => e.id === id);
      if (index < 0) throw fail("not_found", "API key tidak ditemukan.");
      const entry = validate(input, state.entries[index]);
      if (
        state.entries.some(
          (e) => e.id !== id && e.provider === entry.provider && e.key === entry.key,
        )
      )
        throw fail("duplicate_key", "Key ini sudah disimpan untuk penyedia tersebut.");
      state.entries[index] = entry;
      await write(state);
      return publicEntry(entry);
    });
  const remove = (id) =>
    exclusive(async () => {
      const state = await read(),
        index = state.entries.findIndex((e) => e.id === id);
      if (index < 0) throw fail("not_found", "API key tidak ditemukan.");
      state.entries.splice(index, 1);
      await write(state);
      return { success: true };
    });
  const checking = new Set();
  async function check(id) {
    if (checking.has(id)) throw fail("busy", "Pengecekan key masih berjalan.");
    checking.add(id);
    try {
      const entry = await exclusive(async () => (await read()).entries.find((e) => e.id === id));
      if (!entry) throw fail("not_found", "API key tidak ditemukan.");
      const result = { status: "unavailable", checkedAt: new Date().toISOString() };
      try {
        const response = await (ctx.apiFetch || fetch)(endpoints[entry.provider], {
          method: "GET",
          headers:
            entry.provider === "tikwm"
              ? { "x-tikwmapi-key": entry.key }
              : { Authorization: `Bearer ${entry.key}` },
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        });
        if ([401, 403].includes(response.status)) {
          result.status = "access_denied";
          if (response.status === 401) result.status = "invalid_key";
          await response.body?.cancel();
        } else if (response.status === 429) {
          result.status = "limited";
          await response.body?.cancel();
        } else if (response.ok) {
          // Bound account responses and never forward their private fields or messages.
          const reader = response.body.getReader();
          let bytes = 0;
          const chunks = [];
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              bytes += value.length;
              if (bytes > 262144) throw Error();
              chunks.push(Buffer.from(value));
            }
          } finally {
            await reader.cancel();
          }
          const body = JSON.parse(Buffer.concat(chunks).toString());
          if (entry.provider === "tikwm") {
            if (body.code === 0 && body.data && typeof body.data === "object") {
              result.status = "connected";
              if (
                typeof body.data.quota_remaining === "number" &&
                Number.isFinite(body.data.quota_remaining)
              )
                result.quotaRemaining = body.data.quota_remaining;
            } else if ([10429, 10430].includes(body.code)) result.status = "limited";
            else if (body.code === 10401) result.status = "invalid_key";
          } else if (
            entry.provider === "apify" ? typeof body.data?.id === "string" : Array.isArray(body)
          )
            result.status = "connected";
        } else await response.body?.cancel();
      } catch {
        /* Return a generic state; upstream errors may contain credentials. */
      }
      return result;
    } finally {
      checking.delete(id);
    }
  }
  async function route(req, res, url) {
    if (url.pathname === "/api/api-settings/apify-actors" && req.method === "PUT") {
      ctx.send(res, await setApifyActors(await ctx.body(req)));
      return true;
    }
    if (url.pathname === "/api/api-settings") {
      if (req.method === "GET") ctx.send(res, await list());
      else if (req.method === "POST") ctx.send(res, await add(await ctx.body(req)));
      else return false;
      return true;
    }
    const match = url.pathname.match(/^\/api\/api-settings\/([a-f0-9-]{36})(\/check)?$/);
    if (!match) return false;
    if (match[2] && req.method === "POST") {
      await ctx.body(req);
      ctx.send(res, await check(match[1]));
    } else if (!match[2] && req.method === "PUT")
      ctx.send(res, await update(match[1], await ctx.body(req)));
    else if (!match[2] && req.method === "DELETE") {
      await ctx.body(req);
      ctx.send(res, await remove(match[1]));
    } else return false;
    return true;
  }
  return { list, add, update, remove, check, route, setApifyActors, resolveApify };
}
