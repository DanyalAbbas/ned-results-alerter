# NED Result Alerter

A retro Windows 98-style single-window alert page for NEDUET undergraduate results.

Enter your email, pick your **year of study** and **discipline**, hit **Confirm**, and you'll be
emailed when NEDUET publishes that result on
[neduet.edu.pk/examination_results](https://www.neduet.edu.pk/examination_results).

![Form](docs/screenshot-form.png)

| Success state | Mobile (375 px) |
| --- | --- |
| ![Success](docs/screenshot-success.png) | ![Mobile](docs/screenshot-mobile.png) |

> **Status:** frontend and backend are implemented. The site is ready to deploy to **Netlify**
> (static frontend + Functions + Scheduled Function + Blobs) with **Resend** as the email sender
> (Zoho SMTP is only an optional backup). Deployment is waiting on Netlify auth and a Resend API key
> — see [Deploy to Netlify](#deploy-to-netlify).

---

## Preview locally

No build step for the frontend: it is plain static HTML/CSS/JS in `public/`.

```bash
cd "ned-results-alerter"
python3 -m http.server 8000 --directory public
# open http://localhost:8000
```

`public/js/config.js` is set to real mode (`DEMO_MODE: false`, `API_BASE: ""`), so a plain static
server will show an inline "Could not reach the notification server" error on submit. To click
through the UI without the backend, temporarily set `DEMO_MODE: true` in `public/js/config.js`
(demo subscriptions are stored in `localStorage` under `ned_demo_subscriptions`). Use `netlify dev`
to run the frontend and Functions together.

## What's in the window

- One desktop, one open window (decorative title-bar buttons + desktop icons, no extra tabs or links).
- Email input, Year select (First–Fifth Year), Discipline select (36 BSc/BE programmes in two
  optgroups), Confirm button, plus an off-screen honeypot field (`website`) for bots.
- Inline validation errors, "Please wait..." busy state, success panel with an OK button to reset.
- Live Pakistan Standard Time clock and a status bar.
- Responsive: stacks fields and hides decorative icons below 640 px / 920 px.

> **Note on "Year":** NEDUET's page only shows the **latest exam session** and lists study years
> as columns (First Year … Fifth Year). There is no exam-year archive or selector on their site, so
> the year select means **year of study**. The current session title (Fall Semester Examinations 2026)
> is stored in `public/js/disciplines.js` as `sessionTitle` and in the backend catalog.

## Project structure

```text
ned-results-alerter/
├── public/                         # published to Netlify CDN (publish = "public")
│   ├── index.html                  # single-window desktop markup
│   ├── css/style.css               # Win98 desktop/taskbar/window skin on top of 98.css
│   ├── js/
│   │   ├── config.js               # API_BASE + DEMO_MODE (currently real mode)
│   │   ├── disciplines.js          # generated from the live NED page (years, groups, disciplines)
│   │   └── app.js                  # select population, validation, submit, success flow
│   ├── vendor/98.css/              # 98.css v0.1.21 (MIT) + MS Sans Serif fonts + LICENSE
│   └── assets/icons/               # Pixelarticons SVGs (MIT) + LICENSE-pixelarticons.txt
├── netlify/functions/
│   ├── subscribe.mjs               # POST /api/subscribe  (validation, honeypot, dedupe, reactivate)
│   ├── unsubscribe.mjs             # GET/POST /api/unsubscribe (confirm page + one-click)
│   ├── check-results.mjs           # Scheduled Function: every 10 min (UTC)
│   └── lib/
│       ├── app.mjs                 # handlers + runCheck pipeline (injectable for tests)
│       ├── parser.mjs              # dependency-free HTML table parser for the undergrad table
│       ├── detect.mjs              # aliases, cell keys, snapshot seed/merge, pending deliveries
│       ├── store.mjs               # Netlify Blobs stores ("subscribers", "state")
│       ├── resend.mjs              # email HTML/text template + Resend API sender with retries
│       ├── tokens.mjs              # subscription id (sha256) + signed unsubscribe tokens
│       ├── config.mjs              # env configuration
│       └── catalog.mjs             # generated backend catalog (same data as disciplines.js)
├── scripts/sync_disciplines.py     # stdlib-only script regenerating both catalogs from NED
├── test/                           # node:test suite (33 tests) + real HTML fixture
├── docs/
│   ├── BACKEND.md                  # NED site research, detection design, architecture notes
│   └── screenshot-*.png
├── netlify.toml                    # publish = "public", functions dir, /api/* redirects
├── package.json                    # @netlify/blobs, npm test
└── .gitignore
```

## How the checking works

NEDUET publishes results only as links inside the `UNDERGRADUATE RESULTS` table on
`https://www.neduet.edu.pk/examination_results` (no API/RSS). The backend polls that page:

- **Every 10 minutes** a Netlify Scheduled Function fetches the page, parses the undergraduate table
  (36 disciplines × 5 year columns) and maps each link to a cell
  `sessionKey|disciplineId|yearId`.
- **First run** stores the current cells/links as the baseline snapshot and sends **no email**.
- **Later runs** merge the parse into the snapshot (saved **before** sending), then email each active
  subscriber whose cell exists for the current session and is not yet in their `notified` list.
- **At most one email per subscriber per result cell per session**: adding a second link (e.g. CGPA)
  to the same cell updates state but doesn't re-alert. A new semester has a new `sessionKey`, so its
  cells alert again.
- **Late subscribers** (signing up after a result is already on the page) are emailed on the next
  10-minute run. **Failed sends** stay pending and retry on the next run.
- **Failures** (network error, HTTP error, missing table/title/years, too few discipline rows) abort
  before touching the snapshot, so nothing is missed or re-sent.
- **Email** goes through Resend's HTTPS API (`POST https://api.resend.com/emails`) from
  `alerts@mail.danyalabbas.dev` with `spam@danyalabbas.dev` as Reply-To, plus `List-Unsubscribe` /
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers.
- **Unsubscribe links** show a confirmation page on GET (so email link scanners can't unsubscribe
  people) and deactivate on POST; RFC 8058 one-click POST is also supported.

Worked example and design details: **[docs/BACKEND.md](docs/BACKEND.md)** (§4).

## Refresh the discipline list

The discipline list was generated from the live page on **2026-12-17**
("UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)" — 15 BSc + 21 BE). NEDUET replaces the
table each semester and occasionally renames programmes, so regenerate both catalogs when needed:

```bash
python3 scripts/sync_disciplines.py                       # fetch live page, rewrite public/js + lib/catalog.mjs
python3 scripts/sync_disciplines.py --html saved.html     # or parse a saved snapshot
```

The script is standard-library-only, fails loudly if the undergraduate table is missing/empty, and
writes `public/js/disciplines.js` and `netlify/functions/lib/catalog.mjs` from the same parse. If a
programme is renamed, add the old normalized name to `DISCIPLINE_ALIASES` in
`netlify/functions/lib/detect.mjs` so existing subscribers keep getting alerts.

## API

```http
POST /api/subscribe
Content-Type: application/json

{ "email": "you@example.com", "year": "third-year", "discipline": "computer-science", "website": "" }
```

| Response | Meaning |
| --- | --- |
| `201 { "ok": true }` | Subscribed (or reactivated). Frontend shows "Setup complete — You will be notified!" |
| `201` when `website` is non-empty | Honeypot: silently accepted, nothing stored |
| `409 { "error": "..." }` | Already subscribed to that year + discipline; frontend shows "You're already on the list!" |
| `400 { "error": "..." }` | Invalid JSON/email/year/discipline; frontend shows the message inline |
| `500 { "error": "..." }` | Unexpected server error |

`GET /api/unsubscribe?token=...` shows the confirmation page; `POST /api/unsubscribe` with the token
in the form or query unsubscribes (browser form → HTML page, `List-Unsubscribe=One-Click` body →
JSON). Tokens without a valid HMAC signature return `400`.

## Tests

```bash
npm install
npm test
```

Runs 33 `node:test` tests (`test/parser.test.mjs`, `test/detect.test.mjs`, `test/app.test.mjs`,
`test/resend.test.mjs`) with in-memory stores and fake fetch/email senders — parser against the real
2026-12-17 fixture, alias/session rollover cases, subscribe/unsubscribe flows, seed → detect → retry
pipeline, failure handling, deadline handling, and Resend retries.

## Deploy to Netlify

Prerequisites: a Netlify account (`npx netlify-cli login` or `NETLIFY_AUTH_TOKEN`) and a Resend API
key with the sending domain/subdomain verified.

```bash
npx netlify-cli login                 # or: export NETLIFY_AUTH_TOKEN=...
npx netlify-cli init                  # first time: create & configure a new site
npx netlify-cli env:set --scope functions RESEND_API_KEY "re_..."
npx netlify-cli env:set --scope functions MAIL_FROM "NED Result Alerts <alerts@mail.danyalabbas.dev>"
npx netlify-cli env:set --scope functions REPLY_TO "spam@danyalabbas.dev"
npx netlify-cli env:set --scope functions UNSUB_SECRET "$(openssl rand -hex 32)"
npx netlify-cli deploy --prod --build
```

Before deploying, verify the `mail.danyalabbas.dev` subdomain in Resend (DNS records) so
`alerts@mail.danyalabbas.dev` can send; `spam@danyalabbas.dev` is only Reply-To / optional backup.
Scheduled functions run only on published production deploys; the first run seeds silently, and you
can trigger a run manually with **Run now** in the Netlify UI.

## Credits & licences

- [98.css](https://github.com/jdan/98.css) v0.1.21 — MIT — vendored in `public/vendor/98.css/`
  (including Pixelated MS Sans Serif fonts and `LICENSE`).
- [Pixelarticons](https://github.com/halfmage/pixelarticons) — MIT — small UI icons in
  `public/assets/icons/` (`LICENSE-pixelarticons.txt`). The desktop icons (Computer, Documents, Disk)
  and the check mark are hand-written inline pixel SVGs.
