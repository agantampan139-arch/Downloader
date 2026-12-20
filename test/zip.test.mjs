import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { zip } from "../server/zip.mjs";

test("ZIP streams exact unique media, Unicode names, empty file and rejects unsafe entries", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-zip-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = path.join(root, "a.bin"),
    b = path.join(root, "b.bin"),
    out = path.join(root, "selection.zip");
  fs.writeFileSync(a, Buffer.alloc(1024 * 1024, 0x97));
  fs.writeFileSync(b, "");
  await zip(
    [
      { path: a, name: "media_é.bin" },
      { path: b, name: "empty.bin" },
    ],
    out,
  );
  const python = path.resolve(".venv/Scripts/python.exe");
  const result = spawnSync(
    python,
    [
      "-B",
      "-c",
      'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.namelist()==["media_é.bin","empty.bin"]; assert z.read(z.namelist()[0])==bytes([151])*1048576; assert z.read("empty.bin")==b""',
      out,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr);
  await assert.rejects(zip([{ path: a, name: "../bad" }], path.join(root, "bad.zip")));
  await assert.rejects(
    zip(
      [
        { path: a, name: "same" },
        { path: b, name: "same" },
      ],
      path.join(root, "dup.zip"),
    ),
  );
  assert.equal(fs.existsSync(path.join(root, "bad.zip")), false);
});
