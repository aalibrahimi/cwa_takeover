/**
 * /api/app/outreach
 *
 * Outreach for the phone app: who to call, the drafts waiting, what went out today, and whether sending is
 * on or stopped. A lead found on Google Maps keeps only Google's place ID, so its name, number and rating
 * are read from the listing as this is asked for and are not saved.
 *
 * GET   everything the page shows.
 * POST  { action, id? } one change:
 *         "called"   note on the lead that it was called today. It stays on the list, below the others.
 *         "talked"   the lead moves to Talked.
 *         "lost"     the lead is not interested and leaves the list.
 *         "drop"     a draft is dropped before sending.
 *         "stop"     sending is stopped by hand. Nothing goes out, said yes to or not, until "resume".
 *         "resume"   sending is allowed again after it stopped itself or was stopped by hand.
 *         "auto"     { on } turns sending without a yes on each draft on or off.
 *
 * Auth: the phone app's sign-in, as `Authorization: Bearer <access token>`. Founders only.
 * Responses: 200, 400 for a change that cannot be read, 401 not signed in, 403 not a founder, 500 the database.
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE, GOOGLE_PLACES_KEY (without it the listings are left out).
 */

import { appUser, FOUNDER_RANK } from "../../../../lib/appAuth";
import { DAILY_CAP, nextSend, phoneOutreach, stoppedByHand, type PhoneRow } from "../../../../lib/outreach";
import { placeDetails } from "../../../../lib/places";
import { db } from "../../stripe/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** At most this many listings are read for one look at the page, since each is a paid request to Google. */
const LISTINGS = 20;
const COLUMNS = "id,business,email,phone,website,stage,kind,lead_group,call_only,place_id,draft_subject,draft_body,why,notes,do_not_contact,sent_at,created_at";

/**
 * Lets a founder through, or says why not.
 * @param req The request.
 * @param seen Called with the founder's name once they are let through.
 * @returns Nothing when the caller is a founder, otherwise the answer to send back.
 */
async function refused(req: Request, seen?: (username: string) => void): Promise<Response | null> {
  const user = await appUser(req);
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  if (user.rank < FOUNDER_RANK) return Response.json({ error: "Founders only." }, { status: 403 });
  seen?.(user.username);
  return null;
}

export async function GET(req: Request): Promise<Response> {
  const no = await refused(req);
  if (no) return no;
  const now = new Date();
  try {
    const since = encodeURIComponent(new Date(now.getTime() - 2 * 86_400_000).toISOString());
    const [open, lately, state] = await Promise.all([
      db<PhoneRow>("GET", `leads?select=${COLUMNS}&kind=eq.lead&stage=in.(new,drafted)&order=created_at.desc&limit=300`),
      db<PhoneRow>("GET", `leads?select=${COLUMNS}&kind=eq.lead&stage=eq.sent&sent_at=gte.${since}&limit=50`),
      db<{ auto: boolean; paused: string | null }>("GET", "outreach_state?select=auto,paused&id=eq.1"),
    ]);
    const rows = [...open, ...lately];
    const ids = rows.filter((r) => r.stage === "new" && r.place_id && !r.do_not_contact).map((r) => r.place_id!).slice(0, LISTINGS);
    const listings = ids.length ? await placeDetails(ids) : [];
    return Response.json({ ...phoneOutreach(rows, listings, now), auto: !!state[0]?.auto, paused: state[0]?.paused ?? null, next: nextSend(now).toISOString(), cap: DAILY_CAP });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "The database could not be read." }, { status: 500 });
  }
}

export async function POST(req: Request): Promise<Response> {
  let who = "";
  const no = await refused(req, (username) => (who = username));
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { action?: string; id?: string; on?: boolean };
  const now = new Date();
  const day = now.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" });
  try {
    if (body.action === "stop") {
      // A reason already there is kept: it says why sending stopped itself, which is worth more than who pressed stop after.
      await db("PATCH", "outreach_state?id=eq.1&or=(paused.is.null,paused.eq.)", { paused: stoppedByHand(who, now), updated_at: now.toISOString() });
    } else if (body.action === "resume") await db("PATCH", "outreach_state?id=eq.1", { paused: null, updated_at: now.toISOString() });
    else if (body.action === "auto" && typeof body.on === "boolean") await db("PATCH", "outreach_state?id=eq.1", { auto: body.on, updated_at: now.toISOString() });
    else if (body.id && /^[0-9a-f-]{36}$/i.test(body.id) && ["called", "talked", "lost", "drop"].includes(body.action ?? "")) {
      const lead = (await db<{ notes: string | null }>("GET", `leads?select=notes&id=eq.${body.id}`))[0];
      if (!lead) return Response.json({ error: "That lead is not there any more." }, { status: 400 });
      const note = (text: string) => [lead.notes?.trim(), text].filter(Boolean).join(" ");
      const patch =
        body.action === "called" ? { notes: note(`Called ${day}, no answer.`) } : body.action === "talked" ? { stage: "talked", notes: note(`Called ${day}, talked.`) } : body.action === "lost" ? { stage: "lost", notes: note(`Called ${day}, not interested.`) } : { stage: "lost", notes: "Draft dropped before sending." };
      await db("PATCH", `leads?id=eq.${body.id}`, { ...patch, updated_at: now.toISOString() });
    } else return Response.json({ error: "That change could not be read." }, { status: 400 });
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "The change was not saved." }, { status: 500 });
  }
}
