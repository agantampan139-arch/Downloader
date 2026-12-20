// Account identity from the authenticated site's own navigation; never from a post author.
export const platforms = {
  tiktok: {
    root: "https://www.tiktok.com/",
    login: "https://www.tiktok.com/login",
    domains: ["tiktok.com"],
    auth: ["sessionid", "sessionid_ss", "sid_tt"],
  },
  instagram: {
    root: "https://www.instagram.com/",
    login: "https://www.instagram.com/accounts/login/",
    domains: ["instagram.com"],
    auth: ["sessionid"],
  },
  x: {
    root: "https://x.com/home",
    login: "https://x.com/i/flow/login",
    domains: ["x.com", "twitter.com"],
    auth: ["auth_token"],
  },
};
export const belongs = (platform, host) =>
  platforms[platform].domains.some((root) => host === root || host.endsWith(`.${root}`));
export const authenticated = (platform, cookies) =>
  cookies.some(
    (cookie) =>
      belongs(platform, cookie.domain.replace(/^\./, "")) &&
      platforms[platform].auth.includes(cookie.name) &&
      cookie.value &&
      !(cookie.expires > 0 && cookie.expires <= Date.now() / 1000),
  );
export async function identity(page, platform) {
  return page.evaluate((platform) => {
    if (platform === "tiktok")
      return globalThis
        .bmzTikTokRequest({ action: "read-account", authOnly: true })
        .then((result) => (result.ok ? result.username : ""));
    const selector =
      platform === "x"
        ? '[data-testid="AppTabBar_Profile_Link"]'
        : 'a[aria-label="Profile"], a[aria-label="Profil"], a:has(svg[aria-label="Profile"]), a:has(svg[aria-label="Profil"])';
    for (const link of document.querySelectorAll(selector)) {
      const name = new URL(link.href, location.origin).pathname.match(
        /^\/([A-Za-z0-9._]+)\/?$/,
      )?.[1];
      if (name && !["home", "accounts", "explore", "i", "direct"].includes(name)) return name;
    }
    if (platform === "instagram") {
      for (const link of document.querySelectorAll("a[href]")) {
        if (
          !link.getClientRects().length ||
          !/^(profile|profil)$/i.test((link.getAttribute("aria-label") || link.textContent).trim())
        )
          continue;
        const name = new URL(link.href, location.origin).pathname.match(
          /^\/([A-Za-z0-9._]+)\/?$/,
        )?.[1];
        if (name && !["accounts", "explore", "direct", "p", "reel"].includes(name)) return name;
      }
      for (const script of document.querySelectorAll('script[type="application/json"]')) {
        try {
          const scan = (node, depth = 0) => {
            if (!node || typeof node !== "object" || depth > 15) return "";
            const own = node.viewer || node.logged_in_user;
            if (own?.username) return own.username;
            for (const value of Object.values(node)) {
              const result = scan(value, depth + 1);
              if (result) return result;
            }
            return "";
          };
          const own = scan(JSON.parse(script.textContent));
          if (own) return own;
        } catch {
          /* No arbitrary username from post metadata. */
        }
      }
    }
    return "";
  }, platform);
}
export async function validatePage(page, platform, expected, sourceIndependent = false) {
  const failure = await page.evaluate((independent) => {
    if (
      document.querySelector(
        'iframe[src*="captcha"], [data-e2e="captcha"], #captcha-verify-container',
      ) ||
      /captcha|challenge|verification/i.test(document.title) ||
      (independent &&
        ([
          ...document.querySelectorAll(
            '[id*="captcha"], [class*="captcha"], [data-e2e*="captcha"]',
          ),
        ].some((el) => el.getClientRects().length) ||
          /drag the slider to fit the puzzle/i.test(document.body.innerText)))
    )
      return "challenge_required";
    const status = document.documentElement.getAttribute("data-bmz-tiktok-network-status");
    if (
      !independent &&
      (status === "429" ||
        [...document.querySelectorAll('[role="alert"]')].some((el) =>
          /too many requests|rate limit/i.test(el.textContent),
        ))
    )
      return "rate_limit";
    if (
      (!independent && ["401", "403"].includes(status)) ||
      /\/(accounts\/login|i\/flow\/login|login)(?:\/|$)/.test(location.pathname) ||
      /^(?:log in|login|sign in)/i.test(document.title)
    )
      return "session_expired";
    return "";
  }, sourceIndependent);
  if (failure) throw Object.assign(new Error(failure), { code: failure });
  let own = await identity(page, platform);
  if (!own && platform === "x") {
    const deadline = Date.now() + 12000;
    while (!own && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      own = await identity(page, platform);
    }
  }
  if (!own)
    throw Object.assign(new Error("account_identity_missing"), {
      code: "account_identity_missing",
    });
  if (expected && own.toLowerCase() !== expected.toLowerCase())
    throw Object.assign(new Error("session_mismatch"), { code: "session_mismatch" });
  return own;
}
