const HOST = "gift-ora.online";
const HISTORY_KEY = "iml.history.v1";
const SNAPSHOT_KEY = "iml.snapshot.v1";
const $ = (id) => document.getElementById(id);

const state = {
  keyReady: false,
  sitemap: [],
  lastSubmitted: {},
  selected: new Set(),
  filter: "",
  onlyUnsubmitted: false,
  updates: null,
  indexing: null,
  property: "https://gift-ora.online/",
  properties: ["https://gift-ora.online/", "sc-domain:gift-ora.online"],
};

async function request(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const res = await fetch(path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || "Request failed (HTTP " + res.status + ")");
      err.status = res.status;
      err.retryAfter = Number(res.headers.get("Retry-After")) || null;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.name === "AbortError") {
      const timeout = new Error("The free server was asleep — it can take up to a minute to wake. Click again.");
      timeout.timeout = true;
      throw timeout;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Render's free plan drops the route to a live instance for ~6-8 s about once
// a minute; those requests never reach the app, so quiet retries are safe.
// A cold start can also surface as a plain network error, so retry GETs too.
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api(path, body, options) {
  const retry = !options || options.retry !== false;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await request(path, body);
    } catch (err) {
      const edge = err.status === 502 || err.status === 503 || err.status === 504;
      const network = !body && !err.status && !err.timeout;
      // Render's edge can answer 429 while the instance wakes up. Reads are
      // safe to repeat, so honour Retry-After instead of showing an error.
      const throttled = err.status === 429 && !body;
      if (!retry || (!edge && !network && !throttled) || attempt >= 3) throw err;
      const wait = throttled && err.retryAfter ? Math.min(err.retryAfter, 10) * 1000 : [2500, 4000, 6000][attempt];
      await sleep(wait);
    }
  }
}

