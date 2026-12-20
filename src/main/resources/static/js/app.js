"use strict";

const $ = (id) => document.getElementById(id);
function mediaPreviewUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value, location.href);
    if (url.origin === location.origin)
      return url.pathname.startsWith("/api/public-scraper/runs/") ? url : null;
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}
let analysis = null;
let selected = new Set();
let busy = false;
let activeDownload = null;
const observedJobs = new Set();
const formats = new Map();
const automaticSaves = new Set();
let queueSignature = "";
let downloadJobs = [];
let recentDownloadLimit = 50;
const activeJobStates = [
  "queued",
  "analyzing",
  "downloading",
  "retrying",
  "pausing",
  "canceling",
  "ready",
  "transferring",
];

// Views stay mounted so downloader input, results and selections survive navigation.
let activeView = "downloader";
const batcherState = {
  platform: null,
  notice: "",
  tiktok: {
    selected: new Set(),
    partial: new Map(),
    results: new Map(),
    running: false,
    batchId: crypto.randomUUID(),
  },
};
const platformNames = { x: "X", instagram: "Instagram", tiktok: "TikTok" };
const bookmarkNames = { x: "Bookmarks", instagram: "Saved", tiktok: "Favorites" };
const viewScroll = {
  downloader: 0,
  scraper: 0,
  batcher: 0,
  "download-status": 0,
  profile: 0,
  settings: 0,
};
const scraperState = {
  platform: null,
  platforms: Object.fromEntries(
    ["x", "instagram", "tiktok"].map((platform) => [
      platform,
      {
        status: "disconnected",
        connectionState: "DISCONNECTED",
        items: [],
        selected: new Set(),
        partial: new Map(),
        details: new Map(),
        batcherActions: new Map(),
        notice: "",
        url: "",
        listing: null,
        importedSession: false,
        stayLogin: true,
        operation: "",
        dirty: false,
        username: "",
        contextId: "",
        browserError: false,
      },
    ]),
  ),
};
function switchView(view) {
  if (!Object.hasOwn(viewScroll, view)) view = "downloader";
  viewScroll[activeView] = window.scrollY;
  closeScraperPost();
  activeView = view;
  for (const name of Object.keys(viewScroll)) $(`${name}-view`).hidden = activeView !== name;
  // Keep the shared overlay outside the hidden views.
  $("main").append($("scraper-post-dialog"));
  if (view === "batcher") renderBatcher();
  if (view === "download-status") renderDownloadStatus();
  document.querySelectorAll("[data-view]").forEach((navButton) => {
    if (navButton.dataset.view === activeView) navButton.setAttribute("aria-current", "page");
    else navButton.removeAttribute("aria-current");
  });
  window.scrollTo(0, viewScroll[view]);
  window.dispatchEvent(new CustomEvent("bmz:view", { detail: view }));
  saveNavigation();
  if (view === "scraper") ensurePlatformLoaded(scraperState.platform, view);
  if (view === "batcher") ensurePlatformLoaded(batcherState.platform, view);
}

function saveNavigation() {
  try {
    sessionStorage.setItem(
      "bmz.navigation.v1",
      JSON.stringify({
        view: activeView,
        scraperPlatform: scraperState.platform,
        batcherPlatform: batcherState.platform,
      }),
    );
  } catch {
    /* Navigation remains usable when browser storage is unavailable. */
  }
}

function restoreNavigation() {
  let saved;
  try {
    saved = JSON.parse(sessionStorage.getItem("bmz.navigation.v1"));
  } catch {
    /* Use defaults. */
  }
  if (!saved || typeof saved !== "object") return;
  scraperState.platform = Object.hasOwn(platformNames, saved.scraperPlatform)
    ? saved.scraperPlatform
    : null;
  batcherState.platform = Object.hasOwn(platformNames, saved.batcherPlatform)
    ? saved.batcherPlatform
    : null;
  renderScraper();
  switchView(saved.view);
}

async function ensurePlatformLoaded(platform, mode) {
  if (mode === "scraper") return; // Public profiles are explicit paid Apify runs in public-scraper.js.
  if (!platform) return;
  await scraperReady;
  const state = scraperState.platforms[platform];
  const current = mode === "batcher" ? batcherState.platform : scraperState.platform;
  if (mode === "batcher" && activeView === mode && current === platform) {
    try {
      const { snapshot } = await api(`/accounts/${platform}/bookmarks/snapshot`, undefined, "GET");
      if (activeView !== mode || batcherState.platform !== platform) return;
      $("batcher-snapshot").hidden = !snapshot?.stale;
      if (snapshot?.stale) {
        $("batcher-snapshot-title").textContent =
          `Snapshot ${new Date(snapshot.fetchedAt).toLocaleString()}: ${snapshot.items.length} postingan${snapshot.complete ? "" : " (belum lengkap)"}`;
        $("batcher-snapshot-items").replaceChildren(
          ...snapshot.items.map((item) => node("li", "", item.title || item.url)),
        );
      }
    } catch {
      /* An older runtime has no snapshot route; scanning remains explicit. */
    }
  }
  if (
    activeView !== mode ||
    current !== platform ||
    state.listing ||
    state.operation ||
    state.autoLoaded ||
    sessionUnavailable(state)
  )
    return;
  state.autoLoaded = true;
  await readScraper(false, platform, mode);
}
document.querySelectorAll("[data-view]").forEach((button) => {
  button.addEventListener("click", () => switchView(button.dataset.view));
});

document.querySelectorAll("[data-scraper-platform]").forEach((button) => {
  button.addEventListener("click", () => {
    closeScraperPost();
    scraperState.platform = button.dataset.scraperPlatform;
    renderScraper();
    saveNavigation();
    ensurePlatformLoaded(scraperState.platform, "scraper");
  });
});

function sessionUnavailable(state) {
  return (
    !state?.importedSession ||
    state.browserError ||
    ["DISCONNECTED", "EXPIRED", "LOGIN_REQUIRED", "CHALLENGE_REQUIRED", "ERROR"].includes(
      state.connectionState,
    )
  );
}
function sessionLabel(state) {
  return state.browserError || ["EXPIRED", "LOGIN_REQUIRED"].includes(state.connectionState)
    ? "Session expired"
    : sessionUnavailable(state)
      ? "Not connected"
      : state.connectionState === "CONNECTED"
        ? "Connected"
        : "Session stored";
}
for (const id of ["scraper-open-settings", "batcher-open-settings"])
  $(id).addEventListener("click", () => switchView("settings"));

function renderScraper() {
  renderBatcher();
  const platform = scraperState.platform;
  const state = scraperState.platforms[platform];
  document.querySelectorAll("[data-scraper-platform]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.scraperPlatform === platform));
  });
  $("scraper-prompt").hidden = Boolean(state);
  $("scraper-connection").hidden = !state;
  $("scraper-loading").hidden = state?.status !== "loading";
  $("scraper-results").hidden = state?.status !== "connected";
  status(state?.notice || "", "", "scraper-status");
  if (!state) return;
  const connected = state.status === "connected";
  $("scraper-results").hidden = !state.listing;
  $("scraper-connection-state").hidden = false;
  $("scraper-connection-state").textContent =
    state.operation === "read"
      ? "reading bookmarks"
      : state.connectionState === "DISCONNECTED"
        ? "not connected"
        : state.connectionState.toLowerCase().replaceAll("_", " ");
  const blocked = Boolean(state.operation);
  $("scraper-source-help").textContent =
    "menggunakan account dari Settings; browser background dikelola BMZ.";
  $("scraper-open-settings").hidden = !sessionUnavailable(state);
  if (state.username)
    $("scraper-connection-state").textContent =
      `${platformNames[platform]} \u00b7 @${state.username} \u00b7 ${sessionLabel(state)}`;
  else
    $("scraper-connection-state").textContent =
      `${platformNames[platform]} \u00b7 ${sessionLabel(state)}`;
  const name = platform === "tiktok" ? "Favorites" : "bookmarks";
  $("scraper-connect").textContent = `${connected ? "refresh" : "load"} ${name}`;
  $("scraper-more").textContent = `load more ${name}`;
  $("scraper-connect").disabled = blocked || sessionUnavailable(state);
  $("scraper-more").hidden = !state.listing?.hasMore;
  $("scraper-more").disabled = blocked || state.status !== "connected";
  $("scraper-found").textContent =
    `${state.items.length} bookmarks with media found${state.listing?.hasMore ? " / more available" : ""}`;
  $("scraper-media-grid").replaceChildren(
    ...state.items.map((item) => {
      const card = bookmarkCard(platform, item, () => openScraperPost(platform, item));
      const label = node("label", "bookmark-check");
      label.title = "download all media in this post";
      const check = node("input");
      check.type = "checkbox";
      check.setAttribute(
        "aria-label",
        `all media from @${item.author.replace(/^@/, "")}, post ${item.id}`,
      );
      check.addEventListener("change", () => {
        state.partial.delete(item.id);
        if (check.checked) state.selected.add(item.id);
        else state.selected.delete(item.id);
        updateScraperSelection();
      });
      label.append(check);
      label.append(node("span", "bookmark-selection"));
      card.append(label);
      return card;
    }),
  );
  updateScraperSelection();
}

