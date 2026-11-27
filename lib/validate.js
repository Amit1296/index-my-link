const { checkUrl } = require("./core");

const CONCURRENCY = 8;
const MAX_PER_CALL = 120;

function verdict(check) {
  if (!check.status) {
    return { ok: false, reason: "fetch failed" + (check.error ? ": " + check.error : "") };
  }
  if (check.status >= 300 && check.status < 400) {
    return { ok: false, reason: "redirects (HTTP " + check.status + ")" + (check.location ? " to " + check.location : "") };
  }
  if (check.status !== 200) {
    return { ok: false, reason: "HTTP " + check.status };
  }
  if (check.noindex) return { ok: false, reason: "noindex — Google will not index it" };
  if (check.canonicalOk === false) {
    return { ok: false, reason: "canonical points elsewhere" + (check.canonical ? ": " + check.canonical : "") };
  }
  return { ok: true, reason: null };
}

async function validateUrls(urls) {
  const out = new Array(urls.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, urls.length) }, async () => {
    while (next < urls.length) {
      const i = next++;
      const check = await checkUrl(urls[i]);
      out[i] = { url: urls[i], status: check.status || 0, ...verdict(check) };
    }
  });
  await Promise.all(workers);
  return out;
}

module.exports = { validateUrls, MAX_PER_CALL };
