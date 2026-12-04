# Index My Link

Submission console for **gift-ora.online**:

- IndexNow submission (Bing, Yandex, Naver, Seznam) with preflight checks
- Google Search Console URL Inspection and sitemap re-submission
- Google Indexing API push (`urlNotifications.publish`) with daily quota tracking
- Sitemap diffing and deep visible-text change scans
- Works on desktop Chrome and mobile Chrome

Live: <https://index-my-link.onrender.com>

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