function bookmarkCard(platform, item, onOpen) {
  const card = node("article", "media-card bookmark-card");
  card.dataset.id = item.id;
  const open = node("button", "bookmark-open");
  open.type = "button";
  open.setAttribute("aria-label", `open media from @${item.author.replace(/^@/, "")}`);
  open.addEventListener("click", onOpen);
  const preview = node("div", "preview");
  let thumbnail;
  try {
    thumbnail = new URL(item.thumbnail);
  } catch {
    thumbnail = null;
  }
  if (thumbnail && ["https:", "http:"].includes(thumbnail.protocol)) {
    const img = node("img");
    img.src = thumbnail.href;
    img.alt = `saved post by @${item.author.replace(/^@/, "")}`;
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.addEventListener(
      "error",
      () => preview.replaceChildren(node("span", "no-preview", "preview unavailable")),
      { once: true },
    );
    preview.append(img);
  } else preview.append(node("span", "no-preview", "preview unavailable"));
  const meta = node("div", "media-meta");
  meta.append(
    node("span", "", `@${item.author.replace(/^@/, "")}`),
    node(
      "small",
      "",
      `${platformNames[platform]} / ${item.mediaCount ? `${item.mediaCount} media` : "open media"}`,
    ),
  );
  open.append(preview, meta);
  card.append(open);
  return card;
}

function updateScraperSelection() {
  const state = scraperState.platforms[scraperState.platform];
  $("scraper-media-grid")
    .querySelectorAll(".bookmark-card")
    .forEach((card) => {
      const check = card.querySelector('input[type="checkbox"]');
      check.checked = state.selected.has(card.dataset.id);
      check.indeterminate = state.partial.has(card.dataset.id);
      check.disabled = Boolean(state.operation);
      card.querySelector("button").disabled = Boolean(state.operation);
      card.classList.toggle("has-selection", check.checked || check.indeterminate);
      const media = state.details.get(card.dataset.id)?.media;
      const selected = check.checked
        ? media
        : media?.filter((item) => state.partial.get(card.dataset.id)?.has(item.id));
      const summary = card.querySelector(".bookmark-selection");
      summary.textContent = media
        ? `foto ${selected.filter((item) => item.type === "image").length} + video ${selected.filter((item) => item.type === "video").length}`
        : "";
      summary.hidden = !media;
      card.querySelector(".bookmark-check").classList.toggle("with-count", Boolean(media));
    });
  const count = state.selected.size + state.partial.size;
  $("scraper-selected-count").textContent = `${count} posts selected`;
  $("scraper-download").textContent = `↓ download selected (${count})`;
  $("scraper-download").disabled =
    !count || state.status !== "connected" || Boolean(state.operation);
}

let scraperPost = null;
async function readBrowserPost(state, id) {
  const cached = state.details.get(id);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached;
  const listingId = state.listing.id;
  const analysis = await api("/accounts/tiktok/post", {
    listingId: state.listing.id,
    bookmarkId: id,
  });
  if (state.listing?.id !== listingId)
    throw Object.assign(new Error("daftar Favorites berubah; refresh kembali."), {
      code: "expired",
    });
  const result = { ...analysis, at: Date.now() };
  state.details.set(id, result);
  return result;
}
function closeScraperPost() {
  scraperPost = null;
  if ($("scraper-post-dialog").open) $("scraper-post-dialog").close();
}
$("scraper-post-dialog").addEventListener("close", () => {
  scraperPost = null;
});
$("scraper-post-dialog").addEventListener("cancel", (event) => {
  if (scraperPost?.acting) {
    event.preventDefault();
    return;
  }
  scraperPost = null;
});
for (const id of ["scraper-post-close", "scraper-post-cancel"])
  $(id).addEventListener("click", closeScraperPost);

async function openScraperPost(platform, item, mode = "scraper") {
  const state = scraperState.platforms[platform];
  if (state.operation || !state.listing) return;
  const post = {
    platform,
    id: item.id,
    listingId: state.listing.id,
    media: [],
    selected: new Set(),
    loading: true,
    mode,
    acting: false,
    requestId: crypto.randomUUID(),
    scroll: window.scrollY,
    pending: mode === "batcher" ? state.batcherActions.get(item.id) : null,
  };
  if (post.pending) post.requestId = post.pending.requestId;
  scraperPost = post;
  $("scraper-post-title").textContent =
    `@${item.author.replace(/^@/, "")} / ${platformNames[platform]}`;
  $("scraper-post-dialog").dataset.bookmarkId = item.id;
  $("scraper-post-dialog").dataset.mode = mode;
  $("scraper-post-dialog").dataset.platform = platform;
  $("scraper-post-dialog").dataset.requestId = post.requestId;
  $("scraper-post-dialog").dataset.listingId = post.listingId;
  const tiktokBatch = mode === "batcher" && platform === "tiktok";
  $("scraper-post-apply").hidden = mode === "batcher" && !tiktokBatch;
  for (const id of ["batcher-post-download", "batcher-post-help"])
    $(id).hidden = mode !== "batcher" || tiktokBatch;
  $("batcher-post-help").textContent =
    `Kirim media terpilih ke browser. ${bookmarkNames[platform]} tetap disimpan; lokasi mengikuti pengaturan browser.`;
  $("scraper-post-grid").replaceChildren();
  const link = $("scraper-post-browser-link");
  link.hidden = platform !== "tiktok" || mode === "batcher";
  if (platform === "tiktok") link.href = item.url;
  status("> loading media...", "", "scraper-post-status");
  updateScraperPost();
  $("scraper-post-dialog").showModal();
  try {
    const result =
      platform === "tiktok"
        ? await readBrowserPost(state, item.id)
        : await api(`/bookmarks/${platform}/posts/${encodeURIComponent(item.id)}`, {
            listingId: post.listingId,
          });
    if (scraperPost !== post) return;
    if (state.listing?.id !== post.listingId)
      throw new Error("hasil berubah. tutup overlay dan muat kembali.");
    post.media = result.media;
    if (platform !== "tiktok") state.details.set(item.id, { ...result, at: Date.now() });
    post.selected = new Set(
      post.pending
        ? post.pending.mediaIds
        : tiktokBatch
          ? batcherState.tiktok.selected.has(item.id)
            ? post.media.map((media) => media.id)
            : batcherState.tiktok.partial.get(item.id) || []
          : mode === "batcher" || state.selected.has(item.id)
            ? post.media.map((media) => media.id)
            : state.partial.get(item.id) || [],
    );
    post.loading = false;
    $("scraper-post-grid").replaceChildren(
      ...post.media.map((media, index) => {
        const playable = media.type === "video" && media.preview;
        const card = node(playable ? "article" : "button", "media-card");
        if (!playable) card.type = "button";
        card.dataset.id = media.id;
        card.setAttribute("aria-label", `select ${media.type} ${index + 1}`);
        const preview = node("div", "preview");
        const url = mediaPreviewUrl(media.thumbnail);
        if (playable) {
          const video = node("video");
          video.src = media.preview;
          video.controls = true;
          video.preload = "metadata";
          video.playsInline = true;
          if (url && ["https:", "http:"].includes(url.protocol)) video.poster = url.href;
          video.setAttribute("aria-label", `preview video ${index + 1}`);
          preview.append(video);
        } else if (url && ["https:", "http:"].includes(url.protocol)) {
          const img = node("img");
          img.src = url.href;
          img.alt = `${media.type} ${index + 1}`;
          img.referrerPolicy = "no-referrer";
          img.loading = index < 4 ? "eager" : "lazy";
          img.decoding = "async";
          img.fetchPriority = index === 0 ? "high" : "auto";
          img.addEventListener(
            "error",
            () => preview.replaceChildren(node("span", "no-preview", "preview unavailable")),
            { once: true },
          );
          preview.append(img);
        } else
          preview.append(node("span", "no-preview", media.type === "video" ? "▶ video" : "image"));
        const meta = node("div", "media-meta");
        meta.append(
          node("span", "", `${media.type.toUpperCase()} ${index + 1}`),
          node("small", "", duration(media.duration)),
        );
        card.append(preview, node("span", "indicator", "✓"), meta);
        const toggle = () => {
          if (post.acting) return;
          if (post.selected.has(media.id)) post.selected.delete(media.id);
          else post.selected.add(media.id);
          updateScraperPost();
        };
        if (playable) {
          const select = node("button", "overlay-video-select", `pilih video ${index + 1}`);
          select.type = "button";
          select.addEventListener("click", toggle);
          card.append(select);
        } else card.addEventListener("click", toggle);
        return card;
      }),
    );
    status(`${post.media.length} media found`, "", "scraper-post-status");
  } catch (error) {
    if (scraperPost !== post) return;
    post.loading = false;
    status(
      `! ${["unavailable", "no_media"].includes(error.code) ? "this post is no longer available. " : ""}${error.message}`,
      "error",
      "scraper-post-status",
    );
  }
  if (scraperPost === post) updateScraperPost();
}
function updateScraperPost() {
  const post = scraperPost;
  const ready = post && !post.loading && !post.acting && post.media.length > 0;
  const selectable = ready && !post.pending;
  $("batcher-post-download").disabled =
    !ready || !post.selected.size || Boolean(post.pending?.unmark);

  for (const id of ["scraper-post-close", "scraper-post-cancel"])
    $(id).disabled = Boolean(post?.acting);
  $("scraper-post-select-all").disabled = !selectable;
  $("scraper-post-unselect-all").disabled = !selectable || !post.selected.size;
  $("scraper-post-apply").disabled = !ready;
  $("scraper-post-count").textContent =
    `${post?.selected.size || 0} / ${post?.media.length || 0} media selected`;
  $("scraper-post-grid")
    .querySelectorAll(".media-card")
    .forEach((card) => {
      card.setAttribute("aria-pressed", String(post.selected.has(card.dataset.id)));
      const button = card.querySelector(".overlay-video-select");
      if (card.tagName === "BUTTON") card.disabled = !selectable;
      if (button) button.disabled = !selectable;
      if (button) button.setAttribute("aria-pressed", String(post.selected.has(card.dataset.id)));
    });
}
$("scraper-post-select-all").addEventListener("click", () => {
  if (!scraperPost || scraperPost.acting) return;
  scraperPost.selected = new Set(scraperPost.media.map((media) => media.id));
  updateScraperPost();
});
$("scraper-post-unselect-all").addEventListener("click", () => {
  if (!scraperPost || scraperPost.acting) return;
  scraperPost.selected.clear();
  updateScraperPost();
});
$("scraper-post-apply").addEventListener("click", () => {
  const post = scraperPost;
  if (!post || post.loading || !post.media.length) return;
  const state = scraperState.platforms[post.platform];
  if (state.listing?.id !== post.listingId) return;
  if (post.mode === "batcher" && post.platform === "tiktok") {
    const batch = batcherState.tiktok;
    batch.selected.delete(post.id);
    batch.partial.delete(post.id);
    if (post.selected.size === post.media.length) batch.selected.add(post.id);
    else if (post.selected.size) batch.partial.set(post.id, new Set(post.selected));
    closeScraperPost();
    renderBatcher();
    return;
  }
  state.selected.delete(post.id);
  state.partial.delete(post.id);
  if (post.selected.size === post.media.length) state.selected.add(post.id);
  else if (post.selected.size) state.partial.set(post.id, new Set(post.selected));
  closeScraperPost();
  updateScraperSelection();
});

