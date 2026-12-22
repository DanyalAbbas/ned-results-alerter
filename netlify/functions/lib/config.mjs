/*
 * Backend configuration read from Netlify environment variables.
 */

import { PAGE_URL } from "./parser.mjs";

export const DEFAULT_MAIL_FROM = "NED Result Alerts <alerts@mail.danyalabbas.dev>";
export const DEFAULT_REPLY_TO = "spam@danyalabbas.dev";

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function trimSlash(url) {
  return String(url || "").replace(/\/+$/, "");
}

export function getConfig(env = process.env) {
  const e = env || {};
  return {
    pageUrl: e.NED_PAGE_URL || PAGE_URL,
    // Netlify sets URL (primary site URL) on every deploy; SITE_URL overrides it for links.
    siteUrl: trimSlash(e.SITE_URL || e.URL || e.DEPLOY_PRIME_URL || "http://localhost:8888"),
    resendApiKey: e.RESEND_API_KEY || "",
    resendApiUrl: e.RESEND_API_URL || "https://api.resend.com/emails",
    mailFrom: e.MAIL_FROM || DEFAULT_MAIL_FROM,
    replyTo: e.REPLY_TO || DEFAULT_REPLY_TO,
    unsubSecret: e.UNSUB_SECRET || e.RESEND_API_KEY || "dev-insecure-unsubscribe-secret",
    userAgent: e.USER_AGENT || "ned-result-alerter/1.0 (Netlify scheduled poller)",
    requestTimeoutMs: num(e.REQUEST_TIMEOUT_MS, 15000),
    maxRunMs: num(e.MAX_RUN_MS, 25000),
    sendGapMs: num(e.SEND_GAP_MS, 550),
    resendRetries: num(e.RESEND_RETRIES, 1),
  };
}
