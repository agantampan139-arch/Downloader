"use strict";

(() => {
  const runtime = globalThis.chrome?.runtime?.id ? chrome.runtime : null;
  const version = runtime?.getManifest().version || "1.7.0";
  if (globalThis.bmzBookmarkActions === version) return;
  globalThis.bmzBookmarkActions = version;
  const visible = (element) => element && element.getClientRects().length > 0;
  const controls = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const control = (element) => element?.closest('button, [role="button"]') || element;
  const error = (code) => Object.assign(new Error(code), { code });

  function xBookmark(url) {
    const id = url.pathname.match(/\/status\/([0-9]+)(?:\/|$)/)?.[1];
    const roots = controls(document, 'article[data-testid="tweet"]').filter((article) =>
      [...article.querySelectorAll("time")].some((time) => {
        try {
          return (
            new URL(time.closest("a").href).pathname.match(/\/status\/([0-9]+)(?:\/|$)/)?.[1] === id
          );
        } catch {
          return false;
        }
      }),
    );
    if (roots.length !== 1) return null;
    const removed = controls(roots[0], '[data-testid="removeBookmark"]');
    const saved = controls(roots[0], '[data-testid="bookmark"]');
    if (removed.length === 1 && saved.length === 0)
      return { button: control(removed[0]), marked: true };
    if (saved.length === 1 && removed.length === 0)
      return { button: control(saved[0]), marked: false };
    // Some X layouts expose the bookmark action only through the native Share menu.
    const menus = controls(document, '[role="menuitem"]');
    const remove = menus.filter((el) =>
      /^(remove (?:post )?from bookmarks|hapus (?:postingan )?dari markah)$/i.test(
        (el.getAttribute("aria-label") || el.textContent).trim(),
      ),
    );
    const save = menus.filter((el) =>
      /^(bookmark|bookmark post|add (?:post )?to bookmarks|markah)$/i.test(
        (el.getAttribute("aria-label") || el.textContent).trim(),
      ),
    );
    if (remove.length === 1 && !save.length) return { button: remove[0], marked: true };
    if (save.length === 1 && !remove.length) return { button: save[0], marked: false };
    const shares = controls(
      roots[0],
      '[data-testid="share"], button[aria-label="Share"], [role="button"][aria-label="Share post"], [role="button"][aria-label="Share"], [aria-label="Bagikan postingan"]',
    );
    return shares.length === 1 ? { share: control(shares[0]) } : null;
  }

  function instagramSaved(url) {
    const articles = controls(document, "article");
    const linked = articles.filter((article) =>
      [...article.querySelectorAll("a[href]")].some(
        (link) =>
          new URL(link.href).pathname.replace(/\/$/, "") === url.pathname.replace(/\/$/, ""),
      ),
    );
    const root =
      linked.length === 1
        ? linked[0]
        : articles.length === 1
          ? articles[0]
          : document.querySelector("main");
    if (!root) return null;
    // Native labels distinguish saved from unsaved; never click an ambiguous icon.
    const marked = [
      ...new Set(
        controls(
          root,
          'svg[aria-label="Remove"], svg[aria-label="Hapus"], [aria-label="Unsave"], [aria-label="Remove from saved"]',
        ).map(control),
      ),
    ];
    const unmarked = [
      ...new Set(
        controls(
          root,
          'svg[aria-label="Save"], svg[aria-label="Simpan"], [aria-label="Save post"]',
        ).map(control),
      ),
    ];
    if (marked.length === 1 && unmarked.length === 0)
      return { button: control(marked[0]), marked: true };
    if (unmarked.length === 1 && marked.length === 0)
      return { button: control(unmarked[0]), marked: false };
    return null;
  }

  function tikTokFavorite(url) {
    const buttons = controls(
      document,
      '[data-e2e="browse-collect-icon"], [data-e2e="video-collect-icon"], [data-e2e="collect-icon"], button[aria-label*="Favorites"], button[aria-label*="favorites"], button[aria-label*="favorit"], [role="button"][aria-label*="favorite"]',
    );
    const unique = [...new Set(buttons.map(control))];
    if (unique.length !== 1) return null;
    const button = typeof unique[0].click === "function" ? unique[0] : unique[0].parentElement;
    const pressed = button.getAttribute("aria-pressed") || buttons[0].getAttribute("aria-pressed");
    if (pressed === "true" || pressed === "false") return { button, marked: pressed === "true" };
    const label = `${button.getAttribute("aria-label") || ""} ${buttons[0].getAttribute("aria-label") || ""}`;
    if (/remove from favorites|hapus dari favorit/i.test(label)) return { button, marked: true };
    if (/add to favorites|tambahkan ke favorit/i.test(label)) return { button, marked: false };
    const id = url.pathname.split("/").filter(Boolean).pop();
    for (const selector of ["#__UNIVERSAL_DATA_FOR_REHYDRATION__", "#SIGI_STATE"]) {
      try {
        const state = JSON.parse(document.querySelector(selector)?.textContent || "null");
        const item =
          state?.__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct ||
          state?.ItemModule?.[id];
        if (String(item?.id) === id && item.collected === true) return { button, marked: true };
      } catch {
        /* Missing hydration is not a license to blind-toggle. */
      }
    }
    // Fresh Favorites membership can authorize this unique control even when TikTok omits ARIA state.
    return { button, marked: null };
  }

  const adapters = { x: xBookmark, instagram: instagramSaved, tiktok: tikTokFavorite };
  async function remove(request) {
    if (/log in|login|sign in/i.test(document.title) || /\/accounts\/login/.test(location.pathname))
      throw error("login_required");
    if (/captcha|challenge|verify|verification/i.test(document.title))
      throw error("challenge_required");
    const url = new URL(request.url);
    const expected = {
      x: ["x.com", "twitter.com"],
      instagram: ["instagram.com"],
      tiktok: ["tiktok.com"],
    }[request.platform];
    if (
      !expected ||
      !expected.includes(location.hostname.replace(/^www\./, "")) ||
      (request.platform === "x"
        ? location.pathname.match(/\/status\/([0-9]+)(?:\/|$)/)?.[1] !==
          url.pathname.match(/\/status\/([0-9]+)(?:\/|$)/)?.[1]
        : location.pathname.replace(/\/$/, "") !== url.pathname.replace(/\/$/, ""))
    )
      throw error("unavailable");
    const deadline = Date.now() + 12000;
    let state,
      openedShare = false;
    while (Date.now() < deadline) {
      if (
        /captcha|challenge|verify|verification/i.test(document.title) ||
        document.querySelector('iframe[src*="captcha"], #captcha-verify-container')
      )
        throw error("challenge_required");
      if (
        /log in|login|sign in/i.test(document.title) ||
        /\/accounts\/login/.test(location.pathname)
      )
        throw error("login_required");
      state = adapters[request.platform](url);
      if (state?.share) {
        if (!openedShare) {
          state.share.click();
          openedShare = true;
        }
        state = null;
      }
      if (state) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (!state) throw error("bookmark_state_unknown");
    if (request.platform === "tiktok") {
      if (state.marked === false) return { removed: false, requested: false };
      if (state.marked === null && !request.confirmedFavorite)
        throw error("bookmark_state_unknown");
    } else if (!state.marked)
      return request.platform === "x"
        ? { removed: false, requested: false, alreadyUnmarked: true }
        : { removed: true };
    if (request.verifyOnly) throw error("unmark_failed");
    if (state.button.disabled || state.button.getAttribute("aria-disabled") === "true")
      throw error("unmark_failed");
    if (request.platform === "tiktok" && !request.confirmedFavorite)
      throw error("verification_required");
    state.button.click();
    // Never click twice. The background reader reloads and checks authoritative page state.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const nativeStatus = document.documentElement.getAttribute("data-bmz-tiktok-network-status");
    if (request.platform === "tiktok" && nativeStatus === "429") throw error("rate_limit");
    if (request.platform === "tiktok" && ["401", "403"].includes(nativeStatus))
      throw error("session_expired");
    if (
      request.platform === "tiktok" &&
      [...document.querySelectorAll('[role="alert"]')].some((el) =>
        /too many requests|rate limit|try again later/i.test(el.textContent),
      )
    )
      throw error("rate_limit");
    return { removed: false, requested: true };
  }
  if (!runtime) {
    globalThis.bmzRemoveBookmark = remove;
    return;
  }
  runtime.onMessage.addListener((request, sender, respond) => {
    if (sender.id !== runtime.id || request.action !== "remove-bookmark") return;
    remove(request).then(
      (result) => respond({ ok: true, ...result }),
      (failure) => respond({ ok: false, removed: false, code: failure.code || "unmark_failed" }),
    );
    return true;
  });
})();
