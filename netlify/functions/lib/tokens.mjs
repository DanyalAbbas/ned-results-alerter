/*
 * Subscription ids and signed unsubscribe tokens.
 *
 *   id    = sha256 hex of `${email}|${year}|${discipline}` (also the Blobs key suffix)
 *   token = `${id}.${base64url(HMAC-SHA256(id, secret))}`
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function sha256Hex(text) {
  return createHash("sha256").update(String(text)).digest("hex");
}

export function subscriptionId(email, year, discipline) {
  return sha256Hex(`${email}|${year}|${discipline}`);
}

export function signId(id, secret) {
  return createHmac("sha256", String(secret)).update(String(id)).digest("base64url");
}

export function unsubscribeToken(id, secret) {
  return `${id}.${signId(id, secret)}`;
}

/** Returns the subscription id when the token's signature is valid, otherwise null. */
export function verifyUnsubscribeToken(token, secret) {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot >= token.length - 1) return null;
  const id = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^[a-f0-9]{64}$/.test(id)) return null;
  const expected = signId(id, secret);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return null;
  try {
    if (!timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  return id;
}
