/**
 * push.test.ts. The Web Push encryption and signature, checked by playing the phone's side.
 *
 *   bun test
 *
 * A message is encrypted with the site's code, then decrypted here the way a browser does it, with a key pair
 * made for the test. If the two do not agree, a real phone would silently show nothing.
 */
import { describe, expect, test } from "bun:test";
import { createDecipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes, verify } from "node:crypto";
import { encryptForBrowser, vapidHeader } from "../src/lib/push";

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

describe("a push", () => {
  test("can be read by the browser it was encrypted for, and by no other", () => {
    const phone = createECDH("prime256v1");
    const p256dh = phone.generateKeys();
    const auth = randomBytes(16);
    const body = encryptForBrowser(Buffer.from('{"title":"Revora paid invoice #31"}'), b64url(p256dh), b64url(auth));

    // The browser's side of RFC 8291.
    const salt = body.subarray(0, 16);
    expect(body.readUInt32BE(16)).toBe(4096);
    const idLength = body.readUInt8(20);
    const sitePublic = body.subarray(21, 21 + idLength);
    const sealed = body.subarray(21 + idLength);
    const read = (ecdh: ReturnType<typeof createECDH>, publicKey: Buffer) => {
      const shared = ecdh.computeSecret(sitePublic);
      const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), publicKey, sitePublic]), 32));
      const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
      const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
      const d = createDecipheriv("aes-128-gcm", key, nonce);
      d.setAuthTag(sealed.subarray(sealed.length - 16));
      return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
    };
    const plain = read(phone, p256dh);
    expect(plain[plain.length - 1]).toBe(2);
    expect(plain.subarray(0, plain.length - 1).toString()).toBe('{"title":"Revora paid invoice #31"}');

    const stranger = createECDH("prime256v1");
    const strangerPublic = stranger.generateKeys();
    expect(() => read(stranger, strangerPublic)).toThrow();
  });

  test("is signed with the site's key, for the push service it is going to", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = privateKey.export({ format: "jwk" }) as { d: string; x: string; y: string };
    const rawPublic = Buffer.concat([Buffer.from([4]), fromB64url(jwk.x), fromB64url(jwk.y)]);
    process.env.VAPID_PUBLIC_KEY = b64url(rawPublic);
    process.env.VAPID_PRIVATE_KEY = jwk.d;

    const header = vapidHeader("https://web.push.apple.com/abc/def", 1_800_000_000_000);
    const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(b64url(rawPublic));
    const [head, claims, signature] = token.split(".");
    expect(JSON.parse(fromB64url(head).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(fromB64url(claims).toString())).toMatchObject({ aud: "https://web.push.apple.com", exp: 1_800_000_000 + 12 * 3600 });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, fromB64url(signature))).toBe(true);
  });
});
