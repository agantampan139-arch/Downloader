import { safeMediaUrl } from "./scraper-media.mjs";
const fail = (code, message) => Object.assign(new Error(message), { code, status: 422 });
export function postActorInput(urls) {
  if (
    !Array.isArray(urls) ||
    !urls.length ||
    urls.length > 3 ||
    urls.some(
      (url) =>
        typeof url !== "string" ||
        !/^https:\/\/www\.tiktok\.com\/@[A-Za-z0-9._]+\/(?:photo|video)\/\d+\/?$/.test(url),
    )
  )
    throw fail("invalid_options", "Gunakan maksimal tiga URL postingan TikTok canonical.");
  return {
    postURLs: [...new Set(urls)],
    shouldDownloadVideos: true,
    shouldDownloadSlideshowImages: true,
    shouldDownloadCovers: false,
    shouldDownloadAvatars: false,
    shouldDownloadMusicCovers: false,
    scrapeRelatedVideos: false,
    commentsPerPost: 0,
    maxFollowersPerProfile: 0,
    maxFollowingPerProfile: 0,
  };
}
export function normalizePostUrls(rows, urls) {
  postActorInput(urls);
  if (!Array.isArray(rows)) throw fail("provider_response", "Dataset postingan tidak valid.");
  const wanted = new Map(urls.map((url) => [new URL(url).pathname.split("/").at(-1), url]));
  const items = [];
  let skipped = 0;
  for (const row of rows) {
    if (["profile", "comment", "follower"].includes(row?.dataType)) {
      skipped++;
      continue;
    }
    if (row?.dataType === "failed" || row?.errorCode) {
      throw fail(
        /private|protected/.test(row.errorCode || "") ? "private" : "unavailable",
        "Postingan tidak tersedia melalui akses publik.",
      );
    }
    const id = String(row?.id || row?.postId || "");
    if (!wanted.has(id))
      throw fail("provider_response", "ID hasil Actor tidak sesuai URL pilihan.");
    const url = wanted.get(id),
      author = new URL(url).pathname.split("/")[1].slice(1);
    const result = normalizePosts("tiktok", author, [row], 1);
    const post = result.items[0];
    if (!post || new URL(post.url).pathname.split("/").at(-1) !== id)
      throw fail("provider_response", "Media postingan tidak lengkap atau tidak valid.");
    const expected = row.slideshowImageLinks || row.imageUrls || row.images;
    if (Array.isArray(expected) && expected.length && post.media.length !== expected.length)
      throw fail("provider_response", "Sebagian media carousel tidak valid.");
    if (items.some((p) => p.id === id)) {
      skipped++;
      continue;
    }
    post.author = author === "_" ? row.authorMeta?.name || row.authorMeta?.nickName || "_" : author;
    items.push(post);
  }
  if (items.length !== wanted.size)
    throw fail("provider_response", "Hasil tidak mencakup semua postingan pilihan.");
  return { items, skipped };
}
export function profileInput(platform, input) {
  const hosts = {
    x: ["x.com", "twitter.com"],
    instagram: ["instagram.com"],
    tiktok: ["tiktok.com"],
  };
  if (!hosts[platform] || typeof input !== "string" || input.length > 300)
    throw fail("invalid_profile", "Pilih platform dan profil publik yang valid.");
  let username = input.trim();
  if (/^https?:/i.test(username)) {
    let url;
    try {
      url = new URL(username);
    } catch {
      throw fail("invalid_profile", "URL profil tidak valid.");
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      !hosts[platform].includes(url.hostname.replace(/^www\./, "")) ||
      !/^\/@?[A-Za-z0-9_.]+\/?$/.test(url.pathname)
    )
      throw fail(
        "invalid_profile",
        "Gunakan URL profil publik untuk platform yang dipilih, bukan koleksi atau postingan.",
      );
    username = url.pathname.replace(/^\//, "").replace(/\/$/, "");
  }
  username = username.replace(/^@/, "");
  const pattern =
    platform === "x"
      ? /^[A-Za-z0-9_]{1,15}$/
      : platform === "instagram"
        ? /^[A-Za-z0-9_.]{1,30}$/
        : /^[A-Za-z0-9_.]{1,24}$/;
  if (
    !pattern.test(username) ||
    [
      "i",
      "home",
      "explore",
      "accounts",
      "saved",
      "bookmarks",
      "favorites",
      "login",
      "settings",
      "search",
      "reels",
    ].includes(username.toLowerCase())
  )
    throw fail("invalid_profile", "Username profil tidak valid.");
  return {
    platform,
    username,
    url: `https://${platform === "x" ? "x.com" : `www.${platform}.com`}/${platform === "tiktok" ? "@" : ""}${username}`,
  };
}
export function actorInput(platform, username, limit) {
  if (platform === "instagram")
    return { usernames: [username], maxPostsPerProfile: limit, maxPosts: limit };
  if (platform === "tiktok")
    return {
      profiles: [username],
      resultsPerPage: limit,
      // Live Actor counts its profile row toward maxItems, which can suppress all videos.
      // This run has exactly one profile; resultsPerPage and the remote cost cap bound it.
      profileScrapeSections: ["videos"],
      shouldDownloadVideos: true,
      shouldDownloadSlideshowImages: true,
      shouldDownloadCovers: false,
      shouldDownloadAvatars: false,
      shouldDownloadMusicCovers: false,
      commentsPerPost: 0,
      maxFollowersPerProfile: 0,
      maxFollowingPerProfile: 0,
    };
  return {
    endpoint: "user-posts",
    username,
    maxItems: limit,
    maxPages: Math.max(1, Math.ceil(limit / 10)),
    splitItems: true,
  };
}
const string = (...values) => values.find((v) => typeof v === "string" && v) || "";
export function normalizePosts(platform, username, rows, limit) {
  if (!Array.isArray(rows)) throw fail("provider_response", "Dataset Actor tidak valid.");
  const items = [],
    seen = new Set();
  let skipped = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object") {
      skipped++;
      continue;
    }
    if (
      row.isPrivate ||
      row.private ||
      row.protected ||
      row.author?.protected ||
      row.authorMeta?.privateAccount ||
      row.user?.isPrivate ||
      /private|protected/i.test(string(row.errorCode, row.status))
    )
      throw fail("private_profile", "Profil privat tidak didukung.");
    const media = [],
      sources = new Set();
    function add(type, source, thumbnail = "", meta = {}) {
      try {
        const url = safeMediaUrl(source);
        if (sources.has(url)) return;
        sources.add(url);
        let thumb = "";
        try {
          if (thumbnail) thumb = safeMediaUrl(thumbnail);
        } catch {
          /* Optional preview. */
        }
        media.push({
          id: `media_${media.length + 1}`,
          type,
          url,
          thumbnail: thumb || (type === "image" ? url : ""),
          width: Number(meta.width) || null,
          height: Number(meta.height) || null,
          duration: Number(meta.duration) || null,
        });
      } catch {
        /* Unsafe/unavailable sources are not downloadable media. */
      }
    }
    let id = String(row.id || row.postId || row.tweetId || ""),
      url = "";
    const title = string(
      row.caption,
      row.text,
      row.fullText,
      row.full_text,
      row.description,
      row.title,
    ).slice(0, 10000);
    if (platform === "instagram") {
      if (row.dataType === "profile" || row.recordType === "profile") continue;
      const parts = row.carousel || row.childPosts || row.sidecar || [row];
      for (const part of Array.isArray(parts) ? parts : []) {
        if (part.videoUrl) add("video", part.videoUrl, part.displayUrl, part);
        else if (part.displayUrl || part.imageUrl)
          add("image", part.displayUrl || part.imageUrl, "", part);
      }
      const code = string(row.shortCode, row.shortcode, row.code);
      url = string(row.url, row.postUrl) || (code ? `https://www.instagram.com/p/${code}/` : "");
      id ||= code;
    } else if (platform === "tiktok") {
      const images = row.slideshowImageLinks || row.imageUrls || row.images || [];
      for (const image of Array.isArray(images) ? images : [])
        add(
          "image",
          typeof image === "string"
            ? image
            : string(image.downloadLink, image.tiktokLink, image.url, image.imageUrl),
          "",
          image,
        );
      if (!media.length) {
        const urls = row.mediaUrls || [];
        const source = string(
          ...(Array.isArray(urls) ? urls : []),
          row.videoUrl,
          row.videoMeta?.downloadAddr,
          row.videoMeta?.playAddr,
          row.downloadAddr,
        );
        if (source)
          add(
            "video",
            source,
            string(row.videoMeta?.coverUrl, row.cover, row.thumbnail),
            row.videoMeta || row,
          );
      }
      url =
        string(row.webVideoUrl, row.url) ||
        `https://www.tiktok.com/@${username}/${media[0]?.type === "image" ? "photo" : "video"}/${id}`;
    } else {
      const parts = row.media || row.extended_entities?.media || [];
      for (const part of Array.isArray(parts) ? parts : []) {
        const variants =
          part.variants || part.videoInfo?.variants || part.video_info?.variants || [];
        const best = variants
          .filter(
            (v) =>
              v.content_type === "video/mp4" ||
              v.contentType === "video/mp4" ||
              /\.mp4(?:\?|$)/i.test(v.url || ""),
          )
          .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0];
        if (["video", "animated_gif"].includes(part.type))
          add(
            "video",
            string(best?.url, part.videoUrl),
            string(part.thumbnail, part.media_url_https, part.preview_image_url),
            part,
          );
        else if (["photo", "image"].includes(part.type))
          add("image", string(part.url, part.media_url_https), "", part);
      }
      url = string(row.url, row.postUrl) || `https://x.com/${username}/status/${id}`;
    }
    try {
      const parsed = new URL(url),
        host = parsed.hostname.replace(/^www\./, "");
      const valid =
        platform === "instagram"
          ? host === "instagram.com" &&
            /^\/(p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?$/.test(parsed.pathname)
          : platform === "x"
            ? ["x.com", "twitter.com"].includes(host) &&
              /^\/[^/]+\/status\/\d+/.test(parsed.pathname)
            : host === "tiktok.com" && /^\/@[^/]+\/(photo|video)\/\d+/.test(parsed.pathname);
      if (
        !valid ||
        parsed.username ||
        parsed.password ||
        parsed.port ||
        parsed.protocol !== "https:"
      )
        throw Error();
      url = parsed.origin + parsed.pathname;
    } catch {
      skipped++;
      continue;
    }
    if (!id || !media.length || seen.has(id)) {
      skipped++;
      continue;
    }
    seen.add(id);
    items.push({ id, title, author: username, url, media: media.slice(0, 100) });
    if (items.length >= limit) break;
  }
  return { items, skipped };
}
