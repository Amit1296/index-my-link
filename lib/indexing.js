const { getAccessToken, credentials, INDEXING_SCOPE } = require("./gsc");

const ENDPOINT = "https://indexing.googleapis.com/v3/urlNotifications:publish";
// Google's default project quota is 200 publish calls/day. Leave a little
// headroom so the last calls are not rejected mid-batch.
const DAILY_LIMIT = Math.max(1, Number(process.env.INDEXING_DAILY_LIMIT || 190));

function pacificDay() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

let day = "";
let used = 0;

function resetIfNeeded() {
  const today = pacificDay();
  if (today !== day) {
    day = today;
    used = 0;
  }
}

function quota() {
  resetIfNeeded();
  return {
    limit: DAILY_LIMIT,
    used,
    remaining: Math.max(0, DAILY_LIMIT - used),
    resets: "midnight Pacific",
  };
}

function hasBudget() {
  resetIfNeeded();
  return used < DAILY_LIMIT;
}

function record() {
  resetIfNeeded();
  used += 1;
}

async function publish(url, type = "URL_UPDATED") {
  if (!credentials()) {
    return { url, ok: false, error: "Google is not connected — set GSC_SERVICE_ACCOUNT in the Render environment." };
  }
  if (!hasBudget()) {
    return {
      url,
      ok: false,
      error: "Daily Indexing API budget reached (" + DAILY_LIMIT + "). It resets at midnight Pacific.",
    };
  }

  let token;
  try {
    token = await getAccessToken(INDEXING_SCOPE);
  } catch (err) {
    // A bad service account never reaches Google's Indexing API, so it must
    // not burn the daily budget.
    return { url, ok: false, error: err.message };
  }

  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ url, type }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => ({}));
    // Only a real publish (or an explicit quota rejection) counts against the
    // local budget; a disabled API or permission error should not burn it.
    if (res.ok || res.status === 429) record();

    if (!res.ok) {
      const message = (data.error && data.error.message) || "HTTP " + res.status;
      return { url, ok: false, status: res.status, error: message };
    }

    const meta = data.urlNotificationMetadata || {};
    const latest = meta.latestUpdate || meta.latestRemove || null;
    return {
      url,
      ok: true,
      status: res.status,
      type: (latest && latest.type) || type,
      notifyTime: (latest && latest.notifyTime) || null,
    };
  } catch (err) {
    // The request was sent; count it even if the response was lost.
    record();
    const error = err.name === "TimeoutError" ? "Google did not respond within 15 seconds" : err.message;
    return { url, ok: false, error };
  }
}

module.exports = { publish, quota, hasBudget, configured: () => !!credentials(), DAILY_LIMIT };