async function readScraper(more = false, platform = scraperState.platform, mode = "scraper") {
  const state = scraperState.platforms[platform];
  if (state.operation || sessionUnavailable(state)) return;
  const version = state.version || 0;
  closeScraperPost();
  state.operation = "read";
  state.connectionState = "CONNECTING";
  state.status = "loading";
  state.notice = "";
  renderScraper();
  try {
    const result = await api(`/accounts/${platform}/bookmarks`, {
      offset: more ? state.listing.nextOffset : 0,
    });
    if (version !== (state.version || 0)) return;
    const listing = result.listing;
    state.contextId = result.context.contextId;
    state.username = result.context.username;
    state.url = listing.url;
    state.listing = listing;
    if (mode === "batcher") $("batcher-snapshot").hidden = true;
    state.items = listing.items;
    if (!more) {
      if (platform === "tiktok") {
        batcherState.tiktok.selected.clear();
        batcherState.tiktok.partial.clear();
        batcherState.tiktok.results.clear();
      }
      state.selected.clear();
      state.partial.clear();
      state.details.clear();
    }
    state.status = "connected";
    state.dirty = false;
    state.notice =
      mode === "batcher"
        ? state.items.length
          ? "klik satu kartu untuk memilih media."
          : "no saved posts found."
        : state.items.length
          ? "media dimuat. klik gambar untuk melihat isinya, atau centang kanan untuk seluruh postingan."
          : "tidak ada bookmark bermedia yang ditemukan.";
  } catch (error) {
    if (version !== (state.version || 0)) return;
    state.status = "error";
    if (
      ["session_expired", "session_mismatch", "session_context_missing", "login_required"].includes(
        error.code,
      )
    )
      state.browserError = true;
    state.notice = `! ${error.message}`;
  } finally {
    if (version === (state.version || 0)) {
      let connectionState = "UNKNOWN";
      try {
        const health = await api(`/scraper/status/${platform}`, undefined, "GET");
        connectionState = health.state;
      } catch {
        /* Preserve a clear unknown status when health cannot be read. */
      }
      if (version === (state.version || 0)) {
        state.connectionState = connectionState;
        state.operation = "";
        renderScraper();
      }
    }
  }
}

$("scraper-source-form").addEventListener("submit", (event) => {
  event.preventDefault();
  readScraper();
});
$("scraper-more").addEventListener("click", () => readScraper(true));
$("scraper-download").addEventListener("click", async () => {
  const platform = scraperState.platform;
  const state = scraperState.platforms[platform];
  if (
    state.operation ||
    state.status !== "connected" ||
    !(state.selected.size + state.partial.size)
  )
    return;
  state.operation = "download";
  renderScraper();
  try {
    if (platform === "tiktok") {
      // Reuse recent sources, refreshing expired whole and partial selections in the same browser.
      for (const id of new Set([...state.selected, ...state.partial.keys()])) {
        state.notice = "membaca sumber media di browser...";
        await readBrowserPost(state, id);
      }
    }
    const bundle = await api("/bundles", {});
    const jobs = await api(`/bookmarks/${platform}/download`, {
      bundleId: bundle.id,
      listingId: state.listing.id,
      bookmarkIds: [...state.selected],
      mediaSelections: Object.fromEntries(
        [...state.partial].map(([id, media]) => [id, [...media]]),
      ),
      options: { ...downloadOptions(), audio: "video" },
    });
    for (const job of jobs) {
      observedJobs.add(job.id);
    }
    state.notice = `${jobs.length} postingan masuk antrean sesuai pilihan media. lihat progress dan riwayat di Downloader.`;
    await refreshQueue();
    await deliverBundle(bundle.id);
  } catch (error) {
    state.notice = `! ${error.message}`;
  } finally {
    state.operation = "";
    if (scraperState.platform === platform) renderScraper();
  }
});

async function initScraper() {
  try {
    const [sources, sessions, health, accounts, context] = await Promise.all([
      api("/bookmarks", undefined, "GET"),
      api("/sessions", undefined, "GET"),
      Promise.all(
        ["x", "instagram", "tiktok"].map((platform) =>
          api(`/scraper/status/${platform}`, undefined, "GET"),
        ),
      ),
      api("/accounts", undefined, "GET"),
      api("/accounts/tiktok/context", undefined, "GET").catch(() => null),
    ]);
    for (const source of sources) {
      const state = scraperState.platforms[source.platform];
      if (!state.dirty && !state.operation) state.url = source.url;
      state.importedSession = source.importedSession;
      state.username =
        accounts.find((account) => account.platform === source.platform)?.username || "";
      if (source.platform === "tiktok") {
        state.contextId = context?.contextId || "";
        state.url = context?.url || "";
      }
      if (!state.operation) state.stayLogin = sessions[source.platform].stayLogin;
      if (!state.operation)
        state.connectionState = health.find((item) => item.platform === source.platform).state;
    }
    if (scraperState.platform) renderScraper();
  } catch (error) {
    status(`! tautan tersimpan gagal dimuat. ${error.message}`, "error", "scraper-status");
  }
}

async function api(path, body, method = "POST", signal) {
  const options = { method, signal };
  if (body instanceof FormData) options.body = body;
  else if (body !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(`/api${path}`, options);
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(`${data.message || "request gagal."} ${data.action || ""}`), {
      code: data.code,
    });
  return data;
}

document.querySelectorAll("[data-batcher-platform]").forEach((button) => {
  button.addEventListener("click", () => {
    closeScraperPost();
    batcherState.platform = button.dataset.batcherPlatform;
    batcherState.notice = "";
    renderBatcher();
    saveNavigation();
    ensurePlatformLoaded(batcherState.platform, "batcher");
  });
});

function renderBatcher() {
  const platform = batcherState.platform;
  const state = scraperState.platforms[platform];
  document.querySelectorAll("[data-batcher-platform]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.batcherPlatform === platform));
  });
  $("batcher-prompt").hidden = Boolean(state);
  $("batcher-connection").hidden = !state;
  $("batcher-results").hidden = !state?.listing;
  if (!state) return;
  $("batcher-connection-state").textContent =
    `${platformNames[platform]}${state.username ? ` \u00b7 @${state.username}` : ""} \u00b7 ${sessionLabel(state)}`;
  const tiktok = platform === "tiktok";
  const blocked = Boolean(state.operation);
  $("batcher-open-settings").hidden = !sessionUnavailable(state);
  $("batcher-connect").disabled = blocked || sessionUnavailable(state);
  $("batcher-connect").textContent =
    `${state.listing ? "refresh" : "load"} ${bookmarkNames[platform]}`;
  $("batcher-more").hidden = !state.listing?.hasMore;
  $("batcher-more").disabled = blocked;
  $("batcher-title").textContent = `${platformNames[platform]} ${bookmarkNames[platform]}`;
  $("batcher-found").textContent =
    `${state.items.length} ${tiktok ? "favorites with media found" : "posts"}${state.listing?.hasMore ? " / more available" : ""}`;
  $("batcher-empty").hidden = state.items.length > 0;
  $("batcher-selection-tools").hidden = !tiktok;
  $("batcher-download-actions").hidden = !tiktok;
  status(batcherState.notice || state.notice, "", "batcher-status");
  const grid = $("batcher-media-grid");
  // Keep existing cards in place so a download or removal does not reset scroll/focus.
  const signature = `${platform}:${state.listing?.id || ""}`;
  if (grid.dataset.listing !== signature) {
    grid.dataset.listing = signature;
    grid.replaceChildren(
      ...state.items.map((item) =>
        bookmarkCard(platform, item, () => openScraperPost(platform, item, "batcher")),
      ),
    );
  } else {
    const ids = new Set(state.items.map((item) => item.id));
    for (const card of grid.children) if (!ids.has(card.dataset.id)) card.remove();
  }
  for (const button of grid.querySelectorAll("button")) button.disabled = blocked;
  if (tiktok) renderTikTokSelection(state, grid, blocked);
}

