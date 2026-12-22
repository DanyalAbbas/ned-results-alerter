import test from "node:test";
import assert from "node:assert/strict";

import {
  handleSubscribe,
  handleUnsubscribe,
  normalizeEmail,
  runCheck,
} from "../netlify/functions/lib/app.mjs";
import { subscriptionId, unsubscribeToken } from "../netlify/functions/lib/tokens.mjs";
import { fakeFetch, jsonRequest, makePage, memoryStores } from "./helpers.mjs";

const ENV = {
  SITE_URL: "https://alerts.example",
  UNSUB_SECRET: "test-unsub-secret",
  MAIL_FROM: "NED Result Alerts <alerts@mail.danyalabbas.dev>",
  REPLY_TO: "spam@danyalabbas.dev",
  RESEND_API_KEY: "re_test_key",
  SEND_GAP_MS: "0",
};
const SUB_URL = "https://alerts.example/api/subscribe";
const UNSUB_URL = "https://alerts.example/api/unsubscribe";
const FIXED_NOW = "2026-12-17T12:00:00.000Z";
const quietLog = { error() {}, log() {} };

async function subscribe(stores, email, year, discipline, env = ENV) {
  const res = await handleSubscribe(
    jsonRequest(SUB_URL, { email, year, discipline, website: "" }),
    { stores, env, now: () => FIXED_NOW }
  );
  const body = await res.json();
  return { res, body };
}

/* ---------------- normalizeEmail + subscribe ---------------- */

test("normalizeEmail trims/lowercases and enforces basic RFC limits", () => {
  assert.equal(normalizeEmail("  Ali.Raza@Example.COM "), "ali.raza@example.com");
  assert.equal(normalizeEmail("no-at-sign"), null);
  assert.equal(normalizeEmail("a@b.c"), null); // TLD needs 2+ chars
  assert.equal(normalizeEmail("a".repeat(65) + "@example.com"), null);
  assert.equal(normalizeEmail(`${"a".repeat(64)}@example.com`), `${"a".repeat(64)}@example.com`);
  assert.equal(normalizeEmail(123), null);
});

test("POST /api/subscribe stores a normalized record and rejects duplicates with 409", async () => {
  const stores = memoryStores();
  const first = await subscribe(stores, "  Ali@Example.com ", "third-year", "physics");
  assert.equal(first.res.status, 201);
  assert.deepEqual(first.body, { ok: true });
  assert.equal(first.res.headers.get("Cache-Control"), "no-store");

  const id = subscriptionId("ali@example.com", "third-year", "physics");
  const rec = await stores.getSubscriber(id);
  assert.deepEqual(rec, {
    id,
    email: "ali@example.com",
    year: "third-year",
    discipline: "physics",
    createdAt: FIXED_NOW,
    active: true,
    notified: [],
  });

  const dup = await subscribe(stores, "ali@example.com", "third-year", "physics");
  assert.equal(dup.res.status, 409);
  assert.match(dup.body.error, /already subscribed/i);
  assert.equal(stores.subs.size, 1);

  // Same email, different result -> separate subscription.
  const other = await subscribe(stores, "ali@example.com", "fourth-year", "physics");
  assert.equal(other.res.status, 201);
  assert.equal(stores.subs.size, 2);
});

test("POST /api/subscribe validates input with 400 and keeps bad bodies out of storage", async () => {
  const stores = memoryStores();
  const cases = [
    ["not json", 400],
    [{ email: "bad", year: "third-year", discipline: "physics" }, 400],
    [{ email: "a@example.com", year: "sixth-year", discipline: "physics" }, 400],
    [{ email: "a@example.com", year: "third-year", discipline: "underwater-basket-weaving" }, 400],
    [{ email: "a@example.com", year: "third-year" }, 400],
    [[], 400],
  ];
  for (const [body, status] of cases) {
    const res = await handleSubscribe(jsonRequest(SUB_URL, body), { stores, env: ENV });
    assert.equal(res.status, status, JSON.stringify(body));
    const parsed = await res.json();
    assert.equal(typeof parsed.error, "string");
  }
  assert.equal(stores.subs.size, 0);

  const getRes = await handleSubscribe(new Request(SUB_URL, { method: "GET" }), { stores, env: ENV });
  assert.equal(getRes.status, 405);
});

