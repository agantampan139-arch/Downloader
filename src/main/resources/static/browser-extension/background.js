"use strict";

const domains = {
  instagram: ["instagram.com"],
  x: ["x.com", "twitter.com"],
  tiktok: ["tiktok.com"],
};

async function tikTokMessage(tab, request) {
  try {
    let ready;
    try {
      ready = await chrome.tabs.sendMessage(tab.id, { action: "reader-ping" });
    } catch {
      /* Reloading an extension leaves existing tabs without a live reader. */
    }
    if (ready?.version !== chrome.runtime.getManifest().version)
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["tiktok.js"] });
    return await chrome.tabs.sendMessage(tab.id, request);
  } catch {
    throw new Error(
      "pembaca TikTok perlu disambungkan ulang. Reload ekstensi BMZ lalu refresh tab TikTok dan pilih Favorites > Posts.",
    );
  }
}

async function readPost(message, sender, store) {
  const url = new URL(message.url);
  const match = url.pathname.match(/^\/@[^/]+\/(?:video|photo)\/([0-9]+)\/?$/);
  if (message.platform !== "tiktok" || url.origin !== "https://www.tiktok.com" || !match)
    throw new Error("tautan postingan TikTok tidak valid.");
  const tabs = await chrome.tabs.query({
    url: ["https://www.tiktok.com/*", "https://tiktok.com/*"],
  });
  const samePost = (tab) =>
    new URL(tab.url).pathname.match(/\/(?:photo|video)\/([0-9]+)\/?$/)?.[1] === match[1];
  const tab = tabs
    .filter((tab) => store.tabIds.includes(tab.id))
    .sort(
      (a, b) =>
        Number(samePost(b)) - Number(samePost(a)) ||
        Number(b.windowId === sender.tab.windowId) - Number(a.windowId === sender.tab.windowId) ||
        (b.lastAccessed || 0) - (a.lastAccessed || 0),
    )[0];
  if (!tab) throw new Error("biarkan tab TikTok yang sudah login terbuka, lalu buka kartu lagi.");
  const result = await tikTokMessage(tab, {
    action: "read-post",
    postId: match[1],
    url: url.href,
  });
  if (!result?.ok) return { failure: result?.code || "unknown" };
  return result;
}

