/**
 * sign-out.test.ts. The signature this website puts on its requests to the B2B site.
 *
 *   bun test
 *
 * The check on the other side lives in the B2B repo (lib/signedRequest.ts). It is written out again here, by
 * hand, so the two cannot drift apart without a test failing.
 */
import { describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { signedBody } from "../src/lib/signOut";

const SECRET = "k".repeat(40);
const NOW = new Date("2026-12-13T09:00:00.000Z");
const MAIL = { user_supa_id: "u1", company_name: "CodeWithAli", to: "someone@biz.example", subject: "Your site", body: "Hi." };

/**
 * What the B2B site works out for a body it received.
 * @param raw The body as it arrived.
 * @param secret The secret it holds.
 */
const expected = (raw: string, secret: string) => {
  const at = (JSON.parse(raw) as { signed_at: string }).signed_at;
  return createHmac("sha256", secret).update(`${at}:${createHash("sha256").update(raw).digest("hex")}`).digest("hex");
};

describe("a request to the B2B site", () => {
  test("carries its time in the body and a signature over the exact bytes sent", () => {
    const out = signedBody(MAIL, SECRET, NOW);
    expect(JSON.parse(out.raw)).toEqual({ ...MAIL, signed_at: "2026-12-13T09:00:00.000Z" });
    expect(out.headers.Authorization).toBe(`Bearer ${expected(out.raw, SECRET)}`);
    expect(out.headers.Authorization).toMatch(/^Bearer [a-f0-9]{64}$/);
  });
  test("a changed body, or another secret, no longer matches", () => {
    const out = signedBody(MAIL, SECRET, NOW);
    expect(out.headers.Authorization).not.toBe(`Bearer ${expected(out.raw.replace("someone@", "other@"), SECRET)}`);
    expect(out.headers.Authorization).not.toBe(`Bearer ${expected(out.raw, "z".repeat(40))}`);
  });
  test("with no secret it goes unsigned, as it did before, and the secret is never in what is sent", () => {
    expect(signedBody(MAIL, undefined, NOW).headers).toEqual({});
    expect(signedBody(MAIL, "short", NOW).headers).toEqual({});
    const out = signedBody(MAIL, SECRET, NOW);
    expect(out.raw + JSON.stringify(out.headers)).not.toContain(SECRET);
  });
});
