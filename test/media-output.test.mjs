import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeOutput } from "../server/media-output.mjs";

function ff(args) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args], {
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
}
test("real WebP becomes PNG and MKV becomes MP4 with audio and dimensions preserved", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-format-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const image = path.join(dir, "photo.webp"),
    video = path.join(dir, "video.mkv");
  ff(["-f", "lavfi", "-i", "color=red:s=64x48", "-frames:v", "1", image]);
  ff([
    "-f",
    "lavfi",
    "-i",
    "color=blue:s=64x48:r=10",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440",
    "-t",
    "0.3",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    video,
  ]);
  const ctx = {
    config: { executable: (x) => x },
    run: async (tool, args) => {
      const r = spawnSync(tool, args, { encoding: "utf8" });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    error: (code, msg) => Object.assign(new Error(msg), { code }),
  };
  const [png] = await normalizeOutput(ctx, [image], "image");
  assert.equal(path.extname(png), ".png");
  assert.equal(fs.readFileSync(png).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const [mp4] = await normalizeOutput(ctx, [video], "video");
  const probe = JSON.parse(
    spawnSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", mp4], {
      encoding: "utf8",
    }).stdout,
  );
  assert.match(probe.format.format_name, /mp4/);
  assert.equal(probe.streams.find((s) => s.codec_type === "video").width, 64);
  assert.ok(probe.streams.some((s) => s.codec_type === "audio"));
  const fallback = path.join(dir, "fallback.mkv");
  ff(["-f", "lavfi", "-i", "color=green:s=64x48:r=10", "-t", "0.3", "-c:v", "ffv1", fallback]);
  const realRun = ctx.run;
  ctx.run = async (tool, args) => (args.includes("copy") ? { code: 1 } : realRun(tool, args));
  const [encoded] = await normalizeOutput(ctx, [fallback], "video");
  assert.equal(path.extname(encoded), ".mp4");
  assert.equal(fs.statSync(encoded).size > 0, true);
  const encodedProbe = JSON.parse(
    spawnSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", encoded], {
      encoding: "utf8",
    }).stdout,
  );
  assert.equal(encodedProbe.streams[0].codec_name, "h264");
});

test("conversion failures and cancellation do not return a source as a successful result", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-format-fail-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "bad.webp");
  fs.writeFileSync(file, "not media");
  const ctx = {
    config: { executable: (x) => x },
    run: async () => ({ code: 1 }),
    error: (code, msg) => Object.assign(new Error(msg), { code }),
  };
  await assert.rejects(normalizeOutput(ctx, [file], "image"), { code: "conversion_failed" });
  const signal = AbortSignal.abort();
  await assert.rejects(normalizeOutput(ctx, [file], "image", signal), { code: "stopped" });
  assert.equal(fs.existsSync(file), true);
  ctx.run = async (_tool, args) => {
    fs.writeFileSync(args.at(-1), "incomplete bytes");
    return { code: null };
  };
  await assert.rejects(normalizeOutput(ctx, [file], "image"), { code: "conversion_failed" });
});
