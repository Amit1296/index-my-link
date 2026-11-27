const { createHash } = require("crypto");
const { GOOGLEBOT } = require("./core");

const CONCURRENCY = 6;
const CAP = 600;
const DEADLINE_MS = 55000;

function pageHash(html) {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(text).digest("hex").slice(0, 24);
}

async function fetchHash(url) {
  const res = await fetch(url, {
    redirect: "manual",
    headers: { "User-Agent": GOOGLEBOT, Accept: "text/html" },
    signal: AbortSignal.timeout(12000),
  });
  if (res.status !== 200) return null;
  return pageHash(await res.text());
}

async function snapshot(rows, { deep, baseline }) {
  const entries = {};
  for (const row of rows) entries[row.url] = { lastmod: row.lastmod || null, hash: null };

  let hashed = 0;
  let timedOut = false;
  let truncated = rows.length > CAP;

  if (deep) {
    const target = rows.slice(0, CAP);
    const started = Date.now();
    let next = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, target.length) }, async () => {
      while (next < target.length) {
        if (Date.now() - started > DEADLINE_MS) {
          timedOut = true;
          return;
        }
        const row = target[next++];
        let hash = null;
        try {
          hash = await fetchHash(row.url);
        } catch {
          hash = null;
        }
        const previous = baseline && baseline[row.url];
        const unchangedByLastmod = previous && previous.lastmod === row.lastmod;
        entries[row.url].hash = hash || (unchangedByLastmod ? previous.hash || null : null);
        if (hash) hashed += 1;
      }
    });
    await Promise.all(workers);
  } else if (baseline) {
    for (const row of rows) {
      const previous = baseline[row.url];
      if (previous && previous.lastmod === row.lastmod && previous.hash) entries[row.url].hash = previous.hash;
    }
  }

  return { entries, hashed, timedOut, truncated };
}

function diff(baseline, entries, deep) {
  const created = [];
  const changed = [];
  const unchanged = [];
  if (!baseline) return { created, changed, unchanged, removed: [], first: true };

  for (const url of Object.keys(entries)) {
    const now = entries[url];
    const before = baseline[url];
    if (!before) {
      created.push({ url, lastmod: now.lastmod });
      continue;
    }
    let isChanged;
    if (deep && now.hash && before.hash) isChanged = now.hash !== before.hash;
    else isChanged = (before.lastmod || null) !== (now.lastmod || null);
    if (isChanged) changed.push({ url, lastmod: now.lastmod, wasLastmod: before.lastmod || null });
    else unchanged.push(url);
  }

  const removed = Object.keys(baseline)
    .filter((url) => !entries[url])
    .map((url) => ({ url, lastmod: baseline[url].lastmod || null }));

  return { created, changed, unchanged, removed, first: false };
}

module.exports = { pageHash, snapshot, diff };
