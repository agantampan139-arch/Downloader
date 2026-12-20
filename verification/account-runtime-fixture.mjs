// Test-only browser-site fixtures. This module is never packaged or loaded by production.
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
const require = createRequire(resolve(process.env.BMZ_FIXTURE_PROJECT, "package.json"));
const { chromium } = require("playwright");
const launch = chromium.launch.bind(chromium);
const stateFile = process.env.BMZ_FIXTURE_STATE;
const read = () => JSON.parse(readFileSync(stateFile, "utf8"));
const write = (state) => writeFileSync(stateFile, JSON.stringify(state));
chromium.launch = async (options) => {
  const visible =
    options.headless === false &&
    !options.args?.some((value) => value.startsWith("--window-position="));
  const browser = await launch({ ...options, headless: true });
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await newContext(options);
    context.on("page", (page) => {
      const evaluate = page.evaluate.bind(page);
      page.evaluate = async (...args) => {
        try {
          return await evaluate(...args);
        } catch (error) {
          writeFileSync(
            resolve(
              process.env.BMZ_FIXTURE_PROJECT,
              "target/central-runtime-verification/fixture-errors.json",
            ),
            JSON.stringify({
              name: error.name,
              message: error.message.replace(
                /fixture-(?:tiktok|instagram|x)-secret/g,
                "[REDACTED]",
              ),
            }),
          );
          throw error;
        }
      };
    });
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const state = read();
      if (/tiktokcdn/.test(url.hostname))
        return route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7QAAAABJRU5ErkJggg==",
            "base64",
          ),
        });
      const platform = url.hostname.endsWith("tiktok.com")
        ? "tiktok"
        : url.hostname.endsWith("instagram.com")
          ? "instagram"
          : ["x.com", "twitter.com"].includes(url.hostname)
            ? "x"
            : "";
      if (!platform) return route.abort(); // Tests must never contact the internet.
      const login = /\/(login|accounts\/login|i\/flow\/login)/.test(url.pathname);
      if (visible && login)
        await context.addCookies([
          {
            domain: platform === "x" ? ".x.com" : `.${platform}.com`,
            path: "/",
            name: platform === "x" ? "auth_token" : "sessionid",
            value: `fixture-${platform}-secret`,
            secure: true,
            httpOnly: true,
            expires: 2147483647,
          },
        ]);
      if (url.pathname === "/fixture/favorites")
        return route.fulfill({
          json: {
            itemList: state.ids.map((id) => ({
              id,
              author: { uniqueId: "creator" },
              imagePost: {
                images: [{ imageURL: { urlList: [`https://p16.tiktokcdn.com/${id}.png`] } }],
              },
            })),
            cursor: "next",
            hasMore: state.scenario === "incomplete",
            status_code: 0,
          },
        });
      if (url.pathname === "/fixture/feed")
        return route.fulfill({ json: { itemList: [], hasMore: false, status_code: 0 } });
      if (url.pathname === "/fixture/favorite/remove") {
        const id = route.request().postDataJSON().id;
        state.mutations.push(id);
        if (!["refused", "rate_limit"].includes(state.scenario))
          state.ids = state.ids.filter((value) => value !== id);
        write(state);
        return route.fulfill({
          status: state.scenario === "rate_limit" ? 429 : 200,
          json: { accepted: true },
        });
      }
      if (url.pathname === "/fixture/bookmark/remove") {
        const { platform, id } = route.request().postDataJSON();
        state.mutations.push(`${platform}_${id}`);
        if (state.scenario !== "refused") state[`${platform}Saved`] = false;
        write(state);
        return route.fulfill({ json: { accepted: true } });
      }
      const own =
        platform === "tiktok"
          ? '<a data-e2e="profile-icon" href="/@owner">Profile</a>'
          : platform === "x"
            ? '<a data-testid="AppTabBar_Profile_Link" href="/owner">Profile</a>'
            : '<a aria-label="Profile" href="/owner/">Profile</a>';
      if (state.scenario === "expired" && !visible)
        return route.fulfill({ contentType: "text/html", body: "<title>Log in</title>" });
      if (state.scenario === "challenge" && !visible)
        return route.fulfill({
          contentType: "text/html",
          body: '<title>Verification</title><div data-e2e="captcha">Challenge</div>',
        });
      if (
        (platform === "x" && /\/status\/999/.test(url.pathname)) ||
        (platform === "instagram" && url.pathname === "/p/FIXTURE/")
      ) {
        const saved = state[`${platform}Saved`] !== false;
        const id = platform === "x" ? "999" : "FIXTURE";
        const button =
          platform === "x"
            ? `<button data-testid="${saved ? "removeBookmark" : "bookmark"}">Bookmark</button>`
            : `<button><svg aria-label="${saved ? "Remove" : "Save"}"></svg></button>`;
        const article = `<article ${platform === "x" ? 'data-testid="tweet"' : ""}><a href="${url.pathname}"><time>now</time></a>${button}</article>`;
        return route.fulfill({
          contentType: "text/html",
          body: `<title>Fixture post</title>${own}${article}<script>document.querySelector('article button').onclick=async()=>{await fetch('/fixture/bookmark/remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({platform:${JSON.stringify(platform)},id:${JSON.stringify(id)}})});};</script>`,
        });
      }
      const id = url.pathname.match(/\/(?:video|photo)\/([0-9]+)/)?.[1];
      let body;
      if (id) {
        const item = {
          id,
          collected: false,
          imagePost: {
            images: [
              {
                imageURL: { urlList: [`https://p16.tiktokcdn.com/${id}.png`] },
                imageWidth: 1,
                imageHeight: 1,
              },
            ],
          },
        };
        body = `<title>Fixture post</title>${own}<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ ItemModule: { [id]: item } })}</script><button data-e2e="browse-collect-icon" aria-pressed="true">Favorite</button><script>document.querySelector('button').addEventListener('click',async event=>{const button=event.currentTarget;await fetch('/fixture/favorite/remove',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:${JSON.stringify(id)}})});button.setAttribute('aria-pressed','false');});</script>`;
      } else if (platform === "tiktok" && url.pathname.startsWith("/@owner")) {
        state.reloads++;
        write(state);
        body = `<title>Fixture Favorites</title>${own}<button role="tab" aria-selected="true">Favorites</button><div data-e2e="favorites-item-list">${state.ids.length ? state.ids.map((id) => `<a href="/@creator/photo/${id}">Post ${id}</a>`).join("") : "No favorites"}</div><script>fetch('/fixture/favorites').then(()=>${state.scenario === "incomplete" ? "fetch('/fixture/feed')" : "undefined"});</script>`;
      } else
        body = `<title>Account fixture</title>${own}<script>localStorage.setItem('fixture-login-state','encrypted-only');</script>`;
      return route.fulfill({ contentType: "text/html", body });
    });
    return context;
  };
  return browser;
};
await import(pathToFileURL(process.argv[2]).href);
