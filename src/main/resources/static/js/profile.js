"use strict";

(() => {
  const { api, switchView, cookieStatus, sessionChanged } = window.BmzApp;
  const element = (id) => document.getElementById(id);
  let profile = { username: "bmz", avatar: null, banner: null };
  let draft = null;
  let editing = null;
  let loading = false;
  const pending = new Set();
  const mediaBindings = new Map();
  const names = { instagram: "Instagram", x: "X", tiktok: "TikTok" };
  function notice(id, message) {
    element(id).textContent = message;
  }
  function node(tag, text, className) {
    const item = document.createElement(tag);
    if (text) item.textContent = text;
    if (className) item.className = className;
    return item;
  }
  const clamp = (number) => Math.max(0, Math.min(1, number));

  // One normalized geometry for editor, final preview, profile and sidebar.
  function layout(container, media) {
    const child = container.firstElementChild;
    if (!child || !media) return;
    const bounds = container.getBoundingClientRect();
    const width = bounds.width - container.clientLeft * 2,
      height = bounds.height - container.clientTop * 2;
    const cover = Math.max(width / media.width, height / media.height) * media.scale;
    const drawnWidth = media.width * cover,
      drawnHeight = media.height * cover;
    child.style.width = `${drawnWidth}px`;
    child.style.height = `${drawnHeight}px`;
    child.style.left = `${(width - drawnWidth) * media.positionX}px`;
    child.style.top = `${(height - drawnHeight) * media.positionY}px`;
  }
  const resize = new ResizeObserver((entries) => {
    for (const entry of entries) layout(entry.target, mediaBindings.get(entry.target)?.media);
  });
  const visibility = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const child = entry.target.firstElementChild;
      if (child instanceof HTMLVideoElement) {
        if (
          entry.isIntersecting &&
          !document.hidden &&
          mediaBindings.get(entry.target)?.playing !== false
        )
          child.play().catch(() => {});
        else child.pause();
      }
    }
  });
  function clearMedia(container) {
    for (const video of container.querySelectorAll("video")) {
      video.pause();
      video.removeAttribute("src");
    }
    resize.unobserve(container);
    visibility.unobserve(container);
    mediaBindings.delete(container);
    container.replaceChildren();
  }
  function showMedia(container, media, circular = false) {
    if (!media) {
      clearMedia(container);
      return;
    }
    container.style.aspectRatio = circular ? "1" : `${media.ratio}`;
    const previous = mediaBindings.get(container);
    if (previous?.media.source === media.source) {
      previous.media = media;
      layout(container, media);
      return;
    }
    clearMedia(container);
    const child = document.createElement(media.mediaType === "video" ? "video" : "img");
    if (child instanceof HTMLVideoElement) {
      child.muted = true;
      child.defaultMuted = true;
      child.loop = true;
      child.autoplay = true;
      child.playsInline = true;
      child.preload = "metadata";
    } else {
      child.alt = circular ? "Avatar BMZ" : "Banner BMZ";
      child.draggable = false;
    }
    child.addEventListener(
      child instanceof HTMLVideoElement ? "loadeddata" : "load",
      () => {
        const binding = mediaBindings.get(container);
        if (binding) binding.ready = true;
        if (editing?.media.source === media.source && container.id === "crop-source")
          element("crop-apply").disabled = false;
      },
      { once: true },
    );
    child.addEventListener(
      "error",
      () => {
        notice(
          editing ? "media-editor-status" : "profile-status",
          "media gagal dimuat atau format tidak didukung browser ini; pilih file lain.",
        );
        if (editing) element("crop-apply").disabled = true;
      },
      { once: true },
    );
    child.src = `/api/profile/media/${media.source}`;
    container.append(child);
    mediaBindings.set(container, { media, playing: true });
    resize.observe(container);
    visibility.observe(container);
    layout(container, media);
  }
  function renderProfile() {
    for (const prefix of ["sidebar", "profile"]) {
      showMedia(element(`${prefix}-avatar`), profile.avatar, true);
      showMedia(element(`${prefix}-banner`), profile.banner);
      element(`${prefix}-username`).textContent = `@${profile.username}`;
    }
  }
  function renderDraft() {
    for (const kind of ["avatar", "banner"]) {
      showMedia(element(`draft-${kind}`), draft[kind], kind === "avatar");
      document.querySelector(`[data-edit-media="${kind}"]`).disabled = !draft[kind];
    }
  }
  async function discard(source) {
    if (!pending.has(source)) return;
    await api(`/profile/media/${source}`, undefined, "DELETE");
    pending.delete(source);
  }
  async function discardUnused() {
    for (const source of [...pending]) await discard(source);
  }
  function startProfile() {
    if (!draft) {
      draft = structuredClone(profile);
      element("profile-name").value = draft.username;
    }
    element("profile-display").hidden = true;
    element("profile-form").hidden = false;
    element("edit-profile").hidden = true;
    renderDraft();
    element("profile-name").focus();
  }
  function finishProfile() {
    draft = null;
    element("profile-form").hidden = true;
    element("profile-display").hidden = false;
    element("edit-profile").hidden = false;
    clearMedia(element("draft-avatar"));
    clearMedia(element("draft-banner"));
  }
  element("edit-profile").addEventListener("click", startProfile);
  element("settings-profile").addEventListener("click", () => {
    switchView("profile");
    startProfile();
  });
  element("cancel-profile").addEventListener("click", async () => {
    if (loading) return;
    try {
      await discardUnused();
      finishProfile();
      notice("profile-status", "perubahan dibatalkan.");
    } catch (error) {
      notice("profile-status", error.message);
    }
  });
  element("profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (loading) return;
    draft.username = element("profile-name").value.trim().replace(/^@/, "").trim();
    if (!draft.username) {
      notice("profile-status", "username tidak boleh kosong.");
      return;
    }
    loading = true;
    element("save-profile").disabled = true;
    try {
      profile = await api("/profile", draft, "PUT");
      for (const media of [profile.avatar, profile.banner]) if (media) pending.delete(media.source);
      renderProfile();
      finishProfile();
      notice("profile-status", "profil tersimpan.");
      await discardUnused();
    } catch (error) {
      notice("profile-status", error.message);
    } finally {
      loading = false;
      element("save-profile").disabled = false;
    }
  });

  function drawCrop() {
    if (!editing) return;
    const { media, kind } = editing;
    element("crop-frame").style.aspectRatio = `${media.ratio}`;
    element("crop-source").style.aspectRatio = `${media.ratio}`;
    showMedia(element("crop-source"), media, kind === "avatar");
    element("crop-preview").className =
      `profile-media ${kind === "avatar" ? "profile-avatar" : "profile-banner"}`;
    showMedia(element("crop-preview"), media, kind === "avatar");
    element("crop-scale").textContent = `${media.scale.toFixed(2)}x`;
    element("crop-zoom").value = media.scale;
    element("crop-x").value = media.positionX;
    element("crop-y").value = media.positionY;
    element("crop-ratio").value = media.aspectRatio;
    element("crop-free").value = Number(media.ratio.toFixed(2));
    element("crop-free").disabled = media.aspectRatio !== "Free";
    element("free-ratio-label").hidden = element("crop-free").hidden = media.aspectRatio !== "Free";
    layout(element("crop-source"), media);
  }
  function openEditor(kind, media, fresh = false) {
    editing = {
      kind,
      media: structuredClone(media),
      original: structuredClone(media),
      fresh,
      applied: false,
    };
    element("media-editor-title").textContent = `${kind} / Media Editor`;
    element("crop-frame").classList.toggle("avatar-crop", kind === "avatar");
    element("crop-ratio").disabled = kind === "avatar";
    for (const option of element("crop-ratio").options)
      option.hidden = kind === "banner" && option.value === "1:1";
    element("crop-play").hidden = media.mediaType !== "video";
    element("crop-play").textContent = "Pause preview";
    element("crop-grid-toggle").checked = true;
    element("crop-grid").hidden = false;
    element("crop-apply").disabled = true;
    notice("media-editor-status", "");
    element("profile-media-dialog").showModal();
    drawCrop();
  }
  async function selectMedia(kind, file) {
    if (loading || !draft) return;
    const limit = (kind === "avatar" ? 16 : 64) * 1024 * 1024;
    if (file && file.size > limit) {
      notice("profile-status", `media terlalu besar; maksimal ${limit / 1024 / 1024}MB.`);
      return;
    }
    loading = true;
    element("save-profile").disabled = true;
    element("cancel-profile").disabled = true;
    notice("profile-status", "memuat media...");
    try {
      let media;
      if (file) {
        const body = new FormData();
        body.append("file", file);
        media = await api(`/profile/media/${kind}`, body);
      } else {
        const url = element(`${kind}-url`).value.trim();
        try {
          const parsed = new URL(url);
          if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
            throw new Error();
        } catch {
          throw new Error("Image URL tidak valid. gunakan HTTP/HTTPS.");
        }
        media = await api(`/profile/media/${kind}/url`, { url });
      }
      pending.add(media.source);
      notice("profile-status", "");
      openEditor(kind, media, true);
    } catch (error) {
      notice("profile-status", error.message);
    } finally {
      loading = false;
      element("save-profile").disabled = false;
      element("cancel-profile").disabled = false;
      element(`${kind}-file`).value = "";
    }
  }
  for (const kind of ["avatar", "banner"]) {
    element(`${kind}-file`).addEventListener("change", (event) => {
      const file = event.target.files[0];
      if (file) selectMedia(kind, file);
    });
    document
      .querySelector(`[data-load-url="${kind}"]`)
      .addEventListener("click", () => selectMedia(kind));
    document.querySelector(`[data-edit-media="${kind}"]`).addEventListener("click", () => {
      if (draft[kind]) openEditor(kind, draft[kind]);
    });
  }
  for (const [id, key] of [
    ["crop-zoom", "scale"],
    ["crop-x", "positionX"],
    ["crop-y", "positionY"],
  ])
    element(id).addEventListener("input", () => {
      editing.media[key] = Number(element(id).value);
      drawCrop();
    });
  element("crop-ratio").addEventListener("change", () => {
    const ratio = element("crop-ratio").value;
    editing.media.aspectRatio = ratio;
    editing.media.ratio =
      { "1:1": 1, "16:9": 16 / 9, "3:1": 3, "4:1": 4 }[ratio] || editing.media.ratio;
    drawCrop();
  });
  element("crop-free").addEventListener("input", () => {
    const value = Number(element("crop-free").value);
    if (value >= 1 && value <= 6) {
      editing.media.ratio = value;
      drawCrop();
    }
  });
  element("crop-grid-toggle").addEventListener("change", () => {
    element("crop-grid").hidden = !element("crop-grid-toggle").checked;
  });
  element("crop-reset").addEventListener("click", () => {
    editing.media = structuredClone(editing.original);
    drawCrop();
  });
  element("crop-center").addEventListener("click", () => {
    editing.media.positionX = editing.media.positionY = 0.5;
    drawCrop();
  });
  let drag = null;
  element("crop-frame").addEventListener("pointerdown", (event) => {
    if (!editing) return;
    const media = editing.media,
      frame = element("crop-source");
    const cover =
      Math.max(frame.clientWidth / media.width, frame.clientHeight / media.height) * media.scale;
    drag = {
      x: event.clientX,
      y: event.clientY,
      px: media.positionX,
      py: media.positionY,
      overflowX: media.width * cover - frame.clientWidth,
      overflowY: media.height * cover - frame.clientHeight,
    };
    element("crop-frame").setPointerCapture(event.pointerId);
  });
  element("crop-frame").addEventListener("pointermove", (event) => {
    if (!drag || !editing) return;
    if (drag.overflowX > 0)
      editing.media.positionX = clamp(drag.px - (event.clientX - drag.x) / drag.overflowX);
    if (drag.overflowY > 0)
      editing.media.positionY = clamp(drag.py - (event.clientY - drag.y) / drag.overflowY);
    drawCrop();
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
    element("crop-frame").addEventListener(name, () => {
      drag = null;
    });
  element("crop-play").addEventListener("click", () => {
    const playing = element("crop-play").textContent.startsWith("Pause");
    for (const id of ["crop-source", "crop-preview"]) {
      const binding = mediaBindings.get(element(id));
      if (binding) binding.playing = !playing;
      const video = element(id).querySelector("video");
      if (video) {
        if (playing) video.pause();
        else video.play().catch(() => {});
      }
    }
    element("crop-play").textContent = playing ? "Play preview" : "Pause preview";
  });
  element("crop-cancel").addEventListener("click", () => element("profile-media-dialog").close());
  element("media-editor-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!editing || element("crop-apply").disabled) return;
    draft[editing.kind] = structuredClone(editing.media);
    editing.applied = true;
    renderDraft();
    element("profile-media-dialog").close();
    notice("profile-status", "crop diterapkan ke draft. klik Save untuk menyimpan profil.");
  });
  element("profile-media-dialog").addEventListener("close", async () => {
    const finished = editing;
    editing = null;
    drag = null;
    clearMedia(element("crop-source"));
    clearMedia(element("crop-preview"));
    if (finished?.fresh && !finished.applied) {
      try {
        await discard(finished.media.source);
      } catch (error) {
        notice("profile-status", error.message);
      }
    }
  });

  function accountButton(text, action, platform, handler) {
    const button = node("button", text);
    button.type = "button";
    if (action) {
      button.dataset.accountAction = action;
      button.dataset.accountPlatform = platform;
    }
    button.addEventListener("click", handler);
    return button;
  }
  const accountBusy = new Set();
  let settingsRequest = 0;
  async function refreshSettings() {
    const request = ++settingsRequest;
    try {
      const [accounts, storage] = await Promise.all([
        api("/accounts", undefined, "GET"),
        api("/profile/storage", undefined, "GET"),
      ]);
      if (request !== settingsRequest) return;
      element("connected-accounts").replaceChildren();
      for (const account of accounts) {
        const card = node("article", null, "account-card");
        card.dataset.platform = account.platform;
        card.append(node("h3", names[account.platform]));
        if (account.username) card.append(node("p", `@${account.username}`, "account-label"));
        const labels = {
          NOT_CONNECTED: "Not connected",
          CONNECTED: "Connected",
          SESSION_EXPIRED: "Session expired",
          ERROR: "Error",
        };
        const state = node("p", labels[account.status], "account-status");
        state.dataset.status = account.status;
        card.append(state, node("p", account.message, "helper"));
        const actions = node("div", null, "account-actions");
        actions.append(
          accountButton(
            account.status === "NOT_CONNECTED" ? "Connect" : "Reconnect",
            "connect",
            account.platform,
            (event) => accountAction(account.platform, event.currentTarget, false),
          ),
        );
        if (account.status !== "NOT_CONNECTED")
          actions.append(
            accountButton("Disconnect", "disconnect", account.platform, (event) =>
              accountAction(account.platform, event.currentTarget, true),
            ),
          );
        card.append(actions);
        const manage = node("details");
        manage.append(node("summary", "Manage"));
        manage.append(
          node(
            "p",
            account.username ? `@${account.username}` : "identitas dibaca saat login",
            "helper",
          ),
          node(
            "p",
            "Auth tersimpan aman setelah BMZ ditutup. Disconnect menghapus auth akun ini.",
            "helper",
          ),
        );
        card.append(manage);
        for (const control of card.querySelectorAll("button,input"))
          control.disabled = accountBusy.has(account.platform);
        element("connected-accounts").append(card);
      }
      element("profile-storage").replaceChildren();
      for (const [label, value] of [
        ["Profile media / config", storage.profileDirectory],
        ["Profile storage", `${(storage.profileBytes / 1024 / 1024).toFixed(2)} MB`],
        ["Account sessions", storage.sessionDirectory],
        ["Secure storage", storage.secureStorage],
      ])
        element("profile-storage").append(node("dt", label), node("dd", value));
    } catch (error) {
      notice("settings-status", error.message);
    }
  }
  async function accountAction(platform, button, disconnect) {
    if (accountBusy.has(platform)) return;
    accountBusy.add(platform);
    for (const control of button.closest(".account-card").querySelectorAll("button,input"))
      control.disabled = true;
    notice(
      "settings-status",
      disconnect ? "menghapus sesi aplikasi..." : "membuka login account...",
    );
    try {
      if (disconnect) await api(`/accounts/${platform}`, undefined, "DELETE");
      else {
        await api(`/accounts/${platform}/login`, {});
        notice(
          "settings-status",
          "selesaikan login/verifikasi di jendela BMZ. Auth akan disimpan otomatis, lalu browser login ditutup.",
        );
        const deadline = Date.now() + 5 * 60 * 1000;
        let connected = false;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          const result = await api(`/accounts/${platform}/login`, undefined, "GET");
          if (result.status === "CONNECTED") {
            connected = true;
            break;
          }
          if (result.status === "CANCELLED")
            throw new Error("login dibatalkan; auth tersimpan sebelumnya tetap tersedia.");
        }
        if (!connected) throw new Error("waktu login habis. Connect kembali dari Settings.");
      }
      await sessionChanged(platform, disconnect);
      notice(
        "settings-status",
        disconnect
          ? "sesi lokal dihapus. akun di browser tetap mengikuti login browser."
          : "sesi tersimpan aman. Downloader, Scraper, dan Batcher memakai sesi yang sama.",
      );
    } catch (error) {
      notice("settings-status", error.message);
    } finally {
      accountBusy.delete(platform);
      await refreshSettings();
    }
  }
  element("settings-cookies").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const body = new FormData();
    body.append("file", file);
    try {
      cookieStatus(await api("/cookies", body));
      notice(
        "settings-status",
        "cookies diimport aman. Identitas dan browser background dipulihkan saat sumber digunakan.",
      );
      await refreshSettings();
    } catch (error) {
      notice("settings-status", error.message);
    } finally {
      event.target.value = "";
    }
  });
  element("refresh-accounts").addEventListener("click", refreshSettings);
  window.addEventListener("bmz:view", (event) => {
    if (event.detail === "settings") refreshSettings();
    // A view change hides media without destroying drafts or changing older view state.
    for (const [container, binding] of mediaBindings) {
      const video = container.querySelector("video");
      if (!video) continue;
      if (container.closest("[hidden]") || document.hidden) video.pause();
      else if (binding.playing) video.play().catch(() => {});
    }
  });
  document.addEventListener("visibilitychange", () => {
    for (const [container, binding] of mediaBindings) {
      const video = container.querySelector("video");
      if (!video) continue;
      if (document.hidden || container.closest("[hidden]")) video.pause();
      else if (binding.playing) video.play().catch(() => {});
    }
  });
  async function initProfile() {
    try {
      const saved = await api("/profile", undefined, "GET");
      profile = saved.profile;
      renderProfile();
      notice("profile-status", saved.warning);
    } catch (error) {
      notice("profile-status", error.message);
    }
  }
  initProfile();
})();
