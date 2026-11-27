const { normalizeUrlDetailed } = require("../lib/core");
const { validateUrls, MAX_PER_CALL } = require("../lib/validate");

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const input = Array.isArray(req.body && req.body.urls) ? req.body.urls : [];
  if (!input.length) return res.status(400).json({ error: "Send a urls array." });
  if (input.length > MAX_PER_CALL) {
    return res.status(400).json({ error: "At most " + MAX_PER_CALL + " URLs per check." });
  }

  const valid = [];
  const skipped = [];
  for (const raw of input) {
    const { url, reason } = normalizeUrlDetailed(raw);
    if (!url) skipped.push({ url: String(raw).trim(), reason: reason || "not a usable URL" });
    else if (!valid.includes(url)) valid.push(url);
  }

  return res.status(200).json({
    checked: valid.length,
    results: valid.length ? await validateUrls(valid) : [],
    skipped,
  });
};
