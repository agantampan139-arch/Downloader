import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createContext } from "../server/core.mjs";
import { createProfiles, publicAddress } from "../server/profiles.mjs";
function fixture(t, format = "png_pipe", codec = "png") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-profiles-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = createContext({ root, env: {} });
  ctx.run = async (_exe, args) => ({
    code: 0,
    stdout: args.includes("-show_streams")
      ? JSON.stringify({
          streams: [{ codec_type: "video", codec_name: codec, width: 100, height: 200 }],
          format: { format_name: format },
        })
      : "",
    stderr: "",
  });
  return { profiles: createProfiles(ctx), ctx, root };
}
test("staging validates real decoder metadata and save preserves crop", async (t) => {
  const { profiles: p } = fixture(t);
  const media = await p.stage("avatar", Buffer.from("mock image"));
  assert.equal(media.mediaType, "image");
  const saved = p.save({ username: " @owner ", avatar: { ...media, scale: 2 }, banner: null });
  assert.equal(saved.username, "owner");
  assert.equal(p.read().profile.avatar.scale, 2);
  assert.match(p.file(media.source), /avatar/);
  assert.throws(() => p.save({ ...saved, avatar: { ...saved.avatar, width: 999 } }), {
    code: "invalid_profile",
  });
  assert.throws(() => p.save({ ...saved, avatar: { ...saved.avatar, positionX: NaN } }), {
    code: "invalid_profile",
  });
});
test("avatar rejects animated/video format; banner preserves GIF", async (t) => {
  const { profiles: p } = fixture(t, "gif", "gif");
  await assert.rejects(p.stage("avatar", Buffer.from("gif")), { code: "invalid_profile" });
  const media = await p.stage("banner", Buffer.from("gif"));
  assert.equal(media.mediaType, "gif");
  assert.equal(media.aspectRatio, "3:1");
  assert.throws(() => p.file("../escape"), { code: "invalid_profile" });
});
test("remote media refuses private and mapped loopback addresses", async (t) => {
  for (const ip of [
    "127.0.0.1",
    "10.1.1.1",
    "192.168.0.1",
    "100.64.0.1",
    "::1",
    "fc00::1",
    "::ffff:127.0.0.1",
    "fe80::1",
  ])
    assert.equal(publicAddress(ip), false, ip);
  assert.equal(publicAddress("8.8.8.8"), true);
  const { profiles: p } = fixture(t);
  await assert.rejects(p.stageUrl("banner", "http://127.0.0.1/private"), {
    code: "invalid_profile",
  });
  await assert.rejects(p.stageUrl("avatar", "file:///secret"), { code: "invalid_profile" });
});
test("decode failure and oversized media leave no staged file", async (t) => {
  const { profiles: p, ctx, root } = fixture(t);
  ctx.run = async () => ({ code: 1, stdout: "", stderr: "" });
  await assert.rejects(p.stage("avatar", Buffer.from("broken")), { code: "invalid_profile" });
  assert.deepEqual(fs.readdirSync(path.join(root, "data/profile/staging")), []);
  await assert.rejects(p.stage("avatar", Buffer.alloc(16 * 1024 * 1024 + 1)), {
    code: "invalid_profile",
  });
});
