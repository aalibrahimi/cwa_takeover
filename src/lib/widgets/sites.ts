/**
 * widgets/sites.ts. The team's sites on Vercel: each project's latest production deploy and whether it
 * finished. It does not yet ask each site whether it answers; a deploy that finished is not proof of that.
 *
 * Env: VERCEL_TOKEN, VERCEL_TEAM, which the vault already uses.
 */
import { unread, type Adapter, type Widget, type WidgetStatus } from "./types";

interface Deployment {
  name: string;
  state?: string;
  readyState?: string;
  created: number;
}

/**
 * How long ago a moment was, in a few words: "12 minutes ago", "3 days ago".
 * @param ms The moment, in milliseconds.
 */
function ago(ms: number): string {
  const minutes = Math.max(1, Math.round((Date.now() - ms) / 60_000));
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  return `${Math.round(hours / 24)} days ago`;
}

export const sites: Adapter = async (): Promise<Widget> => {
  const token = process.env.VERCEL_TOKEN;
  if (!token) return unread("Sites", "VERCEL_TOKEN is not set on the website.", "waiting");
  try {
    const team = process.env.VERCEL_TEAM;
    const res = await fetch(`https://api.vercel.com/v6/deployments?limit=60&target=production${team ? `&${team.startsWith("team_") ? "teamId" : "slug"}=${encodeURIComponent(team)}` : ""}`, { headers: { Authorization: `Bearer ${token}` } });
    const body = (await res.json().catch(() => ({}))) as { deployments?: Deployment[]; error?: { message?: string } };
    if (!res.ok) return unread("Sites", body.error?.message ?? `Vercel answered ${res.status}.`);
    // The newest deploy of each project.
    const latest = new Map<string, Deployment>();
    for (const d of body.deployments ?? []) if (!latest.has(d.name)) latest.set(d.name, d);
    const list = [...latest.values()].sort((a, b) => b.created - a.created);
    /**
     * How a deploy stands.
     * @param d The deploy.
     */
    const standing = (d: Deployment): WidgetStatus => {
      const s = d.state ?? d.readyState ?? "";
      return s === "READY" ? "ok" : s === "ERROR" || s === "CANCELED" ? "bad" : "watch";
    };
    const failed = list.filter((d) => standing(d) === "bad");
    return {
      title: "Sites",
      figure: `${list.length - failed.length} of ${list.length}`,
      caption: "last deploy finished",
      line: [],
      rows: list.slice(0, 6).map((d) => ({ label: d.name, value: `${standing(d) === "ok" ? "deployed" : standing(d) === "bad" ? "failed" : "building"} ${ago(d.created)}`, status: standing(d) })),
      status: failed.length ? "bad" : "ok",
      note: failed.length ? `${failed.map((d) => d.name).join(", ")}: the last deploy failed.` : "",
    };
  } catch (e) {
    return unread("Sites", e instanceof Error ? e.message : "Vercel could not be reached.");
  }
};
