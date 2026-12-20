"use strict";

(() => {
  const owned = !globalThis.chrome?.runtime?.id;
  const listeners = [];
  const runtime = owned
    ? { id: "bmz-owned-runtime", getManifest: () => ({ version: "1.7.0" }) }
    : chrome.runtime;
  const listen = (handler) =>
    owned ? listeners.push(handler) : runtime.onMessage.addListener(handler);
  if (owned)
    globalThis.bmzTikTokRequest = (request) =>
      new Promise((resolve) => {
        for (const handler of listeners) handler(request, { id: runtime.id }, resolve);
      });
  if (globalThis.bmzTikTokReader?.alive()) return;
  globalThis.bmzTikTokReader = {
    alive: () => {
      try {
        return Boolean(runtime.id && runtime.getManifest().version);
      } catch {
        return false;
      }
    },
  };
  listen((request, sender, respond) => {
    if (sender.id !== runtime.id || request.action !== "reader-ping") return;
    respond({ ok: true, version: runtime.getManifest().version });
  });

  let source = "";
  let seen = new Map();
  let readingFavorites = false;
  const visible = (element) => element && element.getClientRects().length > 0;

  function failure(code, message) {
    return Object.assign(new Error(message), { code });
  }

  function pageFailure(root = document, sourceIndependent = false) {
    const title = root.querySelector("title")?.textContent || "";
    const nativeStatus = root.documentElement?.getAttribute("data-bmz-tiktok-network-status");
    if (!sourceIndependent && nativeStatus === "429")
      throw failure("rate_limit", "TikTok membatasi aksi; mutation dihentikan.");
    if (!sourceIndependent && ["401", "403"].includes(nativeStatus))
      throw failure(
        "session_expired",
        "TikTok session expired. Reconnect from Settings > Connected Accounts.",
      );
    if (
      /captcha|verify|verification|challenge|verifikasi/i.test(title) ||
      root.querySelector(
        'iframe[src*="captcha"], [data-e2e="captcha"], #captcha-verify-container',
      ) ||
      (owned &&
        ([
          ...root.querySelectorAll('[id*="captcha"], [class*="captcha"], [data-e2e*="captcha"]'),
        ].some((el) => el.getClientRects().length) ||
          /drag the slider to fit the puzzle/i.test(root.body?.innerText || "")))
    )
      throw failure(
        "challenge_required",
        "TikTok meminta verifikasi di tab yang sudah terbuka. selesaikan verifikasi lalu coba lagi.",
      );
    if (
      !sourceIndependent &&
      (/too many requests|rate limit/i.test(title) ||
        [...root.querySelectorAll('[role="alert"]')].some((el) =>
          /too many requests|try again later|terlalu banyak/i.test(el.textContent),
        ))
    )
      throw failure(
        "rate_limit",
        "TikTok membatasi aksi. mutation dihentikan; coba lagi setelah batas platform mereda.",
      );
    if (/log in|login|sign in/i.test(title))
      throw failure(
        "login_required",
        "TikTok session expired. Reconnect from Settings > Connected Accounts.",
      );
  }

  function favoritesRoot() {
    if (/^\/@[^/]+\/collection\/[^/]+\/?$/.test(location.pathname))
      return [
        ...document.querySelectorAll(
          '[data-e2e="collection-item-list"], [data-e2e="collection-video-list"], [data-e2e="user-post-item-list"]',
        ),
      ].find(visible);
    const specific = [
      ...document.querySelectorAll(
        '[data-e2e="favorites-item-list"], [data-e2e="user-favorite-item-list"], [data-e2e="user-collect-item-list"]',
      ),
    ].find(visible);
    if (specific) return specific;
    const selected = [
      ...document.querySelectorAll(
        '[role="tab"][aria-selected="true"], [data-e2e][data-state="active"], [data-e2e][aria-selected="true"]',
      ),
    ].some((element) => /^(favorites?|favorit|saved)$/i.test(element.textContent.trim()));
    if (!selected) return null;
    const tab = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].find((el) =>
      /^(favorites?|favorit|saved)$/i.test(el.textContent.trim()),
    );
    const panel = tab?.getAttribute("aria-controls");
    return (
      (panel && document.getElementById(panel)) ||
      [...document.querySelectorAll('[role="tabpanel"], [data-e2e="user-post-item-list"]')].find(
        visible,
      ) ||
      null
    );
  }

  function currentAccount() {
    for (const selector of ["#__UNIVERSAL_DATA_FOR_REHYDRATION__", "#SIGI_STATE"]) {
      try {
        const state = JSON.parse(document.querySelector(selector)?.textContent || "null");
        const account =
          state?.__DEFAULT_SCOPE__?.["webapp.app-context"]?.user || state?.AppContext?.user;
        if (account?.uniqueId && /^[A-Za-z0-9._]{1,80}$/.test(account.uniqueId))
          return account.uniqueId;
      } catch {
        /* Identity may instead be present in the account navigation. */
      }
    }
    for (const link of document.querySelectorAll(
      'a[data-e2e="profile-icon"], [data-e2e="profile-icon"] a, [data-e2e="nav-profile"] a, a[href*="/@"]',
    )) {
      if (!visible(link)) continue;
      const own =
        link.matches('[data-e2e="profile-icon"]') ||
        link.closest('[data-e2e="profile-icon"], [data-e2e="nav-profile"]') ||
        /^(profile|view profile|profil|lihat profil)$/i.test(
          (link.getAttribute("aria-label") || link.textContent).trim(),
        );
      if (!own) continue;
      const match = new URL(link.href, location.origin).pathname.match(/^\/@([A-Za-z0-9._]+)\/?$/);
      if (match) return match[1];
    }
    // A visible private Favorites list belongs to this profile; never infer identity from Videos/Liked.
    if (favoritesRoot())
      return location.pathname.match(/^\/@([A-Za-z0-9._]+)(?:\/collection\/[^/]+)?\/?$/)?.[1] || "";
    return "";
  }

  async function ensureFavorites(username) {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      pageFailure();
      const account = currentAccount();
      if (account && account.toLowerCase() !== username.toLowerCase())
        throw failure(
          "session_mismatch",
          "akun TikTok aktif berbeda dari Settings. Reconnect from Settings > Connected Accounts.",
        );
      if (favoritesRoot()) return;
      const tab = [
        ...document.querySelectorAll(
          '[role="tab"], [data-e2e="favorites-tab"], [data-e2e="user-tab-collect"]',
        ),
      ]
        .filter(visible)
        .find(
          (el) =>
            /^(favorites?|favorit|saved)$/i.test(el.textContent.trim()) ||
            el.matches('[data-e2e="favorites-tab"], [data-e2e="user-tab-collect"]'),
        );
      if (tab && tab.getAttribute("aria-selected") !== "true") tab.click();
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw failure(
      "scraper_layout_changed",
      "tab Favorites TikTok tidak dapat dibaca. buka Favorites > Posts di akun Settings.",
    );
  }

  listen((request, sender, respond) => {
    if (sender.id !== runtime.id || !["read-account", "ensure-favorites"].includes(request.action))
      return;
    (async () => {
      pageFailure(document, owned && request.action === "read-account" && request.authOnly);
      if (request.action === "ensure-favorites") await ensureFavorites(request.username);
      const username = currentAccount();
      if (!username)
        throw failure(
          "account_identity_missing",
          "buka profil TikTok Anda/Favorites, lalu reconnect dari Settings > Connected Accounts.",
        );
      return { username };
    })().then(
      (data) => respond({ ok: true, ...data }),
      (error) => respond({ ok: false, code: error.code || "unknown", error: error.message }),
    );
    return true;
  });

  function collectFavorites(root) {
    for (const link of root.querySelectorAll('a[href*="/video/"], a[href*="/photo/"]')) {
      const url = new URL(link.href, location.origin);
      if (url.origin !== "https://www.tiktok.com" && url.origin !== "https://tiktok.com") continue;
      const match = url.pathname.match(/^\/@([^/]+)\/(?:video|photo)\/([0-9]+)\/?$/);
      if (!match) continue;
      const image = link.querySelector("img");
      seen.set(match[2], {
        id: `tiktok_${match[2]}`,
        url: `https://www.tiktok.com${url.pathname}`,
        author: match[1],
        thumbnail: image?.currentSrc || image?.src || "",
        title: image?.alt || link.getAttribute("aria-label") || "",
        mediaCount: 0,
      });
    }
  }

  function mediaAddress(value) {
    if (typeof value === "string") {
      try {
        const url = new URL(value, location.origin);
        return url.protocol === "https:" ? url.href : "";
      } catch {
        return "";
      }
    }
    if (Array.isArray(value)) return value.map(mediaAddress).find(Boolean) || "";
    if (value && typeof value === "object")
      return mediaAddress(value.urlList || value.UrlList || value.src || value.url || value.Url);
    return "";
  }

  function postData(id, root = document) {
    states: for (const selector of [
      "#__UNIVERSAL_DATA_FOR_REHYDRATION__",
      "#SIGI_STATE",
      "#sigi-persisted-data",
    ]) {
      let state;
      try {
        state = JSON.parse(root.querySelector(selector)?.textContent || "null");
      } catch {
        continue;
      }
      const scope = state?.__DEFAULT_SCOPE__;
      const primary = scope?.["webapp.video-detail"]?.itemInfo?.itemStruct;
      const item = String(primary?.id) === id ? primary : state?.ItemModule?.[id];
      if (String(item?.id) !== id) continue;
      const images = item.imagePost?.images;
      const media = [];
      if (Array.isArray(images) && images.length) {
        for (const image of images) {
          const source = mediaAddress(image.imageURL || image.displayImage);
          if (!source) continue states; // Never present a partial slideshow as the complete post.
          media.push({
            type: "image",
            source,
            thumbnail: source,
            width: image.imageWidth,
            height: image.imageHeight,
          });
        }
      } else {
        const video = item.video || {};
        const source =
          mediaAddress(video.playAddr) ||
          mediaAddress(
            video.bitrateInfo?.find((bitrate) => mediaAddress(bitrate.PlayAddr))?.PlayAddr,
          );
        if (!source) continue states;
        media.push({
          type: "video",
          source,
          thumbnail: mediaAddress(video.originCover || video.cover || video.thumbnail),
          width: video.width,
          height: video.height,
          duration: video.duration,
          watermarked: Boolean(video.playAddr?.watermarked || video.playAddr?.hasWatermark),
        });
      }
      return { id, title: item.desc || "", media };
    }
    if (root !== document || location.pathname.match(/\/(?:photo|video)\/([0-9]+)\/?$/)?.[1] !== id)
      return null;
    const video = [
      ...document.querySelectorAll(
        '[data-e2e="browse-video"] video, [data-e2e="video-player"] video',
      ),
    ].find(visible);
    const source = mediaAddress(video?.currentSrc || video?.src);
    if (source)
      return {
        id,
        title: "",
        media: [
          {
            type: "video",
            source,
            thumbnail: mediaAddress(video.poster),
            width: video.videoWidth,
            height: video.videoHeight,
            duration: Number.isFinite(video.duration) ? video.duration : 0,
          },
        ],
      };
    return null;
  }

  listen((request, sender, respond) => {
    if (sender.id !== runtime.id || request.action !== "read-post") return;
    (async () => {
      const id = request.postId;
      if (!/^[0-9]+$/.test(id)) throw new Error("ID postingan tidak valid.");
      const url = new URL(request.url);
      if (
        !["https://www.tiktok.com", "https://tiktok.com"].includes(url.origin) ||
        url.pathname.match(/^\/@[^/]+\/(?:photo|video)\/([0-9]+)\/?$/)?.[1] !== id
      )
        throw new Error("tautan media tidak sesuai postingan.");
      const loaded = postData(id);
      if (loaded) return { post: loaded, userAgent: navigator.userAgent };
      pageFailure();
      // Same-origin browser fetch keeps the current session and never changes the user's tab.
      url.host = location.host;
      let response;
      try {
        response = await fetch(url.href, {
          credentials: "include",
          signal: AbortSignal.timeout(15000),
        });
        if (new URL(response.url).origin !== location.origin)
          throw failure("http_forbidden", "TikTok mengarahkan permintaan ke halaman lain.");
        if (!response.ok) {
          const codes = {
            401: "login_required",
            403: "http_forbidden",
            404: "unavailable",
            429: "rate_limit",
          };
          throw failure(
            codes[response.status] || "upstream_extractor_failure",
            `TikTok mengembalikan HTTP ${response.status}.`,
          );
        }
        const root = new DOMParser().parseFromString(await response.text(), "text/html");
        pageFailure(root);
        const post = postData(id, root);
        if (post) return { post, userAgent: navigator.userAgent };
      } catch (error) {
        if (error.code) throw error;
        if (["TimeoutError", "AbortError"].includes(error.name))
          throw failure(
            "extractor_timeout",
            "TikTok belum merespons dalam 15 detik. periksa koneksi lalu buka kartu lagi.",
          );
        throw failure(
          "network",
          "permintaan media TikTok gagal terhubung. periksa koneksi lalu coba lagi.",
        );
      }
      throw failure(
        "upstream_extractor_failure",
        "halaman TikTok tidak memuat metadata media yang didukung.",
      );
    })().then(
      (data) => respond({ ok: true, ...data }),
      (error) => respond({ ok: false, code: error.code || "unknown", error: error.message }),
    );
    return true;
  });

  listen((request, sender, respond) => {
    if (sender.id !== runtime.id || request.action !== "read-favorites") return;
    (async () => {
      if (readingFavorites) throw new Error("Favorites sedang dibaca. tunggu sebentar.");
      const expected = new URL(request.url);
      const path = location.pathname.replace(/\/$/, "").toLowerCase();
      const profile = expected.pathname.replace(/\/$/, "").toLowerCase();
      pageFailure();
      if (path !== profile && !path.startsWith(`${profile}/collection/`))
        throw new Error("tab Favorites tidak sesuai profil yang dimasukkan.");
      if (request.username) await ensureFavorites(request.username);
      let root = favoritesRoot();
      if (!root)
        throw failure(
          "scraper_layout_changed",
          "buka tab profil TikTok > Favorites > Posts (atau koleksi), lalu klik load Favorites lagi. daftar Videos/Liked tidak dibaca.",
        );
      const offset = request.offset;
      if (!Number.isInteger(offset) || offset < 0 || offset > 1000000)
        throw new Error("halaman Favorites tidak valid.");
      readingFavorites = true;
      try {
        const view = `${expected.href}|${path}`;
        if (offset > 0 && source !== view)
          throw new Error(
            "profil/koleksi Favorites berubah. klik refresh Favorites untuk membaca dari awal.",
          );
        if (offset === 0) {
          source = view;
          seen = new Map();
          root.scrollIntoView({ block: "start" });
          await new Promise((resolve) => setTimeout(resolve, 450));
        }
        const target = offset + 51;
        let stable = 0;
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          root = favoritesRoot();
          if (!root)
            throw failure(
              "scraper_layout_changed",
              "halaman Favorites berubah. buka Favorites lalu muat ulang dari awal.",
            );
          const before = seen.size;
          collectFavorites(root);
          if (seen.size >= target) break;
          pageFailure();
          const loading = [
            ...root.querySelectorAll(
              '[aria-busy="true"], [role="progressbar"], [data-e2e="loading"]',
            ),
          ].some(visible);
          stable = seen.size === before && !loading ? stable + 1 : 0;
          if (stable >= 5) break;
          const tiles = root.querySelectorAll('a[href*="/video/"],a[href*="/photo/"]');
          tiles[tiles.length - 1]?.scrollIntoView({ block: "end" });
          let scroll = root.parentElement;
          while (scroll && scroll.scrollHeight <= scroll.clientHeight + 4)
            scroll = scroll.parentElement;
          if (scroll) scroll.scrollTop = scroll.scrollHeight;
          else window.scrollTo(0, document.documentElement.scrollHeight);
          await new Promise((resolve) => setTimeout(resolve, 450));
        }
        const items = [...seen.values()].slice(offset, offset + 50);
        const empty = root.textContent.match(/no (?:favorites|saved|posts)|belum ada|tidak ada/i);
        if (!seen.size && !empty)
          throw new Error(
            "daftar Favorites belum selesai dimuat. tunggu di tab TikTok lalu coba lagi.",
          );
        let evidence = {};
        try {
          evidence = JSON.parse(
            document.documentElement.getAttribute("data-bmz-favorites-evidence") || "{}",
          );
        } catch {
          /* Missing evidence never proves absence. */
        }
        const complete =
          evidence.source === "NATIVE_FAVORITES_RESPONSE" &&
          evidence.terminal === true &&
          Array.isArray(evidence.ids) &&
          evidence.ids.every((id) => seen.has(id)) &&
          [...seen.keys()].every((id) => evidence.ids.includes(id));
        return {
          items,
          username: currentAccount(),
          complete,
          hasMore:
            evidence.source === "NATIVE_FAVORITES_RESPONSE"
              ? !evidence.terminal || seen.size > offset + items.length
              : items.length === 50 || seen.size > offset + items.length || (stable < 5 && !empty),
        };
      } finally {
        readingFavorites = false;
      }
    })().then(
      (data) => respond({ ok: true, ...data }),
      (error) => respond({ ok: false, code: error.code || "unknown", error: error.message }),
    );
    return true;
  });
})();
