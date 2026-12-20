import { TikTokFavoritesProvider } from "./TikTokFavoritesProvider.mjs";
async function favorites(entry, username, offset = 0, fresh = false) {
  entry.favorites ||= new TikTokFavoritesProvider(entry.page);
  return entry.favorites.read(username, offset, fresh);
}
async function find(entry, username, postId) {
  let offset = 0;
  const deadline = Date.now() + 45000;
  do {
    const page = await favorites(entry, username, offset, offset === 0);
    if (page.items.some((item) => item.id === `tiktok_${postId}`))
      return { present: true, complete: page.complete };
    if (!page.hasMore) return { present: false, complete: page.complete };
    if (!page.items.length) break;
    offset += page.items.length;
  } while (Date.now() < deadline);
  return { present: false, complete: false };
}
export async function readFavorites(entry, request) {
  return favorites(entry, request.username, request.offset || 0, !request.offset);
}
export async function readPost(entry, request) {
  const result = await entry.page.evaluate(
    (request) => globalThis.bmzTikTokRequest({ ...request, action: "read-post" }),
    request,
  );
  if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
  return result;
}
export async function unmark(entry, request, validate, remove) {
  const before = await find(entry, request.username, request.postId);
  if (!before.present && !before.complete)
    return { removed: false, code: "verification_incomplete" };
  if (before.present) {
    await entry.page.goto(request.url, { waitUntil: "domcontentloaded" });
    await validate();
    await remove({ ...request, platform: "tiktok", confirmedFavorite: true });
  }
  const after = await find(entry, request.username, request.postId);
  await validate();
  return {
    removed: !after.present && after.complete,
    code: after.present ? "unmark_failed" : after.complete ? "" : "verification_incomplete",
    verification: {
      postId: request.postId,
      contextId: request.contextId,
      source: "FAVORITES_RELOADED",
      absent: !after.present,
      complete: Boolean(after.complete),
    },
  };
}
