# Backend research & recommendations

Research date: **2026-12-17**. Scope: how NEDUET publishes results, which open-source UI codebases
fit, and how to run the alerter for **free** (Netlify / FastAPI Cloud). Email is sent through
**Resend** (primary, HTTPS API); Zoho `spam@danyalabbas.dev` is kept only as an optional backup path.

---

## 1. TL;DR

| | Recommendation |
| --- | --- |
| **Frontend** | 98.css v0.1.21 (MIT) + Pixelarticons (MIT), plain static HTML/CSS/JS — done, in this repo |
| **Backend (recommended)** | **Option A — Netlify all-in-one**: static site + `POST /api/subscribe` function + 10-minute Scheduled Function (poller) + Netlify Blobs |
| **Alternative** | **Option B — Netlify frontend + FastAPI Cloud (Python)** + external cron (Cloudflare Worker / GitHub Actions) + Turso or Neon |
| **Email (primary)** | **Resend** — free 3,000 emails/mo, 100/day, 3 domains; sent via HTTPS API from a verified subdomain (e.g. `mail.danyalabbas.dev`) |
| **Email (optional backup)** | Zoho SMTP from `spam@danyalabbas.dev` — only if Resend is unavailable and SMTP works on your Zoho plan |
| **Why Resend first** | HTTPS API works from any host (no outbound SMTP port issues on serverless), simple single `POST https://api.resend.com/emails`, and no dependency on Zoho free-plan SMTP eligibility |
| **Why A first** | One free vendor, zero extra accounts, built-in scheduler + storage, no cold-start uncertainty |

Everything below is research + a plan; **no backend code has been written yet**.

---

## 2. NEDUET website structure (what the poller must handle)

Source: <https://www.neduet.edu.pk/examination_results> (saved snapshot parsed on 2026-12-17).

| Property | Finding |
| --- | --- |
| Stack | Drupal 11, fully server-rendered HTML (no JS app, no JSON API — `/jsonapi` returns 404, `/rss.xml` has no results) |
| Page size | ~105 KB HTML; `Cache-Control: must-revalidate, no-cache, private`, **no ETag / Last-Modified** → must fetch and diff the full page each run |
| Tables | 9 result tables on the page; only the first — **`UNDERGRADUATE RESULTS (...)`** — matters. The other 8 are postgraduate/other categories and are ignored |
| Current undergrad title | `UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)` |
| Columns | `Discipline`, `First Year`, `Second Year`, `Third Year`, `Fourth Year`, `Fifth Year` |
| Groups | `BACHELOR OF SCIENCES` (15 rows) and `BACHELOR OF ENGINEERING` (21 rows) → **36 disciplines** |
| Result links | `<a>` around result images/files inside (discipline row × year column) cells, e.g. `examination_ace_e/...`. A single cell can contain several links (`View`, `CGPA`, `P1`, …) |
| Links on page | 10 current undergrad result links at snapshot time (186 `examination_ace_e` links across all tables) |
| History | **Only the latest semester table is shown.** Wayback snapshots (e.g. Summer 2025 vs Fall 2026) show the old table gets replaced; there is no archive, filter, or exam-year selector |
| Name drift | Discipline labels change between sessions. In 2025: `Construction Engg.` / `Urban Engg.`; in 2026: `Civil (Specialization in Construction Engg.)` / `Civil (Specialization in Urban Engg.)` |

**Consequence for the UI:** the "Year" select is **year of study** (First–Fifth Year), not exam year.
NED simply has no exam-year archive to pick from.

**Consequence for the poller:** we must poll the full page, isolate the first undergrad table, track
every result link keyed by `(discipline, year-of-study)`, and tolerate renamed disciplines across
semesters.

### Pattern of results appearing

The table is always present with all 36 disciplines × 5 year columns; a cell gets an image/link once
that result is published. New results therefore show up as **new links inside previously empty
cells** (and occasionally as edits to existing links). A new session replaces the whole table.

---

## 3. UI codebases researched