$("batcher-source-form").addEventListener("submit", (event) => {
  event.preventDefault();
  batcherState.notice = "";
  readScraper(false, batcherState.platform, "batcher");
});
$("batcher-more").addEventListener("click", () =>
  readScraper(true, batcherState.platform, "batcher"),
);

function renderTikTokSelection(state, grid, blocked) {
  const batch = batcherState.tiktok;
  for (const card of grid.children) {
    let label = card.querySelector(".batcher-check");
    if (!label) {
      label = node("label", "bookmark-check batcher-check");
      const check = node("input");
      check.type = "checkbox";
      check.setAttribute(
        "aria-label",
        `select TikTok post ${card.dataset.id.replace("tiktok_", "")}`,
      );
      check.addEventListener("change", () => {
        if (batch.running) return;
        batch.partial.delete(card.dataset.id);
        if (check.checked) batch.selected.add(card.dataset.id);
        else batch.selected.delete(card.dataset.id);
        renderBatcher();
      });
      label.append(check);
      card.append(label);
    }
    const check = label.querySelector("input");
    check.checked = batch.selected.has(card.dataset.id);
    check.indeterminate = batch.partial.has(card.dataset.id);
    check.disabled = blocked;
    card.classList.toggle("has-selection", check.checked || check.indeterminate);
  }
  const count = batch.selected.size + batch.partial.size;
  $("batcher-selected-count").textContent = `${count} selected`;
  for (const id of ["batcher-download-keep"]) {
    $(id).disabled = !count || blocked || sessionUnavailable(state);
    $(id).dataset.batchId = batch.batchId;
  }
  $("batcher-select-all").disabled = blocked;
  $("batcher-unselect-all").disabled = blocked;
  $("batcher-item-results").replaceChildren(
    ...[...batch.results].map(([id, result]) =>
      node(
        "li",
        "helper",
        `${id.replace("tiktok_", "")} \u00b7 ${result.state}${result.downloaded ? " \u00b7 Downloaded" : ""}${result.message ? ` \u00b7 ${result.message}` : ""}`,
      ),
    ),
  );
}
$("batcher-select-all").addEventListener("click", () => {
  const state = scraperState.platforms.tiktok,
    batch = batcherState.tiktok;
  if (batch.running || state.operation) return;
  batch.selected = new Set(state.items.map((item) => item.id));
  batch.partial.clear();
  renderBatcher();
});
$("batcher-unselect-all").addEventListener("click", () => {
  const batch = batcherState.tiktok;
  if (batch.running) return;
  batch.selected.clear();
  batch.partial.clear();
  renderBatcher();
});
async function deliverBatcherResult(result, requestId, showProgress) {
  const deadline = Date.now() + 24 * 60 * 60 * 1000;
  while (["DOWNLOADING", "REMOVING"].includes(result.phase)) {
    if (Date.now() >= deadline)
      throw new Error("download belum selesai. periksa Download Status; bookmark retained.");
    await new Promise((resolve) => setTimeout(resolve, 500));
    result = await api(`/batcher/actions/${requestId}`, undefined, "GET");
  }
  if (
    result.phase === "READY" ||
    (result.phase === "PARTIAL" && result.deliveryStatus === "READY")
  ) {
    showProgress("sending download to browser...");
    sendToBrowser(result.jobId);
    await waitForBrowserDelivery(result.jobId);
    result = await api(`/batcher/actions/${requestId}`, undefined, "GET");
  }
  return result;
}
async function downloadTikTokSelection() {
  const state = scraperState.platforms.tiktok,
    batch = batcherState.tiktok;
  if (batch.running || state.operation || sessionUnavailable(state)) return;
  const snapshot = state.items
    .filter((item) => batch.selected.has(item.id) || batch.partial.has(item.id))
    .map((item) => ({
      id: item.id,
      mediaIds: batch.partial.has(item.id) ? [...batch.partial.get(item.id)] : null,
    }));
  if (!snapshot.length) return;
  const listingId = state.listing.id,
    contextId = state.contextId;
  const options = { ...downloadOptions(), audio: "video" };
  closeScraperPost();
  batch.running = true;
  state.operation = "batcher";
  batcherState.notice = "menyiapkan satu ZIP pilihan...";
  const prepared = [];
  let current = null;
  let bundleId = null;
  let preparationComplete = false;
  for (const item of snapshot) batch.results.set(item.id, { state: "QUEUED", downloaded: false });
  renderBatcher();
  try {
    const bundle = await api("/bundles", {});
    bundleId = bundle.id;
    for (const item of snapshot) {
      current = item;
      const context = await api("/accounts/tiktok/context", undefined, "GET");
      if (
        state.listing?.id !== listingId ||
        state.contextId !== contextId ||
        context.contextId !== contextId
      )
        throw Object.assign(
          new Error("TikTok session changed. Reconnect from Settings > Connected Accounts."),
          { code: "session_mismatch" },
        );
      const analysis = await readBrowserPost(state, item.id);
      const requestId = crypto.randomUUID();
      const result = await api("/batcher/download", {
        requestId,
        platform: "tiktok",
        listingId,
        bookmarkId: item.id,
        mediaIds: item.mediaIds || analysis.media.map((media) => media.id),
        options,
        unmark: false,
        contextId,
        bundleId: bundle.id,
      });
      observedJobs.add(result.jobId);
      prepared.push({ ...item, requestId });
      batch.results.set(item.id, { state: "DOWNLOADING", downloaded: false });
      renderBatcher();
    }
    preparationComplete = true;
    await deliverBundle(bundle.id);
    for (const item of prepared)
      batch.results.set(item.id, { state: "DOWNLOADED", downloaded: true });
    for (const item of prepared) {
      current = item;
      let result = await api(`/batcher/actions/${item.requestId}`, undefined, "GET");

      batch.results.set(item.id, {
        state:
          result.state ||
          (result.phase === "REMOVED"
            ? "UNMARKED"
            : result.phase === "UNMARK_FAILED"
              ? "UNMARK_FAILED"
              : "DOWNLOADED"),
        downloaded: true,
        message: result.code || result.error || "",
      });
      if (result.phase === "REMOVED") {
        state.items = state.items.filter((post) => post.id !== item.id);
        state.listing = { ...state.listing, items: state.items };
        for (const set of [
          state.selected,
          state.partial,
          state.details,
          batch.selected,
          batch.partial,
        ])
          set.delete(item.id);
      }
      renderBatcher();
      if (
        result.code &&
        [
          "session_expired",
          "session_mismatch",
          "session_context_missing",
          "login_required",
          "challenge_required",
          "rate_limit",
          "source_changed",
          "source_unavailable",
          "network_schema_changed",
          "verification_incomplete",
        ].includes(result.code)
      )
        throw Object.assign(new Error(result.error || result.code), { code: result.code });
    }
    batcherState.notice = "ZIP dikirim ke browser; bookmark dan favorite tetap disimpan.";
  } catch (error) {
    if (bundleId && !preparationComplete) {
      try {
        await api(`/bundles/${encodeURIComponent(bundleId)}/abort`, {});
      } catch {
        /* Download Status retains a cancel ZIP action for recovery. */
      }
      for (const item of prepared)
        batch.results.set(item.id, {
          state: "CANCELED",
          downloaded: false,
          message: "persiapan ZIP terhenti; pilih kembali untuk retry.",
        });
    }
    batcherState.notice = `! ${error.message} / bookmark retained`;
    if (current)
      batch.results.set(current.id, {
        state: batch.results.get(current.id)?.downloaded ? "UNMARK_FAILED" : "DOWNLOAD_FAILED",
        downloaded: Boolean(batch.results.get(current.id)?.downloaded),
        message: error.message,
      });
    if (
      ["session_expired", "session_mismatch", "session_context_missing", "login_required"].includes(
        error.code,
      )
    ) {
      state.browserError = true;
      state.connectionState = "EXPIRED";
    }
  } finally {
    batch.running = false;
    state.operation = "";
    batch.batchId = crypto.randomUUID();
    renderScraper();
    await refreshQueue();
  }
}

$("batcher-download-keep").addEventListener("click", () => downloadTikTokSelection());

