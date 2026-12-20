import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runMaintenance } from "../server/maintenance.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-maintenance-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(name, data = "old") {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    return file;
  }
  const binary = write("tools/yt-dlp.exe");
  write("candidate.exe", "candidate");
  const calls = [];
  const ctx = {
    config: {
      root,
      data: path.join(root, "data"),
      output: path.join(root, "downloads"),
      port: 18799,
      executable: () => binary,
    },
    extractor: { check: async () => ({ test: true }) },
    run: async (file, args) => {
      calls.push({ file, args });
      if (args.includes("--dump-single-json"))
        return { code: 0, stdout: JSON.stringify({ url: "https://media.invalid/video" }) };
      if (args.includes("--load-info-json"))
        fs.writeFileSync(path.join(path.dirname(args.at(-1)), "media_1.mp4"), "media");
      return { code: 0, stdout: "2026.11" };
    },
  };
  const offline = {
    fetch: async () => {
      throw Object.assign(Error(), { cause: { code: "ECONNREFUSED" } });
    },
  };
  return { root, write, binary, ctx, offline, calls };
}
test("cleanup previews then archives only development caches, preserving user data", async (t) => {
  const f = fixture(t);
  f.write("verification/__pycache__/cache.pyc");
  f.write("data/temp/user");
  f.write("downloads/video.mp4");
  const preview = await runMaintenance(f.ctx, ["clean-cache"], f.offline);
  assert.equal(preview.action, "preview");
  assert.equal(preview.files.length, 1);
  assert.ok(fs.existsSync(path.join(f.root, preview.files[0].path)));
  const result = await runMaintenance(f.ctx, ["clean-cache", "--apply"], f.offline);
  assert.equal(result.action, "archived");
  assert.ok(fs.existsSync(path.join(result.archive, preview.files[0].path)));
  assert.ok(fs.existsSync(path.join(f.root, "data/temp/user")));
  assert.ok(fs.existsSync(path.join(f.root, "downloads/video.mp4")));
});
test("update accepts only after analyze and nonempty download on all three platforms", async (t) => {
  const f = fixture(t);
  const result = await runMaintenance(
    f.ctx,
    ["update-extractor", "--candidate", "candidate.exe"],
    f.offline,
  );
  assert.equal(result.action, "updated");
  assert.equal(fs.readFileSync(f.binary, "utf8"), "candidate");
  assert.equal(fs.readFileSync(result.backup, "utf8"), "old");
  assert.equal(f.calls.filter((c) => c.args.includes("--dump-single-json")).length, 3);
  assert.equal(f.calls.filter((c) => c.args.includes("--load-info-json")).length, 3);
  assert.equal(
    f.calls.some((c) => c.args.includes("--update-to")),
    false,
  );
});
test("failed smoke preserves installed binary and releases lock", async (t) => {
  const f = fixture(t);
  f.ctx.run = async (_file, args) => ({
    code: args.includes("--dump-single-json") ? 1 : 0,
    stdout: "2026.11",
  });
  await assert.rejects(
    runMaintenance(f.ctx, ["update-extractor", "--candidate", "candidate.exe"], f.offline),
  );
  assert.equal(fs.readFileSync(f.binary, "utf8"), "old");
  assert.equal(fs.existsSync(path.join(f.root, ".bmz-maintenance.lock")), false);
});
test("post-install failure restores exact previous binary", async (t) => {
  const f = fixture(t),
    run = f.ctx.run;
  let versions = 0;
  f.ctx.run = async (file, args) =>
    file === f.binary && args.includes("--version") && ++versions === 2
      ? { code: 1 }
      : run(file, args);
  await assert.rejects(
    runMaintenance(f.ctx, ["update-extractor", "--candidate", "candidate.exe"], f.offline),
  );
  assert.equal(fs.readFileSync(f.binary, "utf8"), "old");
});
test("refuses active server, unsafe platform URL, external candidate, and existing lock", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    runMaintenance(f.ctx, ["clean-cache", "--apply"], { fetch: async () => ({}) }),
    /aktif/,
  );
  await assert.rejects(
    runMaintenance(f.ctx, ["update-extractor", "--tiktok", "http://tiktok.com/x"], f.offline),
    /HTTPS/,
  );
  await assert.rejects(
    runMaintenance(f.ctx, ["update-extractor", "--candidate", "../outside.exe"], f.offline),
    /luar/,
  );
  f.write(".bmz-maintenance.lock", "busy");
  await assert.rejects(runMaintenance(f.ctx, ["clean-cache", "--apply"], f.offline), /terkunci/);
});
test("protects configured data nested under cache", async (t) => {
  const f = fixture(t);
  f.write("verification/__pycache__/cache");
  f.ctx.config.data = path.join(f.root, "verification/__pycache__");
  assert.equal((await runMaintenance(f.ctx, ["clean-cache"], f.offline)).files.length, 0);
});
test("rejects junctions in cleanup cache tree", async (t) => {
  const f = fixture(t);
  f.write("verification/__pycache__/cache");
  f.write("data/user");
  fs.symlinkSync(
    path.join(f.root, "data"),
    path.join(f.root, "verification/__pycache__/linked"),
    "junction",
  );
  await assert.rejects(runMaintenance(f.ctx, ["clean-cache"], f.offline), /Symlink/);
  assert.ok(fs.existsSync(path.join(f.root, "data/user")));
});
