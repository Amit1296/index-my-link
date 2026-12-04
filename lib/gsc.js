const { createSign } = require("crypto");

const WEBMASTERS_SCOPE = "https://www.googleapis.com/auth/webmasters";
const INDEXING_SCOPE = "https://www.googleapis.com/auth/indexing";
const SITES = [...new Set([
  process.env.GSC_SITE || "sc-domain:gift-ora.online",
  "https://gift-ora.online/",
  "sc-domain:gift-ora.online",
])];

// Reuse OAuth tokens until just before they expire. Before this, every
// inspection and sitemap read paid for a fresh JWT + token round-trip.
const tokenCache = new Map();

// Remember which Search Console property the service account can actually
// read. The first configured property often fails (e.g. a Domain property the
// service account was never added to), and deep links must use the one that
// works or Search Console answers "you don't have access".
let workingSite = null;

function credentials() {
  const raw = process.env.GSC_SERVICE_ACCOUNT;
  if (!raw) return null;
  try {
    const json = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed.client_email && parsed.private_key ? parsed : null;
  } catch {
    return null;
  }
}

function base64url(value) {
  return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Google returns 429/5xx during transient outages; retry those (and network
// failures) with a short backoff so one blip does not fail the whole request.
async function fetchWithRetry(url, options, { attempts = 3, timeout = 15000 } = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
      if ((res.status === 429 || res.status >= 500) && attempt < attempts - 1) {
        const retryAfter = Number(res.headers.get("retry-after")) || 0;
        const wait = retryAfter ? Math.min(retryAfter * 1000, 5000) : [600, 1600, 3200][attempt] || 3200;
        await sleep(wait);
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < attempts - 1) {
        await sleep([600, 1600, 3200][attempt] || 3200);
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

async function getAccessToken(scope = WEBMASTERS_SCOPE) {
  const cached = tokenCache.get(scope);
  if (cached && cached.expiresAt - 60000 > Date.now()) return cached.token;

  const creds = credentials();
  if (!creds) throw new Error("Google is not connected — set GSC_SERVICE_ACCOUNT in the Render environment.");

  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: creds.client_email,
      scope,
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const signer = createSign("RSA-SHA256");
  signer.update(header + "." + claims);
  const assertion = header + "." + claims + "." + base64url(signer.sign(creds.private_key));

  const res = await fetchWithRetry("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.error || "Google token request failed");
  if (!data.access_token) throw new Error("Google returned no access token.");

  const lifetime = Number(data.expires_in || 3600) * 1000;
  tokenCache.set(scope, { token: data.access_token, expiresAt: Date.now() + lifetime });
  return data.access_token;
}

// Turn Google's coverage state into plain English plus the next actions.
// Search Console reports states such as "Crawled - currently not indexed";
// those are statuses, not app errors, and each one has a different fix.
function diagnose(result) {
  const coverage = String((result && result.coverageState) || "");
  const verdict = String((result && result.verdict) || "NEUTRAL");
  const has = (re) => re.test(coverage);

  const base = {
    verdict,
    coverageState: coverage || null,
    severity: "warn",
    summary: "",
    why: "",
    actions: [],
  };

  if (verdict === "PASS" && (!coverage || /indexed/i.test(coverage)) && !/not indexed/i.test(coverage)) {
    return {
      ...base,
      severity: "ok",
      summary: "Indexed by Google.",
      why: "Google has this URL in its index, so it can appear in Search on desktop Chrome, mobile Chrome and the Google app.",
      actions: ["Nothing to do — keep the page live and its canonical self-referencing."],
    };
  }

  if (has(/unknown to google/i)) {
    return {
      ...base,
      summary: "Google does not know this URL yet.",
      why: "Google has not discovered or fetched the page, so there is nothing to index yet.",
      actions: [
        "Confirm the URL is in sitemap.xml and that sitemap is submitted in Search Console.",
        "Use Request indexing (about 10–12 URLs per day).",
        "Add internal links to it from pages Google already crawls.",
        "Keep the page reachable with HTTP 200 and a self-referencing canonical.",
      ],
    };
  }

  if (has(/crawled\s*-\s*currently not indexed/i)) {
    return {
      ...base,
      summary: "Google crawled the page but chose not to index it.",
      why:
        "This is a quality decision, not a technical block: Google fetched the page successfully, saw indexable content, and still judged it not valuable enough — usually because it looks thin, templated or too similar to other pages.",
      actions: [
        "Make the page genuinely unique: city-specific copy, local areas, delivery times, real prices, local FAQs — not just the city name swapped.",
        "Cut near-duplicate boilerplate shared with other city pages.",
        "Link to it from the homepage, category pages and related city pages.",
        "After the content changes, request indexing again. Google still decides.",
      ],
    };
  }

  if (has(/discovered\s*-\s*currently not indexed/i)) {
    return {
      ...base,
      summary: "Google discovered the URL but has not crawled it yet.",
      why: "Google knows the URL exists but has not spent crawl budget on it — usually a sign of many low-priority URLs.",
      actions: [
        "Raise the page's priority: add internal links from strong pages.",
        "Re-submit the sitemap so Google sees a fresh lastmod.",
        "Request indexing for the most important URLs (about 10–12 per day).",
        "Reduce the number of near-duplicate URLs competing for crawl budget.",
      ],
    };
  }

  if (has(/noindex/i)) {
    return {
      ...base,
      severity: "bad",
      summary: "The page is marked noindex.",
      why: "A meta robots tag or X-Robots-Tag header tells Google not to index the page. Request indexing cannot override that.",
      actions: ["Remove the noindex meta tag and the X-Robots-Tag header, then re-submit."],
    };
  }

  if (has(/robots\.txt/i)) {
    return {
      ...base,
      severity: "bad",
      summary: "robots.txt is blocking Googlebot.",
      why: "Google cannot crawl a URL that robots.txt disallows, so it cannot index it.",
      actions: ["Allow the path in robots.txt, then re-submit the sitemap and request indexing."],
    };
  }

  if (has(/soft 404/i)) {
    return {
      ...base,
      severity: "bad",
      summary: "Google treats the page as a soft 404.",
      why: "The page returns 200 but looks like an error/empty page to Google.",
      actions: ["Make the page return real content, or return a genuine 404/410 if it no longer exists."],
    };
  }

  if (has(/duplicate|alternate page|canonical/i)) {
    return {
      ...base,
      summary: "Google chose a different canonical URL.",
      why: "Google sees this URL as a duplicate of another page and folds it into that one.",
      actions: [
        "Make the page's content distinct from the canonical target.",
        "Check the canonical tag and internal links point at this URL.",
        "Remove near-duplicate copy shared with the other page.",
      ],
    };
  }

  if (has(/redirect/i)) {
    return {
      ...base,
      summary: "The URL redirects.",
      why: "Google indexes the redirect target, not this URL.",
      actions: ["Request indexing on the final destination URL instead."],
    };
  }

  if (has(/404|not found/i)) {
    return {
      ...base,
      severity: "bad",
      summary: "The URL returns 404.",
      why: "Google cannot index a missing page.",
      actions: ["Restore the page with HTTP 200, or 301 it to the closest live page."],
    };
  }

  if (has(/server error|5xx/i)) {
    return {
      ...base,
      severity: "bad",
      summary: "Google saw a server error.",
      why: "The page failed to load when Googlebot fetched it.",
      actions: ["Fix the server error, confirm the URL returns 200, then request indexing again."],
    };
  }

  return {
    ...base,
    summary: coverage || "Google has no verdict for this URL yet.",
    why: "Search Console has not reported a definitive index status for this URL.",
    actions: [
      "Confirm the URL returns HTTP 200 with a self-referencing canonical.",
      "Re-submit the sitemap and use Request indexing.",
    ],
  };
}

async function inspect(url) {
  const creds = credentials();
  if (!creds) return { configured: false };

  try {
    const token = await getAccessToken();
    let lastError = null;
    for (const site of SITES) {
      const res = await fetchWithRetry(
        "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
        {
          method: "POST",
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ inspectionUrl: url, siteUrl: site, languageCode: "en" }),
        },
        { attempts: 2 }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastError = (data.error && data.error.message) || "HTTP " + res.status;
        continue;
      }
      const result = (data.inspectionResult && data.inspectionResult.indexStatusResult) || {};
      workingSite = site;
      return {
        configured: true,
        site,
        verdict: result.verdict || "NEUTRAL",
        coverageState: result.coverageState || null,
        lastCrawlTime: result.lastCrawlTime || null,
        pageFetchState: result.pageFetchState || null,
        indexingState: result.indexingState || null,
        robotsTxtState: result.robotsTxtState || null,
        googleCanonical: result.googleCanonical || null,
        userCanonical: result.userCanonical || null,
        diagnosis: diagnose(result),
      };
    }
    return { configured: true, error: lastError };
  } catch (err) {
    const error = err.name === "TimeoutError" ? "Google did not respond within 15 seconds" : err.message;
    return { configured: true, error };
  }
}

async function sitemaps() {
  const creds = credentials();
  if (!creds) return { configured: false };

  try {
    const token = await getAccessToken();
    let lastError = null;
    for (const site of SITES) {
      const res = await fetchWithRetry(
        "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site) + "/sitemaps",
        { headers: { Authorization: "Bearer " + token } },
        { attempts: 2 }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastError = (data.error && data.error.message) || "HTTP " + res.status;
        continue;
      }
      const list = (data.sitemap || []).map((s) => ({
        path: s.path,
        lastSubmitted: s.lastSubmitted || null,
        lastDownloaded: s.lastDownloaded || null,
        isPending: !!s.isPending,
        errors: Number(s.errors || 0),
        warnings: Number(s.warnings || 0),
        contents: (s.contents || []).map((c) => ({
          type: c.type,
          submitted: Number(c.submitted || 0),
          indexed: c.indexed != null ? Number(c.indexed) : null,
        })),
      }));
      if (!list.length) {
        lastError = "No sitemap is submitted for " + site + " in Search Console.";
        continue;
      }
      return { configured: true, site, sitemaps: list };
    }
    return { configured: true, error: lastError };
  } catch (err) {
    const error = err.name === "TimeoutError" ? "Google did not respond within 15 seconds" : err.message;
    return { configured: true, error };
  }
}

async function submitSitemap(feedUrl) {
  const creds = credentials();
  if (!creds) return { configured: false };

  try {
    const token = await getAccessToken();
    let lastError = null;
    for (const site of SITES) {
      const res = await fetchWithRetry(
        "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site) + "/sitemaps/" + encodeURIComponent(feedUrl),
        {
          method: "PUT",
          headers: { Authorization: "Bearer " + token, "Content-Length": "0" },
        },
        { attempts: 2, timeout: 20000 }
      );
      if (res.status === 204 || res.ok) return { configured: true, site, feed: feedUrl, ok: true, status: res.status };
      const data = await res.json().catch(() => ({}));
      const message = (data.error && data.error.message) || "HTTP " + res.status;
      lastError =
        message +
        (res.status === 401 || res.status === 403
          ? " — the service account needs Full or Owner permission on the Search Console property."
          : "");
    }
    return { configured: true, feed: feedUrl, ok: false, error: lastError };
  } catch (err) {
    const error = err.name === "TimeoutError" ? "Google did not respond within 20 seconds" : err.message;
    return { configured: true, feed: feedUrl, ok: false, error };
  }
}

module.exports = {
  inspect,
  sitemaps,
  submitSitemap,
  diagnose,
  configured: () => !!credentials(),
  workingSite: () => workingSite,
  getAccessToken,
  credentials,
  WEBMASTERS_SCOPE,
  INDEXING_SCOPE,
};
