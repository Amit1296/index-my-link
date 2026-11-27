const { loadSitemap, MAX_URLS } = require("../lib/core");
const { snapshot, diff } = require("../lib/scan");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const deep = !!(req.body && req.body.deep);
  const raw = req.body && req.body.baseline;
  const baseline = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (baseline && Object.keys(baseline).length > MAX_URLS) {
    return res.status(400).json({ error: "That baseline is larger than any sitemap this tool handles." });
  }

  let sitemap;
  try {
    sitemap = await loadSitemap();
  } catch (err) {
    return res.status(502).json({ error: "Could not read sitemap.xml: " + err.message });
  }

  const snap = await snapshot(sitemap.urls, { deep, baseline });
  const result = diff(baseline, snap.entries, deep);

  return res.status(200).json({
    at: new Date().toISOString(),
    deep,
    sitemapCount: sitemap.count,
    hashed: snap.hashed,
    timedOut: snap.timedOut,
    truncated: snap.truncated,
    snapshot: snap.entries,
    ...result,
  });
};
