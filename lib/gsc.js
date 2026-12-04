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
  configured: () => !!credentials(),
  getAccessToken,
  credentials,
  WEBMASTERS_SCOPE,
  INDEXING_SCOPE,
};
