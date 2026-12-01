/**
 * GET /api/push/key
 *
 * The site's public push key, which a browser needs before it can ask for notifications. It is public by
 * design: it only lets a push service check that a push really came from this site.
 *
 * Response: 200 { "key": "<base64url>" }, or 503 when the key pair has not been set up yet.
 */

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const key = process.env.VAPID_PUBLIC_KEY;
  if (!key) return Response.json({ error: "Push is not set up on the site yet (VAPID_PUBLIC_KEY)." }, { status: 503 });
  return Response.json({ key });
}