function normalizeDetailed(raw) {
  const text = String(raw || "").trim();
  if (!text) return { url: null, reason: "empty" };
  let url;
  try {
    let abs;
    if (/^https?:\/\//i.test(text)) abs = text;
    else if (/^www\./i.test(text)) abs = "https://" + text;
    else if (text.startsWith("/") || /\.html?($|[?#])/i.test(text) || !text.includes(".")) abs = "https://" + HOST + "/" + text.replace(/^\/+/, "");
    else abs = "https://" + text;
    url = new URL(abs);
  } catch {
    return { url: null, reason: "not a URL" };
  }
  if (url.hostname.replace(/^www\./i, "").toLowerCase() !== HOST) return { url: null, reason: "not on " + HOST };
  if (url.search) return { url: null, reason: "has a ?query — submit the clean URL instead" };
  url.protocol = "https:";
  url.hostname = HOST;
  url.hash = "";
  const href = url.href;
  return { url: href.endsWith("/") && url.pathname !== "/" ? href.slice(0, -1) : href };
}

function skipLabel(entry) {
  if (!entry) return "";
  if (typeof entry === "string") return entry;
  return entry.url + " — " + (entry.reason || "skipped");
}

function parseBox() {
  const lines = $("urlBox").value.split(/[\s,]+/).filter(Boolean);
  const valid = [];
  const skipped = [];
  for (const line of lines) {
    const { url, reason } = normalizeDetailed(line);
    if (!url) skipped.push({ url: line, reason: reason || "skipped" });
    else if (!valid.includes(url)) valid.push(url);
  }
  return { valid, skipped };
}

function updateCount() {
  const { valid, skipped } = parseBox();
  $("urlCount").textContent = valid.length + " valid · " + skipped.length + " skipped";
}

function fmtTime(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function statusClass(code) {
  if (code === 200) return "status-ok";
  if (code === 202) return "status-warn";
  return "status-bad";
}

function renderResult(targetId, record, validation) {
  const el = $(targetId);
  const ok = record.batches.every((b) => b.status === 200 || b.status === 202);
  const skipped = record.skipped || [];
  const blocked = (validation && validation.blocked) || [];
  el.className = "result " + (ok ? "good" : "bad");
  el.innerHTML =
    "<h3>" + (ok ? "Submission accepted" : "Submission failed") + "</h3>" +
    record.batches
      .map(
        (b) =>
          '<div class="row"><span>' + b.size + " URL" + (b.size === 1 ? "" : "s") + "</span>" +
          '<span class="' + statusClass(b.status) + '">HTTP ' + b.status + " — " + b.message + "</span></div>"
      )
      .join("") +
    (validation
      ? '<p class="muted" style="margin:10px 0 0">Preflight checked ' + validation.checked + " · " +
        validation.ready.length + " ready · " + blocked.length + " held back</p>"
      : "") +
    (blocked.length
      ? '<ul class="blocked-list">' +
        blocked.slice(0, 8).map((b) => "<li>" + escapeHtml(b.url.replace("https://" + HOST, "")) + " — " + escapeHtml(b.reason) + "</li>").join("") +
        (blocked.length > 8 ? "<li>… and " + (blocked.length - 8) + " more</li>" : "") +
        "</ul>"
      : "") +
    (skipped.length
      ? '<p class="muted" style="margin:10px 0 0">Skipped, not a gift-ora.online link: ' +
        skipped.slice(0, 4).map((s) => escapeHtml(skipLabel(s))).join(", ") + (skipped.length > 4 ? " …" : "") + "</p>"
      : "");
  el.classList.remove("hidden");
  el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function refreshKey() {
  const s = await api("/api/settings");
  state.keyReady = s.hasKey;
  const pill = $("keyPill");
  pill.textContent = s.hasKey ? "Key " + s.keyPreview : "Key missing — click to add";
  pill.className = "pill " + (s.hasKey ? "good" : "bad");
  return s;
}

function openKeyModal() {
  $("keyModal").classList.remove("hidden");
  $("keyError").classList.add("hidden");
  $("keyInput").value = "";
  $("keyInput").focus();
}

function closeKeyModal() {
  $("keyModal").classList.add("hidden");
}

async function saveKey() {
  const key = $("keyInput").value.trim();
  try {
    await api("/api/settings", { key });
    closeKeyModal();
    await refreshKey();
  } catch (err) {
    $("keyError").textContent = err.message;
    $("keyError").classList.remove("hidden");
  }
}

async function preflight(urls, onProgress) {
  const CHUNK = 40;
  const ready = [];
  const blocked = [];
  for (let i = 0; i < urls.length; i += CHUNK) {
    const slice = urls.slice(i, i + CHUNK);
    if (onProgress) onProgress(Math.min(i + slice.length, urls.length), urls.length);
    const data = await api("/api/validate", { urls: slice });
    for (const r of data.results || []) {
      if (r.ok) ready.push(r.url);
      else blocked.push({ url: r.url, reason: r.reason || "not indexable" });
    }
    for (const s of data.skipped || []) blocked.push({ url: s.url, reason: s.reason });
  }
  return { checked: urls.length, ready, blocked };
}

function blockedHtml(blocked, note) {
  return (
    "<h3>" + escapeHtml(note) + "</h3>" +
    '<p class="muted" style="margin:0 0 8px">Preflight held back ' + blocked.length + " URL" + (blocked.length === 1 ? "" : "s") + ":</p>" +
    '<ul class="blocked-list">' +
    blocked.slice(0, 10).map((b) => "<li>" + escapeHtml(b.url.replace("https://" + HOST, "")) + " — " + escapeHtml(b.reason) + "</li>").join("") +
    (blocked.length > 10 ? "<li>… and " + (blocked.length - 10) + " more</li>" : "") +
    "</ul>" +
    '<p class="muted" style="margin:10px 0 0">Fix these pages, then scan again — submitting them now would only waste a crawl.</p>'
  );
}

async function doSubmit(urls, targetId, button, options) {
  if (!state.keyReady) {
    openKeyModal();
    return null;
  }
  if (!urls.length) return null;
  const opts = options || {};
  const usePreflight = opts.preflight != null ? opts.preflight : $("preflight").checked;
  const btn = button;
  const label = btn.textContent;
  btn.disabled = true;
  let validation = null;
  try {
    let toSend = urls;
    if (usePreflight) {
      btn.textContent = "Checking 0/" + urls.length + "…";
      validation = await preflight(urls, (done, total) => {
        btn.textContent = "Checking " + done + "/" + total + "…";
      });
      toSend = validation.ready;
      if (!toSend.length) {
        const el = $(targetId);
        el.className = "result bad";
        el.innerHTML = blockedHtml(validation.blocked, "Nothing indexable to submit");
        el.classList.remove("hidden");
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
        return { ok: false, record: null, validation };
      }
    }
    btn.textContent = "Submitting " + toSend.length + "…";
    const record = await api("/api/submit", { urls: toSend });
    renderResult(targetId, record, validation);
    saveRecord(record);
    loadHistory();
    if (state.sitemap.length) applySitemapFilter();
    return { ok: record.ok, record, validation };
  } catch (err) {
    const el = $(targetId);
    el.className = "result bad";
    el.innerHTML = "<h3>Could not submit</h3><div class='row'><span>" + escapeHtml(err.message) + "</span></div>";
    el.classList.remove("hidden");
    return null;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function submitFromBox() {
  const { valid, skipped } = parseBox();
  if (!valid.length) {
    const el = $("submitResult");
    el.className = "result bad";
    el.innerHTML =
      "<h3>Nothing to submit</h3><div class='row'><span>Paste a gift-ora.online link — a full URL, or a path like /cakes.html</span></div>" +
      (skipped.length ? '<p class="muted" style="margin:10px 0 0">Not recognised: ' + skipped.slice(0, 4).map((s) => escapeHtml(skipLabel(s))).join(", ") + "</p>" : "");
    el.classList.remove("hidden");
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return;
  }
  doSubmit(valid, "submitResult", $("submitBtn"));
}

function getHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY)) || [];
  } catch {
    return [];
  }
}

function saveRecord(record) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify([record, ...getHistory()].slice(0, 200)));
}

function loadHistory() {
  const records = getHistory();
  const byUrl = {};
  for (const entry of records) {
    if (!entry.ok) continue;
    for (const url of entry.urls) {
      if (!byUrl[url] || byUrl[url].at < entry.at) {
        byUrl[url] = { at: entry.at, status: entry.batches[0] ? entry.batches[0].status : 0 };
      }
    }
  }
  state.lastSubmitted = byUrl;
  const list = $("historyList");
  if (!records.length) {
    list.innerHTML = '<div class="empty">No submissions yet. Send your first batch from the Submit tab.</div>';
    return;
  }
  list.innerHTML = records
    .map((r) => {
      const ok = r.ok;
      return (
        '<div class="entry"><div class="entry-head">' +
        "<div><strong>" + r.urls.length + " URL" + (r.urls.length === 1 ? "" : "s") + "</strong>" +
        ' <span class="tag ' + (ok ? "ok" : "") + '">' + (ok ? "accepted" : "failed") + "</span></div>" +
        '<span class="muted">' + fmtTime(r.at) + "</span></div>" +
        "<ul>" + r.urls.map((u) => "<li>" + escapeHtml(u) + "</li>").join("") + "</ul>" +
        (r.batches.some((b) => b.status !== 200 && b.status !== 202)
          ? "<p class='muted' style='margin:8px 0 0'>" +
            r.batches.map((b) => "HTTP " + b.status + " — " + b.message).join(" · ") + "</p>"
          : "") +
        "</div>"
      );
    })
    .join("");
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const CHECKS_KEY = "iml.checks.v1";

function getChecks() {
  try {
    return JSON.parse(localStorage.getItem(CHECKS_KEY)) || {};
  } catch {
    return {};
  }
}

function saveCheck(url, data) {
  const checks = getChecks();
  checks[url] = {
    at: new Date().toISOString(),
    status: data.status,
    canonicalOk: data.canonicalOk,
    noindex: data.noindex,
    google: data.google || null,
  };
  localStorage.setItem(CHECKS_KEY, JSON.stringify(checks));
}

function buildLinkIndex() {
  const map = {};
  for (const record of getHistory()) {
    if (!record.ok) continue;
    for (const url of record.urls || []) {
      if (!map[url]) map[url] = { url, first: record.at, last: record.at, count: 0 };
      map[url].count += 1;
      if (record.at > map[url].last) map[url].last = record.at;
      if (record.at < map[url].first) map[url].first = record.at;
    }
  }
  return Object.values(map).sort((a, b) => b.last.localeCompare(a.last));
}

function checkBadge(check) {
  if (!check) return '<span class="tag">—</span>';
  if (!check.status) return '<span class="tag bad" title="The check request failed">fetch failed</span>';
  if (check.status !== 200) return '<span class="tag bad">HTTP ' + escapeHtml(check.status) + "</span>";
  if (check.noindex) return '<span class="tag bad">noindex</span>';
  if (!check.canonicalOk) return '<span class="tag warn">canonical</span>';
  return '<span class="tag ok">Ready</span>';
}

function googleBadge(google) {
  if (!google) return '<span class="tag">—</span>';
  if (google.configured === false) return '<span class="tag">not connected</span>';
  if (google.error) return '<span class="tag bad" title="' + escapeHtml(google.error) + '">error</span>';
  const why = google.diagnosis && google.diagnosis.summary ? ' title="' + escapeHtml(google.diagnosis.summary) + '"' : "";
  if (google.verdict === "PASS") return '<span class="tag ok"' + why + ">On Google</span>";
  if (google.verdict === "FAIL") return '<span class="tag bad"' + why + ">Not on Google</span>";
  const label = String(google.coverageState || "Unknown").replace(" - ", " · ");
  return '<span class="tag warn"' + why + ">" + escapeHtml(label) + "</span>";
}

function renderLinks() {
  const links = buildLinkIndex();
  const checks = getChecks();
  const wrap = $("linksWrap");
  if (!links.length) {
    wrap.classList.add("hidden");
    $("linksSummary").textContent = "No links submitted yet.";
    return;
  }
  wrap.classList.remove("hidden");
  const checked = links.filter((l) => checks[l.url]);
  const indexable = checked.filter((l) => checks[l.url].status === 200 && checks[l.url].canonicalOk && !checks[l.url].noindex);
  const onGoogle = checked.filter((l) => checks[l.url].google && checks[l.url].google.verdict === "PASS");
  const unknown = checked.filter((l) => (checks[l.url].google || {}).coverageState === "URL is unknown to Google");
  const notIndexed = checked.filter((l) => /currently not indexed/i.test((checks[l.url].google || {}).coverageState || ""));
  $("linksSummary").textContent =
    links.length + (links.length === 1 ? " link" : " links") + " · " + indexable.length + " ready · " + onGoogle.length + " on Google · " +
    unknown.length + " unknown to Google · " + notIndexed.length + " crawled but not indexed · " + checked.length + " checked · " +
    requestsToday() + "/10 requested today";
  $("linksBody").innerHTML = links
    .map(
      (l) =>
        "<tr>" +
        '<td class="url">' + escapeHtml(l.url.replace("https://" + HOST, "")) + "</td>" +
        '<td class="muted">' + fmtTime(l.last) + "</td>" +
        '<td><button class="badge-btn link-diagnose" data-url="' + escapeHtml(l.url) + '" type="button" title="Explain this Google status and what to fix">' + googleBadge(checks[l.url] && checks[l.url].google) + "</button></td>" +
        "<td>" + checkBadge(checks[l.url]) + "</td>" +
        '<td class="row-actions">' +
        '<button class="ghost link-check" data-url="' + escapeHtml(l.url) + '" type="button">Check</button>' +
        '<a class="ghost link-search" title="Open this exact URL in Google results" href="' + googleSearchUrl(l.url) + '" target="_blank" rel="noopener">Search Google</a>' +
        '<button class="ghost link-push" data-url="' + escapeHtml(l.url) + '" type="button" title="Send through Google Indexing API — official for JobPosting/BroadcastEvent only">Google push</button>' +
        '<a class="ghost link-request" data-url="' + escapeHtml(l.url) + '" title="Opens Search Console with this URL filled in — click Request indexing there" href="' + escapeHtml(requestIndexingUrl(l.url)) + '" target="_blank" rel="noopener">Request indexing</a>' +
        '<a class="ghost link-google" title="Opens Google\'s Rich Results Test — needs a signed-in Google account" href="' + richResultsUrl(l.url) + '" target="_blank" rel="noopener">Google fetch</a>' +
        "</td>" +
        "</tr>"
    )
    .join("");
}

async function refreshIndexing() {
  const info = $("indexingInfo");
  try {
    const r = await api("/api/indexing");
    state.indexing = r;
    const q = r.quota || {};
    if (r.configured) {
      info.textContent =
        "Connected · " + q.remaining + " of " + q.limit + " pushes left today (resets " + (q.resets || "midnight Pacific") + ")";
      $("indexingQuota").textContent = q.used + " used / " + q.limit + " per day";
    } else {
      info.textContent = "Not connected — add GSC_SERVICE_ACCOUNT to the Render environment.";
      $("indexingQuota").textContent = "not connected";
    }
    $("pushAllBtn").disabled = !r.configured;
  } catch (err) {
    info.textContent = "Could not read Google Indexing API status: " + err.message;
    $("indexingQuota").textContent = "unknown";
  }
}

function renderIndexingResult(r, targetId) {
  const el = $(targetId || "indexingResult");
  const results = r.results || [];
  const ok = results.filter((x) => x.ok);
  const failed = results.filter((x) => !x.ok);
  const enableUrl = failed.map((x) => enableIndexingApiUrl(x.error)).find(Boolean);
  el.className = "result " + (failed.length ? "bad" : "good");
  el.innerHTML =
    "<h3>" +
    (failed.length
      ? ok.length + " pushed · " + failed.length + " failed"
      : ok.length + " URL" + (ok.length === 1 ? "" : "s") + " pushed to Google") +
    "</h3>" +
    '<p class="muted" style="margin:0 0 8px">' +
    (failed.length
      ? "Google rejected the notification — the reason is below. Nothing was queued for crawling."
      : "The API accepted the notification. Google still decides whether to crawl and index — for ordinary shop pages it usually ignores this endpoint.") +
    "</p>" +
    (failed.length
      ? '<ul class="blocked-list">' +
        failed.slice(0, 8).map((x) => "<li>" + escapeHtml(x.url.replace("https://" + HOST, "")) + " — " + escapeHtml(x.error || "failed") + "</li>").join("") +
        (failed.length > 8 ? "<li>… and " + (failed.length - 8) + " more</li>" : "") +
        "</ul>"
      : "") +
    (enableUrl
      ? '<div class="actions"><a class="cta primary" href="' + escapeHtml(enableUrl) + '" target="_blank" rel="noopener">Enable Indexing API in Google Cloud</a></div>'
      : "") +
    (r.skipped && r.skipped.length
      ? '<p class="muted" style="margin:10px 0 0">Skipped ' + r.skipped.length + " link(s) that are not gift-ora.online URLs.</p>"
      : "") +
    (r.quota ? '<p class="muted" style="margin:10px 0 0">Budget left today: ' + r.quota.remaining + " of " + r.quota.limit + ".</p>" : "");
  el.classList.remove("hidden");
  el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function pushToGoogle(urls, button, targetId) {
  if (!urls.length) return;
  const el = $(targetId || "indexingResult");
  if (!state.indexing) {
    // The status check never completed (cold start, edge 429). Do not claim the
    // API is unconfigured when we simply have not heard back yet.
    el.className = "result bad";
    el.innerHTML =
      "<h3>Indexing status unknown</h3><p class='muted' style='margin:0'>The status check did not finish — the free server may still be waking. Wait a few seconds and try again.</p>";
    el.classList.remove("hidden");
    refreshIndexing();
    return;
  }
  if (!state.indexing.configured) {
    el.className = "result bad";
    el.innerHTML =
      "<h3>Google Indexing API is not connected</h3><p class='muted' style='margin:0'>Add GSC_SERVICE_ACCOUNT in the Render environment (the service account needs access to the property).</p>";
    el.classList.remove("hidden");
    return;
  }
  const btn = button;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Pushing…";
  try {
    const r = await api("/api/indexing", { urls }, { retry: false });
    renderIndexingResult(r, targetId);
    refreshIndexing();
  } catch (err) {
    el.className = "result bad";
    el.innerHTML = "<h3>Push failed</h3><div class='row'><span>" + escapeHtml(err.message) + "</span></div>";
    el.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function pushAllLinks() {
  const links = buildLinkIndex();
  if (!links.length) {
    const el = $("indexingResult");
    el.className = "result bad";
    el.innerHTML =
      "<h3>No submitted links yet</h3><p class='muted' style='margin:0'>Submit URLs from the first tab, then push them to Google here.</p>";
    el.classList.remove("hidden");
    return;
  }
  await pushToGoogle(
    links.map((l) => l.url),
    $("pushAllBtn")
  );
}

function sitemapLine(r) {
  if (!r.configured) return "Search Console is not connected.";
  if (r.error) return "Could not read Google's sitemaps: " + r.error;
  if (!r.sitemaps || !r.sitemaps.length) return "Google lists no submitted sitemap for this property.";
  const s = r.sitemaps.find((x) => /\/sitemap\.xml$/.test(x.path)) || r.sitemaps[0];
  if (!s.lastDownloaded) {
    return "Google has not downloaded " + s.path.replace("https://gift-ora.online", "") + " yet — re-submit it or open Search Console → Sitemaps.";
  }
  const days = Math.round((Date.now() - new Date(s.lastDownloaded)) / 86400000);
  const submitted = s.contents.reduce((sum, c) => sum + c.submitted, 0);
  return (
    "Google last read " + s.path.replace("https://gift-ora.online", "") + " " +
    (days === 0 ? "today" : days === 1 ? "yesterday" : days + " days ago") +
    " (" + fmtTime(s.lastDownloaded) + ") · " + submitted + " URLs declared" +
    (s.errors ? " · " + s.errors + " error(s)" : " · no errors") +
    (s.warnings ? " · " + s.warnings + " warning(s)" : "") +
    (s.isPending ? " · download pending" : "")
  );
}

function renderGoogleSitemaps(r) {
  $("gsmResult").textContent = sitemapLine(r);
}

async function resubmitGoogleSitemaps() {
  const btn = $("gsmSubmitBtn");
  btn.disabled = true;
  btn.textContent = "Re-submitting…";
  try {
    const r = await api("/api/google-sitemaps", { action: "submit" });
    const parts = (r.submitted || []).map((s) => {
      if (s.configured === false) return "Search Console is not connected";
      const feed = (s.feed || "sitemap").replace("https://gift-ora.online", "");
      return feed + " — " + (s.ok ? "accepted (HTTP " + s.status + ")" : s.error || "failed");
    });
    $("gsmResult").textContent = parts.join(" · ") + (r.sitemaps ? " · " + sitemapLine(r.sitemaps) : "");
  } catch (err) {
    $("gsmResult").textContent = "Could not re-submit: " + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Re-submit sitemap to Google";
  }
}

async function checkGoogleSitemaps() {
  const btn = $("gsmBtn");
  btn.disabled = true;
  btn.textContent = "Checking…";
  try {
    renderGoogleSitemaps(await api("/api/google-sitemaps"));
  } catch (err) {
    $("gsmResult").textContent = "Could not check: " + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Check Google's sitemap";
  }
}

async function checkLink(url) {
  const [page, google] = await Promise.all([
    api("/api/check", { url }).catch((err) => ({ status: 0, error: err.message })),
    api("/api/google", { url }).catch(() => null),
  ]);
  saveCheck(url, { ...page, google: google || null });
}

async function doLinkCheck(button) {
  button.disabled = true;
  button.textContent = "…";
  try {
    await checkLink(button.dataset.url);
  } catch (err) {
    button.textContent = "Failed";
  }
  renderLinks();
}

async function checkAllLinks() {
  const links = buildLinkIndex();
  if (!links.length) return;
  const button = $("checkAllBtn");
  button.disabled = true;
  const queue = links.map((l) => l.url);
  let done = 0;
  const worker = async () => {
    while (queue.length) {
      const url = queue.shift();
      button.textContent = "Checking " + ++done + "/" + links.length;
      try {
        await checkLink(url);
      } catch (err) {
        /* keep going */
      }
      renderLinks();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  button.textContent = "Check all";
  button.disabled = false;
}

function exportCsv() {
  const checks = getChecks();
  const rows = [["url", "last_submitted", "submissions", "http_status", "canonical_ok", "noindex", "google_verdict", "google_coverage", "checked_at"]];
  for (const link of buildLinkIndex()) {
    const check = checks[link.url] || {};
    const google = check.google || {};
    rows.push([
      link.url,
      link.last,
      link.count,
      check.status ?? "",
      check.canonicalOk ?? "",
      check.noindex ?? "",
      google.verdict ?? (google.configured === false ? "not_connected" : ""),
      google.coverageState ?? "",
      check.at || "",
    ]);
  }
  const csv = rows.map((row) => row.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "index-my-link.csv";
  a.click();
  URL.revokeObjectURL(url);
}

async function loadSitemap() {
  const btn = $("loadSitemap");
  btn.disabled = true;
  btn.textContent = "Loading…";
  try {
    const data = await api("/api/sitemap");
    state.sitemap = data.urls;
    $("sitemapInfo").textContent = data.count + " URLs in sitemap.xml";
    $("sitemapFilters").classList.remove("hidden");
    $("sitemapWrap").classList.remove("hidden");
    $("sitemapActions").classList.remove("hidden");
    renderSitemap();
  } catch (err) {
    $("sitemapInfo").textContent = "Could not load: " + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Reload sitemap.xml";
  }
}

function renderSitemap() {
  const body = $("sitemapBody");
  const rows = state.sitemap.filter((row) => {
    if (state.filter && !row.url.toLowerCase().includes(state.filter)) return false;
    if (state.onlyUnsubmitted && state.lastSubmitted[row.url]) return false;
    return true;
  });
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="5" class="muted">No URLs match this filter.</td></tr>';
    updateSelectedCount();
    return;
  }
  body.innerHTML = rows
    .map((row) => {
      const last = state.lastSubmitted[row.url];
      return (
        "<tr>" +
        '<td class="col-check"><input type="checkbox" data-url="' + escapeHtml(row.url) + '"' +
        (state.selected.has(row.url) ? " checked" : "") + "></td>" +
        '<td class="url">' + escapeHtml(row.url.replace("https://" + HOST, "")) + "</td>" +
        '<td class="muted">' + (row.lastmod || "—") + "</td>" +
        '<td>' + (last ? '<span class="tag ok">' + fmtTime(last.at) + "</span>" : '<span class="tag">never</span>') + "</td>" +
        '<td><button class="ghost inspect" data-url="' + escapeHtml(row.url) + '" type="button">Inspect</button></td>' +
        "</tr>"
      );
    })
    .join("");
  updateSelectedCount();
}

function updateSelectedCount() {
  $("selectedCount").textContent = state.selected.size === 0 ? "Tick a row first" : state.selected.size + " selected";
  $("submitSelected").disabled = state.selected.size === 0;
  $("pushSelected").disabled = state.selected.size === 0;
}

function applySitemapFilter() {
  state.filter = $("sitemapFilter").value.trim().toLowerCase();
  state.onlyUnsubmitted = $("onlyUnsubmitted").checked;
  renderSitemap();
}

function getSnapshot() {
  try {
    const snap = JSON.parse(localStorage.getItem(SNAPSHOT_KEY));
    return snap && snap.urls && typeof snap.urls === "object" ? snap : null;
  } catch {
    return null;
  }
}

function saveSnapshot(at, urls) {
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ at, urls }));
  } catch {
    localStorage.removeItem(SNAPSHOT_KEY);
  }
}

function renderBaselineInfo() {
  const snap = getSnapshot();
  $("baselineInfo").textContent = snap
    ? "Snapshot: " + fmtTime(snap.at) + " · " + Object.keys(snap.urls).length + " URLs · saved in this browser"
    : "No snapshot saved in this browser yet — the first scan only records the current state.";
}

function requestIndexingUrl(url, property) {
  const prop = property || state.property || "https://gift-ora.online/";
  return (
    "https://search.google.com/search-console/inspect?resource_id=" +
    encodeURIComponent(prop) +
    "&id=" +
    encodeURIComponent(url)
  );
}

// Search Console's Request indexing quota is about 10–12 URLs a day. Track
// requests in this browser so the console can show the remaining budget
// instead of letting a batch silently fail.
const REQUEST_KEY = "iml.requests.v1";

function pacificDay() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

function requestLog() {
  try {
    const log = JSON.parse(localStorage.getItem(REQUEST_KEY)) || {};
    if (log.day !== pacificDay()) return { day: pacificDay(), urls: {} };
    return { day: log.day, urls: log.urls || {} };
  } catch {
    return { day: pacificDay(), urls: {} };
  }
}

function requestsToday() {
  return Object.keys(requestLog().urls).length;
}

function recordRequest(url) {
  const log = requestLog();
  log.urls[url] = new Date().toISOString();
  localStorage.setItem(REQUEST_KEY, JSON.stringify(log));
}

function googleSearchUrl(url) {
  return "https://www.google.com/search?q=" + encodeURIComponent(url);
}

function pagespeedUrl(url) {
  return "https://pagespeed.web.dev/analysis?url=" + encodeURIComponent(url) + "&form_factor=mobile";
}

function richResultsUrl(url) {
  return "https://search.google.com/test/rich-results?url=" + encodeURIComponent(url);
}

function enableIndexingApiUrl(text) {
  const match = String(text || "").match(
    /https:\/\/console\.developers\.google\.com\/apis\/api\/indexing\.googleapis\.com\/overview\?project=\d+/
  );
  return match ? match[0] : null;
}

function updateRow(url, label, cls, detail, withRequest) {
  return (
    "<tr>" +
    '<td class="url">' + escapeHtml(url.replace("https://" + HOST, "") || "/") + "</td>" +
    '<td><span class="tag ' + cls + '">' + label + "</span></td>" +
    '<td class="muted">' + escapeHtml(detail || "—") + "</td>" +
    '<td class="row-actions">' +
    (withRequest === false
      ? ""
      : '<a class="ghost link-request" data-url="' + escapeHtml(url) + '" title="Opens Search Console with this URL filled in — click Request indexing there" href="' +
        escapeHtml(requestIndexingUrl(url)) + '" target="_blank" rel="noopener">Request indexing</a>') +
    "</td></tr>"
  );
}

async function scanUpdates() {
  const btn = $("scanUpdates");
  const deep = $("deepScan").checked;
  btn.disabled = true;
  btn.textContent = deep ? "Deep scanning…" : "Scanning…";
  $("updatesInfo").textContent = deep ? "Fetching every page from the live site…" : "Reading sitemap.xml…";
  try {
    const snap = getSnapshot();
    const r = await api("/api/updates", { deep, baseline: snap ? snap.urls : null });
    state.updates = r;
    if (r.first) {
      saveSnapshot(r.at, r.snapshot);
      renderBaselineInfo();
    }
    renderUpdates(r.first);
    $("updatesInfo").textContent =
      r.sitemapCount + " URLs in sitemap.xml" +
      (r.deep ? " · hashed " + r.hashed : "") +
      (r.timedOut ? " · deep scan hit the time limit, the rest used lastmod" : "") +
      (r.truncated ? " · deep hashing covers the first 600 URLs" : "");
  } catch (err) {
    $("updatesInfo").textContent = "Scan failed: " + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Scan for updates";
  }
}

function renderUpdates(first) {
  const r = state.updates;
  const summary = $("updatesSummary");
  const wrap = $("updatesWrap");
  const actions = $("updatesActions");
  if (!r) {
    summary.classList.add("hidden");
    wrap.classList.add("hidden");
    actions.classList.add("hidden");
    return;
  }
  if (first) {
    summary.className = "result good";
    summary.innerHTML =
      "<h3>Snapshot saved</h3><p class='muted' style='margin:0'>Baseline recorded " + r.sitemapCount +
      " URLs on " + fmtTime(r.at) + ". The next scan shows what changed since now.</p>";
    summary.classList.remove("hidden");
    wrap.classList.add("hidden");
    actions.classList.add("hidden");
    return;
  }

  const pending = [...r.created, ...r.changed];
  const clean = !pending.length && !r.removed.length;
  summary.className = "result " + (clean ? "good" : "bad");
  summary.innerHTML =
    "<h3>" + (clean ? "No changes since the last scan" : pending.length + " new or changed · " + r.removed.length + " removed") + "</h3>" +
    '<div class="chips">' +
    '<span class="tag ok">' + r.created.length + " new</span>" +
    '<span class="tag warn">' + r.changed.length + " changed</span>" +
    '<span class="tag">' + r.unchanged.length + " unchanged</span>" +
    (r.removed.length ? '<span class="tag bad">' + r.removed.length + " removed</span>" : "") +
    '<span class="tag">' + r.sitemapCount + " in sitemap</span>" +
    (r.deep ? '<span class="tag ok">' + r.hashed + " hashed</span>" : "") +
    "</div>" +
    (r.timedOut ? "<p class='muted' style='margin:10px 0 0'>The deep scan hit its time limit — remaining URLs were compared by lastmod.</p>" : "") +
    (r.truncated ? "<p class='muted' style='margin:10px 0 0'>Deep hashing covered the first 600 sitemap URLs.</p>" : "");
  summary.classList.remove("hidden");

  if (clean) {
    wrap.classList.add("hidden");
    actions.classList.add("hidden");
    return;
  }

  const rows = [];
  for (const item of r.created) rows.push(updateRow(item.url, "new", "ok", item.lastmod));
  for (const item of r.changed) {
    rows.push(
      updateRow(
        item.url,
        "changed",
        "warn",
        item.wasLastmod && item.wasLastmod !== item.lastmod ? item.lastmod + " · was " + item.wasLastmod : item.lastmod
      )
    );
  }
  for (const item of r.removed) rows.push(updateRow(item.url, "removed", "bad", item.lastmod || "—", false));
  $("updatesBody").innerHTML = rows.join("");
  wrap.classList.remove("hidden");
  actions.classList.toggle("hidden", !pending.length);
  $("submitUpdates").disabled = !pending.length;
  $("updatesCount").textContent = pending.length
    ? pending.length + " URL" + (pending.length === 1 ? "" : "s") + " — preflight runs before anything is sent"
    : "Only removals — nothing to submit";
}

async function submitUpdates() {
  const r = state.updates;
  if (!r) return;
  const pending = [...r.created, ...r.changed];
  if (!pending.length) return;
  const result = await doSubmit(
    pending.map((item) => item.url),
    "updatesSummary",
    $("submitUpdates"),
    { preflight: true }
  );
  if (!result) return;
  const blocked = result.validation ? result.validation.blocked : [];
  const allSent = result.ok && !blocked.length;
  if (allSent) saveSnapshot(r.at, r.snapshot);
  renderBaselineInfo();
  $("updatesWrap").classList.add("hidden");
  $("updatesActions").classList.add("hidden");
  $("updatesInfo").textContent = allSent
    ? "Snapshot advanced — the next scan starts from now."
    : "Some URLs were held back or failed — fix them, then scan again. The snapshot was not advanced.";
}

async function markSeen() {
  const btn = $("saveBaseline");
  btn.disabled = true;
  btn.textContent = "Saving…";
  try {
    const snap = getSnapshot();
    const deep = $("deepScan").checked;
    const r = await api("/api/updates", { deep, baseline: snap ? snap.urls : null });
    saveSnapshot(r.at, r.snapshot);
    state.updates = null;
    renderBaselineInfo();
    renderUpdates(false);
    $("updatesInfo").textContent = "Snapshot re-saved with " + r.sitemapCount + " URLs — everything before now counts as seen.";
  } catch (err) {
    $("updatesInfo").textContent = "Could not save the snapshot: " + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Mark current site as seen";
  }
}

async function inspect(url) {
  const el = $("sitemapResult");
  el.className = "result";
  el.innerHTML = "<h3>Inspecting…</h3><div class='row'><span>" + escapeHtml(url) + "</span></div>";
  el.classList.remove("hidden");
  try {
    const [r, google] = await Promise.all([
      api("/api/check", { url }),
      api("/api/google", { url }).catch((err) => ({ configured: false, error: err.message })),
    ]);
    if (google && google.site) state.property = google.site;
    if (google && Array.isArray(google.properties) && google.properties.length) state.properties = google.properties;

    if (!r.status) {
      el.className = "result bad";
      el.innerHTML = "<h3>Fetch failed</h3><div class='row'><span>" + escapeHtml(r.error || "unknown error") + "</span></div>";
      return;
    }
    const flags = [];
    flags.push(row("HTTP status", String(r.status), r.status === 200 ? "status-ok" : "status-bad"));
    if (r.location) flags.push(row("Redirects to", r.location, "status-warn"));
    flags.push(row("Our fetch (Googlebot user-agent)", r.status === 200 ? "page served directly" : "no", r.status === 200 ? "status-ok" : "status-warn"));
    if (r.status === 200) {
      flags.push(row("Self-canonical", r.canonicalOk ? "yes" : "no — " + (r.canonical || "missing"), r.canonicalOk ? "status-ok" : "status-bad"));
      flags.push(row("Noindex", r.noindex ? "present — will not rank" : "none", r.noindex ? "status-bad" : "status-ok"));
      if (r.title) flags.push(row("Title", r.title, ""));
    }

    let googleHtml = "";
    if (!google || google.configured === false) {
      googleHtml = '<p class="muted" style="margin:10px 0 0">Search Console is not connected, so the live index status is unavailable.</p>';
    } else if (google.error) {
      googleHtml = '<p class="muted" style="margin:10px 0 0">Search Console: ' + escapeHtml(google.error) + "</p>";
    } else {
      const d = google.diagnosis || {};
      const cls = google.verdict === "PASS" ? "status-ok" : google.verdict === "FAIL" ? "status-bad" : "status-warn";
      googleHtml =
        '<div class="row"><span>Google index status</span><span class="' + cls + '">' +
        escapeHtml(google.coverageState || google.verdict || "unknown") + "</span></div>" +
        (d.summary
          ? '<p class="muted" style="margin:8px 0 0"><strong>' + escapeHtml(d.summary) + "</strong> " + escapeHtml(d.why || "") + "</p>"
          : "") +
        (d.actions && d.actions.length
          ? '<ul class="blocked-list">' + d.actions.map((a) => "<li>" + escapeHtml(a) + "</li>").join("") + "</ul>"
          : "");
    }

    const good = r.status === 200 && r.canonicalOk && !r.noindex;
    const otherProperty = state.properties.find((p) => p !== state.property);
    el.className = "result " + (good ? "good" : "bad");
    el.innerHTML =
      "<h3>" + (good ? "Indexable" : "Not indexable") + "</h3>" +
      "<p class='muted' style='margin:0 0 10px'>" + escapeHtml(url) + "</p>" +
      flags.join("") +
      googleHtml +
      '<div class="actions">' +
      '<a class="cta primary link-request" data-url="' + escapeHtml(url) + '" href="' + escapeHtml(requestIndexingUrl(url)) + '" target="_blank" rel="noopener">Request indexing</a>' +
      '<button class="cta quick-index" data-url="' + escapeHtml(url) + '" type="button">Index now (all engines)</button>' +
      '<a class="ghost" href="' + escapeHtml(url) + '" target="_blank" rel="noopener">Open page</a>' +
      '<a class="ghost" href="' + escapeHtml(googleSearchUrl(url)) + '" target="_blank" rel="noopener">Search Google</a>' +
      '<a class="ghost" href="' + escapeHtml(pagespeedUrl(url)) + '" target="_blank" rel="noopener">PageSpeed (mobile)</a>' +
      '<a class="ghost" href="' + escapeHtml(richResultsUrl(url)) + '" target="_blank" rel="noopener">Rich Results Test</a>' +
      "</div>" +
      '<p class="muted" style="margin:10px 0 0">Request indexing opens Search Console with this URL filled in · ' +
      requestsToday() + " of about 10 used today. On mobile Chrome, Search Console may ask for a desktop browser — the link still carries the URL.</p>" +
      (otherProperty
        ? '<p class="muted" style="margin:6px 0 0">Property: ' + escapeHtml(state.property) + ' · <a href="' +
          escapeHtml(requestIndexingUrl(url, otherProperty)) + '" target="_blank" rel="noopener">try ' + escapeHtml(otherProperty) + "</a></p>"
        : "");
  } catch (err) {
    el.className = "result bad";
    el.innerHTML = "<h3>Inspect failed</h3><div class='row'><span>" + escapeHtml(err.message) + "</span></div>";
  }
}

async function quickIndex(url, button) {
  const el = $("sitemapResult");
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Indexing…";
  el.className = "result";
  el.innerHTML = "<h3>Indexing…</h3><div class='row'><span>" + escapeHtml(url) + "</span></div>";
  el.classList.remove("hidden");
  try {
    const r = await api("/api/index-now", { url });
    const ok = r.ok;
    const enableUrl = (r.steps || []).map((s) => enableIndexingApiUrl(s.detail)).find(Boolean);
    el.className = "result " + (ok ? "good" : "bad");
    el.innerHTML =
      "<h3>" + (ok ? "Sent to every engine that accepts a push" : "Some engines rejected the push") + "</h3>" +
      "<p class='muted' style='margin:0 0 10px'>" + escapeHtml(url) + "</p>" +
      '<div class="row"><span>Preflight</span><span class="' + (r.indexable ? "status-ok" : "status-bad") + '">' +
      (r.indexable ? "indexable" : escapeHtml((r.preflight && r.preflight.reason) || "not indexable")) + "</span></div>" +
      (r.steps || []).map((s) =>
        '<div class="row"><span>' + escapeHtml(s.step) + '</span><span class="' + (s.ok ? "status-ok" : "status-bad") + '">' +
        escapeHtml(s.detail) + "</span></div>"
      ).join("") +
      '<p class="muted" style="margin:10px 0 0">' + escapeHtml(r.note || "") + "</p>" +
      '<div class="actions">' +
      '<a class="cta primary link-request" data-url="' + escapeHtml(url) + '" href="' + escapeHtml(requestIndexingUrl(url)) + '" target="_blank" rel="noopener">Request indexing in Search Console</a>' +
      (enableUrl
        ? '<a class="cta" href="' + escapeHtml(enableUrl) + '" target="_blank" rel="noopener">Enable Indexing API in Google Cloud</a>'
        : "") +
      "</div>";
  } catch (err) {
    el.className = "result bad";
    el.innerHTML = "<h3>Index now failed</h3><div class='row'><span>" + escapeHtml(err.message) + "</span></div>";
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

function row(label, value, cls) {
  return '<div class="row"><span>' + label + '</span><span class="' + (cls || "") + '">' + escapeHtml(value) + "</span></div>";
}

document.addEventListener("click", (e) => {
  const tab = e.target.closest(".tab");
  if (tab) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-" + tab.dataset.tab));
    if (tab.dataset.tab === "links") renderLinks();
    if (tab.dataset.tab === "updates") renderBaselineInfo();
    return;
  }
  const requestLink = e.target.closest(".link-request");
  if (requestLink) {
    recordRequest(requestLink.dataset.url);
    const summary = $("linksSummary");
    if (summary) summary.textContent = summary.textContent.replace(/\d+\/10 requested today/, requestsToday() + "/10 requested today");
    return;
  }
  const quickBtn = e.target.closest(".quick-index");
  if (quickBtn) {
    quickIndex(quickBtn.dataset.url, quickBtn);
    return;
  }
  const diagnoseBtn = e.target.closest(".link-diagnose");
  if (diagnoseBtn) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === "sitemap"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === "panel-sitemap"));
    inspect(diagnoseBtn.dataset.url);
    return;
  }
  const linkCheckBtn = e.target.closest(".link-check");
  if (linkCheckBtn) {
    doLinkCheck(linkCheckBtn);
    return;
  }
  const pushBtn = e.target.closest(".link-push");
  if (pushBtn) {
    pushToGoogle([pushBtn.dataset.url], pushBtn);
    return;
  }
  const inspectBtn = e.target.closest(".inspect");
  if (inspectBtn) {
    inspect(inspectBtn.dataset.url);
    return;
  }
});

document.addEventListener("change", (e) => {
  const box = e.target.closest("#sitemapBody input[type=checkbox]");
  if (box) {
    if (box.checked) state.selected.add(box.dataset.url);
    else state.selected.delete(box.dataset.url);
    updateSelectedCount();
  }
});

$("urlBox").addEventListener("input", updateCount);
$("submitBtn").addEventListener("click", submitFromBox);
$("clearBtn").addEventListener("click", () => {
  $("urlBox").value = "";
  updateCount();
  $("submitResult").classList.add("hidden");
});
$("loadSitemap").addEventListener("click", loadSitemap);
$("sitemapFilter").addEventListener("input", applySitemapFilter);
$("onlyUnsubmitted").addEventListener("change", applySitemapFilter);
$("selectAll").addEventListener("click", () => {
  const visible = [...$("sitemapBody").querySelectorAll("input[type=checkbox]")];
  const allOn = visible.every((b) => b.checked);
  visible.forEach((b) => {
    b.checked = !allOn;
    if (b.checked) state.selected.add(b.dataset.url);
    else state.selected.delete(b.dataset.url);
  });
  updateSelectedCount();
});
$("submitSelected").addEventListener("click", () => {
  const urls = [...state.selected];
  if (!urls.length) return;
  doSubmit(urls, "sitemapResult", $("submitSelected")).then(() => {
    state.selected.clear();
    renderSitemap();
  });
});
$("pushSelected").addEventListener("click", () => {
  const urls = [...state.selected];
  if (!urls.length) return;
  pushToGoogle(urls, $("pushSelected"), "sitemapResult").then(() => {
    state.selected.clear();
    renderSitemap();
  });
});
$("refreshHistory").addEventListener("click", loadHistory);
$("checkAllBtn").addEventListener("click", checkAllLinks);
$("exportBtn").addEventListener("click", exportCsv);
$("pushAllBtn").addEventListener("click", pushAllLinks);
$("keyPill").addEventListener("click", openKeyModal);
$("gsmBtn").addEventListener("click", checkGoogleSitemaps);
$("gsmSubmitBtn").addEventListener("click", resubmitGoogleSitemaps);
$("scanUpdates").addEventListener("click", scanUpdates);
$("saveBaseline").addEventListener("click", markSeen);
$("submitUpdates").addEventListener("click", submitUpdates);
$("googleCard").addEventListener("click", () => {
  const collapsed = $("googleHelp").classList.toggle("hidden");
  $("googleCard").setAttribute("aria-expanded", String(!collapsed));
});
$("saveKey").addEventListener("click", saveKey);
$("cancelKey").addEventListener("click", closeKeyModal);
$("keyInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") saveKey();
});

async function checkHealth() {
  const el = $("serverStatus");
  try {
    const r = await api("/api/health");
    const at = r.now ? new Date(r.now).toLocaleTimeString() : "";
    el.textContent = "Server awake · build " + (r.commit ? r.commit.slice(0, 7) : "local") + (at ? " · " + at : "");
    el.classList.add("good");
    el.classList.remove("bad");
  } catch (err) {
    el.textContent = "Server unreachable — reload to retry.";
    el.classList.add("bad");
    el.classList.remove("good");
  }
}

(async function init() {
  updateCount();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  try {
    const s = await refreshKey();
    if (!s.hasKey) openKeyModal();
  } catch (err) {
    const pill = $("keyPill");
    pill.textContent = "Server unreachable — reload to retry";
    pill.className = "pill bad";
  }
  loadHistory();
  renderLinks();
  renderBaselineInfo();
  checkHealth();
  refreshIndexing();
})();
