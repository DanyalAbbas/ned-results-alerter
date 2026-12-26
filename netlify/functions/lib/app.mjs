/*
 * Request handlers and the scheduled check/results pipeline.
 *
 * Everything here is transport-agnostic: adapters in netlify/functions/*.mjs pass a
 * standard Request plus dependencies (Netlify Blobs stores, env). Tests pass in-memory
 * stores and fake fetch/email functions.
 */

import {
  isValidDiscipline,
  isValidYear,
  pendingDeliveries,
  applyCurrent,
  advanceSubscribersForNewSession,
  buildCurrentFromParsed,
  disciplineLabel,
  seedSnapshot,
  yearLabel,
} from "./detect.mjs";
import { extractUndergrad } from "./parser.mjs";
import { escapeHtml, buildAlertEmail, sendWithResend } from "./resend.mjs";
import { getConfig } from "./config.mjs";
import { sha256Hex, subscriptionId, unsubscribeToken, verifyUnsubscribeToken } from "./tokens.mjs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------- Responses ---------------- */

export function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

export function htmlResponse(status, html, headers = {}) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

/* ---------------- Validation helpers ---------------- */

export function normalizeEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return null;
  const at = email.lastIndexOf("@");
  if (at <= 0 || at > 64) return null; // local part limit (RFC 5321)
  return email;
}

function safeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

/* ---------------- POST /api/subscribe ---------------- */

export async function handleSubscribe(request, { stores, env = process.env, now = () => new Date().toISOString() } = {}) {
  if (!stores) throw new Error("handleSubscribe requires stores.");
  void env;

  const method = String((request && request.method) || "POST").toUpperCase();
  if (method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed." }, { Allow: "POST" });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { error: "Invalid request body." });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse(400, { error: "Invalid request body." });
  }

  // Honeypot: real users never fill the hidden "website" field. Pretend success, store nothing.
  if (body.website !== undefined && body.website !== null && String(body.website).trim() !== "") {
    return jsonResponse(201, { ok: true });
  }

  const email = normalizeEmail(body.email);
  if (!email) {
    return jsonResponse(400, { error: "Please enter a valid email address." });
  }
  const year = safeString(body.year);
  const discipline = safeString(body.discipline);
  if (!isValidYear(year)) {
    return jsonResponse(400, { error: "Please choose a valid year of study." });
  }
  if (!isValidDiscipline(discipline)) {
    return jsonResponse(400, { error: "Please choose a valid discipline." });
  }

  const id = subscriptionId(email, year, discipline);
  const nowIso = now();

  const existing = await stores.getSubscriber(id);
  if (existing && existing.active) {
    return jsonResponse(409, { error: "This email is already subscribed to that result." });
  }

  if (existing) {
    // Reactivate a previously unsubscribed address, keeping its notification history.
    const record = {
      ...existing,
      id,
      email,
      year,
      discipline,
      active: true,
      notified: Array.isArray(existing.notified) ? existing.notified : [],
      reactivatedAt: nowIso,
    };
    delete record.unsubscribedAt;
    await stores.saveSubscriber(record);
    return jsonResponse(201, { ok: true });
  }

  const record = {
    id,
    email,
    year,
    discipline,
    createdAt: nowIso,
    active: true,
    notified: [],
  };
  const created = await stores.createSubscriber(record);
  if (!created || !created.modified) {
    // Lost a race with a concurrent identical request.
    const raced = await stores.getSubscriber(id);
    if (raced && raced.active) {
      return jsonResponse(409, { error: "This email is already subscribed to that result." });
    }
    if (raced) {
      const reactivated = {
        ...raced,
        active: true,
        notified: Array.isArray(raced.notified) ? raced.notified : [],
        reactivatedAt: nowIso,
      };
      delete reactivated.unsubscribedAt;
      await stores.saveSubscriber(reactivated);
      return jsonResponse(201, { ok: true });
    }
    await stores.saveSubscriber(record);
  }
  return jsonResponse(201, { ok: true });
}

