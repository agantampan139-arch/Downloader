import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createContext } from "../server/core.mjs";
import { createAccounts } from "../server/accounts.mjs";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-readonly-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = createContext({ root, env: {} });
  let calls = 0;
  ctx.transfers = {
    save() {},
    selected() {
      calls++;
    },
  };
  ctx.accountRequest = async () => {
    calls++;
    return {};
  };
  const accounts = createAccounts(ctx);
  t.after(() => accounts.close());
  return { accounts, calls: () => calls };
}
test("batcher rejects cleanup before any side effect", async (t) => {
  const f = fixture(t);
  for (const platform of ["tiktok", "instagram", "x"]) {
    await assert.rejects(f.accounts.start({ platform, unmark: true }), {
      code: "batcher_read_only",
      status: 409,
    });
  }
  assert.equal(f.calls(), 0);
});
test("legacy batcher action cannot invoke cleanup", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.accounts.prepare(randomUUID()), { code: "batcher_read_only" });
  await assert.rejects(f.accounts.unmark(randomUUID()), { code: "batcher_read_only" });
  assert.equal(f.calls(), 0);
});
