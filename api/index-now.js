const { SITE, normalizeUrlDetailed, getKey, submitBatch } = require("../lib/core");
const { validateUrls } = require("../lib/validate");
const indexing = require("../lib/indexing");
const { submitSitemap, configured: gscConfigured } = require("../lib/gsc");

// One click does every submission Google and the IndexNow engines accept.
// None of them force indexing — Google still decides — but this removes the
// "which button do I press?" problem and reports each engine separately.
module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { url, sitemap = true } = req.body || {};
  const { url: clean, reason } = normalizeUrlDetailed(url);
  if (!clean) return res.status(400).json({ error: reason || "Not a usable gift-ora.online URL." });

  const [preflight] = await validateUrls([clean]);
  const steps = [];

  // 1. IndexNow (Bing, Yandex, Naver, Seznam)
  const key = getKey();
  if (!key) {
    steps.push({ step: "IndexNow", ok: false, detail: "No IndexNow key is configured." });
  } else {
    const r = await submitBatch([clean], key);
    steps.push({
      step: "IndexNow",
      ok: r.status === 200 || r.status === 202,
      detail: "HTTP " + r.status + " — " + r.message,
    });
  }

  // 2. Google Indexing API (officially JobPosting/BroadcastEvent only)
  if (!indexing.configured()) {
    steps.push({ step: "Google Indexing API", ok: false, detail: "Google is not connected — set GSC_SERVICE_ACCOUNT." });
  } else {
    const r = await indexing.publish(clean);
    steps.push({
      step: "Google Indexing API",
      ok: !!r.ok,
      detail: r.ok
        ? "Accepted — Google may still ignore this endpoint for ordinary shop pages."
        : r.error || "Google rejected the notification.",
    });
  }

  // 3. Re-submit the sitemap so Google re-reads lastmod
  if (sitemap) {
    if (!gscConfigured()) {
      steps.push({ step: "Sitemap re-submit", ok: false, detail: "Google is not connected." });
    } else {
      const r = await submitSitemap(SITE + "/sitemap.xml");
      steps.push({
        step: "Sitemap re-submit",
        ok: !!r.ok,
        detail: r.ok ? "Accepted (HTTP " + r.status + ")." : r.error || "Google rejected the sitemap.",
      });
    }
  }

  return res.status(200).json({
    url: clean,
    indexable: !!preflight.ok,
    preflight,
    steps,
    ok: steps.every((s) => s.ok),
    note:
      "IndexNow tells Bing, Yandex, Naver and Seznam to re-crawl. Google's push API is " +
      "documented for JobPosting/BroadcastEvent only; for shop pages use Request indexing " +
      "and the sitemap. No API forces Google to index a page.",
  });
};
