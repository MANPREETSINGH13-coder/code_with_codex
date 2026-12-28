# CareFlow Live Scheduling

Local-first hospital appointment and queue management. Built for Node.js 24+, SQLite and a responsive browser interface.

## Run on Windows

Open PowerShell in this folder and run

~~~powershell
npm start
~~~

Open [CareFlow](http://127.0.0.1:3100/). The local demo offers patient, doctor, reception, hospital admin and network admin accounts. No demo passwords are needed. Sample availability is generated in India Standard Time.

For a fresh checkout, run `npm ci` before `npm start`. Run `npm test` to verify the application. Set `PORT` to change the local port.

## Workflows

| Role | Available actions |
| --- | --- |
| Patient | Register, find slots, request, reschedule, cancel and check in on the visit day |
| Doctor | Create or close availability, approve or reject requests, start and complete visits |
| Reception | Book for registered patients, check in, register walk-ins and call queue tokens |
| Hospital admin | Manage hospital staff and doctor availability, booking and reception workflows |
| Network admin | Create hospitals and their first hospital admins |

Changes appear through authenticated server-sent events. Each hospital has daily queue tokens. Bookings reserve a slot immediately, prevent overlapping patient bookings and require doctor approval. Rescheduling resets approval. Reminders are generated 15 minutes before an approved visit, with a five-second background polling interval.

## Phone alerts

In **Settings**, select **Enable push alerts** on a supported browser and grant notification permission. Browser push is delivered through a service worker. On iPhone, install the app to the Home Screen and enable alerts from the installed app. The device must be able to reach the server over HTTPS. A phone cannot reach the laptop through its own 127.0.0.1 address.

Local demo mode generates a server-side VAPID key in the ignored `data` directory. Production requires your own persistent VAPID configuration through `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a valid mailto contact or HTTPS URL). The `npm run vapid:keys` command generates a key pair. Keep private keys in a server secret store. Push messages deliberately contain no patient details. Browser delivery depends on permission, device support, network and the push provider. SMS and native phone apps are outside this release.

## Secure deployment configuration

Use a separate database and an HTTPS reverse proxy. Set `CAREFLOW_PUBLIC_ORIGIN` to the exact HTTPS origin without a trailing slash. The proxy must preserve the public Host header. Set `CAREFLOW_DB_PATH` to the database location and configure the VAPID variables above. Demo sign-in is disabled with a public origin or `NODE_ENV=production`. A database containing demo accounts is rejected in this mode.

For the initial network administrator, set `CAREFLOW_BOOTSTRAP_EMAIL`, `CAREFLOW_BOOTSTRAP_PASSWORD` (12–128 characters) and optionally `CAREFLOW_BOOTSTRAP_NAME` in the server environment before the first start. Existing accounts are never overwritten. Remove the bootstrap password from the environment after setup. Keep credentials out of source control.

The local data directory contains the SQLite database and local push private key. Exclude it from sharing and backups without encryption. Configure filesystem access, encrypted backups and retention before handling real data.

## Validation and limitations

Automated tests cover authorization, hospital isolation, slot overlap, booking, approval, rescheduling, queue transitions, reminders, push job handling, HTTP security and dashboard rendering. A seeded test runs 100 booking sequences. Push tests use a mock sender and do not prove delivery to a physical phone.

This is a scheduling prototype. It does not store clinical notes or provide diagnosis, prescriptions, billing or emergency triage. Before using real patient information, complete a security and privacy review, arrange applicable regulatory compliance, add operational monitoring and backups, and validate actual phone delivery. The server is designed for one process. Distributed deployment and multi-region queue coordination are not implemented.
