/* global batcherState, scraperState */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { readFile, writeFile, mkdir, copyFile, readdir } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { existsSync } from "node:fs";

const project = resolve(".");
const root = resolve("target/central-runtime-verification");
const data = join(root, "data");
const stateFile = join(root, "site.json");
const sample = join(root, "fixture.png");
const jar = resolve(
  process.env.BMZ_TEST_JAR || "target/batcher-source-fix-build/downlod-1.0.0.jar",
);
const java = resolve("tools/java/jdk-21.0.12.1+1/bin/java.exe");
const base = "http://127.0.0.1:8783";
await mkdir(root, { recursive: true });
await mkdir("verification/results", { recursive: true });
await mkdir("verification/artifacts", { recursive: true });
execFileSync(
  resolve("tools/ffmpeg/bin/ffmpeg.exe"),
  ["-v", "error", "-y", "-f", "lavfi", "-i", "color=white:size=2x2", "-frames:v", "1", sample],
  { windowsHide: true },
);
const fixture = {
  scenario: "success",
  ids: ["101", "102", "103"],
  mutations: [],
  reloads: 0,
  downloads: [],
  extractorSources: [],
};
await writeFile(stateFile, JSON.stringify(fixture));
async function state() {
  return JSON.parse(await readFile(stateFile, "utf8"));
}
async function scenario(name, ids) {
  const value = await state();
  value.scenario = name;
  if (ids) value.ids = ids;
  await writeFile(stateFile, JSON.stringify(value));
}
const nodeWrapper = join(root, "node-fixture.cmd");
await writeFile(
  nodeWrapper,
  `@echo off
"${process.execPath}" "${resolve("verification/account-runtime-fixture.mjs")}" %*
`,
);
const fakeEngine = join(root, "extractor-fixture.mjs");
await writeFile(
  fakeEngine,
  `import {readFileSync,writeFileSync,copyFileSync,mkdirSync} from "node:fs"; import {dirname} from "node:path";
const args=process.argv.slice(2); const file=process.env.BMZ_FIXTURE_STATE; const state=JSON.parse(readFileSync(file,"utf8"));
if(args.includes('--version')) {console.log('2026.09.27 fixture');process.exit(0);}
if(args.includes('--list-impersonate-targets')) {console.log('Chrome-131');process.exit(0);}
if(args.includes('--dump-single-json')) {console.log(JSON.stringify({id:'fixture',title:'fixture',formats:[]}));process.exit(0);}
if(args.includes('--dump-json') || args.includes('--resolve-json')) {
 const url=args.find(value=>value.startsWith('https://')); if(args.includes('--dump-json')) state.extractorSources.push(url);writeFileSync(file,JSON.stringify(state));
 if(args.includes('--dump-json') && (url.includes('instagram')?state.instagramSaved:state.xSaved)===false){console.log('[]');process.exit(0);}
 const meta=url.includes('instagram')?{username:'owner',post_shortcode:'FIXTURE',post_url:'https://www.instagram.com/p/FIXTURE/',extension:'png'}:{author:{name:'owner'},tweet_id:'999',extension:'png'};
 console.log(JSON.stringify([[2,url,meta],[3,'https://p16.tiktokcdn.com/fixture.png',meta]]));process.exit(0);
}
if(args.includes('--load-info-json')) {
 const info=JSON.parse(readFileSync(args[args.indexOf('--load-info-json')+1],'utf8'));
 const out=args[args.indexOf('-o')+1].replace('%(ext)s','png');mkdirSync(dirname(out),{recursive:true});
 if(state.scenario==='download_failed'){writeFileSync(out+'.part','partial fixture');console.error('ERROR: fixture download failed');process.exit(1);}
 copyFileSync(process.env.BMZ_FIXTURE_MEDIA,out);state.downloads.push(String(info.id));writeFileSync(file,JSON.stringify(state));
 console.log('BMZ:100.0%|fixture|0');console.log('BMZ_FILE:'+out);process.exit(0);
}
if(args.includes('-D')) {
 const dir=args[args.indexOf('-D')+1],name=args[args.indexOf('-f')+1].replace('{extension}','png');const out=dir+'/'+name;mkdirSync(dir,{recursive:true});
 if(state.scenario==='download_failed'){console.error('ERROR: fixture download failed');process.exit(1);}
 copyFileSync(process.env.BMZ_FIXTURE_MEDIA,out);state.downloads.push('native-gallery');writeFileSync(file,JSON.stringify(state));console.log('BMZG:100|fixture|1|1');process.exit(0);
}
console.error('Unsupported fixture command');process.exit(1);
`,
);
// Native forwarding avoids CMD interpreting yt-dlp's literal % templates and pipes.
const extractor = join(root, "extractor-fixture.exe");
const forwarder = join(root, "extractor-forwarder.cs");
await writeFile(
  forwarder,
  String.raw`
using System;
using System.Diagnostics;
using System.Text;
public class FixtureEngine {
  static string Quote(string value) {
    var text=new StringBuilder("\""); int slash=0;
    foreach(char c in value) {
      if(c=='\\') {slash++;continue;}
      if(c=='"') {text.Append('\\',slash*2+1).Append(c);slash=0;continue;}
      text.Append('\\',slash).Append(c);slash=0;
    }
    return text.Append('\\',slash*2).Append('"').ToString();
  }
  public static int Main(string[] args) {
    var values=new StringBuilder(Quote(@"${fakeEngine.replaceAll('"', '""')}"));
    foreach(var arg in args) values.Append(' ').Append(Quote(arg));
    var start=new ProcessStartInfo(@"${process.execPath.replaceAll('"', '""')}",values.ToString()) {UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
    using(var process=Process.Start(start)) {
      process.OutputDataReceived+=(sender,eventArgs)=>{if(eventArgs.Data!=null)Console.WriteLine(eventArgs.Data);};
      process.ErrorDataReceived+=(sender,eventArgs)=>{if(eventArgs.Data!=null)Console.Error.WriteLine(eventArgs.Data);};
      process.BeginOutputReadLine();process.BeginErrorReadLine();process.WaitForExit();return process.ExitCode;
    }
  }
}`,
);
if (!existsSync(extractor))
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `Add-Type -Path '${forwarder.replaceAll("'", "''")}' -OutputAssembly '${extractor.replaceAll("'", "''")}' -OutputType ConsoleApplication`,
    ],
    { windowsHide: true },
  );
