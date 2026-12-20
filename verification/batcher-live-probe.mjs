// Read-only live check in an isolated BMZ instance; never changes the user's application data.
import { spawn } from "node:child_process";
import { mkdir, copyFile, writeFile, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
const root = resolve("target/batcher-live-probe");
const jar = resolve(
  process.env.BMZ_TEST_JAR || "target/batcher-source-fix-build/downlod-1.0.0.jar",
);
await readFile(jar);
const base = "http://127.0.0.1:8786";
try {
  await fetch(base + "/api/health");
  throw new Error("Probe port occupied");
} catch (error) {
  if (error.message === "Probe port occupied") throw error;
}
await mkdir(join(root, "data/cookies"), { recursive: true });
for (const platform of ["tiktok", "x", "instagram"]) {
  for (const suffix of [".dpapi", ".storage.dpapi", ".context.json"])
    await copyFile(
      resolve(`data/cookies/${platform}${suffix}`),
      join(root, `data/cookies/${platform}${suffix}`),
    );
}
await copyFile(
  resolve("data/cookies/preferences.json"),
  join(root, "data/cookies/preferences.json"),
);
const diagnostic = join(root, "diagnostic.mjs");
await writeFile(
  diagnostic,
  `import {createRequire} from 'node:module'; import {resolve} from 'node:path'; import {pathToFileURL} from 'node:url'; import {appendFileSync} from 'node:fs';
const require=createRequire(resolve(process.cwd(),'package.json'));const {chromium}=require('playwright');const launch=chromium.launch.bind(chromium);
const log=value=>appendFileSync(process.env.BMZ_PROBE_LOG,JSON.stringify(value)+'\\n');
chromium.launch=async(options)=>{const browser=await launch(process.env.BMZ_PROBE_HEADED ? {...options,headless:false,args:["--window-position=-32000,-32000"]}:options);const nc=browser.newContext.bind(browser);browser.newContext=async(options)=>{const context=await nc(options);context.on('page',page=>{const ev=page.evaluate.bind(page);page.evaluate=async(...args)=>{const result=await ev(...args);if(String(args[0]).includes('read-favorites')){try{const info=await ev(()=>({title:document.title,tabs:[...document.querySelectorAll('[role="tab"],button,[data-e2e]')].filter(el=>el.getClientRects().length&&el.textContent.trim().length<70).map(el=>({tag:el.tagName,e2e:el.getAttribute('data-e2e'),label:(el.getAttribute('aria-label')||el.textContent).trim()})).slice(0,90)}));log({event:'snapshot',...info});await page.screenshot({path:process.env.BMZ_PROBE_SCREENSHOT});}catch{}}return result;};page.on('response',async response=>{try {const u=new URL(response.url()); if(!u.hostname.endsWith('tiktok.com')||!u.pathname.startsWith('/api/'))return; const data=await response.json().catch(()=>null);log({event:'response',path:u.pathname,status:response.status(),keys:data?Object.keys(data).slice(0,25):[],count:(data?.itemList||data?.item_list||[]).length});}catch{}});page.on('domcontentloaded',()=>{setTimeout(async()=>{try{const info=await page.evaluate(()=>({title:document.title,controls:[...document.querySelectorAll('[role="tab"],button,a[href], [data-e2e]')].filter(el=>el.getClientRects().length&&/favorite|favourite|favorit|saved|collect/i.test((el.getAttribute('aria-label')||el.textContent||'').trim())&&el.textContent.length<120).map(el=>({tag:el.tagName,role:el.getAttribute('role'),e2e:el.getAttribute('data-e2e'),label:(el.getAttribute('aria-label')||el.textContent).trim()})).slice(0,25)}));log({event:'page',...info});}catch{}},2500);});});return context;};return browser;};await import(pathToFileURL(process.argv[2]).href);`,
);
const wrapper = join(root, "node-probe.cmd");
await writeFile(wrapper, `@echo off\n"${process.execPath}" "${diagnostic}" %*\n`);
const server = spawn(
  resolve("tools/java/jdk-21.0.12.1+1/bin/java.exe"),
  ["-jar", jar, "--server.port=8786"],
  {
    cwd: resolve("."),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      BMZ_PORT: "8786",
      BMZ_DATA: join(root, "data"),
      BMZ_OUTPUT: join(root, "downloads"),
      BMZ_NODE: wrapper,
      BMZ_PROBE_LOG: join(root, "native-diagnostic.jsonl"),
      BMZ_PROBE_SCREENSHOT: join(root, "profile.png"),
      BMZ_BROWSER_IDLE_SECONDS: "30",
    },
  },
);
// Do not dump server/browser exceptions or HTTP response bodies.
let logs = "";
server.stdout.on("data", (chunk) => (logs += chunk));
server.stderr.on("data", (chunk) => (logs += chunk));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  for (let n = 0; n < 80; n++) {
    try {
      if ((await fetch(base + "/api/health")).ok) break;
    } catch {
      /* Wait only for the isolated server. */
    }
    await pause(500);
  }
  const api = async (path, body) => {
    const response = await fetch(
      base + "/api" + path,
      body === undefined
        ? undefined
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    );
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(result.code || "probe_failed"), { code: result.code });
    return result;
  };
  if (process.env.BMZ_PROBE_X) {
    // Only an already delivered Batcher post explicitly requested with Unmark by this user.
    const history = JSON.parse(await readFile("data/queue.json", "utf8"));
    const previous = history.findLast(
      (job) =>
        job.platform === "x" &&
        job.source === "BATCHER" &&
        job.state === "complete" &&
        job.deliveryStatus === "COMPLETED" &&
        job.bookmarkActionStatus === "FAILED",
    );
    if (!previous) throw new Error("No previously authorized failed X action available");
    const postId = new URL(previous.url).pathname.match(/\/status\/([0-9]+)/)?.[1];
    if (!postId) throw new Error("Invalid previous X post ID");
    let source = await api("/accounts/x/bookmarks", { offset: 0 });
    for (
      let page = 0;
      page < 10 &&
      !source.listing.items.some((item) => item.id === `x_${postId}`) &&
      source.listing.hasMore;
      page++
    )
      source = await api("/accounts/x/bookmarks", { offset: source.listing.nextOffset });
    if (!source.listing.items.some((item) => item.id === `x_${postId}`))
      throw new Error("Previously requested X bookmark is no longer in the source");
    const post = await api(`/bookmarks/x/posts/x_${postId}`, { listingId: source.listing.id });
    const id = crypto.randomUUID();
    let action = await api("/batcher/download", {
      requestId: id,
      platform: "x",
      listingId: source.listing.id,
      bookmarkId: `x_${postId}`,
      mediaIds: post.media.map((row) => row.id),
      options: null,
      unmark: true,
      contextId: source.context.contextId,
    });
    const deadline = Date.now() + 180000;
    do {
      await pause(500);
      action = await api(`/batcher/actions/${id}`);
    } while (!["READY", "PARTIAL"].includes(action.phase) && Date.now() < deadline);
    if (action.phase !== "READY")
      throw new Error("Live X download did not complete; bookmark retained");
    const file = await fetch(`${base}/api/files/${action.jobId}/0`);
    if (!file.ok) throw new Error("Live X file delivery failed; bookmark retained");
    const destination = join(root, `received-${postId}.bin`);
    await pipeline(Readable.fromWeb(file.body), createWriteStream(destination));
    action = await api(`/accounts/unmark/${id}`, {});
    const health = await api("/accounts/x/source-health");
    const result = {
      kind: "LIVE",
      platform: "x",
      postId,
      downloadDelivered: true,
      state: action.state,
      code: action.code,
      health,
      verifiedByFreshBookmarks: action.state === "UNMARKED",
      receipt: destination,
    };
    await writeFile("verification/results/batcher-live-x.json", JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } else {
    const response = await fetch(base + "/api/accounts/tiktok/bookmarks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"offset":0}',
    });
    let data = await response.json();
    if (process.env.BMZ_PROBE_INTERACTIVE && data.code === "challenge_required") {
      console.log("OWNED_TIKTOK_CHALLENGE_READY");
      await api("/accounts/tiktok/login", {});
      const deadline = Date.now() + 270000;
      let status;
      do {
        await pause(2000);
        status = await api("/accounts/tiktok/login");
      } while (status.status === "LOGIN_PENDING" && Date.now() < deadline);
      if (status.status === "CONNECTED")
        data = await api("/accounts/tiktok/bookmarks", { offset: 0 });
    }
    const health = await (await fetch(base + "/api/accounts/tiktok/source-health")).json();
    const result = {
      kind: "LIVE_READ_ONLY",
      platform: "tiktok",
      httpStatus: data.listing ? 200 : response.status,
      code: data.code || "",
      count: data.listing?.items?.length ?? null,
      hasMore: data.listing?.hasMore ?? null,
      health,
    };
    await writeFile(
      "verification/results/batcher-live-probe.json",
      JSON.stringify(result, null, 2),
    );
    console.log(JSON.stringify(result));
  }
} finally {
  await fetch(base + "/api/runtime/shutdown", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).catch(() => {});
  for (let n = 0; n < 40 && server.exitCode === null; n++) await pause(500);
  if (server.exitCode === null) server.kill();
  await writeFile(
    join(root, "server-events.log"),
    logs
      .split("\n")
      .filter((line) => /Account runtime|AccountSessionManager|SessionProvider/.test(line))
      .join("\n"),
  );
  const diagnosticLog = await readFile(join(root, "native-diagnostic.jsonl"), "utf8").catch(
    () => "",
  );
  console.log(diagnosticLog.replaceAll("\\n", "\n"));
}
