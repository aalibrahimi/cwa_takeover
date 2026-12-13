/**
 * GET /api/cron/vault-run
 *
 * Vercel Cron target, every ten minutes (see vercel.json). Carries out the requests in `vault_pushes` that
 * need no founder: a recipe from the menu (src/lib/recipes.ts), or a plain value that is not a secret.
 *
 *   a recipe        The key is made at its provider and set on the Vercel project. Nobody sees it.
 *   a plain value   An address, an id, a name. It is set only when its name does not look like a secret's
 *                   and is not already set on the project: a request can add, never replace.
 *
 * A request for a secret with no recipe is left alone: it waits in the Keys tile for a founder to paste it.
 *
 * Every request carried out, or refused, is said on the founders' phones. A project that had something set
 * is then deployed again from the build it is serving, so the new values take effect with nobody pressing anything.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends.
 *
 * Needs in the database: migrations/vault_01.sql and vault_02.sql (in the desktop repo).
 * Env: CRON_SECRET, VERCEL_TOKEN, VERCEL_TEAM, SUPABASE_URL, SUPABASE_SERVICE_ROLE, and what each recipe needs.
 */

import { timingSafeEqual } from "node:crypto";
import { db } from "../../stripe/shared";
import { cronAuthorized } from "../../../../lib/outreach";
import { pushToPhones } from "../../../../lib/push";
import { recordEvent } from "../../../../lib/events";
import { RECIPES, plainProblem } from "../../../../lib/recipes";
import { KEY_NAME, PROJECT_NAME, envNames, redeploy, setEnv } from "../../../../lib/vercel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The most requests one run carries out. */
const PER_RUN = 5;

/** A request waiting in `vault_pushes` that needs no founder. */
interface Ask {
  id: string;
  project: string;
  key: string;
  targets: string[];
  requested_by: string;
  recipe: string | null;
  plain_value: string | null;
}

export async function GET(req: Request): Promise<Response> {
  if (!cronAuthorized(req, timingSafeEqual)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  let asked: Ask[];
  try {
    asked = await db<Ask>("GET", `vault_pushes?select=id,project,key,targets,requested_by,recipe,plain_value&status=eq.requested&or=(recipe.not.is.null,plain_value.not.is.null)&order=created_at.asc&limit=${PER_RUN}`);
  } catch (e) {
    return Response.json({ error: `${e instanceof Error ? e.message : "The requests could not be read."} Has migrations/vault_02.sql been run?` }, { status: 500 });
  }
  const results: { key: string; project: string; status: "done" | "failed"; error?: string }[] = [];
  for (const r of asked) {
    const out = await carryOut(r, req);
    const targets = r.targets?.length ? r.targets : ["production"];
    // The plain value is cleared once it has been dealt with: the record keeps what was set, not what it was set to.
    await db("PATCH", `vault_pushes?id=eq.${r.id}`, { status: out.ok ? "done" : "failed", error: out.ok ? null : out.error, key: out.key, targets, plain_value: null, done_by: r.recipe ? `recipe ${r.recipe}` : "vault", done_at: new Date().toISOString() }).catch(() => undefined);
    results.push({ key: out.key, project: r.project, status: out.ok ? "done" : "failed", error: out.ok ? undefined : out.error });
    await recordEvent({ kind: out.ok ? "key.set" : "key.failed", title: out.ok ? `${out.key} is set on ${r.project}` : `${out.key} was not set on ${r.project}`, detail: out.ok ? (r.recipe ? `Made by the ${r.recipe} recipe.` : "A plain value.") : out.error, ref: `vault:${r.id}` });
    await pushToPhones(out.ok ? { title: `${out.key} is set on ${r.project}`, body: `${r.recipe ? `Made by the ${r.recipe} recipe` : "A plain value"}, asked for by ${r.requested_by}. It takes effect once the project has deployed again, which is starting now.`, url: "/app?go=updates", tag: "vault" } : { title: `${out.key} was not set on ${r.project}`, body: out.error.slice(0, 170), url: "/app?go=updates", tag: "vault" });
  }
  // What was set only takes effect on a deploy, so each project that got something is deployed again, once.
  const deployed: { project: string; ok: boolean; error?: string }[] = [];
  for (const project of [...new Set(results.filter((r) => r.status === "done").map((r) => r.project))]) {
    const out = await redeploy(project);
    deployed.push({ project, ok: out.ok, error: out.ok ? undefined : out.error });
    if (!out.ok) await pushToPhones({ title: `${project} was not deployed again`, body: `What was set waits for its next deploy. ${out.error}`.slice(0, 170), url: "/app?go=updates", tag: "vault" });
  }
  return Response.json({ results, deployed });
}

/**
 * Carries out one request.
 * @param r The request.
 * @param req The request this run is serving, which a keyless recipe reads Vercel's identity token from.
 * @returns The variable's name, and whether it was set or why not. The reason never carries a secret.
 */
async function carryOut(r: Ask, req: Request): Promise<{ ok: true; key: string } | { ok: false; key: string; error: string }> {
  const targets = (r.targets?.length ? r.targets : ["production"]).filter((t) => t === "production" || t === "preview");
  if (!PROJECT_NAME.test(r.project)) return { ok: false, key: r.key, error: "The project's name is not one." };
  if (!targets.length) return { ok: false, key: r.key, error: "It must apply to production, preview, or both." };
  if (r.recipe) {
    const recipe = RECIPES[r.recipe];
    if (!recipe) return { ok: false, key: r.key, error: `There is no recipe called ${r.recipe}.` };
    const missing = recipe.needs.filter((n) => !process.env[n]);
    if (missing.length) return { ok: false, key: recipe.sets, error: `The recipe needs ${missing.join(" and ")} on the website first.` };
    const made = await recipe.make(r.project, req);
    if (!made.ok) return { ok: false, key: recipe.sets, error: made.error };
    const set = await setEnv(r.project, recipe.sets, made.value, targets);
    return set.ok ? { ok: true, key: recipe.sets } : { ok: false, key: recipe.sets, error: set.error };
  }
  const value = r.plain_value ?? "";
  if (!KEY_NAME.test(r.key)) return { ok: false, key: r.key, error: "The name must be capitals, digits and underscores." };
  const existing = await envNames(r.project);
  if (!existing.ok) return { ok: false, key: r.key, error: existing.error };
  const why = plainProblem(r.key, value, existing.names.map((n) => n.key));
  if (why) return { ok: false, key: r.key, error: why };
  const set = await setEnv(r.project, r.key, value, targets, true);
  return set.ok ? { ok: true, key: r.key } : { ok: false, key: r.key, error: set.error };
}
