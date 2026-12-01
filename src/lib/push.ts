/**
 * Push notifications to the phone app (the web app at /app, added to the home screen).
 *
 * This is the Web Push protocol written out with node:crypto, so the site needs no package for it:
 *   · the message is encrypted for one browser with its public key and secret (RFC 8291, "aes128gcm")
 *   · the request to the browser's push service is signed with this site's own key pair (VAPID, RFC 8292)
 * Each phone that turns notifications on stores a subscription (an address at Apple's or Google's push
 * service, a public key and a secret) in the push_subscriptions table. Only this site reads that table.
 *
 * Env:
 *   VAPID_PUBLIC_KEY    the site's public key, base64url (65 bytes, uncompressed P-256 point)
 *   VAPID_PRIVATE_KEY   the matching private key, base64url (32 bytes). Never NEXT_PUBLIC_.
 *   VAPID_SUBJECT       optional: who to contact about pushes. Defaults to mailto:unfold@codewithali.com
 * Make the pair once with `npx web-push generate-vapid-keys` and put both in the site's environment.
 */

import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";
import { db } from "../app/api/stripe/shared";

export interface PushSubscriptionRow {
  id?: string;
  user_id?: string | null;
  username?: string | null;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** What a push shows on the phone. */
export interface PushMessage {
  title: string;
  body?: string;
  /** Where tapping it goes, as a path on this site. Defaults to /app. */
  url?: string;
  /** Pushes with the same tag replace each other on the lock screen. */
  tag?: string;
}

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/**
 * Encrypts a message for one browser, as the push services require.
 * @param plaintext What to send.
 * @param p256dh The browser's public key, base64url.
 * @param auth The browser's shared secret, base64url.
 * @returns The request body: a short header (salt, record size, this side's public key) and the ciphertext.
 */
export function encryptForBrowser(plaintext: Buffer, p256dh: string, auth: string): Buffer {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  const ecdh = createECDH("prime256v1");
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  // One key from the shared secret and both public keys, then the content key and nonce from that and a fresh salt.
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const salt = randomBytes(16);
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  // 0x02 marks the end of the one and only record.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, sealed]);
}

/**
 * The Authorization header that proves a push comes from this site.
 * @param endpoint The push service address the push is going to.
 * @param now The current time, in milliseconds.
 * @returns The header's value.
 * @throws If the site's key pair is not set.
 */
export function vapidHeader(endpoint: string, now: number): string {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) throw new Error("VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not set in the site's environment.");
  const pub = fromB64url(publicKey);
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: b64url(fromB64url(privateKey)), x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)) } });
  const head = b64url(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: process.env.VAPID_SUBJECT || "mailto:unfold@codewithali.com" })));
  const signature = sign("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${claims}.${b64url(signature)}, k=${publicKey}`;
}

/**
 * Sends one push to one phone.
 * @param sub The phone's subscription.
 * @param message What to show.
 * @returns "sent", "gone" when the phone no longer accepts pushes (the subscription should be removed), or "failed".
 */
export async function sendPush(sub: PushSubscriptionRow, message: PushMessage): Promise<"sent" | "gone" | "failed"> {
  try {
    // Only ever post to a push service over https: the address comes from a browser.
    if (!/^https:\/\//i.test(sub.endpoint)) return "gone";
    const body = encryptForBrowser(Buffer.from(JSON.stringify(message)), sub.p256dh, sub.auth);
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: { Authorization: vapidHeader(sub.endpoint, Date.now()), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "normal" },
      body: new Uint8Array(body),
    });
    if (res.status === 404 || res.status === 410) return "gone";
    return res.ok ? "sent" : "failed";
  } catch (e) {
    console.error("[push] could not send", e);
    return "failed";
  }
}

/**
 * Sends a push to every phone that has notifications on, or to all but one person's phones.
 * Subscriptions the push service says are gone are removed. Never throws.
 * @param message What to show.
 * @param exceptUsername Leave out this person's phones (the sender of a chat message does not need telling).
 * @param onlyUsernames When given, only these people's phones.
 * @returns How many pushes were accepted.
 */
export async function pushToPhones(message: PushMessage, exceptUsername?: string, onlyUsernames?: string[]): Promise<number> {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return 0;
  try {
    const subs = await db<PushSubscriptionRow>("GET", "push_subscriptions?select=id,user_id,username,endpoint,p256dh,auth");
    const lower = (s?: string | null) => (s ?? "").toLowerCase();
    const to = subs.filter((s) => (!exceptUsername || lower(s.username) !== lower(exceptUsername)) && (!onlyUsernames || onlyUsernames.some((u) => lower(u) === lower(s.username))));
    const results = await Promise.all(to.map(async (s) => ({ s, r: await sendPush(s, message) })));
    for (const { s, r } of results) if (r === "gone" && s.id) await db("DELETE", `push_subscriptions?id=eq.${s.id}`).catch(() => undefined);
    return results.filter((x) => x.r === "sent").length;
  } catch (e) {
    console.error("[push] could not push", e);
    return 0;
  }
}
