/**
 * POST /api/vault/projects | /api/vault/list | /api/vault/set
 *
 * The vault: sets environment variables on the team's Vercel projects from the Takeover desktop app, so a
 * key is pasted once, by a founder, and never passes through an assistant or a chat.
 *
 *   projects   The team's Vercel projects.            Body: {}
 *              200 { status: "ok", projects: string[] }
 *   list       The names of a project's variables. No value is read.   Body: { project }
 *              200 { status: "ok", names: [{ key, targets, updatedAt }] }
 *   set        Sets one variable, replacing it if it is there. It takes effect on the project's next deploy.
 *              Body: { project, key, value, targets: ("production" | "preview")[], request_id? }
 *              `request_id` is the row in `vault_pushes` this carries out, when someone asked for it.
 *              200 { status: "ok" }
 *
 * What is recorded: one row in `vault_pushes` a set, with the project, the name, where, who and when.
 * What is never recorded, logged or returned: the value.
 *
 * Every door needs both the desktop app's signed request (../../email/signedRequest.ts) and, in
 * `x-user-token`, the Supabase token of a signed-in CEO or COO.
 *
 * Needs in the database: migrations/vault_01.sql (in the desktop repo).
 * Env: VERCEL_TOKEN, VERCEL_TEAM, SUPABASE_URL, SUPABASE_SERVICE_ROLE, EMAIL_HMAC_SECRET.
 */

import { Hono } from "hono";
import { handle } from "hono/vercel";
import { cors } from "hono/cors";
import { readSignedBody } from "../../email/signedRequest";
import { db } from "../../stripe/shared";
import { FOUNDER_RANK, userFromToken } from "../../../../lib/appAuth";
import { KEY_NAME, PROJECT_NAME, TARGETS, envNames, projects, setEnv } from "../../../../lib/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const app = new Hono().basePath("/api/vault");
app.use("/*", cors({ origin: "*", allowHeaders: ["Content-Type", "Authorization", "timestamp", "x-user-token"], allowMethods: ["POST", "OPTIONS"], maxAge: 600 }));

/**
 * Checks that the caller is the desktop app with a founder signed in, and returns the body and who it is.
 * @param c The request.
 * @returns The parsed body and the founder's username, or the response to send back when the caller may not ask.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function founder(c: any): Promise<{ body: Record<string, unknown>; username: string } | { refused: Response }> {
  const raw = await readSignedBody(c);
  const user = await userFromToken(c.req.header("x-user-token")?.trim());
  if (!user) return { refused: c.json({ error: "Sign in to the app again, then retry." }, 401) };
  if (user.rank < FOUNDER_RANK) return { refused: c.json({ error: "Only the CEO or COO can do this." }, 403) };
  try {
    return { body: JSON.parse(raw || "{}") as Record<string, unknown>, username: user.username };
  } catch {
    return { refused: c.json({ error: "Body is not valid JSON." }, 400) };
  }
}

app.post("/projects", async (c) => {
  const asked = await founder(c);
  if ("refused" in asked) return asked.refused;
  const out = await projects();
  return out.ok ? c.json({ status: "ok", projects: out.names }) : c.json({ error: out.error }, 502);
});

app.post("/list", async (c) => {
  const asked = await founder(c);
  if ("refused" in asked) return asked.refused;
  const project = typeof asked.body.project === "string" ? asked.body.project.trim() : "";
  if (!PROJECT_NAME.test(project)) return c.json({ error: "`project` is required." }, 400);
  const out = await envNames(project);
  return out.ok ? c.json({ status: "ok", names: out.names }) : c.json({ error: out.error }, 502);
});

app.post("/set", async (c) => {
  const asked = await founder(c);
  if ("refused" in asked) return asked.refused;
  const project = typeof asked.body.project === "string" ? asked.body.project.trim() : "";
  const key = typeof asked.body.key === "string" ? asked.body.key.trim() : "";
  const value = typeof asked.body.value === "string" ? asked.body.value.trim() : "";
  const targets = Array.isArray(asked.body.targets) ? [...new Set(asked.body.targets.filter((t): t is (typeof TARGETS)[number] => (TARGETS as readonly unknown[]).includes(t)))] : [];
  const requestId = typeof asked.body.request_id === "string" && /^[0-9a-f-]{36}$/i.test(asked.body.request_id) ? asked.body.request_id : null;
  if (!PROJECT_NAME.test(project)) return c.json({ error: "`project` is required." }, 400);
  if (!KEY_NAME.test(key)) return c.json({ error: "The name must be capitals, digits and underscores, like GOOGLE_PLACES_KEY." }, 400);
  if (!value || value.length > 8000) return c.json({ error: "The value is empty or too long." }, 400);
  if (!targets.length) return c.json({ error: "Say where it applies: production, preview, or both." }, 400);

  const out = await setEnv(project, key, value, targets);
  const row = { project, key, targets, status: out.ok ? "done" : "failed", error: out.ok ? null : out.error, done_by: asked.username, done_at: new Date().toISOString() };
  try {
    // A set that carries out a request finishes that row. Any other set gets a row of its own.
    if (requestId) await db("PATCH", `vault_pushes?id=eq.${requestId}`, row);
    else await db("POST", "vault_pushes", { ...row, requested_by: asked.username });
  } catch (e) {
    console.error("[vault] the set could not be recorded for", project, key, e instanceof Error ? e.message : e);
  }
  return out.ok ? c.json({ status: "ok" }) : c.json({ error: out.error }, 502);
});

export const POST = handle(app);
export const OPTIONS = handle(app);
