/*
 * Alert email template + Resend HTTPS API sender.
 *
 * Resend API: POST https://api.resend.com/emails
 *   Authorization: Bearer <RESEND_API_KEY>
 *   { from, to: [email], subject, html, text, reply_to, headers }
 */

import { disciplineLabel, prettySession, yearLabel } from "./detect.mjs";

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function replyToAddress(replyTo) {
  const m = String(replyTo || "").match(/<([^>]+)>/);
  return (m ? m[1] : String(replyTo || "")).trim();
}

export function buildAlertEmail({ subscriber, cell, sessionTitle, unsubToken, siteUrl, replyTo }) {
  const dLabel = disciplineLabel(subscriber.discipline);
  const yLabel = yearLabel(subscriber.year);
  const session = prettySession(sessionTitle) || sessionTitle;
  const resultUrl = cell.url;
  const unsubUrl = `${siteUrl}/api/unsubscribe?token=${encodeURIComponent(unsubToken)}`;
  const mailtoAddr = replyToAddress(replyTo) || "spam@danyalabbas.dev";

  const subject = `NEDUET result announced: ${dLabel} — ${yLabel} (${session})`;

  const safe = {
    dLabel: escapeHtml(dLabel),
    yLabel: escapeHtml(yLabel),
    sessionTitle: escapeHtml(sessionTitle),
    session: escapeHtml(session),
    resultUrl: escapeHtml(resultUrl),
    unsubUrl: escapeHtml(unsubUrl),
    email: escapeHtml(subscriber.email),
  };

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#008080;font-family:Tahoma,Verdana,Segoe UI,Arial,sans-serif;color:#000;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#008080;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#c0c0c0;border:2px solid #000;box-shadow:4px 4px 0 rgba(0,0,0,0.35);">
          <tr>
            <td style="background:#000080;color:#fff;padding:8px 12px;font-weight:bold;font-size:15px;">
              NED Result Alerter &mdash; Result Announced
            </td>
          </tr>
          <tr>
            <td style="padding:20px 20px 8px 20px;">
              <p style="margin:0 0 12px 0;font-size:16px;">Good news &mdash; your NEDUET result has been published.</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:2px solid #808080;padding:0;">
                <tr>
                  <td style="padding:14px 16px;">
                    <p style="margin:0 0 6px 0;font-size:18px;font-weight:bold;color:#000080;">${safe.dLabel} &mdash; ${safe.yLabel}</p>
                    <p style="margin:0;font-size:13px;color:#333;">${safe.sessionTitle}</p>
                  </td>
                </tr>
              </table>
              <p style="margin:18px 0 20px 0;">
                <a href="${safe.resultUrl}" style="display:inline-block;background:#c0c0c0;color:#000;text-decoration:none;font-weight:bold;font-size:15px;padding:9px 22px;border:2px solid #000;box-shadow:inset -1px -1px 0 #808080, inset 1px 1px 0 #fff;">View result &rarr;</a>
              </p>
              <p style="margin:0 0 14px 0;font-size:12px;color:#222;word-break:break-all;">
                If the button doesn&rsquo;t work, copy this link into your browser:<br>
                <a href="${safe.resultUrl}" style="color:#000080;">${safe.resultUrl}</a>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:12px 20px 18px 20px;border-top:1px solid #808080;font-size:11px;color:#333;line-height:1.5;">
              You are receiving this email because <strong>${safe.email}</strong> asked NED Result Alerts to notify them
              when this result was announced. This is a one-time alert for this result.<br>
              <a href="${safe.unsubUrl}" style="color:#000080;">Unsubscribe from all result alerts</a>
            </td>
          </tr>
        </table>
        <p style="max-width:560px;margin:12px auto 0 auto;font-size:10px;color:#e6ffff;text-align:center;">
          NED Result Alerts is an independent notifier and is not affiliated with NEDUET.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    "NED Result Alerter — Result Announced",
    "",
    `Your NEDUET result has been published: ${dLabel} — ${yLabel}`,
    `Session: ${sessionTitle}`,
    "",
    `View result: ${resultUrl}`,
    "",
    `You are receiving this email because ${subscriber.email} asked NED Result Alerts to notify them when this result was announced.`,
    `Unsubscribe: ${unsubUrl}`,
    "",
    "NED Result Alerts is an independent notifier and is not affiliated with NEDUET.",
  ].join("\n");

  const headers = {
    "List-Unsubscribe": `<${unsubUrl}>, <mailto:${mailtoAddr}?subject=unsubscribe>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };

  return { subject, html, text, headers, unsubscribeUrl: unsubUrl, resultUrl };
}

export class ResendError extends Error {
  constructor(message, status = 0, body = null) {
    super(message);
    this.name = "ResendError";
    this.status = status;
    this.body = body;
    this.retryable = status === 0 || status === 429 || status >= 500;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Send one email through Resend.
 * Retries once (by default) on network errors, 429 and 5xx; throws ResendError otherwise.
 */
export async function sendWithResend(
  message,
  {
    apiKey,
    apiUrl = "https://api.resend.com/emails",
    fetchImpl = fetch,
    retries = 1,
    retryDelayMs = 700,
    timeoutMs = 8000,
    sleep = defaultSleep,
  } = {}
) {
  if (!apiKey) {
    throw new ResendError("RESEND_API_KEY is not configured.", 0, null);
  }

  const payload = {
    from: message.from,
    to: Array.isArray(message.to) ? message.to : [message.to],
    subject: message.subject,
    html: message.html,
    text: message.text,
  };
  if (message.replyTo) payload.reply_to = message.replyTo;
  if (message.headers) payload.headers = message.headers;

  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res;
    try {
      res = await fetchImpl(apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastError = new ResendError(`Resend request failed: ${err && err.message ? err.message : err}`, 0, null);
      if (attempt < retries) {
        await sleep(retryDelayMs * (attempt + 1));
        continue;
      }
      throw lastError;
    }

    let body = null;
    let raw = "";
    try {
      raw = await res.text();
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw || null;
    }

    if (res.ok) {
      return body || { ok: true };
    }

    const detail =
      body && typeof body === "object"
        ? body.message || body.error || body.name || JSON.stringify(body)
        : raw || res.statusText || "unknown error";
    lastError = new ResendError(`Resend API error (HTTP ${res.status}): ${detail}`, res.status, body);

    if (attempt < retries && lastError.retryable) {
      let delay = retryDelayMs * (attempt + 1);
      const retryAfter = Number(res.headers && res.headers.get ? res.headers.get("retry-after") : NaN);
      if (Number.isFinite(retryAfter) && retryAfter > 0) delay = Math.min(retryAfter * 1000, 3000);
      await sleep(delay);
      continue;
    }
    throw lastError;
  }
  throw lastError || new ResendError("Resend send failed.", 0, null);
}
