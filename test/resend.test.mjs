import test from "node:test";
import assert from "node:assert/strict";

import { escapeHtml, ResendError, sendWithResend } from "../netlify/functions/lib/resend.mjs";
import { getConfig, DEFAULT_MAIL_FROM, DEFAULT_REPLY_TO } from "../netlify/functions/lib/config.mjs";
import {
  signId,
  subscriptionId,
  unsubscribeToken,
  verifyUnsubscribeToken,
} from "../netlify/functions/lib/tokens.mjs";

test("escapeHtml escapes all dynamic HTML characters", () => {
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&`), "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;");
  assert.equal(escapeHtml(null), "");
});

test("unsubscribe tokens are HMAC-signed, verifiable and tamper-evident", () => {
  const id = subscriptionId("ali@example.com", "third-year", "physics");
  assert.match(id, /^[a-f0-9]{64}$/);
  assert.equal(id, subscriptionId("ali@example.com", "third-year", "physics"));
  assert.notEqual(id, subscriptionId("ali@example.com", "fourth-year", "physics"));
  const token = unsubscribeToken(id, "s3cret");
  assert.ok(token.startsWith(`${id}.`));
  assert.equal(token.split(".").length, 2);
  assert.equal(verifyUnsubscribeToken(token, "s3cret"), id);
  assert.equal(verifyUnsubscribeToken(token, "wrong"), null);
  const sigStart = token.indexOf(".") + 1;
  const flipped = token.slice(0, sigStart + 10) + (token[sigStart + 10] === "A" ? "B" : "A") + token.slice(sigStart + 11);
  assert.equal(verifyUnsubscribeToken(flipped, "s3cret"), null);
  assert.equal(verifyUnsubscribeToken("no-dot", "s3cret"), null);
  assert.equal(verifyUnsubscribeToken("", "s3cret"), null);
  assert.equal(verifyUnsubscribeToken("nothex." + signId("nothex", "s3cret"), "s3cret"), null);
  assert.equal(verifyUnsubscribeToken(null, "s3cret"), null);
});

test("getConfig applies defaults and env overrides", () => {
  const c = getConfig({});
  assert.equal(c.mailFrom, DEFAULT_MAIL_FROM);
  assert.equal(c.replyTo, DEFAULT_REPLY_TO);
  assert.equal(c.siteUrl, "http://localhost:8888");
  assert.equal(c.maxRunMs, 25000);
  assert.equal(c.sendGapMs, 550);

  const o = getConfig({
    SITE_URL: "https://alerts.example/",
    MAIL_FROM: "Alerts <a@b.c>",
    REPLY_TO: "reply@example.com",
    UNSUB_SECRET: "x",
    RESEND_API_KEY: "k",
    MAX_RUN_MS: "1000",
  });
  assert.equal(o.siteUrl, "https://alerts.example");
  assert.equal(o.mailFrom, "Alerts <a@b.c>");
  assert.equal(o.replyTo, "reply@example.com");
  assert.equal(o.unsubSecret, "x");
  assert.equal(o.maxRunMs, 1000);
  assert.equal(getConfig({ URL: "https://site.netlify.app" }).siteUrl, "https://site.netlify.app");
});

test("sendWithResend posts JSON to the Resend API and returns the response body", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ id: "email_123" }), { status: 200 });
  };
  const result = await sendWithResend(
    {
      from: "NED <alerts@mail.danyalabbas.dev>",
      to: "ali@example.com",
      replyTo: "spam@danyalabbas.dev",
      subject: "Hi",
      html: "<p>Hi</p>",
      text: "Hi",
      headers: { "List-Unsubscribe": "<https://x>" },
    },
    { apiKey: "re_key", fetchImpl, sleep: async () => {} }
  );
  assert.deepEqual(result, { id: "email_123" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer re_key");
  const payload = JSON.parse(calls[0].init.body);
  assert.deepEqual(payload, {
    from: "NED <alerts@mail.danyalabbas.dev>",
    to: ["ali@example.com"],
    subject: "Hi",
    html: "<p>Hi</p>",
    text: "Hi",
    reply_to: "spam@danyalabbas.dev",
    headers: { "List-Unsubscribe": "<https://x>" },
  });
});

test("sendWithResend retries once on 429/5xx/network errors but not on 4xx", async () => {
  const sleeps = [];
  const message = { from: "a@b.c", to: "x@y.zz", subject: "s", html: "h", text: "t" };

  // 429 then 200
  let attempt = 0;
  const flaky = async () => {
    attempt += 1;
    if (attempt === 1) {
      return new Response(JSON.stringify({ message: "rate limited" }), {
        status: 429,
        headers: { "retry-after": "1" },
      });
    }
    return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
  };
  const ok = await sendWithResend(message, {
    apiKey: "k",
    fetchImpl: flaky,
    retries: 1,
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.deepEqual(ok, { id: "ok" });
  assert.deepEqual(sleeps, [1000], "Retry-After (capped at 3s) is respected");

  // 422 -> no retry
  let validationCalls = 0;
  const invalid = async () => {
    validationCalls += 1;
    return new Response(JSON.stringify({ name: "validation_error", message: "Invalid `from` field" }), {
      status: 422,
    });
  };
  await assert.rejects(
    () => sendWithResend(message, { apiKey: "k", fetchImpl: invalid, retries: 2, sleep: async () => {} }),
    (err) => err instanceof ResendError && err.status === 422 && /Invalid `from`/.test(err.message) && err.retryable === false
  );
  assert.equal(validationCalls, 1);

  // 500 twice -> retries exhausted, throws
  let serverCalls = 0;
  const broken = async () => {
    serverCalls += 1;
    return new Response("upstream exploded", { status: 502 });
  };
  await assert.rejects(
    () => sendWithResend(message, { apiKey: "k", fetchImpl: broken, retries: 1, sleep: async () => {} }),
    (err) => err instanceof ResendError && err.status === 502 && /HTTP 502/.test(err.message)
  );
  assert.equal(serverCalls, 2);

  // network error -> retried once, then succeeds
  let netCalls = 0;
  const netFlaky = async () => {
    netCalls += 1;
    if (netCalls === 1) throw new Error("ECONNRESET");
    return new Response(JSON.stringify({ id: "after_retry" }), { status: 200 });
  };
  const netOk = await sendWithResend(message, {
    apiKey: "k",
    fetchImpl: netFlaky,
    retries: 1,
    sleep: async () => {},
  });
  assert.deepEqual(netOk, { id: "after_retry" });
  assert.equal(netCalls, 2);
});

test("sendWithResend fails fast without an API key", async () => {
  await assert.rejects(
    () => sendWithResend({ from: "a@b.c", to: "x@y.zz", subject: "s", html: "h", text: "t" }, { apiKey: "" }),
    /RESEND_API_KEY is not configured/
  );
});