/* ---------------- GET/POST /api/unsubscribe ---------------- */

function pageShell(title, innerHtml, siteUrl) {
  const safeSite = escapeHtml(siteUrl || "/");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} — NED Result Alerts</title>
<style>
  body { margin:0; min-height:100vh; background:#008080; font-family:Tahoma,Verdana,Segoe UI,Arial,sans-serif; color:#000; display:flex; align-items:center; justify-content:center; padding:24px 12px; box-sizing:border-box; }
  .win { width:100%; max-width:440px; background:#c0c0c0; border:2px solid #000; box-shadow:4px 4px 0 rgba(0,0,0,0.35); padding:3px; box-sizing:border-box; }
  .bar { background:#000080; color:#fff; font-weight:bold; font-size:14px; padding:6px 9px; }
  .body { padding:18px 16px 16px 16px; font-size:13px; line-height:1.5; }
  h1 { font-size:16px; margin:0 0 10px 0; }
  p { margin:0 0 12px 0; }
  button, a.btn { display:inline-block; background:#c0c0c0; color:#000; font:bold 13px Tahoma,Verdana,sans-serif; padding:6px 18px; border:2px solid #000; box-shadow:inset -1px -1px 0 #808080, inset 1px 1px 0 #fff; cursor:pointer; text-decoration:none; }
  button:active, a.btn:active { box-shadow:inset 1px 1px 0 #808080, inset -1px -1px 0 #fff; }
  .muted { color:#333; font-size:12px; }
  .actions { display:flex; gap:10px; align-items:center; margin-top:16px; }
</style>
</head>
<body>
  <div class="win" role="dialog" aria-labelledby="ptitle">
    <div class="bar" id="ptitle">NED Result Alerter</div>
    <div class="body">
      ${innerHtml}
      <p class="muted" style="margin-top:16px;"><a href="${safeSite}/" style="color:#000080;">Back to NED Result Alerts</a></p>
    </div>
  </div>
</body>
</html>`;
}

export async function handleUnsubscribe(
  request,
  { stores, env = process.env, now = () => new Date().toISOString() } = {}
) {
  if (!stores) throw new Error("handleUnsubscribe requires stores.");
  const method = String(request.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD" && method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed." }, { Allow: "GET, POST" });
  }

  const config = getConfig(env);
  const url = new URL(request.url || "/api/unsubscribe", "http://localhost");
  let bodyText = "";
  if (method === "POST") {
    try {
      bodyText = await request.text();
    } catch {
      bodyText = "";
    }
  }

  let token = url.searchParams.get("token") || "";
  if (!token && method === "POST" && bodyText) {
    token = new URLSearchParams(bodyText).get("token") || "";
  }
  const oneClick = method === "POST" && /list-unsubscribe\s*=\s*one-click/i.test(bodyText);

  if (!token) {
    return jsonResponse(400, { error: "Missing unsubscribe token." });
  }
  const id = verifyUnsubscribeToken(token, config.unsubSecret);
  if (!id) {
    return jsonResponse(400, { error: "Invalid unsubscribe link." });
  }

  const record = await stores.getSubscriber(id);
  if (!record) {
    return jsonResponse(404, { error: "Subscription not found." });
  }

  const email = escapeHtml(record.email);
  const resultLabel = `${escapeHtml(disciplineLabel(record.discipline))} — ${escapeHtml(yearLabel(record.year))}`;

  if (method === "POST") {
    if (record.active) {
      record.active = false;
      record.unsubscribedAt = now();
      await stores.saveSubscriber(record);
    }
    if (oneClick) {
      return jsonResponse(200, { ok: true, unsubscribed: true });
    }
    return htmlResponse(
      200,
      pageShell(
        "Unsubscribed",
        `<h1>You've been unsubscribed</h1>
         <p><strong>${email}</strong> will no longer receive result alerts for <strong>${resultLabel}</strong>.</p>
         <p class="muted">Changed your mind? You can subscribe again on the home page at any time.</p>`,
        config.siteUrl
      )
    );
  }

  if (!record.active) {
    return htmlResponse(
      200,
      pageShell(
        "Already unsubscribed",
        `<h1>Already unsubscribed</h1>
         <p><strong>${email}</strong> is already unsubscribed from result alerts.</p>`,
        config.siteUrl
      )
    );
  }

  const confirmHtml = `<h1>Unsubscribe from result alerts?</h1>
    <p><strong>${email}</strong> is currently signed up for:</p>
    <p style="background:#fff;border:2px solid #808080;padding:10px 12px;"><strong>${resultLabel}</strong></p>
    <p class="muted">Clicking the button below stops all future result-alert emails to this address.</p>
    <form method="POST" action="/api/unsubscribe" class="actions">
      <input type="hidden" name="token" value="${escapeHtml(token)}">
      <button type="submit">Unsubscribe</button>
      <a class="btn" href="${escapeHtml(config.siteUrl)}/">Cancel</a>
    </form>`;
  return htmlResponse(200, pageShell("Unsubscribe", confirmHtml, config.siteUrl));
}

/* ---------------- Scheduled check ---------------- */

async function recordRun(stores, status) {
  if (stores && typeof stores.setLastRun === "function") {
    try {
      await stores.setLastRun(status);
    } catch {
      /* status logging is best-effort and must never break a run */
    }
  }
}

/**
 * One poll/diff/email cycle.
 *
 * - first run ever: seed the snapshot, send nothing
 * - later runs: merge the parse into state, persist state BEFORE sending, then email every
 *   active subscriber whose (discipline, year) cell exists in the current session and is not
 *   yet in their `notified` list; mark each success immediately; failures stay pending for
 *   the next run.
 * - fetch/parse errors throw before state is touched.
 */
export async function runCheck({
  env = process.env,
  stores,
  fetchImpl = fetch,
  sendEmail,
  now = () => new Date().toISOString(),
  sleep = defaultSleep,
  log = console,
  clock = () => Date.now(),
} = {}) {
  if (!stores) throw new Error("runCheck requires stores.");
  const config = getConfig(env);
  const startedAt = clock();

  const send =
    sendEmail ||
    ((message) =>
      sendWithResend(message, {
        apiKey: config.resendApiKey,
        apiUrl: config.resendApiUrl,
        fetchImpl,
        retries: config.resendRetries,
        sleep,
      }));

  // 1) Fetch the NEDUET page.
  let html;
  try {
    const res = await fetchImpl(config.pageUrl, {
      method: "GET",
      headers: {
        "User-Agent": config.userAgent,
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(config.requestTimeoutMs),
    });
    if (!res || !res.ok) {
      throw new Error(`NEDUET page returned HTTP ${res ? res.status : "no response"}`);
    }
    html = await res.text();
  } catch (err) {
    const message = `Failed to fetch NEDUET page: ${err && err.message ? err.message : err}`;
    await recordRun(stores, { ok: false, at: now(), error: message });
    throw new Error(message);
  }

  // 2) Parse the undergraduate table into recognized cells/links.
  let current;
  try {
    const parsed = extractUndergrad(html, config.pageUrl);
    current = buildCurrentFromParsed(parsed);
  } catch (err) {
    const message = `Failed to parse NEDUET page: ${err && err.message ? err.message : err}`;
    await recordRun(stores, { ok: false, at: now(), error: message });
    throw new Error(message);
  }

  // 3) First run ever: seed only.
  const prev = await stores.getState();
  if (!prev) {
    const seeded = seedSnapshot(current, now());
    await stores.setState(seeded);
    const summary = {
      ok: true,
      seeded: true,
      sessionTitle: current.sessionTitle,
      sessionKey: current.sessionKey,
      sessionChanged: false,
      cellsSeen: Object.keys(current.cells).length,
      linksSeen: Object.keys(current.links).length,
      newCells: 0,
      pending: 0,
      emailsSent: 0,
      failed: 0,
      skippedForDeadline: 0,
      unknownLinks: current.unknown.length,
    };
    await recordRun(stores, { ...summary, at: now() });
    return summary;
  }

  // 4) Merge into state and persist BEFORE sending anything.
  const merged = applyCurrent(prev, current, now());
  const next = merged.state;
  await stores.setState(next);

  // 5) If a new Fall semester started, advance every active subscriber's year by one.
  //    Spring and Summer sessions belong to the same academic year — no advance.
  //    Summer is a supply/improvement session; students are notified at their current
  //    year with no counter change.
  //    Fifth-year students entering a new Fall are deactivated (graduated).
  //    Persist all changes before sending so a crash mid-batch leaves no stale years.
  let graduatedCount = 0;
  if (merged.sessionChanged && merged.sessionSeason === "fall") {
    const allSubs = await stores.listSubscribers();
    const { updated, graduated } = advanceSubscribersForNewSession(allSubs, now());
    for (const record of updated) {
      await stores.saveSubscriber(record);
    }
    graduatedCount = graduated.length;
    if (log && typeof log.log === "function" && updated.length > 0) {
      log.log(
        `check-results: new Fall session — advanced ${updated.length - graduatedCount} subscriber(s), deactivated ${graduatedCount} graduated subscriber(s).`
      );
    }
  }

  // 6) Email active subscribers with pending cells.
  const subscribers = await stores.listSubscribers();
  const pending = pendingDeliveries(next, subscribers);

  let emailsSent = 0;
  let failed = 0;
  let skippedForDeadline = 0;
  let lastError = null;

  for (let i = 0; i < pending.length; i++) {
    const item = pending[i];
    const elapsed = clock() - startedAt;
    if (elapsed >= config.maxRunMs) {
      skippedForDeadline = pending.length - i;
      break;
    }
    if (i > 0) {
      if (elapsed + config.sendGapMs >= config.maxRunMs) {
        skippedForDeadline = pending.length - i;
        break;
      }
      await sleep(config.sendGapMs);
    }

    const token = unsubscribeToken(item.subscriber.id, config.unsubSecret);
    const built = buildAlertEmail({
      subscriber: item.subscriber,
      cell: item.cell,
      sessionTitle: next.sessionTitle,
      unsubToken: token,
      siteUrl: config.siteUrl,
      replyTo: config.replyTo,
    });
    const message = {
      from: config.mailFrom,
      to: item.subscriber.email,
      replyTo: config.replyTo,
      subject: built.subject,
      html: built.html,
      text: built.text,
      headers: built.headers,
    };

    try {
      await send(message);
      const updated = {
        ...item.subscriber,
        notified: [
          ...(Array.isArray(item.subscriber.notified) ? item.subscriber.notified : []),
          item.cellKey,
        ],
        lastNotifiedAt: now(),
      };
      await stores.saveSubscriber(updated);
      emailsSent += 1;
    } catch (err) {
      failed += 1;
      lastError = `${item.subscriber.email}: ${err && err.message ? err.message : err}`;
      if (log && typeof log.error === "function") {
        log.error("check-results: send failed:", lastError);
      }
    }
  }

  const summary = {
    ok: failed === 0,
    seeded: false,
    sessionTitle: next.sessionTitle,
    sessionKey: next.sessionKey,
    sessionChanged: merged.sessionChanged,
    cellsSeen: Object.keys(current.cells).length,
    linksSeen: Object.keys(current.links).length,
    newCells: merged.newCellKeys.length,
    newCellKeys: merged.newCellKeys,
    newLinks: merged.newLinks.length,
    pending: pending.length,
    emailsSent,
    failed,
    skippedForDeadline,
    graduated: graduatedCount,
    unknownLinks: current.unknown.length,
    lastError,
  };
  await recordRun(stores, { ...summary, at: now() });
  return summary;
}

export { sha256Hex };
