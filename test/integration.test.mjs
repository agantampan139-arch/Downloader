import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { createContext } from "../server/core.mjs";
import { createApplication } from "../server/server.mjs";

test(
  "real Node HTTP and browser preserve analyze, delivery, ZIP, history, settings and disconnected views",
  { timeout: 60000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-integration-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.cpSync("src/main/resources", path.join(root, "src/main/resources"), { recursive: true });
    const fixture = path.join(root, "fixture-cli.cjs");
    fs.writeFileSync(
      fixture,
      `
    const fs=require('node:fs'),path=require('node:path');
    const args=process.argv.slice(3),tool=path.basename(process.argv[2]);
    if(args.includes('--version')||args.includes('-version')) {console.log('2026.1.1');process.exit(0);}
    if(args.includes('--list-impersonate-targets')) {console.log('Chrome-120 Windows-10');process.exit(0);}
    const url=args.at(-1),id=url.match(/\\/(\\d+)(?:\\/|$)/)?.[1]||'123';
    if(args.includes('--dump-single-json')) {
      console.log(JSON.stringify({id,uploader_id:'owner',title:'fixture post '+id,webpage_url:url,formats:[{format_id:'720',ext:'mp4',vcodec:'h264',acodec:'aac',height:720,url:'https://v16.tiktokcdn.com/'+id+'.mp4'}]}));process.exit(0);
    }
    if(args.includes('--dump-json')) {console.log('[]');process.exit(0);}
    if(args.includes('-i')) {
      fs.copyFileSync(args[args.indexOf('-i')+1],args.at(-1));process.exit(0);
    }
    let output;
    if(args.includes('-o'))output=args[args.indexOf('-o')+1].replace('%(ext)s','mp4');
    else output=path.join(args[args.indexOf('-D')+1],args[args.indexOf('-f')+1].replace('{extension}','mp4'));
    fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,'BMZ_FIXTURE_MEDIA');
    console.log('BMZ:100.0%|1MiB/s|0:00');console.log('BMZ_FILE:'+output);
  `,
    );
    const ctx = createContext({
      root,
      env: { BMZ_PORT: "0", BMZ_RETRIES: "1", BMZ_NO_BROWSER: "1" },
    });
    const realRun = ctx.run;
    ctx.run = (executable, args, options) =>
      realRun(process.execPath, [fixture, executable, ...args], options);
    const app = await createApplication({ context: ctx });
    t.after(() => app.close());
    async function api(endpoint, data, method = data ? "POST" : "GET") {
      const response = await fetch(app.url + "/api" + endpoint, {
        method,
        headers: data ? { "Content-Type": "application/json" } : {},
        body: data ? JSON.stringify(data) : undefined,
      });
      const result = await response.json();
      assert.ok(response.ok, JSON.stringify(result));
      return result;
    }
    const health = await api("/health");
    assert.equal(health.runtime, "node");
    assert.ok(Object.values(health.dependencies).every((v) => v.available));
    assert.equal(health.dependencies.dependencies, undefined);
    assert.deepEqual(await api("/queue"), []);
    const analysis = await api("/analyze", { url: "https://www.tiktok.com/@owner/video/123" });
    assert.equal(analysis.media.length, 1);
    assert.equal(analysis.media[0].engine, undefined);
    assert.equal(analysis.media[0].detail, undefined);
    const job = await api("/download?async=true", {
      jobId: analysis.jobId,
      mediaIds: analysis.media.map((m) => m.id),
      options: {},
    });
    const wait = async (endpoint, states = ["ready", "READY", "complete", "COMPLETED"]) => {
      for (let i = 0; i < 100; i++) {
        const state = await api(endpoint);
        if (states.includes(state.state)) return state;
        if (["failed", "FAILED"].includes(state.state)) throw Error(JSON.stringify(state));
        await new Promise((r) => setTimeout(r, 30));
      }
      throw Error("fixture work timed out");
    };
    await wait("/queue/" + job.id);
    assert.throws(() => ctx.transfers.assertDelivered(ctx.transfers.get(job.id)));
    const head = await fetch(app.url + `/api/files/${job.id}/0`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal((await api("/queue/" + job.id)).state, "ready");
    const media = await fetch(app.url + `/api/files/${job.id}/0`);
    assert.equal(await media.text(), "BMZ_FIXTURE_MEDIA");
    assert.equal((await wait("/queue/" + job.id, ["complete"])).state, "complete");
    ctx.transfers.assertDelivered(ctx.transfers.get(job.id));
    const bundle = await api("/bundles", {});
    const jobs = await api("/queue", {
      urls: ["https://www.tiktok.com/@owner/video/124", "https://www.tiktok.com/@owner/video/125"],
      options: {},
      bundleId: bundle.id,
    });
    assert.equal(jobs.length, 2);
    await api(`/bundles/${bundle.id}/seal`, {});
    await wait(`/bundles/${bundle.id}`);
    const packed = await fetch(app.url + `/api/bundles/${bundle.id}/file`);
    const zip = Buffer.from(await packed.arrayBuffer());
    assert.equal(zip.readUInt32LE(), 0x04034b50);
    assert.equal((await wait(`/bundles/${bundle.id}`, ["COMPLETED"])).state, "COMPLETED");
    assert.ok(jobs.every((j) => ctx.transfers.get(j.id).deliveryStatus === "COMPLETED"));
    const accounts = await api("/accounts");
    assert.equal(accounts.length, 3);
    assert.ok(accounts.every((a) => a.status === "NOT_CONNECTED"));
    assert.equal((await api("/settings", { concurrency: 1 }, "PUT")).concurrency, 1);
    assert.equal((await api("/profile")).profile.username, "bmz");
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ acceptDownloads: true });
    const errors = [],
      badResponses = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.url().startsWith(app.url + "/api/") && r.status() >= 400)
        badResponses.push([r.url(), r.status()]);
    });
    await page.route("**/*", (route) =>
      route.request().url().startsWith(app.url) ? route.continue() : route.abort(),
    );
    await page.goto(app.url);
    await page.locator("#url").fill("https://www.tiktok.com/@owner/video/126");
    await page.locator("#analyze").click();
    await page.waitForFunction(() => document.getElementById("results").hidden === false);
    const download = page.waitForEvent("download");
    await page.locator("#download").click();
    const received = await download;
    const receivedPath = path.join(root, "browser-received.mp4");
    await received.saveAs(receivedPath);
    assert.equal(fs.readFileSync(receivedPath, "utf8"), "BMZ_FIXTURE_MEDIA");
    for (const view of ["settings", "profile", "download-status", "scraper", "batcher"]) {
      await page
        .locator('[data-view="' + view + '"]')
        .first()
        .click();
      await page.waitForFunction((v) => !document.getElementById(v + "-view").hidden, view);
    }
    await page.reload();
    await page.waitForFunction(() => !document.getElementById("batcher-view").hidden);
    assert.deepEqual(errors, []);
    assert.ok(
      badResponses.every(
        ([url, status]) =>
          new URL(url).pathname === "/api/accounts/tiktok/context" && status === 422,
      ),
      "only the unauthenticated context guard may reject disconnected views",
    );
    assert.ok((await api("/queue")).length >= 4);
  },
);
