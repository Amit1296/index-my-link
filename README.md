# Index My Link

Submission console for **gift-ora.online**:

- IndexNow submission (Bing, Yandex, Naver, Seznam) with preflight checks
- Google Search Console URL Inspection and sitemap re-submission
- Google Indexing API push (`urlNotifications.publish`) with daily quota tracking
- Plain-English diagnosis of Google coverage states (e.g. *Crawled - currently not indexed*)
- One-click "Index now": IndexNow + Google Indexing API + sitemap re-submit
- Sitemap diffing and deep visible-text change scans
- Works on desktop Chrome and mobile Chrome (installable as a PWA)

Live: <https://index-my-link.onrender.com>

## Why "Request indexing" is not an error

Search Console reports states such as `Crawled - currently not indexed`. That is
Google's quality decision, not a broken request: Google fetched the page, saw
`INDEXING_ALLOWED`, and still chose not to index it (usually because the page
looks thin, templated or too similar to other pages). The console now shows the
coverage state plus the specific fix for it.

Chrome and mobile Chrome share the same Google index — there is no separate
Chrome submission. If a URL is indexed it can appear in Google Search on
desktop, mobile Chrome and the Google app.

No API forces Google to index an ordinary shop page. The reliable levers are:
a fresh sitemap, Request indexing (about 10–12 URLs/day), internal links, and
genuinely unique page content.

## Run locally

```bash
npm start
# http://127.0.0.1:8123
```

## Deploy

Render auto-deploys every push to `main` from
<https://github.com/Amit1296/index-my-link>.

## Environment variables (Render)

| Variable | Purpose |
|---|---|
| `INDEXNOW_KEY` | 8–64 hex characters. Locks the key when set. |
| `GSC_SERVICE_ACCOUNT` | Raw JSON or base64 service-account file. Needs access to the Search Console property; **Owner** is required for the Indexing API. |
| `GSC_SITE` | Search Console property, default `sc-domain:gift-ora.online`. |
| `INDEXING_DAILY_LIMIT` | Optional local cap for Indexing API pushes, default `190`. |

## Uptime

Render's free plan suspends the service after ~15 minutes without traffic.
`.github/workflows/keep-warm.yml` pings `/api/health` every 5 minutes to keep it
awake and retries the cold start. The workflow is free on this public repo.

GitHub disables scheduled workflows after 60 days without repository activity.
If pings stop, open the Actions tab and re-enable **Keep Index My Link warm**.

For production-grade uptime, upgrade the Render service to a paid instance
(no sleeping) and/or point a free uptime monitor such as UptimeRobot at
`https://index-my-link.onrender.com/api/health`.

## Google indexing reality

Google has no API that forces instant indexing for ordinary pages. Its
Indexing API officially covers only `JobPosting` and `BroadcastEvent` pages;
shop pages are usually ignored. The app reports exactly what Google returns and
never claims a page was indexed when it was not.