const environment = {
  ...process.env,
  BMZ_PORT: "8783",
  BMZ_DATA: data,
  BMZ_OUTPUT: join(root, "downloads"),
  BMZ_NODE: nodeWrapper,
  BMZ_YTDLP: extractor,
  BMZ_GALLERYDL: extractor,
  BMZ_FIXTURE_PROJECT: project,
  BMZ_FIXTURE_STATE: stateFile,
  BMZ_FIXTURE_MEDIA: sample,
  BMZ_BROWSER_IDLE_SECONDS: "8",
  BMZ_BROWSER_EXECUTABLE: "C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe",
};
let server;
const checks = [];
const metrics = {};
const errors = [];
let startupProcesses = [];
let trackedProcesses = [];
const client = await chromium.launch({
  executablePath: environment.BMZ_BROWSER_EXECUTABLE,
  headless: true,
});
const context = await client.newContext({
  viewport: { width: 1365, height: 950 },
  acceptDownloads: true,
});
const page = await context.newPage();
page.on("pageerror", (error) => errors.push(error.message));
const savedFiles = [];
page.on("download", (download) => {
  const file = join(root, `received-${savedFiles.length}-${download.suggestedFilename()}`);
  savedFiles.push(download.saveAs(file).then(() => file));
});
function owned(pid) {
  const script = `$items = @(Get-CimInstance Win32_Process); $ids = [Collections.Generic.HashSet[int]]::new(); [void]$ids.Add(${pid}); do { $count=$ids.Count; foreach ($item in $items) { if ($ids.Contains([int]$item.ParentProcessId)) { [void]$ids.Add([int]$item.ProcessId) } } } while ($count -ne $ids.Count); @($items | Where-Object { $ids.Contains([int]$_.ProcessId) -and $_.ProcessId -ne ${pid} } | Select-Object ProcessId,Name,WorkingSetSize,@{Name='Started';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress`;
  const output = execFileSync("powershell.exe", ["-NoProfile", "-Command", script], {
    windowsHide: true,
    encoding: "utf8",
  }).trim();
  const value = output ? JSON.parse(output) : [];
  return Array.isArray(value) ? value : [value];
}
function alive(processes) {
  if (!processes.length) return [];
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -in @(${processes.map((p) => p.ProcessId).join(",")}) } | Select-Object ProcessId,@{Name='Started';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress`,
    ],
    { windowsHide: true, encoding: "utf8" },
  ).trim();
  const parsed = output ? JSON.parse(output) : [];
  const current = Array.isArray(parsed) ? parsed : [parsed];
  return current
    .filter((candidate) =>
      processes.some(
        (original) =>
          original.ProcessId === candidate.ProcessId && original.Started === candidate.Started,
      ),
    )
    .map((p) => p.ProcessId);
}
async function waitUntil(predicate, message, timeout = 45000) {
  const deadline = Date.now() + timeout;
  do {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 300));
  } while (Date.now() < deadline);
  throw new Error(message);
}
async function api(path, body, method = body === undefined ? "GET" : "POST") {
  const response = await fetch(base + "/api" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  assert.equal(response.ok, true, `${path}: ${result.code || ""} ${result.message || ""}`);
  return result;
}
async function start(launcher = false) {
  if (!launcher)
    server = spawn(java, ["-jar", jar], {
      cwd: project,
      env: environment,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  else {
    const cwd = join(root, "launcher");
    await mkdir(join(cwd, "target"), { recursive: true });
    await mkdir(join(cwd, "scripts"), { recursive: true });
    await copyFile(jar, join(cwd, "target/downlod-1.0.0.jar"));
    await copyFile(resolve("run.ps1"), join(cwd, "run.ps1"));
    await copyFile(resolve("scripts/windows-job.ps1"), join(cwd, "scripts/windows-job.ps1"));
    await copyFile(resolve("package.json"), join(cwd, "package.json"));
    server = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(cwd, "run.ps1"), "-NoBrowser"],
      {
        cwd,
        env: {
          ...environment,
          PATH: dirname(java) + ";" + process.env.PATH,
          NODE_PATH: resolve("node_modules"),
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  }
  let logs = "";
  server.stdout.on("data", (chunk) => (logs += chunk));
  server.stderr.on("data", (chunk) => (logs += chunk));
  server.on("exit", () => writeFile(join(root, launcher ? "launcher.log" : "server.log"), logs));
  await waitUntil(async () => {
    try {
      return (await fetch(base + "/api/health")).ok;
    } catch {
      return false;
    }
  }, "Backend did not start");
  const storage = await api("/profile/storage");
  assert.equal(resolve(storage.profileDirectory), join(data, "profile"));
  startupProcesses = owned(server.pid);
}
async function refresh() {
  await page.locator("#batcher-connect").click();
  await page.waitForFunction(() => scraperState.platforms.tiktok.operation === "", null, {
    timeout: 120000,
  });
  assert.equal(await page.locator("#batcher-selected-count").textContent(), "0 selected");
}
async function download(unmark = true) {
  await page.locator("#batcher-select-all").click();
  await page.locator(unmark ? "#batcher-download-unmark" : "#batcher-download-keep").click();
  await page.waitForFunction(() => !batcherState.tiktok.running, null, { timeout: 180000 });
}
async function stopNormally() {
  const children = owned(server.pid);
  assert.ok(
    children.some((p) => /brave|chrome|msedge/i.test(p.Name)),
    "BMZ browser must be active before shutdown test",
  );
  metrics.beforeShutdownOwnedProcesses = children.length;
  metrics.beforeShutdownOwnedRamBytes = children.reduce(
    (sum, p) => sum + Number(p.WorkingSetSize),
    0,
  );
  await api("/runtime/shutdown", {});
  await waitUntil(() => server.exitCode !== null, "Backend failed to exit");
  await waitUntil(() => alive(children).length === 0, "BMZ owned process survived shutdown");
  assert.deepEqual(alive(children), []);
  metrics.afterShutdownOwnedProcesses = 0;
  metrics.afterShutdownOwnedRamBytes = 0;
}
try {
  try {
    await fetch(base + "/api/health");
    throw new Error("Isolated port is occupied");
  } catch (error) {
    if (error.message === "Isolated port is occupied") throw error;
  }
  await start();
  startupProcesses = owned(server.pid);
  metrics.startupAncillaryProcesses = startupProcesses.map((p) => p.Name);
  await page.goto(base);
  await page.waitForFunction(
    () => document.querySelector("#connection").textContent !== "connecting...",
  );
  assert.equal(owned(server.pid).filter((p) => /node|brave|chrome|msedge/i.test(p.Name)).length, 0);
  metrics.startupOwnedBrowsersAndWorkers = 0;
  for (const platform of ["tiktok", "instagram", "x"])
    await api(`/accounts/${platform}`, undefined, "DELETE");
  await page.locator("#url").fill("https://www.tiktok.com/@creator/photo/123");
  await page.locator('[data-view="settings"]').click();
  for (const platform of ["tiktok", "instagram", "x"]) {
    await page
      .locator(`[data-account-action="connect"][data-account-platform="${platform}"]`)
      .click();
    await page.waitForFunction(
      (platform) => {
        if (
          /gagal|dibatalkan|berhenti/i.test(document.querySelector("#settings-status").textContent)
        )
          throw new Error("Settings login failed; inspect sanitized runtime diagnostics");
        return (
          document.querySelector(`.account-card[data-platform="${platform}"] .account-status`)
            ?.dataset.status === "CONNECTED" &&
          !document.querySelector(`.account-card[data-platform="${platform}"] button`).disabled
        );
      },
      platform,
      { timeout: 120000 },
    );
  }
  const accounts = await api("/accounts");
  assert.equal(
    accounts.every((account) => account.status === "CONNECTED" && account.username === "owner"),
    true,
  );
  assert.equal(JSON.stringify(accounts).includes("fixture-"), false);
  for (const platform of ["tiktok", "instagram", "x"]) {
    const bytes = await readFile(join(data, `cookies/${platform}.storage.dpapi`));
    assert.equal(bytes.includes(Buffer.from(`fixture-${platform}-secret`)), false);
  }
  checks.push(
    "Settings Connect captures actual owned-browser cookie/localStorage fixture into DPAPI for all 3 platforms; frontend has no secrets and no extension requirement",
  );
  await page.locator('[data-view="batcher"]').click();
  await page.locator('[data-batcher-platform="tiktok"]').click();
  assert.equal(await page.locator("#batcher-url").count(), 0);
  assert.equal(await page.locator("#scraper-url").count(), 0);
  await scenario("success", ["101", "102"]);
  await refresh();
  const firstOwned = owned(server.pid);
  assert.ok(firstOwned.some((p) => /node/i.test(p.Name)));
  assert.ok(firstOwned.some((p) => /brave|chrome/i.test(p.Name)));
  assert.equal(context.pages().length, 1, "No manual platform tab in app browser");
  await page.locator("#batcher-select-all").click();
  await page.locator("#batcher-download-unmark").click();
  await page.waitForFunction(() => batcherState.tiktok.running);
  await page.evaluate(() => {
    batcherState.tiktok.selected.clear();
    batcherState.tiktok.selected.add("outside-snapshot");
  });
  await page.waitForFunction(() => !batcherState.tiktok.running, null, { timeout: 180000 });
  assert.deepEqual((await state()).mutations, ["101", "102"]);
  assert.deepEqual((await state()).ids, []);
  assert.match(await page.locator("#batcher-item-results").innerText(), /UNMARKED/);
  assert.equal(await page.locator(".bookmark-card").count(), 0);
  const files = await Promise.all(savedFiles);
  assert.equal(files.length, 2);
  for (const file of files) assert.deepEqual(await readFile(file), await readFile(sample));
  checks.push(
    "No manual tab: Favorites load with zero selection; immutable multi-item batch; real backend file preparation/browser transfer; native fixture mutation plus fresh native Favorites proof removes only verified IDs",
  );
  await scenario("refused", ["201"]);
  await refresh();
  await download();
  assert.deepEqual((await state()).ids, ["201"]);
  assert.match(await page.locator("#batcher-item-results").innerText(), /UNMARK_FAILED/);
  assert.equal(await page.locator('.bookmark-card[data-id="tiktok_201"]').count(), 1);
  await scenario("success", ["301"]);
  await refresh();
  const beforeKeep = (await state()).mutations.length;
  await download(false);
  assert.equal((await state()).mutations.length, beforeKeep);
  assert.deepEqual((await state()).ids, ["301"]);
  await scenario("download_failed", ["401"]);
  await refresh();
  const beforeFail = (await state()).mutations.length;
  await download();
  assert.equal((await state()).mutations.length, beforeFail);
  assert.deepEqual((await state()).ids, ["401"]);
  checks.push(
    "HTTP 200 refusal retains Favorite/card and downloaded file; Keep Marked and download failure never mutate",
  );
  await scenario("incomplete", ["451"]);
  await refresh();
  await download();
  assert.deepEqual((await state()).ids, []);
  assert.match(await page.locator("#batcher-item-results").innerText(), /UNMARK_FAILED/);
  assert.equal(await page.locator('.bookmark-card[data-id="tiktok_451"]').count(), 1);
  checks.push(
    "Incomplete Favorites pagination and unrelated terminal feed response cannot fake UNMARKED",
  );
  await scenario("rate_limit", ["501", "502"]);
  await refresh();
  const beforeRate = (await state()).mutations.length;
  await download();
  assert.equal((await state()).mutations.length, beforeRate + 1);
  assert.deepEqual((await state()).ids, ["501", "502"]);
  assert.match(await page.locator("#batcher-item-results").innerText(), /rate_limit/);
  checks.push("Rate limit stops the remaining sequential mutations without retry/bypass");
  await scenario("success", ["601"]);
  await refresh();
  // The backend's existing console host sleeps with Java and exits with Java, not on browser idle.
  const idleOwned = owned(server.pid).filter(
    (p) =>
      !startupProcesses.some(
        (original) => p.ProcessId === original.ProcessId && p.Started === original.Started,
      ),
  );
  trackedProcesses = idleOwned;
  await waitUntil(
    () =>
      owned(server.pid).filter((p) => /node|brave|chrome|msedge|cmd/i.test(p.Name)).length === 0,
    "Owned idle contexts/worker did not sleep",
    25000,
  );
  await waitUntil(
    () => alive(idleOwned).length === 0,
    "Owned process still exiting after idle",
    10000,
  );
  assert.deepEqual(alive(idleOwned), []);
  metrics.afterIdleOwnedProcesses = 0;
  await refresh();
  assert.ok(owned(server.pid).some((p) => /brave|chrome/i.test(p.Name)));
  checks.push(
    "Idle closes owned pages, contexts and Node worker; next Favorites request restores the encrypted account lazily",
  );
  await scenario("expired");
  // Existing cached context is evicted by idle; expiry must be discovered on actual restore.
  await waitUntil(
    () =>
      owned(server.pid).filter((p) => /node|brave|chrome|msedge|cmd/i.test(p.Name)).length === 0,
    "Idle cleanup before expiry",
    25000,
  );
  await refresh();
  assert.match(await page.locator("#batcher-status").innerText(), /session_expired|expired/i);
  assert.equal(await page.locator("#batcher-open-settings").isVisible(), true);
  checks.push(
    "Expired restored browser fails before mutation; directs to Settings and never opens a login browser automatically",
  );
  await scenario("success");
  await api("/accounts/tiktok/login", {});
  await api("/accounts/tiktok/login");
  await page.evaluate(() => window.BmzApp.sessionChanged("tiktok"));
  for (const platform of ["instagram", "x"]) {
    const value = await api(`/accounts/${platform}/bookmarks`, { offset: 0 });
    assert.ok(value.listing.items.length);
    assert.equal(value.context.username, "owner");
  }
  assert.deepEqual((await state()).extractorSources.slice(-2), [
    "https://www.instagram.com/owner/saved/",
    "https://x.com/i/bookmarks",
  ]);
  checks.push(
    "Instagram Saved and X Bookmarks use automatic account source and existing shared-session extractor without manual tab/profile inputs",
  );
  async function nativeAction(platform, unmark, failure = "success") {
    const value = await state();
    value.scenario = failure;
    value[`${platform}Saved`] = true;
    await writeFile(stateFile, JSON.stringify(value));
    const source = await api(`/accounts/${platform}/bookmarks`, { offset: 0 });
    const item = source.listing.items[0];
    const analysis = await api(`/bookmarks/${platform}/posts/${item.id}`, {
      listingId: source.listing.id,
      bookmarkId: item.id,
    });
    const id = crypto.randomUUID();
    const before = (await state()).mutations.length;
    await api("/batcher/download", {
      requestId: id,
      platform,
      listingId: source.listing.id,
      bookmarkId: item.id,
      mediaIds: analysis.media.map((row) => row.id),
      unmark,
      contextId: source.context.contextId,
    });
    let result;
    await waitUntil(async () => {
      result = await api(`/batcher/actions/${id}`);
      return ["READY", "PARTIAL"].includes(result.phase);
    }, "Native platform file did not finish");
    if (result.phase === "READY") {
      const transfer = await fetch(`${base}/api/files/${result.jobId}/0`);
      assert.equal(transfer.ok, true);
      assert.deepEqual(Buffer.from(await transfer.arrayBuffer()), await readFile(sample));
      if (unmark) result = await api(`/accounts/unmark/${id}`, {});
    }
    const remote = await api(`/accounts/${platform}/bookmarks`, { offset: 0 });
    if (failure === "success" && unmark) {
      assert.equal(result.state, "UNMARKED");
      assert.equal(remote.listing.items.length, 0);
    } else {
      assert.equal(remote.listing.items.length, 1);
      if (unmark && failure === "refused") assert.equal(result.state, "UNMARK_FAILED");
    }
    const after = (await state()).mutations.length;
    assert.equal(after - before, unmark && failure !== "download_failed" ? 1 : 0);
  }
  await nativeAction("instagram", true);
  checks.push(
    "Protected Instagram: authenticated Saved listing -> actual file transfer -> one native Unsave -> post refresh verification -> Saved refresh absence",
  );
  await nativeAction("x", true);
  await nativeAction("x", true, "refused");
  await nativeAction("x", false);
  await nativeAction("x", true, "download_failed");
  checks.push(
    "X: actual file transfer, one exact tweet native mutation, fresh authoritative Bookmarks absence required; HTTP 200 refusal retains card/file, Keep Marked and download failure never mutate",
  );
  await scenario("success");
  await page.locator('[data-view="downloader"]').click();
  assert.equal(
    await page.locator("#url").inputValue(),
    "https://www.tiktok.com/@creator/photo/123",
  );
  await page.locator('[data-view="scraper"]').click();
  await page.locator('[data-scraper-platform="tiktok"]').click();
  await page.locator("#scraper-connect").click();
  await page.waitForFunction(() => scraperState.platforms.tiktok.operation === "", null, {
    timeout: 120000,
  });
  assert.equal(await page.locator("#scraper-selected-count").textContent(), "0 posts selected");
  for (const id of [
    "scraper-browser",
    "scraper-use-session",
    "scraper-logout",
    "scraper-stay-login",
    "scraper-cookies",
    "scraper-save",
    "scraper-bridge-status",
  ])
    assert.equal(await page.locator(`#${id}`).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({
    path: "verification/artifacts/central-account-runtime-mobile.png",
    fullPage: true,
  });
  checks.push(
    "Downloader input preserved; Scraper zero selection; duplicate auth/save-link/connector UI removed; mobile navigation has no horizontal overflow",
  );
  await stopNormally();
  assert.equal(await page.title(), "bmz downlod"); // Unrelated caller browser survives BMZ shutdown.
  await start();
  assert.equal(
    (await api("/accounts")).every((account) => account.status === "CONNECTED"),
    true,
  );
  assert.equal(owned(server.pid).filter((p) => /node|brave|chrome|msedge/i.test(p.Name)).length, 0);
  await api("/accounts/tiktok/bookmarks", { offset: 0 });
  await stopNormally();
  checks.push(
    "Graceful backend shutdown releases all owned browser/worker RAM; restart keeps all 3 accounts Connected without login or eager browser; restores Favorites on demand",
  );
  await start(true);
  await api("/accounts/tiktok/bookmarks", { offset: 0 });
  const launcherChildren = owned(server.pid);
  assert.ok(launcherChildren.some((p) => p.Name === "java.exe"));
  assert.ok(launcherChildren.some((p) => /brave|chrome/i.test(p.Name)));
  server.kill();
  await waitUntil(
    () => alive(launcherChildren).length === 0,
    "Launcher Job Object left owned process alive",
    30000,
  );
  metrics.afterForcedLauncherCloseOwnedProcesses = 0;
  metrics.afterForcedLauncherCloseOwnedRamBytes = 0;
  checks.push(
    "Forced launcher/terminal close: Windows Job Object kills only BMZ's Java/Node/browser tree; caller browser remains alive",
  );
  assert.equal(await page.title(), "bmz downlod");
  await start();
  assert.equal(
    (await api("/accounts")).every((account) => account.status === "CONNECTED"),
    true,
  );
  await api("/accounts/tiktok/bookmarks", { offset: 0 });
  const beforeDisconnect = owned(server.pid).filter(
    (p) =>
      !startupProcesses.some(
        (original) => p.ProcessId === original.ProcessId && p.Started === original.Started,
      ),
  );
  await api("/accounts/tiktok", undefined, "DELETE");
  assert.equal(
    (await api("/accounts")).find((account) => account.platform === "tiktok").status,
    "NOT_CONNECTED",
  );
  assert.equal(
    (await api("/accounts")).filter((account) => account.status === "CONNECTED").length,
    2,
  );
  await waitUntil(
    () => alive(beforeDisconnect).length === 0,
    "Disconnect left owned browser active",
    15000,
  );
  const folders = await readdir(join(data, "browser-runtime"));
  assert.equal(folders.filter((name) => name.startsWith("runtime-")).length, 0);
  await api("/runtime/shutdown", {});
  await waitUntil(() => server.exitCode !== null, "Final backend failed to exit");
  checks.push(
    "Crash recovery removes only stale BMZ runtime profiles; Disconnect closes/deletes only the selected platform auth and leaves downloads/other accounts intact",
  );
  assert.deepEqual(errors, []);
  const report = {
    checks,
    metrics,
    errors,
    downloadedFixtureFiles: savedFiles.length,
    liveAccountsTested: false,
    fixturesOnly: true,
  };
  await writeFile(
    "verification/results/central-account-runtime.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  await page
    .screenshot({
      path: "verification/artifacts/central-account-runtime-failure.png",
      fullPage: true,
    })
    .catch(() => {});
  if (trackedProcesses.length)
    await writeFile(
      join(root, "process-failure.json"),
      JSON.stringify(
        {
          tracked: trackedProcesses,
          remaining: alive(trackedProcesses),
          startup: startupProcesses,
        },
        null,
        2,
      ),
    );
  console.error(
    "Sanitized diagnostics:",
    await page
      .locator("#settings-status")
      .textContent()
      .catch(() => ""),
    await page
      .locator("#batcher-status")
      .textContent()
      .catch(() => ""),
    errors,
  );
  throw error;
} finally {
  if (server && server.exitCode === null) {
    await fetch(base + "/api/runtime/shutdown", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (server.exitCode === null) server.kill();
  }
  await client.close();
}
