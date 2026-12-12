/**
 * POST /api/leads/inbound | /api/leads/find | /api/leads/research | /api/leads/places
 *
 * Leads for the studio. Three doors, two kinds of caller.
 *
 *   inbound    The studio's public website posts each contact-form message here. It is read once to tell a
 *              possible client from a job seeker or spam, and saved to `leads`. Only a possible client is
 *              announced to the founders. Auth: `x-leads-secret` must equal LEADS_INBOUND_SECRET.
 *              Body: { name, email, company?, phone?, service?, budget?, timeline?, details }
 *              200 { status: "ok", kind: "lead" | "job" | "spam" }
 *
 *   find       Searches the web for businesses of a kind in a place. Saves nothing.
 *              Body: { niche, city, count, exclude?: string[] }
 *              200 { status: "ok", businesses: [{ name, website, about }] }
 *
 *   research   Opens one business's website, reads what is plainly there and drafts a first email. Saves
 *              nothing and sends nothing: the desktop app shows the draft to a founder.
 *              Body: { name, website, sender: { name, services, proof: string[], address, plan?, portfolio?: string[] } }
 *              `plan` is what is offered and its price, in a sentence; `portfolio` is sites the studio built, one a line.
 *              200 { status: "ok", result: { email, emails, signals, findings, about, why, idea, offer, phone, contactName, subject, body, followUpSubject, followUpBody } }
 *
 *   places     Reads Google Maps listings fresh by place ID, for showing a lead's name, phone and rating.
 *              Nothing from Google is saved but the ID. Body: { ids: string[] } (at most 40)
 *              200 { status: "ok", places: [{ id, name, phone, rating, reviews, website }] }
 *
 * find, research and places cost money and read other people's websites, so they need both the desktop app's signed
 * request (../../email/signedRequest.ts) and, in `x-user-token`, the Supabase token of a signed-in CEO or COO.
 *
 * Needs in the database: migrations/leads_01.sql (in the desktop repo).
 * Env: LEADS_INBOUND_SECRET (32+ characters, the same value on the public website), ANTHROPIC_API_KEY,
 *      SUPABASE_URL, SUPABASE_SERVICE_ROLE, EMAIL_HMAC_SECRET.
 */

import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { handle } from "hono/vercel";
import { cors } from "hono/cors";
import { readSignedBody } from "../../email/signedRequest";
import { db } from "../../stripe/shared";
import { FOUNDER_RANK, userFromToken } from "../../../../lib/appAuth";
import { domainOf, findBusinesses, research, triage, type FormMessage } from "../../../../lib/leads";
import { notify } from "../../../../lib/notify";
import { placeDetails } from "../../../../lib/places";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const app = new Hono().basePath("/api/leads");
app.use("/*", cors({ origin: "*", allowHeaders: ["Content-Type", "Authorization", "timestamp", "x-user-token", "x-leads-secret"], allowMethods: ["POST", "OPTIONS"], maxAge: 600 }));

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
/**
 * A field as trimmed text of a bounded length, or an empty string.
 * @param v The value sent.
 * @param max The most characters kept.
 */
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

app.post("/inbound", async (c) => {
  const expected = process.env.LEADS_INBOUND_SECRET ?? "";
  const got = c.req.header("x-leads-secret") ?? "";
  if (expected.length < 32 || got.length !== expected.length || !timingSafeEqual(Buffer.from(got), Buffer.from(expected))) return c.json({ error: "Unauthorized" }, 401);
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "Body is not valid JSON." }, 400);
  }
  const m: FormMessage = { name: text(body.name, 120), email: text(body.email, 200).toLowerCase(), company: text(body.company, 160), phone: text(body.phone, 40), service: text(body.service, 80), budget: text(body.budget, 80), timeline: text(body.timeline, 80), details: text(body.details, 4000) };
  if (!EMAIL.test(m.email) || !m.details) return c.json({ error: "`email` and `details` are required." }, 400);

  const { kind, summary } = await triage(m);
  const extra = [m.service && `Wants: ${m.service}`, m.budget && `Budget: ${m.budget}`, m.timeline && `Timeline: ${m.timeline}`].filter(Boolean).join(". ");
  try {
    await db("POST", "leads", { source: "contact_form", kind, stage: "new", business: m.company || null, contact_name: m.name || null, email: m.email, phone: m.phone || null, domain: domainOf(m.email.split("@")[1] ?? "") || null, about: summary || null, why: [m.details, extra].filter(Boolean).join("\n\n") });
  } catch (e) {
    console.error("[leads] could not save the message from", m.email, e);
    return c.json({ error: "The message could not be saved. Has migrations/leads_01.sql been run?" }, 502);
  }
  if (kind === "lead") await notify({ kind: "lead_new", title: `New enquiry from ${m.name || m.email}${m.company ? `, ${m.company}` : ""}`, body: summary, url: "/app", tag: "lead" });
  return c.json({ status: "ok", kind });
});

