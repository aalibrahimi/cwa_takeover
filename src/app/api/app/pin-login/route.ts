/**
 * POST /api/app/pin-login
 *
 * Signs a founder into the phone app with their email and a PIN, in place of their password.
 *
 * The PINs are not in this code or in the repo. Each one is kept as a bcrypt hash in the app_pins table, and
 * checked inside the database by check_app_pin(), which also counts wrong tries: five in a row lock that
 * email for fifteen minutes. Only this site can call that function.
 *
 * When the PIN is right, and the email belongs to the CEO or COO, the site asks Supabase for a one-time
 * sign-in token for that account and hands it to the phone, which exchanges it for a normal session. From
 * there everything is the same as a password sign-in: row-level security decides what can be seen.
 *
 * Body:      { "email": "you@example.com", "pin": "1234" }
 * Responses:
 *   200 { "status": "ok", "tokenHash": "..." }
 *   400 { "error": "..." }   bad body
 *   401 { "error": "..." }   wrong email or PIN (the same answer for both, so neither can be guessed apart)
 *   423 { "error": "..." }   too many wrong tries: locked for fifteen minutes
 *   502 { "error": "..." }   the database or the sign-in service refused
 *
 * Needs in the database: migrations/phone_02_pin.sql (in the desktop repo).
 * Env: SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL), SUPABASE_SERVICE_ROLE.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRONG = "That email and PIN don't match.";

/**
 * Calls the Supabase project as the service role.
 * @param path The path after the project address.
 * @param body The JSON body.
 * @returns The response, or null when the site has no address or key for the project.
 */
async function supabase(path: string, body: unknown): Promise<Response | null> {
  const base = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE;
  if (!base || !key) return null;
  return fetch(`${base}${path}`, { method: "POST", headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

export async function POST(req: Request): Promise<Response> {
  let body: { email?: unknown; pin?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: "Body is not valid JSON." }, { status: 400 });
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return Response.json({ error: "Enter your email." }, { status: 400 });
  if (!/^\d{4,8}$/.test(pin)) return Response.json({ error: "The PIN is 4 to 8 digits." }, { status: 400 });

  try {
    // The database checks the PIN and keeps the count of wrong tries, so the count cannot be skipped.
    const checked = await supabase("/rest/v1/rpc/check_app_pin", { p_email: email, p_pin: pin });
    if (!checked) return Response.json({ error: "The site is missing its database address or key." }, { status: 502 });
    if (!checked.ok) return Response.json({ error: "PIN sign-in is not set up yet. Run migrations/phone_02_pin.sql." }, { status: 502 });
    const verdict = (await checked.json()) as string;
    if (verdict === "locked") return Response.json({ error: "Too many wrong tries. Wait fifteen minutes and try again." }, { status: 423 });
    if (verdict !== "ok") return Response.json({ error: WRONG }, { status: 401 });

    // A one-time token for that account, which the phone turns into a session.
    const link = await supabase("/auth/v1/admin/generate_link", { type: "magiclink", email });
    if (!link || !link.ok) return Response.json({ error: "There is no Takeover account for that email." }, { status: 401 });
    const made = (await link.json()) as { hashed_token?: string; properties?: { hashed_token?: string } };
    const tokenHash = made.hashed_token ?? made.properties?.hashed_token;
    if (!tokenHash) return Response.json({ error: "The sign-in service answered without a token." }, { status: 502 });
    return Response.json({ status: "ok", tokenHash });
  } catch (e) {
    console.error("[pin-login] failed", e);
    return Response.json({ error: "Sign-in could not be completed. Try again." }, { status: 502 });
  }
}
