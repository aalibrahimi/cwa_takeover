/**
 * GET /api/cron/social-publish-evening
 *
 * The same job as ../social-publish, under a second address so vercel.json can start it at 02:00 UTC as well
 * as 17:00. That is the evening in California, and it is when the clips page's second clip of the day goes
 * out. Everything about the job is written in ../social-publish/route.ts.
 */

export { GET } from "../social-publish/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Long enough for Instagram to take two videos in. See ../social-publish/route.ts.
export const maxDuration = 300;
