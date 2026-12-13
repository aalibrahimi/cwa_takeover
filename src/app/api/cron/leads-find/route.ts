/**
 * GET /api/cron/leads-find
 *
 * Vercel Cron target, once a day (see vercel.json). Finds local businesses to write to or call, with no
 * desktop open. Each run makes a few listing searches (src/lib/outreach.ts says which), and sorts every
 * listing it has not seen before:
 *
 *   not operating, under 10 reviews, or a chain   left out
 *   no website on the listing                      kept as a lead to call
 *   a social or directory page as the website      kept as a lead to call
 *   a site of its own                              the home page is read. With a strong finding and a public
 *                                                  address, an email is drafted. With a strong finding and no
 *                                                  address, it is kept as a lead to call. Otherwise left out.
 *
 * It sends nothing. A draft waits for a yes (see ../leads-send).
 *
 * From Google only the place ID is kept, as its terms require. A lead's name, phone and rating are asked
 * for fresh when the app shows it. What is read from a business's own site (its name, address, phone) is kept.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends.
 * Query: ?dry=1 searches and sorts but saves and drafts nothing.
 *
 * Needs in the database: migrations/leads_03.sql (in the desktop repo).
 * Env: CRON_SECRET, GOOGLE_PLACES_KEY, ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE.
 */

import { timingSafeEqual } from "node:crypto";
import { db } from "../../stripe/shared";
import { countOf, recordJob } from "../../../../lib/jobRuns";
import { domainOf, research } from "../../../../lib/leads";
import { SENDER, cronAuthorized, searchesFor } from "../../../../lib/outreach";
import { groupOf, searchPlaces, unfit, type Place } from "../../../../lib/places";
import { pushToPhones } from "../../../../lib/push";
import { recordEvent } from "../../../../lib/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** After this long a run reads no more sites, so it always has time left to record what it did. */
const STOP_STARTING_MS = 200_000;
/** The most sites one run reads. Each takes a few seconds, and a draft a few more. */
const SITES_PER_RUN = 14;