async function browserCookies(platform, store) {
  return (
    await Promise.all(
      domains[platform].map((domain) => chrome.cookies.getAll({ domain, storeId: store.id })),
    )
  ).flat();
}
async function tikTokFingerprint(cookies) {
  const now = Date.now() / 1000;
  const values = [
    ...new Set(
      cookies
        .filter(
          (cookie) =>
            ["sessionid", "sessionid_ss", "sid_tt"].includes(cookie.name) &&
            cookie.value &&
            !(cookie.expirationDate > 0 && cookie.expirationDate <= now),
        )
        .map((cookie) => `${cookie.name}:${cookie.value}`),
    ),
  ].sort();
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(values.join("\n")));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function assertTikTokSession(store, expectedHash) {
  if (
    !expectedHash ||
    (await tikTokFingerprint(await browserCookies("tiktok", store))) !== expectedHash
  )
    throw Object.assign(
      new Error("TikTok session expired or changed. Reconnect from Settings > Connected Accounts."),
      { code: "session_mismatch" },
    );
}
async function tikTokTab(sender, store, username) {
  const tabs = (
    await chrome.tabs.query({ url: ["https://www.tiktok.com/*", "https://tiktok.com/*"] })
  )
    .filter((tab) => store.tabIds.includes(tab.id))
    .sort(
      (a, b) =>
        Number(new URL(b.url).pathname.startsWith(`/@${username}`)) -
          Number(new URL(a.url).pathname.startsWith(`/@${username}`)) ||
        Number(b.windowId === sender.tab.windowId) - Number(a.windowId === sender.tab.windowId) ||
        (b.lastAccessed || 0) - (a.lastAccessed || 0),
    );
  if (!tabs.length)
    throw Object.assign(
      new Error("tab TikTok akun Settings belum tersedia. Open Settings untuk reconnect."),
      { code: "session_expired" },
    );
  return tabs[0];
}
async function boundFavorites(tab, message, store, fresh = false, offset = 0) {
  await assertTikTokSession(store, message.sessionHash);
  const profile = new URL(message.favoritesUrl || message.url);
  if (profile.origin !== "https://www.tiktok.com" || profile.pathname !== `/@${message.username}`)
    throw new Error("identitas Favorites tidak sesuai akun Settings.");
  const current = await chrome.tabs.get(tab.id);
  if (
    new URL(current.url).pathname.replace(/\/$/, "").toLowerCase() !==
    profile.pathname.toLowerCase()
  )
    await loadTab(tab.id, () => chrome.tabs.update(tab.id, { url: profile.href }));
  else if (fresh) await loadTab(tab.id, () => chrome.tabs.reload(tab.id, { bypassCache: true }));
  else await waitTab(tab.id);
  const opened = await tikTokMessage(tab, {
    action: "ensure-favorites",
    username: message.username,
  });
  if (!opened?.ok)
    throw Object.assign(new Error(opened?.error || "Favorites belum tersedia."), {
      code: opened?.code || "verification_incomplete",
    });
  const result = await tikTokMessage(tab, {
    action: "read-favorites",
    url: profile.href,
    username: message.username,
    offset,
  });
  if (!result?.ok)
    throw Object.assign(new Error(result?.error || "Favorites tidak dapat diverifikasi."), {
      code: result?.code || "verification_incomplete",
    });
  await assertTikTokSession(store, message.sessionHash);
  return result;
}
async function findFreshFavorite(tab, message, store) {
  const deadline = Date.now() + 45000;
  let offset = 0;
  do {
    const page = await boundFavorites(tab, message, store, offset === 0, offset);
    if (page.items.some((item) => item.id === `tiktok_${message.postId}`))
      return { present: true, complete: Boolean(page.complete) };
    if (!page.hasMore) return { present: false, complete: Boolean(page.complete) };
    if (!page.items.length) break;
    offset += page.items.length;
  } while (Date.now() < deadline);
  return { present: false, complete: false };
}
let tikTokMutationTail = Promise.resolve();
async function removeTikTokFavorite(message, sender, store) {
  const tab = await tikTokTab(sender, store, message.username);
  const original = tab.url;
  try {
    await assertTikTokSession(store, message.sessionHash);
    const before = await findFreshFavorite(tab, message, store);
    if (!before.present && !before.complete)
      return { removed: false, code: "verification_incomplete" };
    if (before.present) {
      await loadTab(tab.id, () => chrome.tabs.update(tab.id, { url: message.url }));
      await assertTikTokSession(store, message.sessionHash);
      const currentContext = await chrome.tabs.sendMessage(sender.tab.id, {
        action: "validate-tiktok-context",
        contextId: message.contextId,
      });
      if (!currentContext?.ok)
        throw Object.assign(
          new Error("TikTok session expired. Reconnect from Settings > Connected Accounts."),
          { code: "session_expired" },
        );
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["bookmark-actions.js"],
      });
      const clicked = await chrome.tabs.sendMessage(tab.id, {
        action: "remove-bookmark",
        platform: "tiktok",
        url: message.url,
        confirmedFavorite: true,
      });
      if (!clicked?.ok) return { removed: false, code: clicked?.code || "unmark_failed" };
    }
    const after = await findFreshFavorite(tab, message, store);
    await assertTikTokSession(store, message.sessionHash);
    const verification = {
      postId: message.postId,
      contextId: message.contextId,
      source: "FAVORITES_RELOADED",
      absent: !after.present,
      complete: after.complete,
    };
    return {
      removed: !after.present && after.complete,
      verification,
      code: after.present ? "unmark_failed" : after.complete ? "" : "verification_incomplete",
    };
  } finally {
    // Restore the page only if it remains within this action's post or account profile.
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (
      current &&
      [new URL(message.url).pathname, new URL(message.favoritesUrl).pathname].includes(
        new URL(current.url).pathname,
      ) &&
      current.url !== original
    )
      await loadTab(tab.id, () => chrome.tabs.update(tab.id, { url: original })).catch(() => {});
  }
}