| Candidate | Verdict |
| --- | --- |
| **98.css** ([jdan/98.css](https://github.com/jdan/98.css), MIT, ~11.7k★, v0.1.21) | **Chosen.** Pure CSS, semantic HTML, authentic Win98 window/button/input/select/status-bar styles, bundled pixelated MS Sans Serif fonts. No JS, no build step; vendored locally (26 KB CSS + 4 font files) |
| XP.css / 7.css | Rejected — Luna/Aero era, wrong look for the Windows 98 reference |
| React95 | Rejected — React component library; overkill for a single form and adds a build step |
| winbox.js | Rejected — JS window manager for multiple draggable windows; we only need one static window |
| 98.js (Windows 98 clone) | Rejected — full desktop-OS clone; far too heavy |
| **Pixelarticons** ([halfmage/pixelarticons](https://github.com/halfmage/pixelarticons), MIT) | **Chosen** for small 24×24 UI icons (mail, calendar, clock, bell, etc.). Desktop icons (Computer, Documents, Disk) and the check mark are hand-written inline pixel SVGs |

Desktop skin, taskbar, Start button, tray clock, responsive rules and form layout are in
`css/style.css`; 98.css supplies the component chrome.

---

## 4. What the backend has to do

### 4.1 Poller logic

Implemented in `netlify/functions/lib/` (`parser.mjs`, `detect.mjs`, `app.mjs`):

1. Fetch the results page (15 s timeout, descriptive `User-Agent`). Node's `fetch` transparently
   handles gzip, so no manual decompression is needed.
2. Parse only the table whose first row contains `UNDERGRADUATE RESULTS` (case-insensitive) —
   the same logic as `scripts/sync_disciplines.py`, in `parser.mjs`.
3. For every data row: collect `(discipline, year-column, link-url, link-label)`.
   Canonicalise URLs (absolute, strip `#fragment`, percent-decode) and map each raw discipline
   label and year header to a **stable canonical id** (slug + normalised-label aliases, §4.3).
4. Build the **cells** and **links** for this parse. A cell is keyed
   `${sessionKey}|${disciplineId}|${yearId}` where `sessionKey = slugify(sessionTitle)`. A cell
   exists when at least one result link is present in that table cell; `url` is its first link.
5. Load snapshot state `{ sessionKey, cells, links, seededAt, lastCheckedAt }`.
6. **Seeding:** if no snapshot exists yet, store the current cells and links and **send nothing**.
7. **Merge + diff:** apply the parse to the snapshot:
   - brand-new cell (not in `state.cells`) → added, `lastSeenAt = now`;
   - new link in an existing cell (e.g. `CGPA` added next to `View`) → added to `state.links`,
     **no new cell**;
   - links/cells no longer on the page → kept forever (never re-alert if they reappear).
   Keep `sessionKey`-keyed cells forever so a new semester creates fresh cells while old sessions
   remain recorded.
8. **Persist the updated snapshot before sending any email**, so a crash mid-batch does not lose
   the new cells (and failed sends stay pending).
9. **Deliver:** for every active subscriber compute the cell key for the current session
   (`state.sessionKey|discipline|year`). If that cell exists in `state.cells` and the key is not in
   `sub.notified`, send the alert via Resend. On success append the cell key to `sub.notified`
   immediately; on failure leave it pending for the next run. Because delivery is driven by
   `state.cells`, this also automatically covers **late subscribers** (they get the alert on the
   next run, within 10 minutes) and **retries** of failed sends.

### Worked example — how "a result was announced" is actually detected

At snapshot time (2026-12-17) the undergrad table has 36 disciplines × 5 year columns, but only 9
cells contain links (10 links total — Physics / Fourth Year has two). Simplified view:

```text
Discipline            First Year   Second Year   Third Year   Fourth Year   Fifth Year
Computer Science      —            —             —            —             —
Physics               —            —             —            [View] [View] —
Electrical Engg.      —            —             —            —             —
```

After the first poll (seed), the stored snapshot contains those cells and link URLs, and **no
email is sent**. Next run, 10 minutes later:

1. The function fetches the page again (it is server-rendered Drupal HTML, so no browser/JS needed)
   and parses the undergrad table with the same logic as `scripts/sync_disciplines.py`.
2. It produces `current.cells` (keyed `undergraduate-results-fall-semester-examinations-2026|<discipline>|<year>`)
   and `current.links` (canonical URL → cell info).
3. It merges the parse into the stored snapshot and saves it **before sending**:
   - new URL in a cell that already exists → recorded, no new cell, no alert;
   - new cell (e.g. a `View` link just added under **Physics / Third Year**) → new cell key
     `undergraduate-results-fall-semester-examinations-2026|physics|third-year`.
   - missing links are kept in state forever; temporary removals never re-alert.
4. For each active subscriber, the pending check looks up
   `state.cells["undergraduate-results-fall-semester-examinations-2026|" + discipline + "|" + year]`.
   The Physics / Third Year cell exists and `physics|third-year` subscriber does not yet have that
   cell key in `notified` → send one email via Resend.
5. On each successful send, append the cell key to that subscriber's `notified` list right away.
6. If NEDUET later adds a `CGPA` link to that same Physics / Third Year cell, the link is new but
   the cell already exists and the cell key is in `notified` → snapshot updates, **no second email**.
7. Next semester the title changes (e.g. `…SPRING SEMESTER EXAMINATIONS 2027`), so `sessionKey`
   and every cell key change. When the new session's Physics / Third Year cell appears, subscribers
   for it are alerted once for the new session; old-session cells remain in state and don't collide.
8. A subscriber who signs up **after** a result is already on the page has no `notified` entry for
   the cell, so the next run emails them the link (within 10 minutes). The seed run itself never
   sends anything.

If the fetch fails/times out/returns non-2xx, or parsing fails (table/title/year columns missing,
fewer than 5 discipline rows), the run exits **without changing the snapshot**, so nothing is
missed or re-sent. The same cycle repeats every 10 minutes, forever — that is the "checking".

### 4.2 Guards & failure handling

- **Missing table / missing title / no years / < 5 discipline rows / fetch error / timeout:** log,
  abort, leave the snapshot untouched; the failure is recorded in the separate `last_run` blob.
- **0 links:** *not* an error — it just means no undergraduate results are published right now
  (e.g. between semesters); state updates with zero new cells and no emails are sent.
- **Unknown discipline/year label with a link:** kept out of cells and reported as `unknownLinks`
  in the run summary + logs; add an alias (§4.3) if NEDUET renames a programme.
- **Title-only change:** `sessionKey` changes, but no cell exists for the new session yet → no email
  until a result link appears under it.
- **Multiple links in one cell:** one email per subscriber per `(session, discipline, year)` cell.
  Adding `CGPA` / `P1` etc. later updates `state.links` but does not re-alert, because the cell key
  is already in the subscriber's `notified` list.
- **Email send fails:** the snapshot is already saved, the subscriber is not marked notified, and
  the send is retried on the next run. One bad address does not stop the batch.
- **Netlify 30 s limit:** sends are sequential with a 550 ms gap; the loop stops starting new sends
  once 25 s (`MAX_RUN_MS`) is reached. Remaining pending subscribers are picked up next run.
- **Repeated failures:** check Netlify function logs / the `last_run` blob in the `state` store.
- **Polling interval:** every 10 minutes is plenty (NEDUET has no real-time feed; results appear
  during working hours). 15 minutes saves credits if needed.

### 4.3 Discipline aliases across semesters

Display labels drift; the frontend submits slugs derived from current labels. Keep a **stable
canonical id** per programme in backend code, and resolve raw NED labels to it:

1. Normalise (`normalizeKey` in `detect.mjs`): lower-case, `&` → ` and `, `engg` → `engineering`,
   punctuation → space, collapse whitespace.
2. Exact catalog id or normalised catalog label match (e.g. `Electrical Engg.`, `electrical engineering`).
3. Explicit alias table for old/alternate names:
   - `construction engineering` → `civil-specialization-in-construction-engg`
   - `urban engineering` → `civil-specialization-in-urban-engg`
   - add entries whenever NEDUET renames a programme.
4. Unmatched label: counted as `unknownLinks` in logs/summary and skipped (run still succeeds).

The catalog is generated into both `public/js/disciplines.js` (frontend) and
`netlify/functions/lib/catalog.mjs` (backend) by `python3 scripts/sync_disciplines.py`. When it is
regenerated after a rename, add the old normalised label to `DISCIPLINE_ALIASES` in `detect.mjs` so
existing subscribers keep getting alerts.

---

## 5. Architecture options

### Option A — Netlify all-in-one (recommended)

```text
Browser ──► Netlify CDN (static index.html, css, js)
   │
   └─ POST /api/subscribe ──► Netlify Function (subscribe) ──► Netlify Blobs (strong consistency)
                                                                    ▲
Netlify Scheduled Function (every 10 min, UTC) ── fetch NED ── diff ┘
   └─ new result? ──► Resend HTTPS API (api.resend.com/emails) ──► subscriber inboxes
```

**Pieces**

| Piece | Details |
| --- | --- |
| Static frontend | `public/` in this repo (`publish = "public"` in `netlify.toml`), free CDN + SSL |
| `POST /api/subscribe` | Netlify Function (`netlify/functions/subscribe.mjs`, mapped via `/api/subscribe` redirect in `netlify.toml`). Validates + stores subscription, returns 201 / 409 / 400. `GET/POST /api/unsubscribe` is `unsubscribe.mjs` |
| Poller | Netlify **Scheduled Function**: JS/TS `export const config = { schedule: "*/10 * * * *" }` (or `[functions."check-results"] schedule = "..."` in `netlify.toml`). Cron is **UTC**, 30 s execution limit, cannot be called by URL, runs **only on published deploys**, has a **Run now** button in the Netlify UI for testing |
| Storage | **Netlify Blobs** (`@netlify/blobs`) — built-in, no extra account; use `consistency: "strong"` for subscription/snapshot keys. Optimised for frequent reads / infrequent writes — a good fit |
| Email | **Resend** HTTPS API — a single `POST https://api.resend.com/emails` per message (via `fetch` or the `resend` SDK); no SMTP port needed |
| Secrets | Netlify environment variables (`RESEND_API_KEY`, `MAIL_FROM`, `UNSUB_SECRET`, etc.) |

**Free-tier fit (Netlify Free — $0, 300 credits/month)**

- Functions/Database compute: **10 credits per GB-hour**; production deploys: **15 credits each**;
  web requests: 2 credits per 10k; Blobs and custom domains/SSL included; basic rate limiting and
  firewall rules included.
- Estimate at 10-minute polling: `6 × 24 × 30 = 4,320` runs/month. At 2–5 s per run and 1 GB
  memory that is ~2.4–6 GB-hours → **~24–60 credits/month** (less if function memory is configured
  lower or polling is every 15 min → 2,880 runs → ~16–40 credits). A few thousand page views and
  subscriptions are negligible (~2 credits per 10k requests). 10 production deploys = 150 credits.
- Comfortable inside 300 credits, but monitor the usage dashboard; if deploys are frequent, switch
  polling to every 15 minutes. *(Estimates — confirm memory/credit accounting in your Netlify
  dashboard.)*

**Pros:** one hosting account, no external cron/DB, HTTPS-only outbound email (Resend), Blobs is
strongly consistent, fast CDN.
**Cons:** logic in JS/TS rather than Python; scheduled function is capped at 30 s; Blobs is
key/value (fine for this size); only runs on published deploys.

### Option B — Netlify frontend + FastAPI Cloud backend

```text
Browser ──► Netlify CDN (static) ──► FastAPI Cloud app (POST /api/subscribe)
                                         │
Cloudflare Worker cron / GitHub Actions ─┼─► POST /api/cron/check (secret header)
                                         │        │
                                         │        ├─ fetch NED + diff snapshot
                                         │        ├─ Turso / Neon (subscribers + snapshot)
                                         │        └─ Resend HTTPS API (httpx POST)
```

**Pieces**

| Piece | Details |
| --- | --- |
| Frontend | Netlify static (same as Option A), `API_BASE` in `public/js/config.js` → `https://<app>.fastapicloud.dev` |
| FastAPI app | `POST /api/subscribe`, `POST /api/cron/check` (protected by `CRON_SECRET`), `GET /api/unsubscribe?token=...`, optional `GET /api/health`. Enable CORS for the Netlify origin only |
| Scheduler | **No built-in cron or DB is documented on FastAPI Cloud**, so use an external trigger: **Cloudflare Workers Cron Triggers** (free plan, reliable, every minute), GitHub Actions `schedule` (free for public repos, min 5 min, often delayed, auto-disabled after 60 days of repo inactivity), or cron-job.org |
| Storage | **Turso** (libSQL/SQLite) or **Neon** (Postgres) free tier — both fine for hundreds/thousands of rows; snapshot can be a JSON row or blob |
| Email | **Resend** HTTPS API via `httpx` (or `requests`) → `POST https://api.resend.com/emails`; no SMTP library needed |

**FastAPI Cloud Hobby — $0/month** (no credit card): 3 apps, 1 custom domain, Nano instance
(0.1 CPU / 512 MiB per replica), autoscale to 3 replicas, scale-to-zero, **180 Nano replica-hours/mo**,
**5 GB outbound/mo**, 1-day logs & metrics, 1 member, community support.

- Compute: 4,320 runs × ~3 s ≈ **3.6 replica-hours/month** — trivially inside 180 h.
- Bandwidth: 4,320 × 105 KB ≈ **0.45 GB/month** of NED fetches — inside 5 GB outbound.
- Cold starts are fine for a cron job (first run may take a few seconds).

**Pros:** Python end-to-end (can reuse the tested poller logic), full control, easy local testing,
free tier is generous for this workload, Resend works over plain HTTPS.
**Cons:** three or four services (Netlify + FastAPI Cloud + cron + DB), CORS config, 1-day logs on
Hobby, no built-in scheduler/storage.

### Comparison

| | Option A — Netlify all-in-one | Option B — Netlify + FastAPI Cloud |
| --- | --- | --- |
| Services to manage | Netlify + Resend | Netlify + FastAPI Cloud + cron + DB + Resend |
| Language | JS/TS (Netlify Functions) | Python (FastAPI) |
| Scheduler | Built-in scheduled function (UTC cron, 30 s limit) | External (Cloudflare Worker / GitHub Actions / cron-job.org) |
| Storage | Netlify Blobs (built-in, strong consistency) | Turso / Neon / Upstash (free tier) |
| Free-tier watch-outs | 300 credits/mo shared; 15 credits per deploy; 30 s limit; cron only on published deploys; Resend 100 emails/day | No built-in cron/DB; 5 GB outbound; 1-day logs; Resend 100 emails/day |
| Setup effort | Low | Medium |
| Best if | You want the fastest, lowest-maintenance path | You specifically want Python/FastAPI or Netlify's limits become tight |

---

## 6. Sending email — Resend (primary), Zoho SMTP (optional backup)

### Resend — primary sender

Free plan: **$0 — 3,000 emails/month, 100/day**, 3 domains, DKIM/SPF/DMARC, HTTP API and SMTP relay
(<https://resend.com/pricing>). Works identically from Netlify Functions and FastAPI Cloud because
it is a plain HTTPS `POST`:

```http
POST https://api.resend.com/emails
Authorization: Bearer $RESEND_API_KEY
Content-Type: application/json

{
  "from": "NED Result Alerts <alerts@mail.danyalabbas.dev>",
  "to": ["subscriber@example.com"],
  "subject": "NEDUET result announced: Computer Science — Third Year (Fall 2026)",
  "html": "<p>...</p>",
  "text": "..."
}
```

**One-time setup (Resend dashboard + DNS):**

1. Create a free Resend account and add a **subdomain** such as `mail.danyalabbas.dev` (don't use
   the root `danyalabbas.dev` because Zoho already holds its MX/SPF records for `spam@danyalabbas.dev`).
2. Add the DNS records Resend shows for that subdomain (DKIM, SPF, and optionally DMARC). Verification
   usually takes a few minutes.
3. Create an API key and store it as `RESEND_API_KEY` in the host's env vars (never in the frontend).
4. Set `MAIL_FROM="NED Result Alerts <alerts@mail.danyalabbas.dev>"` (any local part on the verified
   subdomain works). `spam@danyalabbas.dev` can be used as `reply_to` if you want replies to reach
   your Zoho inbox, but it cannot be the `From` address unless the root domain itself is verified in
   Resend.
5. Send a test email to yourself before wiring the poller.

**Free-tier notes**

- 100 emails/day, 3,000/month. With one email per subscriber per result, a single announcement to
  ≤100 subscribers fits in one day; if the list ever exceeds 100, spread sends across days (or use
  Resend's batch endpoint: up to 100 emails per API call, which also keeps function runtime low).
- Rate limit (default ~2 requests/second) — send with small concurrency and handle `429` with a
  retry/backoff.
- Failed sends (`4xx` validation, `5xx` transient) should not mark the subscription notified; retry
  on the next run or via backoff.

### Zoho SMTP — optional backup only

Keep `spam@danyalabbas.dev` as the fallback if Resend is down or you later want to send from the root
domain. From Zoho's SMTP docs (<https://www.zoho.com/mail/help/zoho-smtp.html>):

- Free Organization / personal users: `smtp.zoho.com`, port **465 (SSL)** or 587 (TLS)
- Paid org custom-domain users: `smtppro.zoho.com`, port 465 SSL
- Authenticated with the full address; From must match the mailbox/alias; app-specific password if
  2FA is on. Confirm the exact server under Zoho Mail → Settings → Mail Accounts → **Server
  Configuration Details**.

Caveats: Zoho's Free plan pricing says *"IMAP/POP/Active Sync not included"* (incoming protocols;
SMTP sending is documented for Free Organization users, but verify with a test send), and Zoho's
daily sending limits apply. This is why Resend is primary.

### Email content

- Subject example: `NEDUET result announced: Computer Science — Third Year (Fall 2026)`
- Body: discipline, year of study, session title, direct link to the result, date/time in PKT, and
  a footer explaining why they received it plus an **unsubscribe** link. Provide plain-text and HTML
  versions.
- Send only to matching `(canonical discipline, year)` subscribers, once per cell.

---

## 7. Data model & API contract

### Subscription record

```json
{
  "id": "sha256-hex(email|year|discipline)",
  "email": "you@example.com",
  "year": "third-year",
  "discipline": "computer-science",
  "createdAt": "2026-12-17T13:30:00Z",
  "active": true,
  "notified": [
    "undergraduate-results-fall-semester-examinations-2026|computer-science|third-year"
  ],
  "lastNotifiedAt": "2026-12-17T13:50:00Z"
}
```

- Stored in Netlify Blobs store `subscribers`, key `sub_${id}`. Created with
  `setJSON(key, record, { onlyIfNew: true })` so duplicate requests cannot overwrite a record;
  the loser of a race gets `409`.
- Uniqueness / dedupe key: normalised `(email, year, discipline)`.
- `unsubscribedAt` is set on unsubscribe (`active: false`); re-subscribing reactivates the same
  record (`active: true`, `reactivatedAt`) and keeps `notified` history.
- Unsubscribe token: `${id}.${base64url(HMAC-SHA256(id, UNSUB_SECRET))}` — URLs do not leak raw
  email addresses; constant-time signature verification.

### Snapshot state

Stored in Netlify Blobs store `state` under key `snapshot` (strong consistency). A separate
`last_run` key stores the latest run summary / error for debugging.

```json
{
  "version": 1,
  "sessionTitle": "UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)",
  "sessionKey": "undergraduate-results-fall-semester-examinations-2026",
  "seededAt": "2026-12-17T13:30:00Z",
  "lastCheckedAt": "2026-12-17T13:40:00Z",
  "cells": {
    "undergraduate-results-fall-semester-examinations-2026|physics|fourth-year": {
      "disciplineId": "physics",
      "yearId": "fourth-year",
      "url": "https://www.neduet.edu.pk/sites/default/files/.../2.jpg",
      "label": "View",
      "firstSeenAt": "2026-12-17T13:30:00Z",
      "lastSeenAt": "2026-12-17T13:40:00Z"
    }
  },
  "links": {
    "https://www.neduet.edu.pk/sites/default/files/.../2.jpg": {
      "cellKey": "undergraduate-results-fall-semester-examinations-2026|physics|fourth-year",
      "disciplineId": "physics",
      "yearId": "fourth-year",
      "label": "View",
      "firstSeenAt": "2026-12-17T13:30:00Z",
      "lastSeenAt": "2026-12-17T13:40:00Z"
    }
  }
}
```

### Endpoints

| Method & path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/subscribe` | public | Body `{email, year, discipline, website?}`. Validate; honeypot `website` non-empty → `201 {ok:true}` without storing; new → `201 {ok:true}`; already active → `409 {error}`; inactive → reactivate → `201`; invalid → `400 {error}` |
| `GET /api/unsubscribe?token=...` | signed token | Show a Win98-style **confirmation page** with a POST form (does **not** unsubscribe, so email link-scanners cannot trigger it). Already-inactive shows "Already unsubscribed". Invalid/missing token → `400`; unknown record → `404` |
| `POST /api/unsubscribe?token=...` | signed token | Browser form post (token in form or query) deactivates and shows an HTML success page. RFC 8058 one-click (`List-Unsubscribe=One-Click` body) deactivates and returns `200 {ok:true, unsubscribed:true}` |
| Scheduled function `check-results` | not public | Not reachable by URL; runs every 10 minutes (`*/10 * * * *`, UTC) on published deploys. Use **Run now** in Netlify to trigger manually. Returns/logs the run summary |

There is no `/api/cron/check` or `/api/health` in the Netlify implementation (they were Option B
ideas); the scheduled function does the checking and writes `last_run` to Blobs.

Server-side validation: email regex + ≤254 chars total + ≤64 char local part, lower-cased/trimmed;
`year` and `discipline` must be in the generated backend catalog (5 years / 36 ids). All JSON
responses send `Cache-Control: no-store`.

### Environment variables (Netlify site settings)

| Variable | Required | Default / notes |
| --- | --- | --- |
| `RESEND_API_KEY` | yes | Resend API key (`re_...`). Also used as fallback HMAC secret if `UNSUB_SECRET` is unset |
| `MAIL_FROM` | recommended | `NED Result Alerts <alerts@mail.danyalabbas.dev>` — must be on the verified Resend domain/subdomain |
| `REPLY_TO` | recommended | `spam@danyalabbas.dev` (also the `mailto:` unsubscribe address) |
| `UNSUB_SECRET` | recommended | Long random string for signing unsubscribe tokens (`openssl rand -hex 32`) |
| `SITE_URL` | optional | Public site origin used in email links; defaults to Netlify's `URL` env var |
| `NED_PAGE_URL`, `REQUEST_TIMEOUT_MS`, `MAX_RUN_MS`, `SEND_GAP_MS`, `RESEND_RETRIES` | optional | Overrides used mainly for testing/tuning (defaults: NED page, 15000, 25000, 550, 1) |

---

## 8. Security, privacy & anti-abuse

- **Don't trust the client:** re-validate email/year/discipline on the server; never accept arbitrary
  strings as email content.
- **Honeypot:** implemented — the form has an off-screen `website` field; if it is filled the API
  returns `201 {ok:true}` without storing anything. For stronger abuse protection add Netlify
  rate-limit / firewall rules on `/api/subscribe` in the Netlify dashboard.
- **Cron protection (Option B):** secret header; don't rely on URL obscurity. On Option A the
  scheduled function isn't publicly invocable; add a secret check for any manual HTTP trigger.
- **Unsubscribe in every email**; keep signed tokens out of logs; never expose the subscriber list.
- **Secrets only in env vars** (Netlify site env / FastAPI Cloud secrets) — never in `js/config.js`.
- **CORS (Option B):** allow only the deployed Netlify origin.
- **Double opt-in** (optional): without it, anyone can sign up someone else's address; the harm is
  a single result email, so it's reasonable to skip at launch. If added later: confirmation email +
  `GET /api/confirm?token=...`, and the UI success message becomes "check your inbox to confirm".
- **Already-published results:** a subscriber who signs up after their result link is already in
  the snapshot is emailed on the next 10-minute run (their `notified` list lacks that cell key).
  The subscribe response is still the normal "You will be notified!" message. Optional future
  enhancement: return `alreadyAnnounced: true` + link immediately from `/api/subscribe`.

---

## 9. Free-tier caveats summary

| Service | Quota / limit | Relevance |
| --- | --- | --- |
| Netlify Free | 300 credits/mo; functions 10 credits/GB-h; production deploys 15 credits; 2 credits/10k requests; 30 s scheduled-function limit; cron runs only on published deploys; cron in UTC | Polling + few deploys ≈ 40–200 credits/mo (estimate) |
| Netlify Blobs | Included; configurable consistency (use `strong`) | Subscribers + snapshot |
| FastAPI Cloud Hobby | 3 apps, 1 custom domain, 0.1 CPU/512 MiB Nano, 180 replica-h/mo, 5 GB outbound, 1-day logs, scale-to-zero; no built-in cron/DB | Polling ≈ 3.6 replica-h + ~0.45 GB/mo |
| **Resend Free** | 3,000 emails/mo, 100/day, 3 domains, DKIM/SPF/DMARC, HTTPS API + SMTP relay; ~2 req/s default rate limit; batch endpoint up to 100 emails/call | **Primary sender** — verify `mail.danyalabbas.dev` subdomain + set `RESEND_API_KEY` |
| Zoho Mail Free | Up to 5 users, 5 GB/user, custom domain; IMAP/POP not included; daily send limits apply; SMTP `smtp.zoho.com:465` for Free Organization users | Optional backup sender only |
| Turso / Neon / Upstash | Free tiers (check current limits) | Option B storage |

---

## 10. Implementation status (Option A)

Implemented in this repo:

| File | Role |
| --- | --- |
| `public/` | Static frontend (published by Netlify). `public/js/config.js` has `DEMO_MODE: false`, `API_BASE: ""` |
| `netlify/functions/subscribe.mjs` | `POST /api/subscribe` adapter |
| `netlify/functions/unsubscribe.mjs` | `GET`/`POST /api/unsubscribe` adapter |
| `netlify/functions/check-results.mjs` | Scheduled function (`schedule: "*/10 * * * *"`) |
| `netlify/functions/lib/parser.mjs` | HTML table parser + `extractUndergrad` |
| `netlify/functions/lib/detect.mjs` | Catalog lookups, aliases, cell keys, snapshot seed/merge, pending deliveries |
| `netlify/functions/lib/store.mjs` | Netlify Blobs stores (`subscribers`, `state`; strong consistency) |
| `netlify/functions/lib/resend.mjs` | Email template (HTML + text, List-Unsubscribe headers) + Resend sender with retries |
| `netlify/functions/lib/tokens.mjs` | Subscription id + signed unsubscribe tokens |
| `netlify/functions/lib/config.mjs` | Env var configuration |
| `netlify/functions/lib/app.mjs` | Handlers + `runCheck` pipeline |
| `netlify/functions/lib/catalog.mjs` | Generated backend catalog (same data as `public/js/disciplines.js`) |
| `netlify.toml` | `publish = "public"`, functions directory, `/api/*` redirects |
| `test/*.test.mjs` | 33 `node:test` tests (parser, detection, handlers, run pipeline, Resend sender) |

### Deploying to Netlify

```bash
# 1. Authenticate (interactive browser login or export NETLIFY_AUTH_TOKEN=...)
npx netlify-cli login
# 2. Link/create the site (first time)
npx netlify-cli init            # choose "Create & configure a new site"
# 3. Verify mail.danyalabbas.dev in Resend, then set secrets
npx netlify-cli env:set --scope functions RESEND_API_KEY "re_..."
npx netlify-cli env:set --scope functions MAIL_FROM "NED Result Alerts <alerts@mail.danyalabbas.dev>"
npx netlify-cli env:set --scope functions REPLY_TO "spam@danyalabbas.dev"
npx netlify-cli env:set --scope functions UNSUB_SECRET "$(openssl rand -hex 32)"
# 4. Production deploy
npx netlify-cli deploy --prod --build
# 5. Verify
curl -i -X POST https://<site>/api/subscribe -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","year":"third-year","discipline":"physics"}'
# Trigger "Run now" on check-results in Netlify (Functions/Logs) and confirm the first run seeds silently.
```

Notes: Netlify CLI deploys the working tree directly (no git push required). Scheduled functions
only run on published production deploys, and immediately after the first deploy the initial run
seeds silently (no emails) — subsequent runs compare against that snapshot. Resend requires the
sending domain/subdomain to be verified (DNS records) before real emails deliver.

For **Option B** (not implemented), you would build a small FastAPI project (`app/main.py`,
`poller.py`, `emailer.py`) deployed with `fastapi deploy`, plus a Cloudflare Worker calling
`POST /api/cron/check` every 10 minutes with `CRON_SECRET`, and a Turso/Neon table.

---

## 11. Open items

1. **Netlify auth:** personal access token or interactive login for the account that should own the site.
2. **Resend:** verify `mail.danyalabbas.dev` (DNS records) and provide `RESEND_API_KEY`; confirm sender
   address (`alerts@mail.danyalabbas.dev`) and Reply-To (`spam@danyalabbas.dev`).
3. **Custom domain** for the site (optional; `.netlify.app` subdomain works out of the box).
4. **Polling interval:** 10 minutes (current) or 15 minutes (lighter on Netlify credits).
