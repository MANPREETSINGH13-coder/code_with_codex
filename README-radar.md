# SaaS News Radar

Local software news dashboard with a two-hour scheduler, relevance ranking, duplicate story detection, AI and local NLP summaries, and optional Gmail digests.

## Start

Requires Node.js 24 or newer. From this folder run

~~~powershell
npm ci
npm start
~~~

Open [News Radar](http://127.0.0.1:3000/). The scheduler runs while Node.js and the laptop are awake. It saves the next due time in SQLite and runs once after a missed interval. Pause and resume controls are available in the dashboard.

## Summaries and email

The dashboard shows up to five relevant, unique stories from the last 24 hours, with direct publisher URLs. Claude is used when an Anthropic key is available and accepted. If it fails, a local extractive NLP algorithm ranks sentences using a weighted similarity graph. This is labeled **Local NLP summary**. It uses publisher excerpts and can include quoted wording. It does not generate new facts.

The **AI and Gmail credentials** panel accepts an Anthropic API key and a Gmail app password. Apply them locally, then select **Verify Gmail** to check SMTP authentication. Select **Send digest now** to send a real email. Credentials entered in the panel live only in the running server process and must be re-entered after restart. They are never returned by the API or saved to SQLite.

The recipient and sender are configured in the ignored local `.env` file. For Gmail, use an app password with 2-Step Verification enabled. See [Google's app password instructions](https://support.google.com/accounts/answer/185833). Never paste credentials into chat or commit them.

For unattended restarts, supply `ANTHROPIC_API_KEY` and `SMTP_PASS` through your local secret management or process environment. The server also reads `.env`. Other settings are `SMTP_HOST`, `SMTP_PORT` (465 or 587), `SMTP_USER`, `NEWS_EMAIL_FROM`, `NEWS_EMAIL_TO` and optional `ANTHROPIC_MODEL`. Set `NEWS_REQUIRE_CLAUDE=1` to prohibit local summaries in email.

Each scheduled cycle sends at most one digest. Delivery with uncertain SMTP outcome is not retried automatically to avoid duplicates. The dashboard reports blocked delivery when credentials or usable summaries are missing. Fewer than five eligible stories produces a shorter digest.

## Sources and ranking

Sources are SaaStr, GitHub Changelog, InfoQ, Cloudflare Blog and BleepingComputer. The collector accepts approved HTTPS publisher URLs and timezone-aware feed timestamps within 24 hours. Publisher timestamps are not independently verified on article pages. Ranking considers topic matches, title matches and age. Similar headlines are grouped using token overlap, with differing numeric versions kept separate. This heuristic can miss paraphrases or group similar headlines incorrectly.

## Verification

~~~powershell
npm test
npm run analyze
~~~

Tests cover collection, migrations, deduplication, ranking, AI validation, local NLP, email safeguards and simulated two-hour scheduler cycles. External AI and SMTP calls are mocked in automated tests. A simulated clock does not verify a full two-hour wall-clock run or actual inbox delivery.

## Local API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/ranked?limit=5 | Ranked stories and summary type |
| GET | /api/intelligence | Last analysis result |
| GET | /api/digest | Delivery configuration and last outcome |
| GET | /api/scheduler | Next due time and scheduler status |
| GET | /api/events | Live dashboard events |
| POST | /api/collect | Collect and analyze |
| POST | /api/analyze | Reanalyze existing articles |
| POST | /api/digest/send | Send a manual digest |
| POST | /api/digest/verify | Verify SMTP without sending |

Local POST requests require `X-News-Radar: 1`. The server binds to loopback. Do not expose it publicly without authentication and additional security controls. Run one server per database.
