"use strict";
(() => {
  const el = (id) => document.getElementById(`public-scraper-${id}`);
  const selected = new Set();
  let run = null,
    busy = false,
    timer = null,
    version = 0,
    pending = null,
    downloading = false;
  const active = (r) =>
    r && ["STARTING", "READY", "RUNNING", "TIMING-OUT", "ABORTING"].includes(r.state);
  const notice = (message) => {
    el("status").textContent = message;
  };
  const key = (post, media) => JSON.stringify([post, media]);
  function remember() {
    try {
      sessionStorage.setItem(
        "bmz.public-scraper",
        JSON.stringify({ runId: run?.id || "", pending }),
      );
    } catch {
      /* Storage is optional. */
    }
  }
  function lock() {
    el("acknowledge").hidden = run?.state !== "UNKNOWN";
    el("acknowledge").disabled = busy;
    el("fields").disabled = busy || active(run);
    el("cancel").hidden = !active(run);
    el("cancel").disabled = busy;
    el("refresh").hidden = !run;
    el("refresh").disabled = busy;
    el("download").disabled = downloading || !selected.size || run?.state !== "SUCCEEDED";
  }
  async function request(suffix, body, method = body === undefined ? "GET" : "POST") {
    const r = await fetch(`/api/public-scraper/runs${suffix}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.message || "Scraping gagal.");
    return data;
  }
  function updateSelection() {
    el("count").textContent = `${selected.size} media dipilih`;
    el("grid")
      .querySelectorAll("input[type=checkbox]")
      .forEach((input) => {
        input.checked = selected.has(input.value);
      });
    lock();
  }
  function render() {
    el("results").hidden = !run?.items?.length;
    el("grid").replaceChildren();
    if (run) {
      el("summary").textContent =
        `${run.platform} · @${run.username} · ${run.items.length} postingan${run.cost !== null ? ` · biaya dilaporkan USD ${run.cost}` : ""}`;
      notice(
        run.error ||
          run.notice ||
          `Apify: ${run.state.toLowerCase()}. Batas biaya USD ${run.budget}.`,
      );
      for (const post of run.items) {
        const article = document.createElement("article");
        article.className = "media-card";
        const title = document.createElement("h3");
        title.textContent = `@${post.author}`;
        article.append(title);
        const caption = document.createElement("p");
        caption.textContent = post.title;
        article.append(caption);
        const link = document.createElement("a");
        link.href = post.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Buka postingan";
        article.append(link);
        post.media.forEach((media, index) => {
          const preview = document.createElement(media.type === "video" ? "video" : "img");
          if (media.type === "video") {
            preview.controls = true;
            preview.preload = "none";
            preview.playsInline = true;
            preview.src = media.preview;
            if (media.thumbnail) preview.poster = media.thumbnail;
            preview.setAttribute("aria-label", `Video ${index + 1}`);
          } else {
            preview.src = media.thumbnail;
            preview.alt = `Foto ${index + 1} dari @${post.author}`;
            preview.loading = "lazy";
          }
          preview.style.maxWidth = "100%";
          const label = document.createElement("label"),
            input = document.createElement("input");
          input.type = "checkbox";
          input.value = key(post.id, media.id);
          input.addEventListener("change", () => {
            if (input.checked) selected.add(input.value);
            else selected.delete(input.value);
            updateSelection();
          });
          label.append(
            input,
            document.createTextNode(
              ` Pilih ${media.type === "video" ? "video" : "foto"} ${index + 1}`,
            ),
          );
          article.append(preview, label);
        });
        el("grid").append(article);
      }
    }
    updateSelection();
  }
  async function poll() {
    clearTimeout(timer);
    if (!run || busy) return;
    const id = run.id,
      current = ++version;
    try {
      const result = await request(`/${id}`);
      if (current !== version) return;
      run = result;
      render();
      remember();
      if (active(run)) timer = setTimeout(poll, 2500);
    } catch (error) {
      notice(
        error.message +
          " Gunakan Periksa status untuk melanjutkan; run baru tidak dimulai otomatis.",
      );
      lock();
    }
  }
  el("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || active(run)) return;
    clearTimeout(timer);
    version++;
    busy = true;
    lock();
    const body = {
      platform: el("platform").value,
      profile: el("profile").value.trim(),
      limit: Number(el("limit").value),
      budget: Number(el("budget").value),
    };
    const signature = JSON.stringify(body);
    if (!pending || pending.signature !== signature)
      pending = { signature, requestId: crypto.randomUUID() };
    remember();
    notice("Memulai run Apify...");
    try {
      const result = await request("", { ...body, requestId: pending.requestId });
      run = result;
      if (run.state !== "UNKNOWN") pending = null;
      selected.clear();
      render();
      remember();
    } catch (error) {
      notice(error.message);
    } finally {
      busy = false;
      lock();
      if (active(run)) timer = setTimeout(poll, 1000);
    }
  });
  el("refresh").addEventListener("click", poll);
  el("acknowledge").addEventListener("click", async () => {
    if (busy || run?.state !== "UNKNOWN") return;
    busy = true;
    lock();
    try {
      run = await request(`/${run.id}/acknowledge`, {});
      pending = null;
      render();
      remember();
    } catch (error) {
      notice(error.message);
    } finally {
      busy = false;
      lock();
    }
  });
  el("cancel").addEventListener("click", async () => {
    if (busy || !run) return;
    busy = true;
    version++;
    clearTimeout(timer);
    lock();
    try {
      run = await request(`/${run.id}/cancel`, {});
      render();
      remember();
    } catch (error) {
      notice(error.message);
    } finally {
      busy = false;
      lock();
    }
  });
  el("select").addEventListener("click", () => {
    for (const p of run?.items || []) for (const m of p.media) selected.add(key(p.id, m.id));
    updateSelection();
  });
  el("clear").addEventListener("click", () => {
    selected.clear();
    updateSelection();
  });
  el("settings").addEventListener("click", () => window.BmzApp.switchView("settings"));
  el("download").addEventListener("click", async () => {
    if (downloading || !run || !selected.size) return;
    downloading = true;
    lock();
    let bundle;
    try {
      const selections = run.items
        .map((p) => ({
          postId: p.id,
          mediaIds: p.media.filter((m) => selected.has(key(p.id, m.id))).map((m) => m.id),
        }))
        .filter((s) => s.mediaIds.length);
      bundle = await window.BmzApp.api("/bundles", {});
      const jobs = await request(`/${run.id}/download`, { selections, bundleId: bundle.id });
      notice(`${jobs.length} postingan masuk antrean. Menyiapkan ZIP PNG/MP4...`);
      await window.BmzApp.deliverScraperBundle(bundle.id, jobs);
      notice("ZIP media terpilih dikirim ke browser. Lihat Download Status untuk riwayat.");
    } catch (error) {
      notice(error.message + " Periksa Download Status untuk hasil yang sudah masuk antrean.");
    } finally {
      downloading = false;
      lock();
    }
  });
  try {
    const saved = JSON.parse(sessionStorage.getItem("bmz.public-scraper"));
    pending = saved?.pending || null;
    if (saved?.runId) {
      run = { id: saved.runId, items: [] };
      poll();
    }
  } catch {
    /* Start with an empty public-profile view. */
  }
})();
