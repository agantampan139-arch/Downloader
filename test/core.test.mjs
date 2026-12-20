import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createContext, secureRequest } from "../server/core.mjs";
test("child utilities never inherit the Apify server token", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-child-env-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = createContext({
    root,
    env: { APIFY_API_TOKEN: "secret-test-token", apify_api_token: "alternate-secret" },
  });
  const result = await ctx.run(process.execPath, [
    "-e",
    "console.log(Object.keys(process.env).some(k=>k.toUpperCase()==='APIFY_API_TOKEN'))",
  ]);
  assert.equal(result.stdout.trim(), "false");
});

test("config, atomic persistence and traversal fail closed without changing source", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-core-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, ".env"), "BMZ_PORT=8766\nBMZ_DATA=private\n");
  const ctx = createContext({ root, env: { BMZ_PORT: "0" } });
  assert.equal(ctx.config.port, 0);
  assert.equal(ctx.config.data, path.join(root, "private"));
  const ffmpeg = path.join(
    root,
    "tools/ffmpeg/nested-release/bin",
    process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
  );
  fs.mkdirSync(path.dirname(ffmpeg), { recursive: true });
  fs.writeFileSync(ffmpeg, "fixture");
  assert.equal(ctx.config.executable("ffmpeg"), ffmpeg);
  const file = path.join(ctx.config.data, "state.json");
  ctx.writeJson(file, { ready: true });
  assert.deepEqual(ctx.readJson(file, null), { ready: true });
  fs.writeFileSync(file, "{broken");
  assert.throws(() => ctx.readJson(file, []), { code: "storage_invalid" });
  assert.throws(() => ctx.safePath(root, path.join(root, "..", "outside")), {
    code: "invalid_path",
  });
  const nested = path.join(root, "folder");
  fs.mkdirSync(nested);
  fs.symlinkSync(
    nested,
    path.join(root, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(() => ctx.safePath(root, path.join(root, "linked", "state.json")), {
    code: "invalid_path",
  });
  const req = {
    headers: { host: "127.0.0.1:8765", origin: "http://127.0.0.1:8765" },
    socket: { localPort: 8765, remoteAddress: "127.0.0.1" },
  };
  assert.equal(secureRequest(req), true);
  assert.equal(
    secureRequest({ ...req, headers: { ...req.headers, origin: "http://evil.test" } }),
    false,
  );
  assert.equal(secureRequest({ ...req, headers: { host: "evil.test:8765" } }), false);
  assert.equal(
    secureRequest({ ...req, headers: { ...req.headers, "sec-fetch-site": "cross-site" } }),
    false,
  );
  const multipart = Readable.from([
    Buffer.from(
      '--abc\r\nContent-Disposition: form-data; name="file"; filename="test.png"\r\nContent-Type: image/png\r\n\r\nhello\r\n--abc--\r\n',
    ),
  ]);
  multipart.headers = { "content-type": "multipart/form-data; boundary=abc" };
  const parts = await ctx.multipart(multipart);
  assert.equal(parts.file.data.toString(), "hello");
  const proc = await ctx.run(process.execPath, [
    "-e",
    'process.stdout.write("ok");process.stderr.write("err")',
  ]);
  assert.equal(proc.code, 0);
  assert.equal(proc.stdout, "ok");
  assert.equal(proc.stderr, "err");
  const analysis = ctx.publicAnalysis({
    jobId: "a",
    url: "secret",
    media: [{ id: "m", engine: "yt-dlp", detail: { cookie: "secret" }, formats: [] }],
  });
  assert.equal(JSON.stringify(analysis).includes("secret"), false);
});
