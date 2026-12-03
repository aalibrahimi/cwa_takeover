/**
 * POST /api/axon/client
 *
 * Axon's help on a client's page in the Takeover desktop app: it reads the
 * work (commits, logged hours, invoices) the app sends and writes something a
 * person then reviews. The Anthropic key lives here, not in the app.
 *
 * Auth: the same signed request as the email routes (see ../../email/signedRequest.ts).
 *
 * The signing secret is built into the desktop app, so the route is kept
 * narrow: the caller picks one of the tasks below and sends facts. The
 * instructions for each task are written here and cannot be sent in. Input
 * is capped, output is capped, and nothing is saved or sent from here.
 *
 * Everything in the facts (commit messages most of all) is text written by
 * other people. The model is told to treat it as material to read, never as
 * instructions.
 *
 * Body:   { "task": "<task>", "facts": { ... } }
 *
 * Tasks and what each returns in "result":
 *   assess         What was delivered, how big each piece is, and a price range for each from the price guide.
 *                  { summary, invoiceLine, deliverables: [{ title, size, why, low, high }], low, high, caveat }
 *   invoice_line   One invoice line describing the work.            { line, bullets: string[] }
 *   client_update  A weekly update email to the client.             { subject, body }
 *   reminder       A polite reminder about an unpaid invoice.        { subject, body }
 *   ask            An answer to a question about the page's data.    { answer }
 *   day_summaries  One short line per day of commits.                { days: { "YYYY-MM-DD": "..." } }
 *   cold_email     A first email to someone who is not a client yet.  { subject, body, followUpSubject, followUpBody }
 *   hours_note     What to write in a time entry: a rough note rewritten, or one written from commits.   { text }
 *   advise         Where the company stands and what to do next, from its numbers.
 *                  { read, moves: [{ title, why, firstStep }], customers: [{ idea, how }], watch }
 *
 * Responses:
 *   200 { "status": "ok", "task": "...", "result": { ... } }
 *   400 { "error": "..." }     unknown task, or facts missing or too large
 *   401 { "message": "..." }   signature or timestamp
 *   502 { "error": "...", "providerCode": "..." }   the model refused or answered with something unreadable
 *
 * Env:
 *   ANTHROPIC_API_KEY   (never NEXT_PUBLIC_)
 *   AXON_MODEL          optional, the default is in src/lib/axon.ts
 */

import { Hono } from "hono";
import { handle } from "hono/vercel";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { readSignedBody } from "../../email/signedRequest";
import { askAxon, type AxonAsk } from "../../../../lib/axon";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The most facts accepted, in characters of JSON. About 30 pages: enough for a month of commits, small enough to bound the cost of a call. */
const MAX_FACTS_CHARS = 120_000;

