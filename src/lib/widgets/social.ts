/**
 * widgets/social.ts. The studio's pages: what goes out next and how the last post did. Read from this
 * database's own `social_posts` table.
 */
import { db } from "../../app/api/stripe/shared";
import { unread, type Adapter, type Widget } from "./types";

interface Post {
  title: string;
  status: string;
  publish_at: string | null;
  published_at: string | null;
  insights: { saved?: number; shares?: number; reach?: number } | null;
}

/**
 * A moment as a person says it in California: "Sun, Dec 13, 9:00 AM".
 * @param iso The moment.
 */
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" });

export const social: Adapter = async (): Promise<Widget> => {
  try {
    const [queued, out] = await Promise.all([
      db<Post>("GET", "social_posts?select=title,status,publish_at,published_at,insights&status=eq.approved&order=publish_at.asc&limit=30"),
      db<Post>("GET", "social_posts?select=title,status,publish_at,published_at,insights&status=eq.published&order=published_at.desc&limit=14"),
    ]);
    const next = queued[0];
    const last = out[0];
    const kept = (p: Post) => (p.insights?.saved ?? 0) + (p.insights?.shares ?? 0);
    return {
      title: "Social",
      figure: String(queued.length),
      caption: queued.length === 1 ? "post going out" : "posts going out",
      // One point a day, so a day with several posts is one label and not the same date three times.
      line: [...[...out].reverse().reduce((days, p) => days.set((p.published_at ?? "").slice(5, 10), (days.get((p.published_at ?? "").slice(5, 10)) ?? 0) + (p.insights?.reach ?? 0)), new Map<string, number>())].map(([label, value]) => ({ label, value })),
      rows: [
        { label: "Next", value: next ? `${next.title}, ${next.publish_at ? when(next.publish_at) : "no time set"}` : "nothing queued", status: next ? "ok" : "watch" },
        { label: "Last", value: last ? `${last.title}, ${last.published_at ? when(last.published_at) : ""}` : "nothing published yet" },
        { label: "It reached", value: last?.insights?.reach != null ? `${last.insights.reach.toLocaleString("en-US")} accounts` : "no numbers yet" },
        { label: "Saved or shared", value: last?.insights ? String(kept(last)) : "no numbers yet" },
      ],
      status: queued.length ? "ok" : "watch",
      note: queued.length ? "" : "Nothing is queued. Write a week from the Social page.",
    };
  } catch (e) {
    return unread("Social", e instanceof Error ? e.message : "It could not be read.");
  }
};
