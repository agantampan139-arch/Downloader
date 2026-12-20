import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

const base = process.env.BMZ_URL || "http://127.0.0.1:8772";
const sources = {
  x: "https://x.com/i/history",
  instagram: "https://www.instagram.com/fixture_user/saved/",
  tiktok: "https://www.tiktok.com/@fixture_user",
};
const results = [];
for (const [platform, url] of Object.entries(sources)) {
  const response = await fetch(`${base}/api/bookmarks/${platform}/read`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(240000),
  });
  const data = await response.json();
  if (response.ok) {
    assert.equal(data.platform, platform);
    assert.ok(Array.isArray(data.items));
    assert.equal(new Set(data.items.map((item) => item.id)).size, data.items.length);
    results.push({
      platform,
      url,
      httpStatus: response.status,
      success: true,
      postsWithMedia: data.items.length,
      hasMore: data.hasMore,
    });
  } else {
    assert.equal(data.success, false);
    assert.ok(data.code && data.message && data.action);
    results.push({
      platform,
      url,
      httpStatus: response.status,
      success: false,
      code: data.code,
      message: data.message,
      action: data.action,
    });
  }
  console.log(JSON.stringify(results.at(-1), null, 2));
}
const persisted = await (await fetch(`${base}/api/bookmarks`)).json();
assert.equal(persisted.filter((source) => source.url).length, 3);
await writeFile(
  "verification/results/bookmarks-live.json",
  JSON.stringify({ mock: false, base, results, linksPersisted: true }, null, 2),
);