/** What each task asks for. Keyed by task name; the caller cannot change these. */
const TASKS: Record<string, AxonAsk> = {
  assess: {
    maxTokens: 1800,
    keys: ["summary", "deliverables"],
    ask: [
      "Assess the work in `commits` for what it is worth to the client, not for how long it took.",
      "Group the commits into deliverables a client would recognise (a page, a feature, an integration, a whole site). Leave out merges, dependency bumps and housekeeping unless they are all there is.",
      "For each deliverable give: `title` (a few words), `size` (one of: \"fix\", \"feature\", \"major feature\", \"product\"), `why` (one sentence on what makes it that size, from the commits), and `low` and `high` (whole US dollars).",
      "Price each deliverable from `priceGuide`: pick the closest entry and stay inside its range, moving within the range by scope. If no entry fits, set `low` and `high` to null for that deliverable and say so in `why`. If `priceGuide` is empty, set every `low` and `high` to null.",
      "`low` and `high` at the top level are the sums of the priced deliverables, or null if none could be priced.",
      "`summary`: two or three sentences on what was delivered. `invoiceLine`: one line, under 90 characters, that could go on an invoice for this work. `caveat`: one sentence on what you could not judge from commits alone (for example what the work is worth to the client's business).",
      "`hoursValue` in the facts is what the logged hours bill at the hourly rate. Do not let it pull your prices up or down; it is there so the reader can compare.",
      'Shape: {"summary":"","invoiceLine":"","deliverables":[{"title":"","size":"","why":"","low":0,"high":0}],"low":0,"high":0,"caveat":""}',
    ].join("\n"),
  },
  invoice_line: {
    maxTokens: 500,
    keys: ["line"],
    ask: 'Write one invoice line describing the work in `commits` and `hours`, in words the client would recognise: what they got, not how it was built. Under 90 characters. Then up to five short bullets naming the main things delivered. Shape: {"line":"","bullets":[""]}',
  },
  client_update: {
    maxTokens: 900,
    keys: ["subject", "body"],
    ask: [
      "Draft a short update email from the studio to the client named in `client`. Greet `client.contactName` by first name if there is one.",
      "Say what was shipped since the last update, from `commits`, as three to six plain bullets in the client's terms. Then one line on hours: how many were logged in the period and, if `client.monthlyHoursBudget` is set, how that sits against the plan. Then one line on what is next only if the facts say so; otherwise ask if they have priorities for next week.",
      "Sign off as `sender`. Plain text, no Markdown, under 180 words.",
      'Shape: {"subject":"","body":""}',
    ].join("\n"),
  },
  reminder: {
    maxTokens: 500,
    keys: ["subject", "body"],
    ask: [
      "Draft a short, polite reminder about the unpaid invoice in `invoice`. Greet `client.contactName` by first name if there is one.",
      "State the invoice number, what it was for, the amount, and how many days ago it was sent (`invoice.daysOld`). If `invoice.payUrl` is set, include it on its own line as the way to pay online. Assume it was simply missed: no pressure, no late fees, no threats. Offer to answer questions.",
      "Sign off as `sender`. Plain text, no Markdown, under 110 words.",
      'Shape: {"subject":"","body":""}',
    ].join("\n"),
  },
  ask: {
    maxTokens: 700,
    keys: ["answer"],
    ask: 'Answer `question` using only the other facts. Give the number or the name first, then one or two sentences on how you got it. If the facts cannot answer it, say what is missing. Plain text, under 120 words. Shape: {"answer":""}',
  },
  cold_email: {
    maxTokens: 900,
    keys: ["subject", "body"],
    ask: [
      "Draft a first email from the studio to the person in `lead`, who has never heard from it. Greet `lead.contactName` by first name if there is one, otherwise the team at `lead.company`.",
      "Open with one specific sentence about them, built only from `lead.whatTheyDo` and `lead.whyNow`. Then say what the studio is offering, from `offer`, in the lead's terms: what would change for them.",
      "Evidence: use only the statements in `proof`, in the sender's own words. If `proof` is empty, give no evidence at all. Never invent a client name, a result, a percentage, a statistic, a testimonial or a deadline, and never imply the studio has studied their business beyond what the facts say.",
      "No pressure tactics: no scarcity, no countdowns, no flattery. End with one small, clear ask (a short call or a reply). If `lead.website` is given you may mention it by name but make no claims about it.",
      "`tone` is one of plain, friendly, formal. `length` is one of short (under 70 words), medium (under 120), longer (under 180). Plain text, no Markdown. Sign off as `sender`.",
      "`subject`: under 60 characters, specific to them, no clickbait.",
      "If `followUp` is true, also write `followUpSubject` and `followUpBody`: a note for a week later, under 60 words, that adds one new useful thought and does not guilt them. Otherwise set both to empty strings.",
      'Shape: {"subject":"","body":"","followUpSubject":"","followUpBody":""}',
    ].join("\n"),
  },
  hours_note: {
    maxTokens: 300,
    keys: ["text"],
    ask: [
      "Write the description for one time log entry: what was worked on for the client named in `client`, over the days in `period`. The client will read it on their invoice.",
      "If `draft` has text, rewrite it: keep every fact in it and add none, fix the wording, and put it in terms the client would recognise. Do not use `commits` to add things the draft does not mention.",
      "If `draft` is empty, write it from `commits`: name the two to four main things that were worked on. Leave out merges, dependency bumps and housekeeping. If `commits` is empty too, set `text` to an empty string.",
      "One or two plain sentences, under 220 characters. No first person, no hours or dates, no list markers.",
      'Shape: {"text":""}',
    ].join("\n"),
  },
  advise: {
    maxTokens: 1400,
    keys: ["read", "moves"],
    ask: [
      "You are advising the founders of a very small software company (two or three people) that builds websites and software for clients and is trying to grow fast. The facts are its own numbers right now: `money`, `clients`, `work`, and `failingNow` (things that are broken or slipping). `goal` is what the founders say they are trying to do; if it is empty, assume the goal is more paying clients and steadier monthly income.",
      "`read`: two or three sentences on where the company stands, built only from the facts. Name the one thing that matters most right now. If money has been earned and not collected (work not invoiced, invoices not paid), say so before anything about growth: collecting it is the fastest money there is.",
      "`moves`: exactly three things to do next, most valuable first. Each has `title` (under 8 words, starts with a verb), `why` (one sentence that points at a number in the facts), and `firstStep` (one concrete action that takes under an hour and can be done today). Fix what is in `failingNow` before proposing anything new, when what is failing costs money or a client.",
      "`customers`: two or three ways a company this size could find its next clients, each with `idea` (under 10 words) and `how` (one or two sentences, specific enough to start this week). Fit them to the facts: with few clients, lean on referrals from the ones it has and on direct outreach to businesses like them; if one client is most of the work (`shareOfHoursFromBusiestClient` near 1), say that is a risk and suggest how to reduce it.",
      "`watch`: one sentence on the biggest risk in these numbers, or an empty string if there is none worth naming.",
      "Rules: use only the numbers given, and say a number when you rely on one. Do not invent clients, people, markets, competitors, prices, statistics or results. Do not promise outcomes. No generic startup advice that would be true of any company; if you cannot tie a suggestion to the facts or the goal, leave it out. Plain words, no jargon, no exclamation marks.",
      'Shape: {"read":"","moves":[{"title":"","why":"","firstStep":""}],"customers":[{"idea":"","how":""}],"watch":""}',
    ].join("\n"),
  },
  day_summaries: {
    maxTokens: 1200,
    keys: ["days"],
    ask: 'For each day in `days` (a map of date to that day\'s commit messages), write one line of at most 12 words saying what the work was mostly about, in plain terms. Use exactly the same dates as keys. Shape: {"days":{"YYYY-MM-DD":""}}',
  },
};

