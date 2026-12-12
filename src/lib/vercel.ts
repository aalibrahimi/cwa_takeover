/**
 * vercel.ts. Reads and sets environment variables on the team's Vercel projects, for the vault in the
 * Takeover desktop app.
 *
 * A value passes through here on its way to Vercel and is kept nowhere: not in the database, not in a log,
 * not in an error. Vercel stores it as "sensitive", which means it cannot be read back, by this code or in
 * Vercel's own dashboard.
 *
 * Env: VERCEL_TOKEN (an access token scoped to the team), VERCEL_TEAM (the team's slug; "codewithali" when unset).
 */

/** One environment variable as Vercel lists it. The value is never asked for. */
export interface EnvName {
  key: string;
  /** Where it applies: "production", "preview", "development". */
  targets: string[];
  /** When it was last set. */
  updatedAt: string | null;
}

/** Where a variable may be set. A sensitive variable cannot be set for development. */
export const TARGETS = ["production", "preview"] as const;
/** A variable's name: capitals, digits and underscores, as every env file writes them. */
export const KEY_NAME = /^[A-Z][A-Z0-9_]{1,79}$/;
/** A project's name or id, as it appears in an address. */
export const PROJECT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

/**
 * Calls Vercel's API for the team.
 * @param method The HTTP method.
 * @param path The path after the host, starting with a slash, without the team.
 * @param body The JSON body, if any.
 * @returns What Vercel answered, or its reason for refusing. The reason never carries a value that was sent.
 */
async function vercel(method: "GET" | "POST", path: string, body?: unknown): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  const token = process.env.VERCEL_TOKEN;
  if (!token) return { ok: false, error: "VERCEL_TOKEN is not set on the website. Add it in Vercel once, by hand." };
  const team = process.env.VERCEL_TEAM || "codewithali";
  try {
    const res = await fetch(`https://api.vercel.com${path}${path.includes("?") ? "&" : "?"}slug=${encodeURIComponent(team)}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: String((data.error as { message?: string } | undefined)?.message ?? `Vercel answered ${res.status}.`).slice(0, 300) };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Vercel could not be reached." };
  }
}

/**
 * The team's projects, by name.
 * @returns The names, in the order Vercel lists them, or why they could not be read.
 */
export async function projects(): Promise<{ ok: true; names: string[] } | { ok: false; error: string }> {
  const out = await vercel("GET", "/v9/projects?limit=100");
  if (!out.ok) return out;
  return { ok: true, names: ((out.data.projects as { name?: string }[] | undefined) ?? []).map((p) => p.name ?? "").filter(Boolean) };
}

/**
 * The names of the variables set on a project. No value is read.
 * @param project The project's name.
 */
export async function envNames(project: string): Promise<{ ok: true; names: EnvName[] } | { ok: false; error: string }> {
  const out = await vercel("GET", `/v9/projects/${encodeURIComponent(project)}/env`);
  if (!out.ok) return out;
  const envs = (out.data.envs as { key?: string; target?: string[] | string; updatedAt?: number }[] | undefined) ?? [];
  return { ok: true, names: envs.filter((e) => e.key).map((e) => ({ key: e.key!, targets: Array.isArray(e.target) ? e.target : e.target ? [e.target] : [], updatedAt: e.updatedAt ? new Date(e.updatedAt).toISOString() : null })).sort((a, b) => a.key.localeCompare(b.key)) };
}

/**
 * Sets a variable on a project, replacing it if it is already there. It takes effect on the next deploy.
 * @param project The project's name.
 * @param key The variable's name.
 * @param value Its value. Sent to Vercel and kept nowhere else.
 * @param targets Where it applies.
 * @param plain True for a value that is not a secret (an address, an id): it is stored so it can be read back in Vercel's dashboard. A secret is stored as sensitive, which cannot be.
 * @returns ok, or Vercel's reason with the value taken out of it.
 */
export async function setEnv(project: string, key: string, value: string, targets: string[], plain = false): Promise<{ ok: true } | { ok: false; error: string }> {
  const out = await vercel("POST", `/v10/projects/${encodeURIComponent(project)}/env?upsert=true`, { key, value, type: plain ? "encrypted" : "sensitive", target: targets, comment: "Set from the Takeover vault" });
  /**
   * A reason with the value removed, in case Vercel repeated it.
   * @param reason What Vercel said.
   */
  const safe = (reason: string) => (value.length >= 4 ? reason.split(value).join("[value]") : reason).slice(0, 300);
  if (!out.ok) return { ok: false, error: safe(out.error) };
  const failed = (out.data.failed as { error?: { message?: string } }[] | undefined) ?? [];
  if (failed.length) return { ok: false, error: safe(failed[0].error?.message ?? "Vercel did not set it.") };
  return { ok: true };
}

/**
 * Deploys a project's production again from the build it is serving now, so variables that were just set
 * take effect. Nothing about the code changes.
 * @param project The project's name.
 * @returns ok, or why it could not be started.
 */
export async function redeploy(project: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const latest = await vercel("GET", `/v7/deployments?projectId=${encodeURIComponent(project)}&target=production&state=READY&limit=1`);
  if (!latest.ok) return latest;
  const id = ((latest.data.deployments as { uid?: string }[] | undefined) ?? [])[0]?.uid;
  if (!id) return { ok: false, error: `${project} has no finished production deploy to repeat.` };
  const out = await vercel("POST", "/v13/deployments?forceNew=1", { name: project, deploymentId: id, target: "production" });
  return out.ok ? { ok: true } : out;
}