test("honeypot field returns 201 but stores nothing", async () => {
  const stores = memoryStores();
  const res = await handleSubscribe(
    jsonRequest(SUB_URL, {
      email: "bot@example.com",
      year: "third-year",
      discipline: "physics",
      website: "http://spam.example",
    }),
    { stores, env: ENV }
  );
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(stores.subs.size, 0);
});

test("re-subscribing after unsubscribe reactivates the record and keeps notified history", async () => {
  const stores = memoryStores();
  const id = subscriptionId("ali@example.com", "third-year", "physics");
  stores.subs.set(id, {
    id,
    email: "ali@example.com",
    year: "third-year",
    discipline: "physics",
    createdAt: "2026-01-01T00:00:00.000Z",
    active: false,
    unsubscribedAt: "2026-02-01T00:00:00.000Z",
    notified: ["undergraduate-results-fall-semester-examinations-2026|physics|third-year"],
  });
  const res = await subscribe(stores, "ali@example.com", "third-year", "physics");
  assert.equal(res.res.status, 201);
  const rec = await stores.getSubscriber(id);
  assert.equal(rec.active, true);
  assert.equal(rec.unsubscribedAt, undefined);
  assert.equal(rec.createdAt, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(rec.notified, ["undergraduate-results-fall-semester-examinations-2026|physics|third-year"]);
});

test("concurrent create race (onlyIfNew false) returns 409 for the loser", async () => {
  const stores = memoryStores();
  const id = subscriptionId("ali@example.com", "third-year", "physics");
  stores.createSubscriber = async () => {
    stores.subs.set(id, {
      id,
      email: "ali@example.com",
      year: "third-year",
      discipline: "physics",
      createdAt: FIXED_NOW,
      active: true,
      notified: [],
    });
    return { modified: false };
  };
  const res = await subscribe(stores, "ali@example.com", "third-year", "physics");
  assert.equal(res.res.status, 409);
});

/* ---------------- unsubscribe ---------------- */

test("GET unsubscribe shows confirmation without deactivating; POST form deactivates", async () => {
  const stores = memoryStores();
  await subscribe(stores, "ali@example.com", "third-year", "physics");
  const id = subscriptionId("ali@example.com", "third-year", "physics");
  const token = unsubscribeToken(id, ENV.UNSUB_SECRET);

  const getRes = await handleUnsubscribe(
    new Request(`${UNSUB_URL}?token=${encodeURIComponent(token)}`),
    { stores, env: ENV, now: () => FIXED_NOW }
  );
  assert.equal(getRes.status, 200);
  assert.match(getRes.headers.get("Content-Type"), /text\/html/);
  const page = await getRes.text();
  assert.match(page, /Unsubscribe from result alerts\?/);
  assert.match(page, /ali@example\.com/);
  assert.match(page, /Physics — Third Year/);
  assert.match(page, /<form method="POST" action="\/api\/unsubscribe"/);
  assert.ok(page.includes(`name="token" value="${token}"`));
  assert.equal((await stores.getSubscriber(id)).active, true, "GET must not unsubscribe (link scanners)");

  const postRes = await handleUnsubscribe(
    new Request(UNSUB_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    }),
    { stores, env: ENV, now: () => FIXED_NOW }
  );
  assert.equal(postRes.status, 200);
  assert.match(await postRes.text(), /You've been unsubscribed/);
  const rec = await stores.getSubscriber(id);
  assert.equal(rec.active, false);
  assert.equal(rec.unsubscribedAt, FIXED_NOW);

  const again = await handleUnsubscribe(new Request(`${UNSUB_URL}?token=${encodeURIComponent(token)}`), {
    stores,
    env: ENV,
  });
  assert.equal(again.status, 200);
  assert.match(await again.text(), /Already unsubscribed/);
});

test("RFC 8058 one-click POST unsubscribes and returns JSON", async () => {
  const stores = memoryStores();
  await subscribe(stores, "ali@example.com", "third-year", "physics");
  const id = subscriptionId("ali@example.com", "third-year", "physics");
  const token = unsubscribeToken(id, ENV.UNSUB_SECRET);

  const res = await handleUnsubscribe(
    new Request(`${UNSUB_URL}?token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    }),
    { stores, env: ENV, now: () => FIXED_NOW }
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, unsubscribed: true });
  assert.equal((await stores.getSubscriber(id)).active, false);
});

test("unsubscribe rejects missing/tampered tokens, unknown records and wrong methods", async () => {
  const stores = memoryStores();
  await subscribe(stores, "ali@example.com", "third-year", "physics");
  const id = subscriptionId("ali@example.com", "third-year", "physics");
  const token = unsubscribeToken(id, ENV.UNSUB_SECRET);

  const missing = await handleUnsubscribe(new Request(UNSUB_URL), { stores, env: ENV });
  assert.equal(missing.status, 400);

  const tampered = await handleUnsubscribe(
    new Request(`${UNSUB_URL}?token=${encodeURIComponent(token.slice(0, -2) + "xx")}`),
    { stores, env: ENV }
  );
  assert.equal(tampered.status, 400);

  const wrongSecret = await handleUnsubscribe(
    new Request(`${UNSUB_URL}?token=${encodeURIComponent(token)}`),
    { stores, env: { ...ENV, UNSUB_SECRET: "other-secret" } }
  );
  assert.equal(wrongSecret.status, 400);

  const unknownToken = unsubscribeToken("a".repeat(64), ENV.UNSUB_SECRET);
  const unknown = await handleUnsubscribe(
    new Request(`${UNSUB_URL}?token=${encodeURIComponent(unknownToken)}`),
    { stores, env: ENV }
  );
  assert.equal(unknown.status, 404);

  const badMethod = await handleUnsubscribe(new Request(UNSUB_URL, { method: "DELETE" }), {
    stores,
    env: ENV,
  });
  assert.equal(badMethod.status, 405);
});

/* ---------------- scheduled check pipeline ---------------- */

test("runCheck: first run seeds silently, then new cells email matching subscribers exactly once", async () => {
  const stores = memoryStores();
  const sent = [];
  const sendEmail = async (message) => {
    sent.push(message);
  };
  await subscribe(stores, "phys3@example.com", "third-year", "physics");
  await subscribe(stores, "phys4@example.com", "fourth-year", "physics");

  let page = makePage({ links: { "Physics|Fourth Year": [{ href: "https://www.neduet.edu.pk/r/phys-4-a.jpg" }] } });
  const run = () =>
    runCheck({
      env: ENV,
      stores,
      fetchImpl: fakeFetch(() => page),
      sendEmail,
      now: () => FIXED_NOW,
      sleep: async () => {},
      log: quietLog,
    });

  const seed = await run();
  assert.equal(seed.seeded, true);
  assert.equal(seed.emailsSent, 0);
  assert.equal(seed.cellsSeen, 1);
  assert.equal(seed.linksSeen, 1);
  assert.equal(sent.length, 0, "seeding must never send emails");
  assert.equal(stores.snapshot.sessionKey, "undergraduate-results-fall-semester-examinations-2026");

  // The second run (first real diff run) sends the already-published Physics/Fourth Year
  // result to the subscriber who signed up for it, but nothing else.
  const second = await run();
  assert.equal(second.seeded, false);
  assert.equal(second.newCells, 0);
  assert.equal(second.emailsSent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "phys4@example.com");
  assert.match(sent[0].subject, /^NEDUET result announced: Physics — Fourth Year \(Fall Semester Examinations 2026\)$/);
  assert.ok(sent[0].html.includes("https://www.neduet.edu.pk/r/phys-4-a.jpg"));
  assert.ok(sent[0].html.includes("Unsubscribe"));
  assert.match(sent[0].headers["List-Unsubscribe"], /^<https:\/\/alerts\.example\/api\/unsubscribe\?token=[^>]+>, <mailto:spam@danyalabbas\.dev\?subject=unsubscribe>$/);
  assert.equal(sent[0].headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");

  const phys4Id = subscriptionId("phys4@example.com", "fourth-year", "physics");
  assert.deepEqual((await stores.getSubscriber(phys4Id)).notified, [
    "undergraduate-results-fall-semester-examinations-2026|physics|fourth-year",
  ]);

  // NEDUET announces Physics / Third Year.
  page = makePage({
    links: {
      "Physics|Fourth Year": [{ href: "https://www.neduet.edu.pk/r/phys-4-a.jpg" }],
      "Physics|Third Year": [{ href: "https://www.neduet.edu.pk/r/phys-3.jpg" }],
    },
  });
  const third = await run();
  assert.equal(third.newCells, 1);
  assert.deepEqual(third.newCellKeys, [
    "undergraduate-results-fall-semester-examinations-2026|physics|third-year",
  ]);
  assert.equal(third.emailsSent, 1);
  assert.equal(third.failed, 0);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].to, "phys3@example.com");
  assert.equal(sent[1].from, ENV.MAIL_FROM);
  assert.equal(sent[1].replyTo, ENV.REPLY_TO);
  assert.match(sent[1].subject, /^NEDUET result announced: Physics — Third Year \(Fall Semester Examinations 2026\)$/);
  assert.ok(sent[1].html.includes("https://www.neduet.edu.pk/r/phys-3.jpg"));
  assert.ok(sent[1].text.includes("https://www.neduet.edu.pk/r/phys-3.jpg"));

  const phys3Id = subscriptionId("phys3@example.com", "third-year", "physics");
  const notified = (await stores.getSubscriber(phys3Id)).notified;
  assert.deepEqual(notified, ["undergraduate-results-fall-semester-examinations-2026|physics|third-year"]);

  // Running again does not resend.
  const fourth = await run();
  assert.equal(fourth.newCells, 0);
  assert.equal(fourth.emailsSent, 0);
  assert.equal(sent.length, 2);

  // A second link in the same cell (e.g. CGPA) is recorded but does not re-alert.
  page = makePage({
    links: {
      "Physics|Fourth Year": [{ href: "https://www.neduet.edu.pk/r/phys-4-a.jpg" }],
      "Physics|Third Year": [
        { href: "https://www.neduet.edu.pk/r/phys-3.jpg" },
        { href: "https://www.neduet.edu.pk/r/phys-3-cgpa.jpg", label: "CGPA" },
      ],
    },
  });
  const fifth = await run();
  assert.equal(fifth.newCells, 0);
  assert.equal(fifth.newLinks, 1);
  assert.equal(fifth.emailsSent, 0);
  assert.equal(sent.length, 2);

  // A late subscriber for the already-published result gets the email on the next run.
  await subscribe(stores, "late@example.com", "third-year", "physics");
  const sixth = await run();
  assert.equal(sixth.emailsSent, 1);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].to, "late@example.com");
});

test("runCheck: a failed send stays pending, state is persisted before sending, and it retries next run", async () => {
  const stores = memoryStores();
  await subscribe(stores, "phys3@example.com", "third-year", "physics");

  const seedPage = makePage({ links: {} });
  const newPage = makePage({ links: { "Physics|Third Year": [{ href: "https://www.neduet.edu.pk/r/phys-3.jpg" }] } });
  let page = seedPage;

  const baseOpts = () => ({
    env: ENV,
    stores,
    fetchImpl: fakeFetch(() => page),
    now: () => FIXED_NOW,
    sleep: async () => {},
    log: quietLog,
  });

  await runCheck({ ...baseOpts(), sendEmail: async () => {} });

  page = newPage;
  let snapshotAtSendTime = null;
  const failingSend = async () => {
    snapshotAtSendTime = await stores.getState();
    throw new Error("Resend API error (HTTP 503)");
  };
  const first = await runCheck({ ...baseOpts(), sendEmail: failingSend });
  assert.equal(first.ok, false);
  assert.equal(first.emailsSent, 0);
  assert.equal(first.failed, 1);
  assert.match(first.lastError, /HTTP 503/);
  assert.ok(
    snapshotAtSendTime.cells["undergraduate-results-fall-semester-examinations-2026|physics|third-year"],
    "state (including the new cell) must be saved before the email is sent"
  );
  const id = subscriptionId("phys3@example.com", "third-year", "physics");
  assert.deepEqual((await stores.getSubscriber(id)).notified, []);

  const sent = [];
  const second = await runCheck({ ...baseOpts(), sendEmail: async (m) => sent.push(m) });
  assert.equal(second.emailsSent, 1);
  assert.equal(second.failed, 0);
  assert.equal(sent.length, 1);
  assert.deepEqual((await stores.getSubscriber(id)).notified, [
    "undergraduate-results-fall-semester-examinations-2026|physics|third-year",
  ]);

  // Already-notified after successful retry.
  const third = await runCheck({ ...baseOpts(), sendEmail: async (m) => sent.push(m) });
  assert.equal(third.emailsSent, 0);
  assert.equal(sent.length, 1);
});

test("runCheck: fetch/HTTP/parse failures abort with the snapshot untouched and no emails", async () => {
  const stores = memoryStores();
  await subscribe(stores, "phys3@example.com", "third-year", "physics");
  const page = makePage({ links: { "Physics|Third Year": [{ href: "https://www.neduet.edu.pk/r/phys-3.jpg" }] } });
  const sent = [];
  const base = {
    env: ENV,
    stores,
    sendEmail: async (m) => sent.push(m),
    now: () => FIXED_NOW,
    sleep: async () => {},
    log: quietLog,
  };

  // Seed with empty page so the physics/third-year cell is not yet known.
  await runCheck({ ...base, fetchImpl: fakeFetch(makePage({ links: {} })) });
  const before = JSON.stringify(stores.snapshot);
  const writesBefore = stores.writes.snapshot;

  await assert.rejects(
    () =>
      runCheck({
        ...base,
        fetchImpl: async () => {
          throw new Error("network down");
        },
      }),
    /Failed to fetch NEDUET page: network down/
  );
  assert.equal(JSON.stringify(stores.snapshot), before);
  assert.equal(stores.writes.snapshot, writesBefore);
  assert.equal(stores.lastRun.ok, false);
  assert.match(stores.lastRun.error, /Failed to fetch/);

  await assert.rejects(
    () => runCheck({ ...base, fetchImpl: fakeFetch("maintenance", { status: 503 }) }),
    /HTTP 503/
  );
  assert.equal(JSON.stringify(stores.snapshot), before);
  assert.equal(stores.writes.snapshot, writesBefore);

  await assert.rejects(
    () => runCheck({ ...base, fetchImpl: fakeFetch("<html><body><p>We are updating the page</p></body></html>") }),
    /Failed to parse NEDUET page/
  );
  assert.equal(JSON.stringify(stores.snapshot), before);
  assert.equal(stores.writes.snapshot, writesBefore);
  assert.equal(sent.length, 0);

  // A successful run afterwards still detects the announcement.
  const ok = await runCheck({ ...base, fetchImpl: fakeFetch(page) });
  assert.equal(ok.emailsSent, 1);
  assert.equal(sent.length, 1);
});

test("runCheck: a new semester re-notifies subscribers with the new session title", async () => {
  const stores = memoryStores();
  const sent = [];
  const sendEmail = async (m) => sent.push(m);
  await subscribe(stores, "phys3@example.com", "third-year", "physics");

  let page = makePage({
    links: { "Physics|Third Year": [{ href: "https://www.neduet.edu.pk/r/fall-phys-3.jpg" }] },
  });
  const opts = {
    env: ENV,
    stores,
    fetchImpl: fakeFetch(() => page),
    sendEmail,
    now: () => FIXED_NOW,
    sleep: async () => {},
    log: quietLog,
  };

  const seed = await runCheck(opts);
  assert.equal(seed.seeded, true);
  assert.equal(sent.length, 0);

  // First diff run tells the subscriber about the Fall result.
  const fall = await runCheck(opts);
  assert.equal(fall.emailsSent, 1);
  assert.match(sent[0].subject, /Physics — Third Year \(Fall Semester Examinations 2026\)/);
  const seedCount = sent.length;
  assert.equal(seedCount, 1);

  page = makePage({
    title: "UNDERGRADUATE RESULTS (SPRING SEMESTER EXAMINATIONS 2027)",
    links: { "Physics|Third Year": [{ href: "https://www.neduet.edu.pk/r/spring-phys-3.jpg" }] },
  });
  const spring = await runCheck(opts);
  assert.equal(spring.sessionChanged, true);
  assert.equal(spring.emailsSent, 1);
  assert.equal(sent.length, 2);
  assert.match(sent[1].subject, /Physics — Third Year \(Spring Semester Examinations 2027\)/);
  assert.ok(sent[1].html.includes("spring-phys-3.jpg"));

  const id = subscriptionId("phys3@example.com", "third-year", "physics");
  const notified = (await stores.getSubscriber(id)).notified;
  assert.equal(notified.length, 2);
  assert.ok(notified.some((k) => k.includes("spring-semester-examinations-2027")));
  assert.ok(notified.some((k) => k.includes("fall-semester-examinations-2026")));
});

test("runCheck: unsubscribed addresses get nothing; reactivated ones get pending alerts", async () => {
  const stores = memoryStores();
  const sent = [];
  const sendEmail = async (m) => sent.push(m);
  await subscribe(stores, "ali@example.com", "third-year", "physics");
  const id = subscriptionId("ali@example.com", "third-year", "physics");
  const token = unsubscribeToken(id, ENV.UNSUB_SECRET);

  let page = makePage({ links: {} });
  const opts = {
    env: ENV,
    stores,
    fetchImpl: fakeFetch(() => page),
    sendEmail,
    now: () => FIXED_NOW,
    sleep: async () => {},
    log: quietLog,
  };
  await runCheck(opts);

  await handleUnsubscribe(
    new Request(UNSUB_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `token=${encodeURIComponent(token)}`,
    }),
    { stores, env: ENV, now: () => FIXED_NOW }
  );

  page = makePage({ links: { "Physics|Third Year": [{ href: "https://www.neduet.edu.pk/r/p3.jpg" }] } });
  const inactiveRun = await runCheck(opts);
  assert.equal(inactiveRun.emailsSent, 0);
  assert.equal(sent.length, 0);

  await subscribe(stores, "ali@example.com", "third-year", "physics");
  const reactivatedRun = await runCheck(opts);
  assert.equal(reactivatedRun.emailsSent, 1);
  assert.equal(sent.length, 1);
});

test("runCheck: spaces sends with SEND_GAP_MS and stops before MAX_RUN_MS (remaining stay pending)", async () => {
  const stores = memoryStores();
  const sent = [];
  const sleeps = [];
  const sendEmail = async (m) => sent.push(m);
  await subscribe(stores, "a@example.com", "third-year", "physics");
  await subscribe(stores, "b@example.com", "third-year", "physics");

  let page = makePage({ links: {} });
  const common = {
    env: ENV,
    stores,
    fetchImpl: fakeFetch(() => page),
    sendEmail,
    now: () => FIXED_NOW,
    log: quietLog,
  };
  await runCheck({ ...common, sleep: async (ms) => sleeps.push(ms) });

  page = makePage({ links: { "Physics|Third Year": [{ href: "https://www.neduet.edu.pk/r/p3.jpg" }] } });

  // Deadline already reached -> nobody is emailed this run.
  const capped = await runCheck({
    ...common,
    env: { ...ENV, MAX_RUN_MS: "0", SEND_GAP_MS: "550" },
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.equal(capped.emailsSent, 0);
  assert.equal(capped.skippedForDeadline, 2);
  assert.equal(sent.length, 0);

  // Next run sends both with a 550 ms gap between them.
  const full = await runCheck({
    ...common,
    env: { ...ENV, MAX_RUN_MS: "25000", SEND_GAP_MS: "550" },
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.equal(full.emailsSent, 2);
  assert.equal(full.skippedForDeadline, 0);
  assert.deepEqual(sleeps, [550]);
  assert.deepEqual(sent.map((m) => m.to), ["a@example.com", "b@example.com"]);
});