async function downloadBatcher() {
  const post = scraperPost;
  if (!post || post.mode !== "batcher" || post.loading || post.acting || !post.selected.size)
    return;
  const state = scraperState.platforms[post.platform];
  if (state.operation || state.listing?.id !== post.listingId) return;
  post.acting = true;
  state.operation = "batcher";
  const total = post.selected.size;
  updateScraperPost();
  renderBatcher();
  status(`downloading ${total} media...`, "", "scraper-post-status");
  let result;
  let attempted = false;
  try {
    const request = post.pending || {
      requestId: post.requestId,
      platform: post.platform,
      listingId: post.listingId,
      bookmarkId: post.id,
      mediaIds: [...post.selected],
      options: { ...downloadOptions(), audio: "video" },
      unmark: false,
      contextId: state.contextId,
    };
    post.pending = request;
    state.batcherActions.set(post.id, request);
    attempted = true;
    result = await api("/batcher/download", request);
    observedJobs.add(result.jobId);
    result = await deliverBatcherResult(result, post.requestId, (message) =>
      status(message, "", "scraper-post-status"),
    );

    const message =
      result.phase === "REMOVED"
        ? `✓ ${result.downloaded} media downloaded / ✓ removed from ${bookmarkNames[post.platform]}`
        : result.phase === "COMPLETE"
          ? `✓ ${result.downloaded} media downloaded / bookmark retained`
          : result.phase === "UNMARK_FAILED"
            ? `✓ ${result.downloaded} media downloaded / ! could not remove from ${bookmarkNames[post.platform]}. bookmark retained. ${result.code}`
            : `! ${result.downloaded} of ${result.total} media downloaded / bookmark retained. ${result.error || "retry media yang gagal."} ${result.code || ""}`;
    const deliveryMessage =
      result.deliveryStatus === "COMPLETED"
        ? message.replaceAll("media downloaded", "media sent to browser")
        : message;
    if (batcherState.platform === post.platform) batcherState.notice = deliveryMessage;
    if (result.phase === "REMOVED") {
      state.items = state.items.filter((item) => item.id !== post.id);
      state.listing = { ...state.listing, items: state.items };
      state.selected.delete(post.id);
      state.partial.delete(post.id);
      state.details.delete(post.id);
    }
    if (["REMOVED", "COMPLETE"].includes(result.phase)) {
      if (scraperPost === post) {
        const currentCard = [...$("batcher-media-grid").children].find(
          (card) => card.dataset.id === post.id,
        );
        const focusCard =
          result.phase === "REMOVED"
            ? currentCard?.nextElementSibling || currentCard?.previousElementSibling
            : currentCard;
        closeScraperPost();
        state.operation = "";
        renderBatcher();
        window.scrollTo(0, post.scroll);
        (focusCard?.querySelector(".bookmark-open") || $("batcher-connect")).focus({
          preventScroll: true,
        });
      }
    } else if (scraperPost === post) status(deliveryMessage, "error", "scraper-post-status");
  } catch (error) {
    if (
      [
        "invalid_selection",
        "invalid_options",
        "invalid_platform",
        "expired",
        "not_found",
        "busy",
      ].includes(error.code)
    )
      attempted = false;

    const message = `! ${error.message} / bookmark retained${result?.downloaded ? ` / ${result.downloaded} media prepared` : ""}`;
    if (batcherState.platform === post.platform) batcherState.notice = message;
    if (scraperPost === post) status(message, "error", "scraper-post-status");
  } finally {
    post.acting = false;
    state.operation = "";
    // A retry is a new explicit action; double clicks use the same request ID.
    if (
      !attempted ||
      (result && ["COMPLETE", "PARTIAL", "UNMARK_FAILED", "REMOVED"].includes(result.phase))
    ) {
      state.batcherActions.delete(post.id);
      post.pending = null;
      post.requestId = crypto.randomUUID();
    }
    if (scraperPost === post) {
      $("scraper-post-dialog").dataset.requestId = post.requestId;
      updateScraperPost();
    }
    try {
      state.connectionState = (
        await api(`/scraper/status/${post.platform}`, undefined, "GET")
      ).state;
    } catch {
      /* Preserve the last session state. */
    }
    renderScraper();
    await refreshQueue();
  }
}
$("batcher-post-download").addEventListener("click", () => downloadBatcher());

function status(message = "", kind = "", id = "status") {
  $(id).textContent = message;
  $(id).className = `status ${kind}`;
}

