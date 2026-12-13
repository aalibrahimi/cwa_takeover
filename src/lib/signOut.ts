/**
 * signOut.ts. Signs a request this website sends to the B2B site (takeover.systems), the way the desktop
 * app signs its requests to this one, so the B2B site can tell a real caller from anyone who knows the address.
 *
 *   Authorization: Bearer <sig>     sig = hmac_sha256_hex(secret, signed_at + ":" + sha256_hex(body))
 *   body:          the JSON, with   "signed_at": "<ISO-8601 UTC>"
 *
 * The time rides in the body, not in a header: the desktop app calls the same route from a webview, where a
 * new header would need CORS to allow it first, and one shape for both callers is simpler to check.
 *
 * The B2B site checks it in its lib/signedRequest.ts.
 */

import { createHash, createHmac } from "node:crypto";

/**
 * Serializes a body once and signs those exact bytes.
 * @param body What to send. `signed_at` is added to it.
 * @param secret The shared secret (EMAIL_HMAC_SECRET). With none, or one too short to be real, the body goes unsigned.
 * @param now The time to sign it at.
 * @returns The text to send as the body, and the headers to send beside it: empty when it is unsigned.
 */
export function signedBody(body: Record<string, unknown>, secret: string | undefined, now: Date): { raw: string; headers: Record<string, string> } {
  const signedAt = now.toISOString();
  const raw = JSON.stringify({ ...body, signed_at: signedAt });
  if (!secret || secret.length < 32) return { raw, headers: {} };
  const bodyHash = createHash("sha256").update(raw).digest("hex");
  return { raw, headers: { Authorization: `Bearer ${createHmac("sha256", secret).update(`${signedAt}:${bodyHash}`).digest("hex")}` } };
}
