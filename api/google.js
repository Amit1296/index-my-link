const { inspect, configured, workingSite } = require("../lib/gsc");
const { normalizeUrl } = require("../lib/core");
const { useGscQuota } = require("../lib/limits");

// Search Console deep links only work for a property the signed-in user can
// open. Offer the URL-prefix property and the Domain property, and put the one
// the service account can actually read first.
function properties() {
  const working = workingSite();
  const all = ["https://gift-ora.online/", "sc-domain:gift-ora.online"];
  return working && all.includes(working) ? [working, ...all.filter((p) => p !== working)] : all;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const url = normalizeUrl(req.body && req.body.url);
  if (!url) return res.status(400).json({ error: "Only gift-ora.online URLs can be checked." });
  if (!configured()) return res.status(200).json({ configured: false, properties: properties() });
  if (!useGscQuota()) {
    return res.status(200).json({
      configured: true,
      properties: properties(),
      error: "Daily Search Console limit reached (1,500 inspections) — resets after midnight Pacific.",
    });
  }
  const result = await inspect(url);
  return res.status(200).json({ ...result, properties: properties() });
};
