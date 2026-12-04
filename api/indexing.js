const { normalizeUrlDetailed, MAX_URLS } = require("../lib/core");
const indexing = require("../lib/indexing");

const MAX_PER_CALL = 50;
const DEADLINE_MS = 45000;

module.exports = async (req, res) => {
  if (req.method === "GET") {
    return res.status(200).json({
      configured: indexing.configured(),
      quota: indexing.quota(),
      api: "Google Indexing API v3 — urlNotifications.publish",
      note:
        "Google documents this endpoint for JobPosting and BroadcastEvent pages only. " +
        "For ordinary pages it is usually ignored and never guarantees indexing.",
    });
  }

  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  if (!indexing.configured()) {
    return res.status(200).json({
      configured: false,
      error: "Google is not connected — set GSC_SERVICE_ACCOUNT in the Render environment.",
      quota: indexing.quota(),
    });
  }

  const input = Array.isArray(req.body && req.body.urls) ? req.body.urls : [];
  if (!input.length) return res.status(400).json({ error: "Send a urls array." });
  if (input.length > MAX_URLS) {
    return res.status(400).json({ error: "Too many URLs — the limit is " + MAX_URLS + " per request." });
  }

  const valid = [];
  const skipped = [];
  for (const raw of input) {
    const { url, reason } = normalizeUrlDetailed(raw);
    if (!url) skipped.push({ url: String(raw).trim(), reason: reason || "not a usable URL" });
    else if (!valid.includes(url)) valid.push(url);
  }

  if (!valid.length) {
    return res.status(400).json({ error: "No usable gift-ora.online URLs in that list.", skipped });
  }

  const batch = valid.slice(0, MAX_PER_CALL);
  const results = [];
  const started = Date.now();

  for (let i = 0; i < batch.length; i += 1) {
    if (Date.now() - started > DEADLINE_MS) {
      for (const url of batch.slice(i)) {
        results.push({ url, ok: false, error: "Not sent — the request time limit was reached. Push the rest separately." });
      }
      break;
    }
    if (!indexing.hasBudget()) {
      for (const url of batch.slice(i)) {
        results.push({ url, ok: false, error: "Daily Indexing API budget reached. It resets at midnight Pacific." });
      }
      break;
    }
    results.push(await indexing.publish(batch[i]));
  }

  for (const url of valid.slice(MAX_PER_CALL)) {
    results.push({ url, ok: false, error: "Not sent — at most " + MAX_PER_CALL + " URLs per push." });
  }

  return res.status(200).json({
    configured: true,
    at: new Date().toISOString(),
    results,
    skipped,
    quota: indexing.quota(),
    ok: results.every((r) => r.ok),
  });
};
