// Observe the site's authenticated requests. No private endpoint, token or signature is constructed.
const failure = (code) => Object.assign(new Error(code), { code });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const sourceHealth = (code) =>
  code === "rate_limit"
    ? "RATE_LIMITED"
    : code === "network_schema_changed"
      ? "NETWORK_SCHEMA_CHANGED"
      : code === "source_changed" || code === "scraper_layout_changed"
        ? "SOURCE_CHANGED"
        : "UNAVAILABLE";
const urls = (value) => {
  const list = typeof value === "string" ? [value] : value?.urlList || value?.url_list || [];
  return list.filter((url) => typeof url === "string" && /^https:\/\//.test(url));
};
export function normalizeFavorite(row) {
  const item = row.itemStruct || row;
  const id = String(item.id || item.aweme_id || "");
  const author = item.author?.uniqueId || item.author?.unique_id || "";
  if (!/^[0-9]+$/.test(id) || !/^[A-Za-z0-9._]{1,80}$/.test(author))
    throw failure("network_schema_changed");
  const images = item.imagePost?.images || item.image_post_info?.images || [];
  const sources = images.length
    ? images.flatMap((image) => urls(image.imageURL || image.display_image))
    : urls(item.video?.playAddr || item.video?.play_addr || item.video?.downloadAddr);
  if (!sources.length) throw failure("network_schema_changed");
  return {
    id: `tiktok_${id}`,
    postId: id,
    url: `https://www.tiktok.com/@${author}/${images.length ? "photo" : "video"}/${id}`,
    author,
    title: item.desc || "",
    thumbnail: urls(item.video?.cover)[0] || sources[0],
    mediaCount: images.length || 1,
    mediaType: images.length ? "image" : "video",
    mediaSources: sources,
    favorite: true,
  };
}
export function nativeFavorites(data) {
  const body = data?.data && typeof data.data === "object" ? data.data : data;
  const list = body?.itemList || body?.item_list || body?.aweme_list;
  const more = body?.hasMore ?? body?.has_more;
  if (
    !Array.isArray(list) ||
    ![true, false, 0, 1].includes(more) ||
    (data?.status_code !== undefined && data.status_code !== 0)
  )
    throw failure("network_schema_changed");
  const cursor = body.cursor ?? body.max_cursor ?? body.nextCursor ?? body.next_cursor;
  if ((more === true || more === 1) && cursor === undefined)
    throw failure("network_schema_changed");
  return {
    items: list.map(normalizeFavorite),
    hasMore: Boolean(more),
    cursor: String(cursor ?? ""),
  };
}
export class TikTokFavoritesProvider {
  constructor(page) {
    this.page = page;
    this.generation = 0;
    this.pending = new WeakMap();
    page.on("request", (request) => this.pending.set(request, this.generation));
    page.on("response", (response) => {
      const epoch = this.pending.get(response.request());
      const url = new URL(response.url());
      if (
        epoch !== this.generation ||
        !(url.hostname === "tiktok.com" || url.hostname.endsWith(".tiktok.com")) ||
        !/(?:^|\/|_|-)(?:collect|favorites?|favourites?)(?:\/|_|-|$)/i.test(url.pathname)
      )
        return;
      this.capture(response, epoch).catch(() => {
        if (epoch === this.generation) this.error = "network_schema_changed";
      });
    });
  }
  async capture(response, epoch) {
    if (response.status() === 429) {
      this.error = "rate_limit";
      return;
    }
    // A feed 403 can be a blocked source; only the independent auth check can expire the session.
    if (response.status() !== 200) {
      this.error = "source_unavailable";
      return;
    }
    const data = nativeFavorites(await response.json());
    if (epoch !== this.generation) return;
    if (this.pages >= 40 || (data.hasMore && this.cursors.has(data.cursor))) {
      this.error = "verification_incomplete";
      return;
    }
    this.pages++;
    this.cursors.add(data.cursor);
    data.items.forEach((item) => this.items.set(item.id, item));
    this.hasMore = data.hasMore;
    this.received = true;
  }
  async start(username) {
    this.generation++;
    this.items = new Map();
    this.cursors = new Set();
    this.pages = 0;
    this.received = false;
    this.hasMore = true;
    this.error = "";
    this.username = username;
    await this.page.goto(`https://www.tiktok.com/@${username}`, { waitUntil: "domcontentloaded" });
  }
  async trigger() {
    return this.page.evaluate(() => {
      const visible = (el) => el.getClientRects().length > 0;
      const nodes = [
        ...document.querySelectorAll('button, a[href], [role="tab"], [role="button"], [data-e2e]'),
      ];
      const tab = nodes
        .filter(visible)
        .find(
          (el) =>
            /^(favorites?|favourites?|favorit|saved)$/i.test(
              (el.getAttribute("aria-label") || el.textContent).trim(),
            ) || ["favorites-tab", "user-tab-collect"].includes(el.getAttribute("data-e2e")),
        );
      if (!tab) return false;
      if (tab.getAttribute("aria-selected") !== "true") tab.click();
      const posts = [...document.querySelectorAll('button, [role="tab"]')].find(
        (el) =>
          visible(el) &&
          /^(posts|postingan)(?:\s+[0-9]+)?$/i.test(
            (el.getAttribute("aria-label") || el.textContent).trim(),
          ),
      );
      if (posts && posts.getAttribute("aria-selected") !== "true") posts.click();
      return true;
    });
  }
  async next() {
    const count = this.pages;
    // The page generates its own next-cursor request/signature. Never replay a captured signed URL.
    await this.page.evaluate(() => {
      const next = [...document.querySelectorAll('button, [role="button"]')].find(
        (el) =>
          el.getClientRects().length &&
          /^(load more|show more|muat lebih banyak)$/i.test(el.textContent.trim()),
      );
      if (next) next.click();
      else {
        for (const el of document.querySelectorAll(
          '[role="tabpanel"], main, [data-e2e*="collect"], [data-e2e*="favorite"]',
        ))
          if (el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
        window.scrollTo(0, document.documentElement.scrollHeight);
      }
    });
    const deadline = Date.now() + 5000;
    while (!this.error && this.pages === count && Date.now() < deadline) await pause(100);
    if (this.pages === count && !this.error) throw failure("verification_incomplete");
  }
  async read(username, offset = 0, fresh = false) {
    if (fresh || !this.items || this.username !== username) await this.start(username);
    if (!this.received) {
      const deadline = Date.now() + 8000;
      let triggered = false;
      while (!this.received && !this.error && Date.now() < deadline) {
        if (!triggered) triggered = await this.trigger();
        await pause(150);
      }
    }
    if (this.error) throw failure(this.error);
    if (!this.received) {
      // Legacy DOM reader is a fallback only; its terminal proof still requires a native response.
      const result = await this.page.evaluate(
        ({ username, offset }) =>
          globalThis.bmzTikTokRequest({
            action: "read-favorites",
            url: location.href,
            username,
            offset,
          }),
        { username, offset },
      );
      if (!result.ok)
        throw failure(result.code === "scraper_layout_changed" ? "source_changed" : result.code);
      if (!result.items.length && !result.complete) throw failure("source_changed");
      return { ...result, providerHealth: "HEALTHY", source: "DOM_FALLBACK" };
    }
    const deadline = Date.now() + 40000;
    while (this.items.size <= offset && this.hasMore && Date.now() < deadline) {
      await this.next();
      if (this.error) throw failure(this.error);
    }
    const all = [...this.items.values()];
    if (offset > all.length) throw failure("verification_incomplete");
    return {
      items: all.slice(offset, offset + 50),
      hasMore: this.hasMore || all.length > offset + 50,
      complete: !this.hasMore && all.length <= offset + 50,
      providerHealth: "HEALTHY",
      source: "NATIVE_FAVORITES_RESPONSE",
    };
  }
}