function validUrl(value) {
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      /^(?:(?:www|m|mobile)\.)?(?:instagram\.com|x\.com|twitter\.com|tiktok\.com)$|^(?:vm|vt)\.tiktok\.com$|^t\.co$/.test(
        url.hostname,
      ) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function validate(showError = false) {
  const value = $("url").value.trim();
  $("analyze").disabled = busy || !validUrl(value);
  if (showError && value && !validUrl(value))
    status("! gunakan tautan Instagram, X atau TikTok yang valid.", "error");
  else if (!busy) status();
}

let analyzeTimer;
let analyzeController;
let analyzeRevision = 0;
let lastAnalyzeUrl = "";
let inputUrl = $("url").value.trim();

function inputChanged(event) {
  clearTimeout(analyzeTimer);
  const url = $("url").value.trim();
  if (url !== inputUrl) {
    inputUrl = url;
    lastAnalyzeUrl = "";
    analyzeRevision++;
    analyzeController?.abort();
    busy = false;
    analysis = null;
    selected.clear();
    formats.clear();
    $("results").hidden = true;
    document.body.classList.remove("has-results");
  }
  validate();
  if (!event?.isComposing && validUrl(url))
    analyzeTimer = setTimeout(() => analyzeLink(false), 400);
}

$("url").addEventListener("input", inputChanged);
$("url").addEventListener("compositionend", inputChanged);
$("url").addEventListener("blur", () => validate(true));
$("paste").addEventListener("click", async () => {
  try {
    $("url").value = (await navigator.clipboard.readText()).trim();
    inputChanged();
    await analyzeLink(false);
  } catch {
    status("clipboard tidak tersedia. tekan ctrl+v di input.");
    $("url").focus();
  }
});

async function analyzeLink(manual) {
  clearTimeout(analyzeTimer);
  const url = $("url").value.trim();
  if (busy || !validUrl(url) || (!manual && lastAnalyzeUrl === url)) return;
  lastAnalyzeUrl = url;
  const revision = ++analyzeRevision;
  analyzeController = new AbortController();
  busy = true;
  validate();
  status("> analyzing link...");
  $("results").hidden = true;
  document.body.classList.remove("has-results");
  try {
    const result = await api("/analyze", { url }, "POST", analyzeController.signal);
    if (revision !== analyzeRevision || url !== $("url").value.trim()) return;
    analysis = result;
    selected = new Set(analysis.media.map((m) => m.id));
    formats.clear();
    renderMedia();
    status(`${analysis.media.length} media found`, "success");
  } catch (error) {
    if (revision !== analyzeRevision || error.name === "AbortError") return;
    analysis = null;
    status(`! ${error.message}`, "error");
  } finally {
    if (revision === analyzeRevision) {
      busy = false;
      $("analyze").disabled = !validUrl($("url").value.trim());
    }
  }
}

$("analyze-form").addEventListener("submit", (event) => {
  event.preventDefault();
  analyzeLink(true);
});

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function duration(seconds) {
  if (seconds === null || seconds === undefined) return "";
  return `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0")}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
}

function renderMedia() {
  $("results").hidden = false;
  document.body.classList.add("has-results");
  $("platform").textContent = analysis.post.platform;
  $("author").textContent = analysis.post.author
    ? `@${analysis.post.author.replace(/^@/, "")}`
    : "media preview";
  $("caption").textContent = analysis.post.title;
  $("found").textContent = `${analysis.media.length} media found`;
  $("media-grid").replaceChildren();
  analysis.media.forEach((media, index) => {
    const item = node("div", "media-item");
    const card = node("button", "media-card");
    card.type = "button";
    card.dataset.id = media.id;
    card.setAttribute("aria-pressed", "true");
    card.setAttribute("aria-label", `select ${media.type} ${index + 1}`);
    const preview = node("div", "preview");
    const thumbnail = mediaPreviewUrl(media.thumbnail);
    if (thumbnail && ["https:", "http:"].includes(thumbnail.protocol)) {
      const img = node("img");
      img.src = thumbnail.href;
      img.alt = `${media.type} ${index + 1}`;
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.addEventListener(
        "error",
        () => preview.replaceChildren(node("span", "no-preview", "preview unavailable")),
        { once: true },
      );
      preview.append(img);
    } else preview.append(node("span", "no-preview", media.type === "video" ? "▶ video" : "image"));
    const meta = node("div", "media-meta");
    meta.append(
      node("span", "", `${media.type.toUpperCase()} ${String(index + 1).padStart(2, "0")}`),
    );
    const resolution =
      media.width && media.height ? `${media.width} × ${media.height}` : "original source";
    meta.append(
      node("small", "", [duration(media.duration), resolution].filter(Boolean).join(" · ")),
    );
    card.append(preview, node("span", "indicator", "✓"), meta);
    card.addEventListener("click", () => {
      if (selected.has(media.id)) selected.delete(media.id);
      else selected.add(media.id);
      updateSelection();
    });
    item.append(card);
    const label = node("label", "format-label", "format / resolution");
    const select = node("select");
    select.setAttribute("aria-label", `format for media ${index + 1}`);
    for (const format of media.formats || []) {
      const opt = node("option", "", format.label || format.id);
      opt.value = format.id;
      select.append(opt);
    }
    if (!select.options.length) {
      const opt = node("option", "", "best available");
      opt.value = "best";
      select.append(opt);
    }
    formats.set(media.id, select.value);
    select.addEventListener("change", () => formats.set(media.id, select.value));
    label.append(select);
    item.append(label);
    $("media-grid").append(item);
  });
  status("", "", "download-status");
  updateSelection();
}

function updateSelection() {
  $("media-grid")
    .querySelectorAll(".media-card")
    .forEach((card) => {
      card.setAttribute("aria-pressed", String(selected.has(card.dataset.id)));
      card.disabled = activeDownload !== null;
    });
  document.querySelectorAll(".format-label select").forEach((select) => {
    select.disabled = activeDownload !== null;
  });
  $("select-all").disabled = activeDownload !== null;
  $("unselect-all").disabled = activeDownload !== null;
  $("selected-count").textContent = `${selected.size} selected`;
  $("download").textContent = activeDownload
    ? "downloading selected media..."
    : `↓ download selected (${selected.size})`;
  $("download").disabled = selected.size === 0 || activeDownload !== null;
}

$("select-all").addEventListener("click", () => {
  selected = new Set(analysis.media.map((m) => m.id));
  updateSelection();
});
$("unselect-all").addEventListener("click", () => {
  selected.clear();
  updateSelection();
});

function downloadOptions(format = "best") {
  return { audio: $("audio").value, format, template: $("template").value };
}

$("download").addEventListener("click", async () => {
  if (!analysis || !selected.size) return;
  if (
    $("audio").value !== "video" &&
    analysis.media.some((m) => selected.has(m.id) && m.type === "image")
  ) {
    status(
      "! gambar tidak memiliki audio. pilih video untuk audio only.",
      "error",
      "download-status",
    );
    return;
  }
  $("download").disabled = true;
  status("> preparing download...", "", "download-status");
  try {
    const job = await api("/download?async=true", {
      jobId: analysis.jobId,
      mediaIds: [...selected],
      options: {
        ...downloadOptions(),
        formats: Object.fromEntries([...selected].map((id) => [id, formats.get(id)])),
      },
    });
    observedJobs.add(job.id);
    activeDownload = job.id;
    automaticSaves.add(job.id);
    status("download masuk antrean. progress ditampilkan di bawah.", "", "download-status");
    refreshQueue();
  } catch (error) {
    status(`! ${error.message}`, "error", "download-status");
  } finally {
    updateSelection();
  }
});

$("queue-batch").addEventListener("click", async () => {
  const urls = $("batch")
    .value.split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!urls.length || urls.some((u) => !validUrl(u))) {
    status("! isi batch dengan satu url valid per baris.", "error");
    return;
  }
  $("queue-batch").disabled = true;
  try {
    const bundle = await api("/bundles", {});
    const jobs = await api("/queue", { urls, options: downloadOptions(), bundleId: bundle.id });
    for (const job of jobs) {
      observedJobs.add(job.id);
    }
    status(`${jobs.length} links queued`, "success");
    $("batch").value = "";
    await refreshQueue();
    await deliverBundle(bundle.id);
  } catch (error) {
    status(`! ${error.message}`, "error");
  } finally {
    $("queue-batch").disabled = false;
  }
});

async function action(id, operation) {
  try {
    await api(`/queue/${id}/${operation}`, {});
    if (["resume", "retry"].includes(operation)) automaticSaves.add(id);
    await refreshQueue();
  } catch (error) {
    status(`! ${error.message}`, "error");
  }
}

function sendToBrowser(id) {
  const link = node("a");
  link.href = `/api/files/${encodeURIComponent(id)}/0`;
  link.setAttribute("download", "");
  document.body.append(link);
  link.click();
  link.remove();
}

async function waitForBrowserDelivery(id) {
  const started = Date.now();
  while (Date.now() - started < 24 * 60 * 60 * 1000) {
    const job = await api(`/queue/${encodeURIComponent(id)}`, undefined, "GET");
    if (job.deliveryStatus === "COMPLETED") return;
    if (job.deliveryError && Date.now() - started > 2000) throw new Error(job.deliveryError);
    if (job.deliveryStatus === "READY" && Date.now() - started > 30000)
      throw new Error(
        "browser belum menerima file. gunakan tautan download di Download Status; bookmark retained.",
      );
    if (!["READY", "TRANSFERRING"].includes(job.deliveryStatus))
      throw new Error("download tidak tersedia; bookmark retained.");
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error("transfer browser belum selesai; bookmark retained.");
}

async function deliverBundle(id) {
  await api(`/bundles/${encodeURIComponent(id)}/seal`, {});
  const deadline = Date.now() + 24 * 60 * 60 * 1000;
  let sent = false;
  let readySince = 0;
  while (Date.now() < deadline) {
    const bundle = await api(`/bundles/${encodeURIComponent(id)}`, undefined, "GET");
    if (bundle.state === "COMPLETED") return;
    if (bundle.state === "FAILED")
      throw new Error(
        bundle.error || "ZIP belum lengkap; periksa Download Status. bookmark retained.",
      );
    if (bundle.state === "READY") {
      if (!sent) {
        const link = node("a");
        link.href = `/api/bundles/${encodeURIComponent(id)}/file`;
        link.download = "";
        document.body.append(link);
        link.click();
        link.remove();
        sent = true;
        readySince = Date.now();
      } else if (bundle.error || Date.now() - readySince > 30000) {
        throw new Error(
          "ZIP belum terkirim. gunakan ZIP pilihan di Download Status; bookmark retained.",
        );
      }
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error("ZIP belum selesai; periksa Download Status. bookmark retained.");
}

function browserDownloadLink(job) {
  const link = node(
    "a",
    "file-link",
    job.bundleId ? "↓ ZIP pilihan" : `↓ ${job.files[0].split(/[\\/]/).pop()}`,
  );
  link.href = job.bundleId
    ? `/api/bundles/${encodeURIComponent(job.bundleId)}/file`
    : `/api/files/${encodeURIComponent(job.id)}/0`;
  link.setAttribute("download", "");
  return link;
}

function bundleCancelButton(job) {
  const button = node("button", "", "cancel ZIP pilihan");
  button.type = "button";
  button.dataset.focusKey = `bundle-${job.bundleId}-cancel`;
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await api(`/bundles/${encodeURIComponent(job.bundleId)}/abort`, {});
    } catch (error) {
      status(error.message, "error", "download-status");
    } finally {
      await refreshQueue();
    }
  });
  return button;
}

function renderJob(job) {
  const el = node("article", "job");
  const top = node("div", "job-top");
  top.append(
    node("span", "job-title", job.title || `${job.platform || "media"} download`),
    node(
      "span",
      "job-state",
      `${job.state} / ${job.stage}${job.resolutionEngine ? " / " + job.resolutionEngine : ""}${job.resumeReason ? " / " + job.resumeReason : ""}`,
    ),
  );
  el.append(top, node("span", "job-url", job.url));
  if (!["complete", "failed", "canceled"].includes(job.state)) {
    const row = node("div", "job-progress");
    const progress = node("progress");
    progress.max = 100;
    progress.value = Number(job.progress) || 0;
    progress.setAttribute("aria-label", "download progress");
    row.append(
      progress,
      node("span", "", `${(Number(job.progress) || 0).toFixed(1)}%`),
      node("span", "", job.speed || ""),
      node("span", "", job.eta ? `eta ${job.eta}` : ""),
    );
    el.append(row);
  }
  if (job.error) el.append(node("p", "job-error error", `! ${job.error} ${job.action}`));
  const controls = node("div", "job-actions");
  let available = [];
  if (["queued", "analyzing", "downloading", "retrying"].includes(job.state))
    available = ["pause", "cancel"];
  if (job.state === "paused") available = ["resume", "cancel"];
  if (job.state === "ready") available = ["cancel"];
  if (["failed", "canceled"].includes(job.state)) available = ["retry"];
  if (job.deliveryStatus === "TRANSFERRING") available = [];
  available.forEach((operation) => {
    const b = node("button", "", operation);
    b.type = "button";
    b.dataset.focusKey = `${job.id}-${operation}`;
    b.addEventListener("click", () => action(job.id, operation));
    controls.append(b);
  });
  if (job.deliveryMode === "BROWSER_DOWNLOAD") {
    if (job.deliveryStatus === "READY" && job.files.length)
      controls.append(browserDownloadLink(job));
    if (job.deliveryStatus === "COMPLETED")
      controls.append(node("span", "helper", "download sent to browser"));
    if (job.deliveryError) controls.append(node("p", "helper", job.deliveryError));
  } else if (
    job.state === "complete" ||
    (job.retainPartial && job.state === "failed" && job.files.length)
  ) {
    job.files.forEach((file, index) => {
      const name = file.split(/[\\/]/).pop();
      const a = node("a", "file-link", index === 0 ? `↓ ${name}` : name);
      a.href = `/api/files/${job.id}/${index}`;
      a.setAttribute("download", "");
      controls.append(a);
    });
  }
  if (job.bundleId && !["COMPLETED", "TRANSFERRING"].includes(job.deliveryStatus))
    controls.append(bundleCancelButton(job));
  if (["complete", "failed", "canceled"].includes(job.state))
    controls.append(historyDeleteButton(job));
  el.append(controls);
  return el;
}

function downloadStatusJob(job) {
  const card = node("article", "download-status-job");
  card.dataset.jobId = job.id;
  const sourceNames = { DOWNLOADER: "Downloader", SCRAPER: "Scraper", BATCHER: "Batcher" };
  card.append(
    node(
      "p",
      "platform",
      [platformNames[job.platform] || job.platform || "media", sourceNames[job.source]]
        .filter(Boolean)
        .join(" · "),
    ),
  );
  if (job.author) card.append(node("p", "", `@${job.author.replace(/^@/, "")}`));
  if (job.title) card.append(node("p", "job-title", job.title));
  // Older history has no mediaCount; ZIP is a bundle, not another downloaded media.
  const fileCount = job.files.filter((file) => !/\.zip$/i.test(file)).length;
  const total = job.mediaCount || job.mediaIds.length || (job.state === "complete" ? fileCount : 0);
  const completed = job.completedMediaIds.length || (job.state === "complete" ? total : 0);
  if (total) card.append(node("p", "muted", `${total} media`));
  const partial = job.state === "failed" && completed > 0;
  const copy = {
    queued: "waiting...",
    analyzing: "resolving media...",
    downloading: "downloading...",
    retrying: "retrying...",
    complete: "✓ download completed",
    failed: "! download failed",
    paused: "paused",
    pausing: "pausing...",
    canceling: "canceling...",
    canceled: "canceled",
    ready: "ready to send to browser",
    transferring: "sending download to browser...",
  };
  if (job.deliveryMode === "BROWSER_DOWNLOAD" && job.state === "complete")
    copy.complete = "✓ download sent to browser";
  if (job.deliveryMode === "BROWSER_DOWNLOAD" && job.state === "downloading")
    copy.downloading = "preparing media...";
  card.append(node("p", "", partial ? "! partial download" : copy[job.state] || job.state));
  if (partial) {
    const outcome =
      job.deliveryMode === "BROWSER_DOWNLOAD"
        ? job.deliveryStatus === "COMPLETED"
          ? "sent to browser"
          : "prepared"
        : "completed";
    card.append(node("p", "", `${completed} / ${total} ${outcome}`));
    if (job.retainPartial)
      card.append(node("p", "muted", `${Math.max(0, total - completed)} failed`));
    if (job.deliveryStatus === "COMPLETED") card.append(node("p", "", "download sent to browser"));
  }
  if (job.deliveryStatus === "READY" && job.files.length) card.append(browserDownloadLink(job));
  if (job.deliveryError) card.append(node("p", "muted", job.deliveryError));
  if (job.state === "downloading" && job.progress > 0) {
    const row = node("div", "job-progress");
    const progress = node("progress");
    progress.max = 100;
    progress.value = Math.min(100, job.progress);
    progress.setAttribute("aria-label", "download progress");
    row.append(progress, node("span", "", `${progress.value.toFixed(1)}%`));
    if (job.speed) row.append(node("span", "", job.speed));
    if (job.eta) row.append(node("span", "", `eta ${job.eta}`));
    card.append(row);
  }
  if (["failed", "retrying"].includes(job.state) && job.error) {
    const reason = job.error.split(/[\r\n]/)[0].slice(0, 280);
    if (!/(?:java|javax|org|com)\.[\w.]+(?:Exception|Error)|\bat [\w.$]+\(/.test(reason))
      card.append(node("p", "muted", reason));
  }
  const bookmarkCopy = {
    COMPLETED: `✓ ${bookmarkNames[job.platform] || "bookmark"} removed`,
    FAILED: `! could not remove from ${bookmarkNames[job.platform] || "bookmarks"}`,
    REMOVING: "removing bookmark...",
    PENDING: job.state === "complete" ? "waiting for unmark..." : "bookmark retained",
  };
  if (bookmarkCopy[job.bookmarkActionStatus])
    card.append(node("p", "", bookmarkCopy[job.bookmarkActionStatus]));
  if (job.files.length) {
    const details = node("details");
    details.dataset.jobId = job.id;
    details.append(node("summary", "", "details"));
    for (const file of job.files) details.append(node("p", "muted", file.split(/[\\/]/).pop()));
    card.append(details);
  }
  if (job.state === "paused") {
    const resume = node("button", "", "resume");
    resume.type = "button";
    resume.dataset.focusKey = `status-${job.id}-resume`;
    resume.addEventListener("click", () => action(job.id, "resume"));
    card.append(resume);
  }
  if (["failed", "canceled"].includes(job.state)) {
    const retry = node("button", "", "retry");
    retry.type = "button";
    retry.dataset.focusKey = `status-${job.id}-retry`;
    retry.addEventListener("click", () => action(job.id, "retry"));
    card.append(retry);
  }
  if (job.bundleId && !["COMPLETED", "TRANSFERRING"].includes(job.deliveryStatus))
    card.append(bundleCancelButton(job));
  if (["complete", "failed", "canceled"].includes(job.state)) card.append(historyDeleteButton(job));
  return card;
}

function renderDownloadStatus() {
  const active = downloadJobs.filter((job) => activeJobStates.includes(job.state));
  const recent = downloadJobs
    .filter((job) => !activeJobStates.includes(job.state))
    .slice()
    .reverse()
    .sort(
      (a, b) =>
        (Date.parse(b.finished || b.created) || 0) - (Date.parse(a.finished || a.created) || 0),
    );
  const completed = downloadJobs.filter((job) => job.state === "complete").length;
  const failed = downloadJobs.filter((job) => job.state === "failed").length;
  const paused = downloadJobs.filter((job) => job.state === "paused").length;
  $("downloads-counts").textContent =
    `${active.length} active · ${completed} completed · ${failed} failed${paused ? ` · ${paused} paused` : ""}`;
  $("downloads-empty").hidden = downloadJobs.length > 0;
  $("downloads-active-title").textContent = `active downloads (${active.length})`;
  $("downloads-active-empty").hidden = active.length > 0;
  $("downloads-recent").hidden = recent.length === 0;
  const openDetails = new Set(
    Array.from(
      $("download-status-view").querySelectorAll("details[open]"),
      (el) => el.dataset.jobId,
    ),
  );
  const focusKey = document.activeElement?.dataset.focusKey;
  $("downloads-active-list").replaceChildren(...active.map(downloadStatusJob));
  $("downloads-recent-list").replaceChildren(
    ...recent.slice(0, recentDownloadLimit).map(downloadStatusJob),
  );
  $("downloads-more").hidden = recent.length <= recentDownloadLimit;
  for (const details of $("download-status-view").querySelectorAll("details"))
    details.open = openDetails.has(details.dataset.jobId);
  if (focusKey)
    Array.from($("download-status-view").querySelectorAll("[data-focus-key]"))
      .find((el) => el.dataset.focusKey === focusKey)
      ?.focus({ preventScroll: true });
}

$("downloads-more").addEventListener("click", () => {
  recentDownloadLimit += 50;
  renderDownloadStatus();
});

function renderQueue(records) {
  if (!Array.isArray(records)) return;
  const jobs = records.flatMap((job) => {
    if (!job || typeof job.id !== "string" || !job.id || typeof job.state !== "string") {
      console.warn("Skipping invalid download metadata");
      return [];
    }
    const clean = { ...job };
    for (const key of [
      "title",
      "platform",
      "url",
      "stage",
      "speed",
      "eta",
      "error",
      "action",
      "author",
      "source",
      "bundleId",
      "bookmarkActionStatus",
      "created",
      "finished",
      "deliveryMode",
      "deliveryStatus",
      "deliveryError",
    ])
      clean[key] = typeof job[key] === "string" ? job[key] : "";
    for (const key of ["files", "mediaIds", "completedMediaIds"])
      clean[key] = Array.isArray(job[key])
        ? job[key].filter((value) => typeof value === "string")
        : [];
    clean.mediaCount =
      Number.isSafeInteger(job.mediaCount) && job.mediaCount > 0 ? job.mediaCount : 0;
    clean.progress = Number.isFinite(job.progress) ? job.progress : 0;
    return [clean];
  });
  const current = jobs.find((j) => j.id === activeDownload);
  if (current && ["complete", "failed", "canceled"].includes(current.state)) {
    activeDownload = null;
    updateSelection();
  }
  const focusKey = document.activeElement?.dataset.focusKey;
  for (const job of jobs)
    if (observedJobs.has(job.id) && job.state === "failed") {
      observedJobs.delete(job.id);
      if (!job.files.length) automaticSaves.delete(job.id);
      status(`! ${job.error} ${job.action}`, "error", "download-status");
    }
  for (const job of jobs)
    if (
      automaticSaves.has(job.id) &&
      !job.bundleId &&
      job.files.length &&
      (job.deliveryStatus === "READY" ||
        (job.deliveryMode !== "BROWSER_DOWNLOAD" && job.state === "complete"))
    ) {
      automaticSaves.delete(job.id);
      sendToBrowser(job.id);
    }
  const signature = JSON.stringify(jobs);
  if (signature === queueSignature) return;
  queueSignature = signature;
  downloadJobs = jobs;
  const activeCount = jobs.filter((job) => activeJobStates.includes(job.state)).length;
  $("download-manager-badge").hidden = activeCount === 0;
  $("download-manager-badge").textContent = String(activeCount);
  if (activeView === "download-status") renderDownloadStatus();
  const active = jobs.filter((j) => !["complete", "failed", "canceled"].includes(j.state));
  const history = jobs
    .filter((j) => ["complete", "failed", "canceled"].includes(j.state))
    .reverse();
  $("queue-section").hidden = active.length === 0;
  document.body.classList.toggle("has-queue", active.length > 0);
  $("queue-list").replaceChildren(...active.map(renderJob));
  $("history-details").hidden = history.length === 0;
  $("history-summary").textContent = `download history (${history.length})`;
  $("history-list").replaceChildren(...history.map(renderJob));
  if (focusKey)
    Array.from(document.querySelectorAll("[data-focus-key]"))
      .find((el) => el.dataset.focusKey === focusKey)
      ?.focus({ preventScroll: true });
}

async function refreshQueue() {
  try {
    renderQueue(await api("/queue", undefined, "GET"));
    $("downloads-connection").textContent = "live";
  } catch {
    $("connection").textContent = "disconnected / reconnecting";
    $("downloads-connection").textContent = "disconnected / reconnecting";
  }
}

$("save-settings").addEventListener("click", async () => {
  try {
    const settings = await api("/settings", { concurrency: Number($("concurrency").value) }, "PUT");
    $("concurrency").value = settings.concurrency;
    status("concurrency saved", "success");
  } catch (error) {
    status(`! ${error.message}`, "error");
  }
});

function cookieStatus(data, render = true) {
  for (const [platform, present] of Object.entries(data)) {
    if (scraperState.platforms[platform]) {
      scraperState.platforms[platform].importedSession = present;
      if (!present) scraperState.platforms[platform].connectionState = "DISCONNECTED";
    }
  }
  if (render && scraperState.platform) renderScraper();
  const enabled = Object.entries(data)
    .filter(([, yes]) => yes)
    .map(([name]) => name);
  $("cookie-status").textContent = enabled.length
    ? `cookies lokal: ${enabled.join(" / ")}`
    : "tidak ada cookies tersimpan";
}

$("cookies").addEventListener("change", async () => {
  if (!$("cookies").files[0]) return;
  const data = new FormData();
  data.append("file", $("cookies").files[0]);
  try {
    cookieStatus(await api("/cookies", data));
    status("cookies diimport secara lokal", "success");
  } catch (error) {
    status(`! ${error.message}`, "error");
  } finally {
    $("cookies").value = "";
  }
});
$("clear-cookies").addEventListener("click", async () => {
  try {
    cookieStatus(await api("/cookies", undefined, "DELETE"));
    status("cookies dihapus", "success");
  } catch (error) {
    status(`! ${error.message}`, "error");
  }
});

function dependencies(data) {
  $("dependencies").textContent = Object.entries(data)
    .map(
      ([name, info]) => `${name}: ${info.available ? info.version : "missing / " + info.install}`,
    )
    .join("\n");
  if (Object.values(data).some((info) => !info.available)) {
    $("options-details").open = true;
    status("! dependency belum lengkap. jalankan npm run check; lihat download options.", "error");
  }
}

$("update").addEventListener("click", async () => {
  status(
    "hentikan aplikasi lalu jalankan npm run update-extractor. versi baru diuji dan dipulihkan otomatis jika gagal.",
  );
});
$("check").addEventListener("click", async () => {
  try {
    dependencies(await api("/dependencies/check", {}));
  } catch (error) {
    status(`! ${error.message}`, "error");
  }
});

async function init() {
  try {
    const [health, settings] = await Promise.all([
      api("/health", undefined, "GET"),
      api("/settings", undefined, "GET"),
    ]);
    dependencies(health.dependencies);
    cookieStatus(health.cookies);
    $("concurrency").value = settings.concurrency;
    await refreshQueue();
    const stream = new EventSource("/api/events");
    stream.addEventListener("queue", (event) => {
      $("connection").textContent = "live";
      $("downloads-connection").textContent = "live";
      renderQueue(JSON.parse(event.data));
    });
    stream.onerror = () => {
      $("connection").textContent = "disconnected / reconnecting";
      $("downloads-connection").textContent = "disconnected / reconnecting";
    };
  } catch (error) {
    status(`! aplikasi tidak terhubung. ${error.message}`, "error");
  }
}

init();
const scraperReady = initScraper();
window.addEventListener("DOMContentLoaded", restoreNavigation, { once: true });

let cacheToken = "";
$("media-cache-preview").addEventListener("click", async () => {
  $("media-cache-preview").disabled = true;
  try {
    const preview = await api("/media-cache", undefined, "GET");
    cacheToken = preview.token;
    $("media-cache-description").textContent =
      `${preview.files} file, ${(preview.bytes / 1024 / 1024).toFixed(2)} MB akan dihapus dari folder aplikasi.`;
    $("media-cache-confirm").disabled = preview.files === 0;
    $("media-cache-dialog").showModal();
  } catch (error) {
    $("media-cache-status").textContent = error.message;
  } finally {
    $("media-cache-preview").disabled = false;
  }
});
$("media-cache-cancel").addEventListener("click", () => $("media-cache-dialog").close());
$("media-cache-dialog").addEventListener("close", () => {
  cacheToken = "";
  $("media-cache-preview").focus();
});
$("media-cache-confirm").addEventListener("click", async () => {
  $("media-cache-confirm").disabled = true;
  try {
    const result = await api("/media-cache/clear", { token: cacheToken });
    $("media-cache-status").textContent =
      `${result.deletedFiles} file dihapus (${(result.deletedBytes / 1024 / 1024).toFixed(2)} MB), ${result.skippedFiles} dilewati.`;
    await refreshQueue();
  } catch (error) {
    $("media-cache-status").textContent = error.message;
  } finally {
    $("media-cache-dialog").close();
  }
});

// Small shared UI boundary; profile/editor logic lives in profile.js.
window.BmzApp = {
  async deliverScraperBundle(id, jobs) {
    for (const job of jobs) observedJobs.add(job.id);
    await refreshQueue();
    await deliverBundle(id);
  },
  api,
  switchView,
  cookieStatus,
  updateSessionPreference(platform, stayLogin) {
    scraperState.platforms[platform].stayLogin = stayLogin;
    renderScraper();
  },
  async sessionChanged(platform, disconnected = false) {
    const state = scraperState.platforms[platform];
    state.version = (state.version || 0) + 1;
    state.operation = "";
    state.listing = null;
    state.autoLoaded = false;
    state.items = [];
    state.selected.clear();
    state.partial.clear();
    state.details.clear();
    state.batcherActions.clear();
    if (platform === "tiktok") {
      batcherState.tiktok.selected.clear();
      batcherState.tiktok.partial.clear();
      if (!batcherState.tiktok.running) batcherState.tiktok.results.clear();
    }
    state.status = "disconnected";
    state.browserError = false;
    state.connectionState = disconnected ? "DISCONNECTED" : "UNKNOWN";
    await initScraper();
    renderScraper();
    renderBatcher();
    if (activeView === "scraper" || activeView === "batcher")
      ensurePlatformLoaded(platform, activeView);
  },
};

let historyIds;
let historyToken = "";
let historyRevision = 0;
let historyDeleting = false;
function historyDeleteButton(job) {
  const button = node("button", "", "Delete");
  button.type = "button";
  button.dataset.focusKey = `${job.id}-delete-history`;
  button.addEventListener("click", () => openHistoryDelete([job.id]));
  return button;
}
async function historyPreview() {
  const revision = ++historyRevision;
  historyToken = "";
  $("history-delete-confirm").disabled = true;
  $("history-delete-description").textContent = "Memeriksa history dan file...";
  try {
    const preview = await api("/history/preview", {
      ids: historyIds,
      includeTestMedia: $("history-delete-tests").checked,
    });
    if (revision !== historyRevision || !$("history-delete-dialog").open) return;
    historyToken = preview.token;
    $("history-delete-description").textContent =
      `${preview.histories} history, ${preview.files} file (${(preview.bytes / 1048576).toFixed(2)} MB), termasuk ${preview.testFiles} file tes. ${preview.skipped.length} item dilewati. ` +
      preview.skipped.map((item) => `${item.id}: ${item.reason}`).join("; ");
    $("history-delete-confirm").disabled = preview.histories === 0 && preview.files === 0;
  } catch (error) {
    if (revision === historyRevision) $("history-delete-description").textContent = error.message;
  }
}
function openHistoryDelete(ids) {
  if (historyDeleting) return;
  historyIds = ids;
  $("history-delete-tests").checked = false;
  $("history-delete-dialog").showModal();
  historyPreview();
}
$("history-delete-all").addEventListener("click", () => openHistoryDelete());
$("downloads-delete-history").addEventListener("click", () => openHistoryDelete());
$("history-delete-tests").addEventListener("change", historyPreview);
$("history-delete-cancel").addEventListener("click", () => $("history-delete-dialog").close());
$("history-delete-dialog").addEventListener("close", () => {
  historyRevision++;
  historyToken = "";
});
$("history-delete-confirm").addEventListener("click", async () => {
  if (!historyToken || historyDeleting) return;
  historyDeleting = true;
  $("history-delete-confirm").disabled = true;
  $("history-delete-tests").disabled = true;
  try {
    const result = await api("/history/delete", { token: historyToken });
    $("history-delete-description").textContent =
      `${result.deletedHistories} history dan ${result.deletedFiles} file dihapus. ${result.failures.length} gagal, ${result.skipped.length} dilewati. ` +
      result.failures.map((item) => `${item.id}: ${item.reason}`).join("; ");
    await refreshQueue();
    historyToken = "";
  } catch (error) {
    historyToken = "";
    $("history-delete-description").textContent =
      error.message + " Tutup dan buka kembali untuk mencoba lagi.";
    await refreshQueue();
  } finally {
    historyDeleting = false;
    $("history-delete-tests").disabled = false;
  }
});
