"use strict";

(() => {
  const el = (id) => document.getElementById(id);
  const names = { tikwm: "TikWM API", brightdata: "Bright Data", apify: "Apify" };
  const checks = new Map();
  let editing = "",
    busy = false,
    generation = 0;
  const notice = (message) => {
    el("api-settings-status").textContent = message;
  };
  async function request(suffix = "", body, method = "GET") {
    const response = await fetch(`/api/api-settings${suffix}`, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    if (response.status === 404 && !suffix)
      throw new Error(
        "Backend belum memuat fitur konfigurasi API. Restart aplikasi BMZ, lalu refresh halaman.",
      );
    if (!response.ok) throw new Error(result.message || "Konfigurasi API gagal dimuat.");
    return result;
  }
  function reset() {
    editing = "";
    el("api-key-form").reset();
    el("api-provider").disabled = false;
    el("api-secret").required = true;
    el("api-secret").placeholder = "Masukkan API key";
    el("api-save").textContent = "Tambah key";
    el("api-edit-cancel").hidden = true;
  }
  function lock(value) {
    busy = value;
    el("api-settings-fields").disabled = value;
    el("apify-actors-fields").disabled = value;
    el("api-key-list")
      .querySelectorAll("button")
      .forEach((button) => {
        button.disabled = value;
      });
  }
  async function action(fn) {
    if (busy) return;
    lock(true);
    try {
      await fn();
    } catch (error) {
      notice(error.message);
    } finally {
      lock(false);
    }
  }
  function node(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }
  function button(text, handler) {
    const b = node("button", text);
    b.type = "button";
    b.addEventListener("click", handler);
    return b;
  }
  async function refresh() {
    const current = ++generation;
    try {
      const state = await request();
      if (current !== generation) return;
      if (!state.apify)
        throw new Error(
          "Backend belum memuat pemetaan Actor Apify. Restart aplikasi BMZ, lalu refresh halaman.",
        );
      for (const platform of ["tiktok", "instagram", "x"])
        el(`apify-actor-${platform}`).value = state.apify.actors[platform];
      const tokenLabels = {
        settings: "Token: tersimpan terenkripsi di Settings (digunakan bersama untuk tiga Actor).",
        environment: "Token: tersedia dari APIFY_API_TOKEN di environment/.env.",
        none: "Belum ada token Apify aktif. Tambahkan key Apify di atas.",
      };
      el("apify-token-source").textContent =
        tokenLabels[state.apify.tokenSource] || tokenLabels.none;
      if (state.apify.actorWarnings?.length)
        el("apify-token-source").textContent +=
          ` Actor environment tidak valid untuk ${state.apify.actorWarnings.join(", ")}. Nilai bawaan ditampilkan; periksa dan simpan pemetaan untuk memperbaikinya.`;
      el("apify-actors-fields").disabled = busy;
      el("api-key-count").textContent = `${state.entries.length} / ${state.maxKeys} key tersimpan`;
      el("api-key-list").replaceChildren();
      for (const row of state.entries) {
        const card = node("article", "");
        card.className = "account-card";
        card.dataset.apiKeyId = row.id;
        card.append(node("h3", `${names[row.provider]}${row.label ? ` · ${row.label}` : ""}`));
        card.append(node("p", `${row.maskedKey} · ${row.enabled ? "Aktif" : "Nonaktif"}`));
        const check = checks.get(row.id);
        if (check) {
          const labels = {
            connected: "Akses akun berhasil. Dukungan download belum diuji.",
            invalid_key: "Key ditolak oleh layanan.",
            access_denied: "Akses ditolak; periksa izin key atau akun.",
            limited: "Batas permintaan atau kuota layanan tercapai.",
            unavailable: "Layanan belum dapat diverifikasi; coba lagi.",
          };
          card.append(
            node(
              "p",
              `${labels[check.status] || labels.unavailable}${typeof check.quotaRemaining === "number" ? ` Sisa kuota dilaporkan: ${check.quotaRemaining}.` : ""} Dicek ${new Date(check.checkedAt).toLocaleString("id-ID")}`,
            ),
          );
        }
        const controls = node("div", "");
        controls.className = "profile-actions";
        controls.append(
          button("Edit", () => {
            if (busy) return;
            editing = row.id;
            el("api-provider").value = row.provider;
            el("api-provider").disabled = true;
            el("api-label").value = row.label;
            el("api-secret").value = "";
            el("api-secret").required = false;
            el("api-secret").placeholder = "Kosongkan untuk mempertahankan key";
            el("api-save").textContent = "Simpan perubahan";
            el("api-edit-cancel").hidden = false;
            el("api-label").focus();
          }),
          button(row.enabled ? "Nonaktifkan" : "Aktifkan", () =>
            action(async () => {
              await request(`/${row.id}`, { enabled: !row.enabled }, "PUT");
              await refresh();
              notice("Status key disimpan.");
            }),
          ),
          button("Test koneksi", () =>
            action(async () => {
              notice("Memeriksa akses key...");
              checks.set(row.id, await request(`/${row.id}/check`, {}, "POST"));
              await refresh();
              notice("Pengecekan selesai. Hasil ditampilkan pada key.");
            }),
          ),
          button("Hapus key", () =>
            action(async () => {
              await request(`/${row.id}`, {}, "DELETE");
              checks.delete(row.id);
              if (editing === row.id) reset();
              await refresh();
              notice("Key dihapus dari konfigurasi lokal.");
            }),
          ),
        );
        card.append(controls);
        el("api-key-list").append(card);
      }
      if (!state.entries.length)
        el("api-key-list").append(
          node("p", "Belum ada API key. Tambahkan key dari penyedia pilihan Anda."),
        );
      if (busy) lock(true);
    } catch (error) {
      if (current === generation) {
        el("api-key-list").replaceChildren();
        el("api-key-count").textContent =
          "Daftar key belum dimuat. Buka Settings kembali untuk mencoba ulang.";
      }
      throw error;
    }
  }
  el("api-key-form").addEventListener("submit", (event) => {
    event.preventDefault();
    action(async () => {
      const body = { label: el("api-label").value.trim() };
      const key = el("api-secret").value.trim();
      if (key) body.key = key;
      if (!editing) body.provider = el("api-provider").value;
      const id = editing;
      await request(id ? `/${id}` : "", body, id ? "PUT" : "POST");
      if (id) checks.delete(id);
      reset();
      await refresh();
      notice("Konfigurasi API tersimpan terenkripsi.");
    });
  });
  el("api-edit-cancel").addEventListener("click", reset);
  el("apify-actors-form").addEventListener("submit", (event) => {
    event.preventDefault();
    action(async () => {
      const actors = Object.fromEntries(
        ["tiktok", "instagram", "x"].map((platform) => [
          platform,
          el(`apify-actor-${platform}`).value.trim(),
        ]),
      );
      await request("/apify-actors", actors, "PUT");
      await refresh();
      notice("Pemetaan Actor Apify tersimpan.");
    });
  });
  window.addEventListener("bmz:view", (event) => {
    if (event.detail === "settings") refresh().catch((error) => notice(error.message));
  });
  if (!el("settings-view").hidden) refresh().catch((error) => notice(error.message));
})();

(() => {
  const el = (id) => document.getElementById(id);
  let loading = 0;
  async function request(body, method = "GET", suffix = "") {
    const response = await fetch("/api/tiktok-routing" + suffix, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok)
      throw Error(result.message || "Konfigurasi routing belum tersedia. Restart aplikasi.");
    return result;
  }
  async function refresh() {
    const version = ++loading;
    el("routing-fields").disabled = true;
    const state = await request();
    if (version !== loading) return;
    el("routing-enabled").checked = state.settings.automaticFallback;
    el("routing-per-run").value = state.settings.perRunUsd;
    el("routing-monthly").value = state.settings.monthlyUsd;
    el("routing-recover").hidden = !state.gate;
    const usage = ((state.usage.spentMicrousd + state.usage.reservedMicrousd) / 1e6).toFixed(3);
    el("routing-status").textContent = state.gate
      ? `TikTok dijeda (${state.gate.code}). Selesaikan verifikasi/login pada browser akun melalui Connected Accounts, lalu periksa ulang akses.`
      : `${state.mode === "API_FIRST" ? "Apify sementara hingga " + new Date(state.apiFirstUntil).toLocaleTimeString() : "Lokal → Apify"} · terpakai/dipesan USD${usage} dari USD${state.settings.monthlyUsd}.`;
    el("routing-fields").disabled = false;
  }
  const showError = (e) => {
    el("routing-status").textContent = e.message;
  };
  el("tiktok-routing-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = el("routing-save");
    button.disabled = true;
    try {
      await request(
        {
          automaticFallback: el("routing-enabled").checked,
          perRunUsd: Number(el("routing-per-run").value),
          monthlyUsd: Number(el("routing-monthly").value),
        },
        "PUT",
      );
      await refresh();
      el("routing-status").textContent += " Pengaturan tersimpan.";
    } catch (e) {
      showError(e);
    } finally {
      button.disabled = false;
    }
  });
  el("routing-recover").addEventListener("click", async () => {
    const button = el("routing-recover");
    button.disabled = true;
    try {
      await request({}, "POST", "/recover");
      await refresh();
    } catch (e) {
      showError(e);
    } finally {
      button.disabled = false;
    }
  });
  window.addEventListener("bmz:view", (event) => {
    if (event.detail === "settings") refresh().catch(showError);
  });
  if (!el("settings-view").hidden) refresh().catch(showError);
})();
