/**
 * The Supabase client for the phone app at /app. Unlike the public pages' client (supabase.ts), this one
 * keeps the sign-in on the phone and refreshes it, so the app stays signed in between visits. It uses the
 * public anon key; what a person can see is decided by row-level security in the database, exactly as in
 * the desktop app.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

/** The shared client. Made on first use, in the browser. */
export function getAppSupabase(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are required.");
  client = createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "takeover-phone-auth" } });
  return client;
}
