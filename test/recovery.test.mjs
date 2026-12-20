import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { createApplication } from "../server/server.mjs";
import { createContext } from "../server/core.mjs";
import { createAccounts } from "../server/accounts.mjs";

test(
  "real Windows DPAPI and private cookie materialization roundtrip without admin audit privilege",
  { timeout: 30000, skip: process.platform !== "win32" },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-dpapi-"));
    const ctx = createContext({ root, env: {} }),
      accounts = createAccounts(ctx);
    const cookie =
      "# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t0\tsessionid\tfixture-dpapi-secret\n";
    try {
      await accounts.importText(Buffer.from(cookie));
      const stored = fs.readFileSync(path.join(root, "data/cookies/instagram.dpapi"));
      assert.equal(stored.includes(Buffer.from("fixture-dpapi-secret")), false);
      const plaintext = await accounts.cookieFile("instagram");
      assert.equal(fs.readFileSync(plaintext, "utf8").includes("fixture-dpapi-secret"), true);
      const script =
        "$p=[Console]::In.ReadToEnd();$acl=Get-Acl -LiteralPath $p;[Console]::Out.Write([string]$acl.AreAccessRulesProtected+'|'+[string]@($acl.Access).Count)";
      const acl = await ctx.run(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { input: path.dirname(plaintext) },
      );
      assert.equal(acl.code, 0);
      assert.equal(acl.stdout, "True|1");
    } finally {
      await accounts.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "forced exit releases OS ownership; restart recovers its lock and stale plaintext but preserves live owners",
  { timeout: 30000, skip: process.platform !== "win32" },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bmz-recovery-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const helper = path.join(root, "fixture.mjs");
    fs.writeFileSync(
      helper,
      `
 import {createApplication} from ${JSON.stringify(pathToFileURL(path.resolve("server/server.mjs")).href)};
 import {createContext} from ${JSON.stringify(pathToFileURL(path.resolve("server/core.mjs")).href)};
 const ctx=createContext({root:process.argv[2],env:{BMZ_PORT:'0'}});const real=ctx.run;
 ctx.sessionCrypt=async b=>b;
 ctx.run=async(exe,args,opt)=>{if(exe!=='powershell.exe')return {code:0,stdout:args.includes('--list-impersonate-targets')?'Chrome-120 Windows':'2026.1.1',stderr:''};const result=await real(exe,args,opt);if(result.code)throw Error(result.stderr);return result;};
 const app=await createApplication({context:ctx});
 await ctx.accounts.importText(Buffer.from('# Netscape HTTP Cookie File\\n.instagram.com\\tTRUE\\t/\\tTRUE\\t0\\tsessionid\\tfixture-session\\n'));
 const plaintext=await ctx.accounts.cookieFile('instagram');
 console.log(JSON.stringify({url:app.url,plaintext}));
 `,
    );
    const child = spawn(process.execPath, [helper, root], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    });
    let stderr = "";
    child.stderr.on("data", (c) => (stderr += c));
    const ready = await new Promise((resolve, reject) => {
      let line = "";
      child.stdout.on("data", (c) => {
        line += c;
        const i = line.indexOf("\n");
        if (i >= 0) {
          try {
            resolve(JSON.parse(line.slice(0, i)));
          } catch (e) {
            reject(e);
          }
        }
      });
      child.once("exit", (code) => reject(Error("fixture exited " + code + ": " + stderr)));
    });
    assert.equal(fs.readFileSync(ready.plaintext, "utf8").includes("fixture-session"), true);
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    assert.equal(fs.existsSync(path.join(root, ".bmz-maintenance.lock")), true);
    assert.equal(fs.existsSync(ready.plaintext), true);
    const ctx = createContext({ root, env: { BMZ_PORT: "0" } });
    ctx.sessionCrypt = async (b) => b;
    const real = ctx.run;
    ctx.run = (exe, args, opt) =>
      exe === "powershell.exe"
        ? real(exe, args, opt)
        : Promise.resolve({
            code: 0,
            stdout: args.includes("--list-impersonate-targets") ? "Chrome-120 Windows" : "2026.1.1",
            stderr: "",
          });
    const app = await createApplication({ context: ctx });
    t.after(() => app.close());
    assert.equal(fs.existsSync(ready.plaintext), false);
    assert.equal((await (await fetch(app.url + "/api/health")).json()).runtime, "node");
    await assert.rejects(createApplication({ root, env: { BMZ_PORT: "0" }, services: {} }), {
      code: "busy",
    });
    await app.close();
    assert.equal(fs.existsSync(path.join(root, ".bmz-maintenance.lock")), false);
  },
);
