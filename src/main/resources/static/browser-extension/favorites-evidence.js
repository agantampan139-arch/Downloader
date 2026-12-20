"use strict";

// Passive page-world observer: native TikTok requests/signatures are never replayed or altered.
(() => {
  const version = "1.7.0";
  if (window.bmzFavoritesEvidence?.version === version) return;
  window.bmzFavoritesEvidence?.dispose();
  const originalFetch = window.fetch,
    originalOpen = XMLHttpRequest.prototype.open,
    originalSend = XMLHttpRequest.prototype.send;
  const requests = new WeakMap();
  let ids = new Set(),
    terminal = false;
  const reset = (event) => {
    const tab = event.target.closest?.(
      '[role="tab"], [data-e2e="user-tab-collect"], [data-e2e="favorites-tab"]',
    );
    if (tab) {
      ids = new Set();
      terminal = false;
      document.documentElement?.removeAttribute("data-bmz-favorites-evidence");
    }
  };
  document.addEventListener("click", reset, true);
  function observe(status, data, favorites) {
    if ([401, 403, 429].includes(status))
      document.documentElement?.setAttribute("data-bmz-tiktok-network-status", String(status));
    if (!favorites || status !== 200 || !data) return;
    const list = data.itemList || data.item_list;
    const more = data.hasMore ?? data.has_more;
    if (
      !Array.isArray(list) ||
      ![true, false, 0, 1].includes(more) ||
      (data.status_code !== undefined && data.status_code !== 0)
    )
      return;
    const incoming = list.map((item) => String(item.id || item.itemStruct?.id || ""));
    if (incoming.some((id) => !/^[0-9]+$/.test(id))) return;
    for (const id of incoming) ids.add(id);
    terminal = more === false || more === 0;
    document.documentElement?.setAttribute(
      "data-bmz-favorites-evidence",
      JSON.stringify({ source: "NATIVE_FAVORITES_RESPONSE", ids: [...ids], terminal }),
    );
  }
  function localRequest(value) {
    try {
      return (
        new URL(value instanceof Request ? value.url : value, location.href).origin ===
        location.origin
      );
    } catch {
      return false;
    }
  }
  function favoritesRequest(value) {
    try {
      // Classify native requests only; never construct/replay a private endpoint.
      const path = new URL(value instanceof Request ? value.url : value, location.href).pathname;
      return /(?:^|\/|_|-)(?:collect|favorites?)(?:\/|_|-|$)/i.test(path);
    } catch {
      return false;
    }
  }
  const fetchWrapper = async function (...args) {
    const relevant = localRequest(args[0]),
      favorites = relevant && favoritesRequest(args[0]);
    const response = await originalFetch.apply(this, args);
    if (relevant) {
      if ([401, 403, 429].includes(response.status)) observe(response.status, null, favorites);
      else if (favorites)
        response
          .clone()
          .json()
          .then((data) => observe(response.status, data, favorites))
          .catch(() => {});
    }
    return response;
  };
  const openWrapper = function (method, url, ...args) {
    requests.set(this, { local: localRequest(url), favorites: favoritesRequest(url) });
    return originalOpen.call(this, method, url, ...args);
  };
  const sendWrapper = function (...args) {
    const request = requests.get(this),
      favorites = request?.local && request.favorites;
    if (request?.local)
      this.addEventListener(
        "loadend",
        () => {
          try {
            observe(
              this.status,
              this.responseType === "json" ? this.response : JSON.parse(this.responseText),
              favorites,
            );
          } catch {
            observe(this.status, null, favorites);
          }
        },
        { once: true },
      );
    return originalSend.apply(this, args);
  };
  window.fetch = fetchWrapper;
  XMLHttpRequest.prototype.open = openWrapper;
  XMLHttpRequest.prototype.send = sendWrapper;
  window.bmzFavoritesEvidence = {
    version,
    dispose() {
      if (window.fetch === fetchWrapper) window.fetch = originalFetch;
      if (XMLHttpRequest.prototype.open === openWrapper)
        XMLHttpRequest.prototype.open = originalOpen;
      if (XMLHttpRequest.prototype.send === sendWrapper)
        XMLHttpRequest.prototype.send = originalSend;
      document.removeEventListener("click", reset, true);
    },
  };
})();
