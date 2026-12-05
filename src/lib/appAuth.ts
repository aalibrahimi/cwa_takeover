/**
 * Who is calling, for the routes the phone app uses. The app signs in with Supabase in the browser and sends
 * its access token; this asks Supabase whose token it is and looks the person up in the employee table.
 */

import { db } from "../app/api/stripe/shared";

export interface AppUser {
  id: string;
  username: string;
  rank: number;
}

/** The rank of the CEO and COO. The phone app is limited to them for now. */
export const FOUNDER_RANK = 99;

/**
 * Works out who sent a request from its bearer token.
 * @param req The request.
 * @returns The person, or null when there is no valid sign-in or no employee record for it.
 */
export async function appUser(req: Request): Promise<AppUser | null> {
  return userFromToken(/^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim());
}

/**
 * Works out whose Supabase access token this is. For routes where the bearer header already carries
 * something else (the desktop app's signature), and the token comes in a header of its own.
 * @param token The access token, or nothing.
 * @returns The person, or null when there is no valid sign-in or no employee record for it.
 */
export async function userFromToken(token: string | undefined | null): Promise<AppUser | null> {
  const base = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_SERVICE_ROLE;
  if (!token || !base || !anon) return null;
  try {
    const res = await fetch(`${base}/auth/v1/user`, { headers: { apikey: anon, Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const id = ((await res.json()) as { id?: string }).id;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    const rows = await db<{ username: string | null; role: string | null; role_rank: number | null }>("GET", `employee?supa_id=eq.${id}&select=username,role,role_rank`);
    if (!rows.length) return null;
    // The highest rank among a person's rows is theirs. A founder by role name counts as one even if the rank was never filled in.
    const top = rows.sort((a, b) => Number(b.role_rank ?? 0) - Number(a.role_rank ?? 0))[0];
    const founderByRole = rows.some((r) => ["ceo", "coo"].includes((r.role ?? "").trim().toLowerCase()));
    return { id, username: top.username ?? "", rank: Math.max(Number(top.role_rank ?? 0), founderByRole ? FOUNDER_RANK : 0) };
  } catch (e) {
    console.error("[app auth] could not check the sign-in", e);
    return null;
  }
}
