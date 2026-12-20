import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createApplication } from "../server/server.mjs";

test("real HTTP preserves UI, localhost security, safe errors, SSE and shutdown", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-http-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "src/main/resources/static"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/main/resources/static/index.html"),
    "<title>BMZ fixture</title>",
  );
  const services = {
    extractor: { health: () => ({}) },
    accounts: { cookieStatus: () => ({}) },
    profiles: {},
    transfers: { snapshot: () => [], close: () => {} },
  };
  const app = await createApplication({ root, env: { BMZ_PORT: "0" }, services });
  t.after(() => app.close());
  const response = await fetch(app.url);
  assert.equal(await response.text(), "<title>BMZ fixture</title>");
  assert.equal(response.status, 200);
  const health = await (await fetch(app.url + "/api/health")).json();
  assert.equal(health.runtime, "node");
  assert.equal(
    (await fetch(app.url + "/api/health", { headers: { Origin: "http://evil.test" } })).status,
    403,
  );
  assert.equal(
    (await fetch(app.url + "/api/health", { headers: { "Sec-Fetch-Site": "cross-site" } })).status,
    403,
  );
  const hostAttack = await new Promise((resolve, reject) => {
    const r = http.get(app.url + "/api/health", { headers: { Host: "evil.test" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    r.on("error", reject);
  });
  assert.equal(hostAttack, 403);
  const malformed = await new Promise((resolve, reject) => {
    const request = http.get(
      { hostname: "127.0.0.1", port: new URL(app.url).port, path: "http://[" },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    request.setTimeout(1500, () =>
      request.destroy(Error("invalid target did not receive response")),
    );
    request.on("error", reject);
  });
  assert.equal(malformed, 400);
  assert.equal((await fetch(app.url + "/.env")).status, 404);
  assert.equal((await fetch(app.url + "/%2e%2e%5c.env")).status, 404);
  const missing = await fetch(app.url + "/api/missing");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, "not_found");
  const controller = new AbortController();
  const events = await fetch(app.url + "/api/events", { signal: controller.signal });
  const first = await events.body.getReader().read();
  assert.match(Buffer.from(first.value).toString(), /event: queue\ndata: \[\]/);
  controller.abort();
});
