/**
 * GET /api/cron/weekly-billing-summer
 *
 * The same job as ../weekly-billing, under a second address so vercel.json can start it at 22:00 UTC as well
 * as 23:00. During daylight saving 22:00 UTC is 3 PM Pacific, and this is the one that runs; the rest of the
 * year it answers "not the hour". Everything about the job is written in ../weekly-billing/route.ts.
 */

export { GET } from "../weekly-billing/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
