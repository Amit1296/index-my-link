const { sitemaps, submitSitemap } = require("../lib/gsc");
const { SITE } = require("../lib/core");

const FEEDS = [SITE + "/sitemap.xml", SITE + "/image-sitemap.xml"];

module.exports = async (req, res) => {
  if (req.method === "GET") return res.status(200).json(await sitemaps());

  if (req.method === "POST") {
    if (!req.body || req.body.action !== "submit") {
      return res.status(400).json({ error: "Send { action: 'submit' } to re-submit the sitemaps." });
    }
    const submitted = [];
    for (const feed of FEEDS) submitted.push(await submitSitemap(feed));
    return res.status(200).json({ submitted, sitemaps: await sitemaps() });
  }

  return res.status(405).json({ error: "Method not allowed" });
};