const removingTabs = new Set();
function loadTab(tabId, navigate) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      if (error) reject(error);
      else resolve();
    };
    const updated = (id, change) => {
      if (id === tabId && change.status === "complete") finish();
    };
    const timer = setTimeout(
      () => finish(new Error("halaman platform belum selesai dimuat. bookmark retained.")),
      20000,
    );
    chrome.tabs.onUpdated.addListener(updated);
    navigate().catch(finish);
  });
}
async function waitTab(tabId) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("halaman platform belum selesai dimuat. bookmark retained.");
}

async function removeBookmark(message, sender, store) {
  const url = new URL(message.url);
  const paths = {
    x: /^\/(?:[^/]+|i\/web)\/status\/[0-9]+\/?$/,
    instagram: /^\/(?:p|reel|tv)\/[A-Za-z0-9_-]+\/?$/,
    tiktok: /^\/@[^/]+\/(?:video|photo)\/[0-9]+\/?$/,
  };
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !domains[message.platform].some(
      (domain) => url.hostname === domain || url.hostname === `www.${domain}`,
    ) ||
    !paths[message.platform].test(url.pathname)
  )
    throw new Error("tautan unmark tidak valid.");
  if (message.platform === "tiktok") {
    const match = url.pathname.match(/\/(?:video|photo)\/([0-9]+)\/?$/);
    if (match?.[1] !== message.postId || !message.contextId)
      throw new Error("TikTok post ID tidak sesuai snapshot.");
    const job = tikTokMutationTail.then(() => removeTikTokFavorite(message, sender, store));
    tikTokMutationTail = job.catch(() => {});
    return job;
  }
  const tabs = await chrome.tabs.query({
    url: domains[message.platform].flatMap((domain) => [
      `https://${domain}/*`,
      `https://www.${domain}/*`,
    ]),
  });
  const tab = tabs
    .filter((tab) => store.tabIds.includes(tab.id))
    .sort(
      (a, b) =>
        Number(new URL(b.url).pathname === url.pathname) -
          Number(new URL(a.url).pathname === url.pathname) ||
        Number(b.windowId === sender.tab.windowId) - Number(a.windowId === sender.tab.windowId) ||
        (b.lastAccessed || 0) - (a.lastAccessed || 0),
    )[0];
  if (!tab) return { removed: false, code: "login_required" };
  if (removingTabs.has(tab.id)) return { removed: false, code: "unmark_failed" };
  removingTabs.add(tab.id);
  const original = tab.url;
  const moved = new URL(original).pathname !== url.pathname;
  try {
    if (moved) await loadTab(tab.id, () => chrome.tabs.update(tab.id, { url: url.href }));
    else await waitTab(tab.id);
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["bookmark-actions.js"],
    });
    const request = { action: "remove-bookmark", platform: message.platform, url: url.href };
    const result = await chrome.tabs.sendMessage(tab.id, request);
    if (!result?.ok) return { removed: false, code: result?.code || "unmark_failed" };
    // A fresh page verifies server state rather than trusting an optimistic toggle.
    await loadTab(tab.id, () => chrome.tabs.reload(tab.id, { bypassCache: true }));
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["bookmark-actions.js"],
    });
    const verified = await chrome.tabs.sendMessage(tab.id, { ...request, verifyOnly: true });
    return {
      removed: Boolean(verified?.ok && verified.removed),
      code: verified?.code || "unmark_failed",
    };
  } finally {
    removingTabs.delete(tab.id);
    if (moved) {
      try {
        // Do not overwrite a page the user navigated to while this action was running.
        if (new URL((await chrome.tabs.get(tab.id)).url).pathname === url.pathname)
          await loadTab(tab.id, () => chrome.tabs.update(tab.id, { url: original }));
      } catch {
        /* The user may have closed the tab. */
      }
    }
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  (async () => {
    const origin = new URL(sender.url);
    if (
      origin.protocol !== "http:" ||
      !["127.0.0.1", "localhost"].includes(origin.hostname) ||
      !["/", "/index.html"].includes(origin.pathname) ||
      !sender.tab
    )
      throw new Error("permintaan penghubung tidak valid.");
    if (message.action === "ping") return { version: chrome.runtime.getManifest().version };
    if (
      !domains[message.platform] ||
      !["save", "session", "logout", "favorites", "post", "unmark"].includes(message.action)
    )
      throw new Error("permintaan penghubung tidak valid.");
    const stores = await chrome.cookies.getAllCookieStores();
    const store = stores.find((entry) => entry.tabIds.includes(sender.tab.id));
    if (!store) throw new Error("sesi browser tab ini belum tersedia.");
    if (message.action === "session") {
      const cookies = await browserCookies(message.platform, store);
      return {
        cookies,
        sessionHash: message.platform === "tiktok" ? await tikTokFingerprint(cookies) : "",
      };
    }
    if (message.action === "save") {
      const cookies = await browserCookies(message.platform, store);
      if (message.platform !== "tiktok") return { cookies };
      const tab = await tikTokTab(sender, store, "");
      const identity = await tikTokMessage(tab, { action: "read-account" });
      if (!identity?.ok)
        throw Object.assign(new Error(identity?.error || "akun TikTok belum teridentifikasi."), {
          code: identity?.code || "account_identity_missing",
        });
      return { cookies, username: identity.username };
    }
    if (message.platform === "tiktok" && ["post", "unmark", "favorites"].includes(message.action))
      await assertTikTokSession(store, message.sessionHash);
    if (message.action === "unmark") return removeBookmark(message, sender, store);
    let favorites;
    let post;
    if (message.action === "post") post = await readPost(message, sender, store);
    if (message.action === "favorites") {
      const tab = await tikTokTab(sender, store, message.username);
      favorites = await boundFavorites(tab, message, store, message.offset === 0, message.offset);
    }
    const cookies = (
      await Promise.all(
        domains[message.platform].map((domain) =>
          chrome.cookies.getAll({ domain, storeId: store.id }),
        ),
      )
    ).flat();
    if (message.action === "save") return { cookies };
    if (message.action === "favorites") return { cookies, ...favorites };
    if (message.action === "post")
      return { cookies, post: post.post, userAgent: post.userAgent, failure: post.failure };
    for (const cookie of cookies) {
      const options = {
        url: `${cookie.secure ? "https" : "http"}://${cookie.domain.replace(/^\./, "")}${cookie.path}`,
        name: cookie.name,
        storeId: store.id,
      };
      if (cookie.partitionKey) options.partitionKey = cookie.partitionKey;
      await chrome.cookies.remove(options);
    }
    const remaining = (
      await Promise.all(
        domains[message.platform].map((domain) =>
          chrome.cookies.getAll({ domain, storeId: store.id }),
        ),
      )
    ).flat();
    if (remaining.length)
      throw new Error(
        "sebagian cookies belum terhapus. ulangi logout atau logout dari halaman akun.",
      );
    return { loggedOut: true };
  })().then(
    (data) => respond({ ok: true, ...data }),
    (error) =>
      respond({
        ok: false,
        code: error.code || "bridge_error",
        error:
          ["favorites", "post", "unmark"].includes(message.action) ||
          ["account_identity_missing", "session_expired", "session_mismatch"].includes(error.code)
            ? error.message
            : "sesi browser belum dapat diproses. periksa ekstensi lalu coba kembali.",
      }),
  );
  return true;
});