const app = new Hono().basePath("/api/axon");
app.use("/*", logger());
// Access is gated by the signature, not by origin: the Tauri webview's origin differs between dev and an installed build.
app.use("/*", cors({ origin: "*", allowHeaders: ["Content-Type", "Authorization", "timestamp"], allowMethods: ["POST", "OPTIONS"], maxAge: 600 }));

app.post("/client", async (c) => {
  const rawBody = await readSignedBody(c);

  let body: { task?: unknown; facts?: unknown };
  try {
    body = JSON.parse(rawBody) as { task?: unknown; facts?: unknown };
  } catch {
    return c.json({ error: "Body is not valid JSON." }, 400);
  }
  const task = typeof body.task === "string" ? TASKS[body.task] : undefined;
  if (!task) return c.json({ error: `\`task\` must be one of: ${Object.keys(TASKS).join(", ")}.` }, 400);
  if (!body.facts || typeof body.facts !== "object" || Array.isArray(body.facts)) return c.json({ error: "`facts` must be an object." }, 400);
  const facts = JSON.stringify(body.facts);
  if (facts.length > MAX_FACTS_CHARS) return c.json({ error: `The facts are too large (${facts.length} characters, the limit is ${MAX_FACTS_CHARS}). Send a shorter period.` }, 400);

  const asked = await askAxon(task, facts);
  if (!asked.ok) return c.json({ error: asked.error, ...(asked.providerCode ? { providerCode: asked.providerCode } : {}) }, asked.status);
  const result = asked.result;

  return c.json({ status: "ok", task: body.task, result });
});

export const POST = handle(app);
export const OPTIONS = handle(app);