/**
 * Checks the two things find and research need, and returns the body.
 * @param c The request.
 * @returns The parsed body, or the response to send back when the caller may not ask.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function founderBody(c: any): Promise<{ body: Record<string, unknown> } | { refused: Response }> {
  const raw = await readSignedBody(c);
  const user = await userFromToken(c.req.header("x-user-token")?.trim());
  if (!user) return { refused: c.json({ error: "Sign in to the app again, then retry." }, 401) };
  if (user.rank < FOUNDER_RANK) return { refused: c.json({ error: "Only the CEO or COO can do this." }, 403) };
  try {
    return { body: JSON.parse(raw) as Record<string, unknown> };
  } catch {
    return { refused: c.json({ error: "Body is not valid JSON." }, 400) };
  }
}

app.post("/find", async (c) => {
  const asked = await founderBody(c);
  if ("refused" in asked) return asked.refused;
  const niche = text(asked.body.niche, 80);
  const city = text(asked.body.city, 80);
  if (!niche || !city) return c.json({ error: "`niche` and `city` are required." }, 400);
  const exclude = Array.isArray(asked.body.exclude) ? asked.body.exclude.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase().slice(0, 100)) : [];
  const out = await findBusinesses(niche, city, Number(asked.body.count) || 5, exclude);
  if (!out.ok) return c.json({ error: out.error }, 502);
  return c.json({ status: "ok", businesses: out.businesses });
});

app.post("/research", async (c) => {
  const asked = await founderBody(c);
  if ("refused" in asked) return asked.refused;
  const name = text(asked.body.name, 120);
  const website = text(asked.body.website, 200);
  const s = (asked.body.sender ?? {}) as Record<string, unknown>;
  if (!name || !website) return c.json({ error: "`name` and `website` are required." }, 400);
  if (!text(s.name, 80)) return c.json({ error: "`sender.name` is required." }, 400);
  // The email can only be as concrete as the offer. A word or two produces a sentence that says nothing.
  const services = text(s.services, 500) || text(s.offer, 500);
  if (services.length < 20) return c.json({ error: "Say what the studio does first, in a sentence: the kinds of work it takes on." }, 400);
  const out = await research(name, website, { name: text(s.name, 80), services, proof: Array.isArray(s.proof) ? s.proof.filter((p): p is string => typeof p === "string") : [], address: text(s.address, 200), offer: text(s.plan, 400), portfolio: Array.isArray(s.portfolio) ? s.portfolio.filter((p): p is string => typeof p === "string") : [] });
  if (!out.ok) return c.json({ error: out.error }, 502);
  return c.json({ status: "ok", result: out.result });
});

app.post("/places", async (c) => {
  const asked = await founderBody(c);
  if ("refused" in asked) return asked.refused;
  const ids = Array.isArray(asked.body.ids) ? asked.body.ids.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{10,200}$/.test(x)) : [];
  if (!ids.length) return c.json({ status: "ok", places: [] });
  // Asked fresh each time and never saved: Google's terms let only the place ID be kept.
  const places = await placeDetails(ids);
  return c.json({ status: "ok", places: places.map((p) => ({ id: p.id, name: p.name, phone: p.phone, rating: p.rating, reviews: p.reviews, website: p.website })) });
});

export const POST = handle(app);
export const OPTIONS = handle(app);
