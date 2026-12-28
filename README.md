# Code with Codex projects

## CareFlow Live Scheduling

Hospital appointment and live queue prototype for patients, doctors, reception, hospital admins and network admins.

- [Open the CareFlow project](careflow-live-scheduling/)
- [CareFlow setup, roles and phone alerts](careflow-live-scheduling/README.md)
- Run `npm ci` and `npm start` inside `careflow-live-scheduling`. The local demo opens at `http://127.0.0.1:3100`.
- Validate it with `npm test`.

CareFlow uses Node.js 24+, SQLite and an installable responsive web app. Demo accounts contain sample information. Push delivery to an actual phone requires HTTPS, device permission and a reachable host.

## SaaS News Radar

Two-hour software news collection, ranking, story deduplication and digest project.

- [Open SaaS News Radar](.)
- [News Radar setup and configuration](README-radar.md)

Start News Radar with `npm start` from the repository root. Its local dashboard uses port 3000.

Each project keeps its own dependencies, database and README. Keep local `.env`, database files, and generated credentials out of Git.
