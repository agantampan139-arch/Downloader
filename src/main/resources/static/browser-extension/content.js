"use strict";

if (["/", "/index.html"].includes(location.pathname)) {
  const version = chrome.runtime.getManifest().version;
  window.postMessage({ type: "bmz-bridge-ready", version }, location.origin);
  const clicks = new Map();
  const posts = new Map();
  const unmarks = new Map();
  const batches = new Map();
  async function tikTokContext() {
    const current = await chrome.runtime.sendMessage({ action: "session", platform: "tiktok" });
    if (!current?.ok)
      throw new Error("sesi browser TikTok tidak tersedia. Open Settings untuk reconnect.");
    const response = await fetch("/api/accounts/tiktok/browser/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cookies: current.cookies }),
    });
    const context = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(`${context.message} ${context.action}`), {
        code: context.code,
      });
    return { ...context, sessionHash: current.sessionHash };
  }
  chrome.runtime.onMessage.addListener((request, sender, respond) => {
    if (sender.id !== chrome.runtime.id || request.action !== "validate-tiktok-context") return;
    fetch("/api/accounts/tiktok/context")
      .then(async (response) => {
        const context = await response.json();
        respond({ ok: response.ok && context.contextId === request.contextId });
      })
      .catch(() => respond({ ok: false }));
    return true;
  });
  // Only a real click on the application's session/logout button authorizes a cookie request.
  document.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const button = event.target.closest(
        "#scraper-connect, #scraper-more, #batcher-connect, #batcher-more, [data-account-action='save']",
      );
      const batcher = document.querySelector("#batcher-view")?.hidden === false;
      const platform =
        button?.dataset.accountPlatform ||
        (batcher
          ? document.querySelector('[data-batcher-platform][aria-pressed="true"]')?.dataset
              .batcherPlatform
          : document.querySelector('[data-scraper-platform][aria-pressed="true"]')?.dataset
              .scraperPlatform);
      const batchButton = event.target.closest("#batcher-download-unmark, #batcher-download-keep");
      if (batchButton && platform === "tiktok") {
        const ids = [
          ...document.querySelectorAll("#batcher-media-grid .batcher-check input:checked"),
        ].map((check) => check.closest(".bookmark-card").dataset.id);
        const expires = Date.now() + 24 * 60 * 60 * 1000;
        batches.set(batchButton.dataset.batchId, {
          platform,
          ids: new Set(ids),
          used: new Set(),
          expires,
          unmark: batchButton.id === "batcher-download-unmark",
        });
        for (const id of ids) posts.set(id, expires);
      }
      if (event.target.closest("#batcher-post-unmark")) {
        const dialog = document.querySelector("#scraper-post-dialog");
        unmarks.set(dialog.dataset.requestId, {
          platform: dialog.dataset.platform,
          bookmarkId: dialog.dataset.bookmarkId,
          expires: Date.now() + 24 * 60 * 60 * 1000,
        });
      }
      const card = event.target.closest(".bookmark-open")?.closest(".bookmark-card");
      if (platform === "tiktok" && card) posts.set(card.dataset.id, Date.now() + 15000);
      if (platform === "tiktok" && event.target.closest("#scraper-download")) {
        const selected = [...document.querySelectorAll(".bookmark-card input")].filter(
          (check) => check.checked || check.indeterminate,
        );
        for (const check of selected)
          posts.set(
            check.closest(".bookmark-card").dataset.id,
            Date.now() + Math.max(15000, selected.length * 45000),
          );
      }
      if (button && platform)
        clicks.set(
          `${button.id === "scraper-logout" ? "logout" : ["scraper-connect", "scraper-more", "batcher-connect", "batcher-more"].includes(button.id) ? "favorites" : "save"}:${platform}`,
          Date.now(),
        );
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.isTrusted &&
        event.key === "Enter" &&
        ((event.target.closest("#scraper-source-form") &&
          document
            .querySelector('[data-scraper-platform="tiktok"]')
            .getAttribute("aria-pressed") === "true") ||
          (event.target.closest("#batcher-source-form") &&
            document
              .querySelector('[data-batcher-platform="tiktok"]')
              .getAttribute("aria-pressed") === "true"))
      )
        clicks.set("favorites:tiktok", Date.now());
    },
    true,
  );

  window.addEventListener("message", async (event) => {
    const request = event.data;
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      request?.type !== "bmz-bridge-request" ||
      typeof request.id !== "string"
    )
      return;
    const respond = (body) =>
      window.postMessage(
        { type: "bmz-bridge-response", id: request.id, version, ...body },
        location.origin,
      );
    const fail = (error) => {
      let invalidated = /extension context invalidated/i.test(error.message);
      try {
        invalidated ||= !chrome.runtime.id;
      } catch {
        invalidated = true;
      }
      respond({
        ok: false,
        code: invalidated ? "bridge_invalidated" : error.code || "bridge_error",
        error: invalidated
          ? "ekstensi sudah diperbarui atau di-Reload. tekan Ctrl+R pada halaman aplikasi ini, lalu klik load Favorites lagi."
          : error.message,
      });
    };
    if (request.action === "ping") {
      try {
        const result = await chrome.runtime.sendMessage({ action: "ping" });
        if (!result?.ok) throw new Error("penghubung browser belum tersambung.");
        respond({ ok: true, live: true, version: result.version });
      } catch (error) {
        fail(error);
      }
      return;
    }
    if (request.action === "finish-batch") {
      const batch = batches.get(request.batchId);
      if (batch) for (const id of batch.ids) posts.delete(id);
      batches.delete(request.batchId);
      respond({ ok: true });
      return;
    }
    if (request.action === "unmark") {
      const batch = batches.get(request.batchId);
      const consent =
        batch?.unmark && !batch.used.has(request.bookmarkId) && batch.ids.has(request.bookmarkId)
          ? { platform: batch.platform, bookmarkId: request.bookmarkId, expires: batch.expires }
          : unmarks.get(request.actionId);
      unmarks.delete(request.actionId);
      if (!consent || consent.expires < Date.now() || consent.platform !== request.platform) {
        respond({ ok: false, error: "klik Download & Unmark untuk postingan ini." });
        return;
      }
      if (batch) batch.used.add(consent.bookmarkId);
      const path = `/api/batcher/actions/${encodeURIComponent(request.actionId)}`;
      let prepared = false;
      try {
        const statusResponse = await fetch(path);
        const status = await statusResponse.json();
        if (
          !statusResponse.ok ||
          status.platform !== consent.platform ||
          status.bookmarkId !== consent.bookmarkId ||
          status.phase !== "DOWNLOADED"
        )
          throw new Error("download postingan belum selesai; bookmark retained.");
        const response = await fetch(`${path}/unmark`, { method: "POST" });
        const permit = await response.json();
        if (!response.ok)
          throw Object.assign(
            new Error(`${permit.message || "unmark tidak tersedia."} ${permit.action || ""}`),
            { code: permit.code },
          );
        prepared = true;
        const context = permit.platform === "tiktok" ? await tikTokContext() : {};
        if (permit.platform === "tiktok" && context.contextId !== permit.contextId)
          throw Object.assign(
            new Error("TikTok session changed. Reconnect from Settings > Connected Accounts."),
            { code: "session_mismatch" },
          );
        const removed =
          permit.removed ||
          (await chrome.runtime.sendMessage({
            action: "unmark",
            platform: permit.platform,
            ...context,
            url: permit.url,
            postId: permit.postId,
            favoritesUrl: permit.favoritesUrl,
          }));
        const verifiedRemoval = removed === true || Boolean(removed?.ok && removed.removed);
        const completion = await fetch(`${path}/result`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            removed: verifiedRemoval,
            code: verifiedRemoval ? "" : removed?.code || "unmark_failed",
            verification: removed?.verification,
          }),
        });
        const result = await completion.json();
        if (!completion.ok)
          throw new Error("hasil unmark belum terkonfirmasi. refresh bookmarks untuk memeriksa.");
        respond({ ok: true, result });
      } catch (error) {
        if (prepared) {
          try {
            await fetch(`${path}/result`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ removed: false, code: error.code || "unmark_failed" }),
            });
          } catch {
            /* Refresh reconciles an unknown remote result. */
          }
        }
        fail(error);
      }
      return;
    }
    const key = `${request.action}:${request.platform}`;
    const clicked = request.action === "post" ? posts.get(request.bookmarkId) : clicks.get(key);
    clicks.delete(key);
    if (request.action === "post") posts.delete(request.bookmarkId);
    if (
      !clicked ||
      (request.action === "post" ? clicked < Date.now() : Date.now() - clicked > 15000)
    ) {
      respond({ ok: false, error: "klik tombol sesi atau logout untuk melanjutkan." });
      return;
    }
    try {
      if (request.action === "post") {
        if (request.platform !== "tiktok" || !/^tiktok_[0-9]+$/.test(request.bookmarkId))
          throw new Error("postingan tidak valid.");
        const path = `/api/bookmarks/tiktok/posts/${request.bookmarkId}`;
        const resolved = await fetch(`${path}/browser`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ listingId: request.listingId }),
        });
        const source = await resolved.json();
        if (!resolved.ok)
          throw new Error(`${source.message || "postingan berubah."} ${source.action || ""}`);
        const result = await chrome.runtime.sendMessage({
          action: "post",
          platform: "tiktok",
          ...(await tikTokContext()),
          url: source.url,
        });
        if (!result?.ok) throw new Error(result?.error || "media belum tersedia di tab TikTok.");
        // Native hydration can omit media. Reuse the same backend resolver and current session.
        const response = await fetch(`${path}/${result.post ? "media" : "resolve"}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            listingId: request.listingId,
            post: result.post,
            userAgent: result.userAgent,
            cookies: result.cookies,
            nativeFailure: result.failure,
          }),
        });
        const data = await response.json();
        if (!response.ok)
          throw new Error(`${data.message || "media belum terbaca."} ${data.action || ""}`);
        respond({ ok: true, analysis: data.analysis, status: data.status });
        return;
      }
      const context = request.action === "favorites" ? await tikTokContext() : {};
      const result = await chrome.runtime.sendMessage({
        action: request.action,
        platform: request.platform,
        url: request.url,
        offset: request.offset,
        ...context,
      });
      if (!result?.ok) {
        if (request.action === "favorites")
          await fetch(`/api/scraper/status/${request.platform}/failure`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: result?.code }),
          });
        throw Object.assign(new Error(result?.error || "ekstensi perlu dimuat ulang."), {
          code: result?.code,
        });
      }
      if (request.action === "logout") {
        respond({ ok: true, loggedOut: true });
        return;
      }
      // Session values stay in the extension's isolated world; the page receives status only.
      const favorites = request.action === "favorites";
      const response = await fetch(
        favorites ? "/api/bookmarks/tiktok/favorites" : `/api/accounts/${request.platform}/connect`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            favorites
              ? {
                  url: context.url,
                  offset: request.offset,
                  items: result.items,
                  hasMore: result.hasMore,
                  cookies: result.cookies,
                }
              : { cookies: result.cookies, username: result.username },
          ),
        },
      );
      const data = await response.json();
      if (!response.ok)
        throw new Error(`${data.message || "sesi belum tersimpan."} ${data.action || ""}`);
      if (favorites) {
        respond({
          ok: true,
          listing: data.listing,
          status: data.status,
          context: { username: context.username, contextId: context.contextId },
        });
        return;
      }
      respond({ ok: true, status: data });
    } catch (error) {
      fail(error);
    }
  });
}