export async function GET(req: Request): Promise<Response> {
  if (!cronAuthorized(req, timingSafeEqual)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const dry = new URL(req.url).searchParams.get("dry") === "1";
  if (!process.env.GOOGLE_PLACES_KEY) {
    await recordJob("leads-find", false, "GOOGLE_PLACES_KEY is not set on the website");
    return Response.json({ waiting: "GOOGLE_PLACES_KEY is not set on the website." });
  }
  let seen: Set<string>;
  let domains: Set<string>;
  try {
    seen = new Set((await db<{ place_id: string }>("GET", "places_seen?select=place_id&limit=20000")).map((r) => r.place_id));
    domains = new Set((await db<{ domain: string | null }>("GET", "leads?select=domain&domain=not.is.null&limit=20000")).map((r) => r.domain ?? ""));
  } catch (e) {
    return Response.json({ error: `${e instanceof Error ? e.message : "The database could not be read."} Has migrations/leads_03.sql been run?` }, { status: 500 });
  }

  const started = Date.now();
  const count = { found: 0, call: 0, drafted: 0, skipped: 0, filtered: 0, later: 0 };
  const errors: string[] = [];
  let sites = 0;
  /** Sites this run had no time for. Each is counted once, however many searches returned it. */
  const later = new Set<string>();
  /**
   * Remembers a listing so it is not looked at again.
   * @param id The place ID.
   * @param verdict What was decided about it.
   */
  const remember = async (id: string, verdict: string) => {
    seen.add(id);
    if (!dry) await db("POST", "places_seen", { place_id: id, verdict }).catch(() => undefined);
  };

  for (const search of searchesFor(new Date())) {
    const got = await searchPlaces(search.query);
    if (!got.ok) {
      errors.push(`${search.query}: ${got.error}`);
      continue;
    }
    const campaign = `${search.trade}, ${search.city}`;
    for (const place of got.places) {
      if (seen.has(place.id) || later.has(place.id)) continue;
      count.found++;
      if (unfit(place)) {
        count.filtered++;
        await remember(place.id, "filtered");
        continue;
      }
      const group = groupOf(place);
      if (group !== "site") {
        if (!dry) await db("POST", "leads", { source: "outbound", kind: "lead", stage: "new", place_id: place.id, lead_group: group, call_only: true, campaign, why: group === "none" ? "The listing has reviews and no website." : "The listing gives a social or directory page where a website would be." });
        count.call++;
        await remember(place.id, "lead");
        continue;
      }
      const host = domainOf(place.website ?? "");
      if (!host || domains.has(host)) {
        await remember(place.id, "known");
        continue;
      }
      // Out of time or over the run's share of sites: left unseen, so a later run reads it.
      if (dry || sites >= SITES_PER_RUN || Date.now() - started > STOP_STARTING_MS) {
        later.add(place.id);
        continue;
      }
      sites++;
      const lead = await siteLead(place, host, campaign);
      if (lead === "skipped") count.skipped++;
      else if (lead === "drafted") count.drafted++;
      else count.call++;
      domains.add(host);
      await remember(place.id, lead === "skipped" ? "skipped" : "lead");
    }
  }

  count.later = later.size;
  const summary = `${countOf(count.found, "new listing")}: ${countOf(count.drafted, "draft")} ready, ${count.call} to call, ${count.skipped + count.filtered} left out${count.later ? `, ${count.later} for a later run` : ""}${errors.length ? `. ${errors[0]}` : ""}`;
  if (!dry) {
    await recordJob("leads-find", errors.length === 0, summary);
    if (count.drafted || count.call) await recordEvent({ kind: "leads.found", title: `Outreach found ${countOf(count.drafted + count.call, "new lead")}`, detail: `${countOf(count.drafted, "draft")} ready to read, ${count.call} to call.`, link: "/sales", ref: `leads-found:${new Date().toISOString().slice(0, 13)}` });
    if (count.drafted || count.call) await pushToPhones({ title: "Outreach found new leads", body: `${countOf(count.drafted, "draft")} ready to read, ${count.call} to call.`, url: "/app?go=outreach", tag: "leads-find" });
  }
  return Response.json({ dry, count, errors, summary });
}

/**
 * Reads one business's own site and keeps it as a lead when something strong was found there.
 * @param place The listing, used only for its name while the email is written.
 * @param host The site's host.
 * @param campaign The search it came from.
 * @returns "drafted" when an email was written, "call" when it was kept with no address to write to, and "skipped" when nothing strong was found or the site could not be read.
 */
async function siteLead(place: Place, host: string, campaign: string): Promise<"drafted" | "call" | "skipped"> {
  const out = await research(place.name, host, SENDER);
  if (!out.ok || !out.result.findings.length) return "skipped";
  const r = out.result;
  const drafted = !!r.email && !!r.subject && !!r.body;
  // A site with a strong finding and no draft is still worth a call, when it gives a number.
  if (!drafted && !r.phone) return "skipped";
  await db("POST", "leads", { source: "outbound", kind: "lead", stage: drafted ? "drafted" : "new", place_id: place.id, lead_group: "site", call_only: !drafted, business: r.siteName, website: r.website, domain: host, email: r.email, phone: r.phone, contact_name: r.contactName || null, about: r.about || null, why: r.why || r.findings[0], campaign, offer: r.offer, draft_subject: drafted ? r.subject : null, draft_body: drafted ? r.body : null, follow_subject: drafted ? r.followUpSubject || null : null, follow_body: drafted ? r.followUpBody || null : null, notes: drafted ? r.idea || null : r.faults.length ? `The draft was not kept: ${r.faults.join(", ")}.` : "No public email found on the site." });
  return drafted ? "drafted" : "call";
}
