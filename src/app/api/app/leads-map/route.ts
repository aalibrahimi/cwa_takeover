/**
 * /api/app/leads-map
 *
 * The Leads map in the desktop app: a picture of Google's map that shows every open lead with a known
 * listing, and where each lead falls in that picture, so the app can draw its own pins and route over it.
 *
 * Only a listing's place ID is kept in the database. Positions are read from Google as this is asked for
 * and are not saved, the same as names and phone numbers.
 *
 * GET   the picture and the pins.
 *       200 { status: "ok", image: string | null, width, height, pins: [{ id, x, y }], off: string[], waiting?: string }
 *       `image` is a data URL. `x` and `y` are fractions of the picture from its top left. `off` is the leads
 *       with no listing, which are not on the map. `waiting` says why there is no picture, when there is none.
 * POST  { action: "locate" } looks up each open lead that has a website and no listing, and keeps the place
 *       ID of the listing whose website is the same. A lead with no certain match is left as it is.
 *       200 { status: "ok", found: number, missed: string[] }
 *
 * Auth: the signed-in person's Supabase token, as `Authorization: Bearer <access token>`. Founders only.
 * Responses: 200, 401 not signed in, 403 not a founder, 500 the database.
 * Needs in the database: migrations/leads_05_map.sql (in the desktop repo).
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE, GOOGLE_PLACES_KEY, GOOGLE_MAPS_KEY (made by the recipe "google-maps-key").
 */

import { appUser, FOUNDER_RANK } from "../../../../lib/appAuth";
import { fit, place, type LatLng } from "../../../../lib/mapView";
import { placeDetails, searchPlaces } from "../../../../lib/places";
import { db } from "../../stripe/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The picture's size before Google doubles it for sharp screens. 640 is the widest Google gives. */
const WIDTH = 640;
const HEIGHT = 420;
/** At most this many lookups in one go, since each is a paid request to Google. */
const LOOKUPS = 30;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
/** Google's map in the app's dark look: near-black land, grey roads, quiet labels, no shop icons. */
const STYLE = ["element:geometry|color:0x121114", "element:labels.text.fill|color:0x8a8782", "element:labels.text.stroke|color:0x0c0b0e", "feature:poi|visibility:off", "feature:transit|visibility:off", "feature:road|element:geometry|color:0x2b292d", "feature:road.highway|element:geometry|color:0x3a363e", "feature:road|element:labels.icon|visibility:off", "feature:water|element:geometry|color:0x0a1a1a", "feature:administrative|element:geometry|visibility:off"];

interface Row {
  id: string;
  business: string | null;
  website: string | null;
  place_id: string | null;
  map_place_id: string | null;
}

/**
 * A JSON answer the desktop app's window is allowed to read.
 * @param body What to answer.
 * @param status The HTTP status.
 */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

/**
 * Lets a founder through, or says why not.
 * @param req The request.
 * @returns Nothing when the caller is a founder, otherwise the answer to send back.
 */
async function refused(req: Request): Promise<Response | null> {
  const user = await appUser(req);
  if (!user) return json({ error: "Sign in first." }, 401);
  if (user.rank < FOUNDER_RANK) return json({ error: "Founders only." }, 403);
  return null;
}

/**
 * A website's host without "www.", for telling whether two addresses are the same site.
 * @param url The address, or nothing.
 */
function host(url: string | null | undefined): string {
  try {
    return new URL(/^https?:/i.test(url ?? "") ? url! : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

/** The open leads, with what the map needs of each. */
const open = () => db<Row>("GET", "leads?select=id,business,website,place_id,map_place_id&kind=eq.lead&stage=neq.lost&do_not_contact=not.is.true&order=created_at.asc&limit=200");

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

export async function GET(req: Request): Promise<Response> {
  const no = await refused(req);
  if (no) return no;
  try {
    const rows = await open();
    const listed = rows.filter((r) => r.place_id || r.map_place_id).slice(0, 40);
    const details = listed.length ? await placeDetails(listed.map((r) => (r.place_id ?? r.map_place_id)!)) : [];
    const at = new Map<string, LatLng>();
    for (const r of listed) {
      const p = details.find((d) => d.id === (r.place_id ?? r.map_place_id));
      if (p?.at) at.set(r.id, p.at);
    }
    const off = rows.filter((r) => !at.has(r.id)).map((r) => r.id);
    if (at.size === 0) return json({ status: "ok", image: null, width: WIDTH, height: HEIGHT, pins: [], off, waiting: "No lead has a listing with a position yet." });
    const view = fit([...at.values()], WIDTH, HEIGHT);
    const pins = [...at.entries()].map(([id, p]) => ({ id, ...place(p, view) }));
    const key = process.env.GOOGLE_MAPS_KEY;
    if (!key) return json({ status: "ok", image: null, width: WIDTH, height: HEIGHT, pins, off, waiting: "GOOGLE_MAPS_KEY is not set on the website yet." });
    const url = `https://maps.googleapis.com/maps/api/staticmap?center=${view.center.lat.toFixed(6)},${view.center.lng.toFixed(6)}&zoom=${view.zoom}&size=${WIDTH}x${HEIGHT}&scale=2&maptype=roadmap&${STYLE.map((s) => `style=${encodeURIComponent(s)}`).join("&")}&key=${key}`;
    const res = await fetch(url);
    if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/")) {
      const said = (await res.text().catch(() => "")).slice(0, 200);
      return json({ status: "ok", image: null, width: WIDTH, height: HEIGHT, pins, off, waiting: `Google did not give the map (${res.status}). ${said}` });
    }
    const image = `data:${res.headers.get("content-type")};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
    return json({ status: "ok", image, width: WIDTH, height: HEIGHT, pins, off });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "The database could not be read." }, 500);
  }
}

export async function POST(req: Request): Promise<Response> {
  const no = await refused(req);
  if (no) return no;
  const body = (await req.json().catch(() => ({}))) as { action?: string };
  if (body.action !== "locate") return json({ error: "That change is not one this route makes." }, 400);
  try {
    const todo = (await open()).filter((r) => !r.place_id && !r.map_place_id && r.business && host(r.website)).slice(0, LOOKUPS);
    let found = 0;
    const missed: string[] = [];
    for (const r of todo) {
      const got = await searchPlaces(`${r.business} San Jose, CA`);
      // Only a listing that gives the same website is taken as the same business. A name alone is not enough.
      const match = got.ok ? got.places.find((p) => host(p.website) === host(r.website)) : undefined;
      if (!match) {
        missed.push(r.business!);
        continue;
      }
      await db("PATCH", `leads?id=eq.${r.id}`, { map_place_id: match.id });
      found++;
    }
    return json({ status: "ok", found, missed });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "The database could not be changed." }, 500);
  }
}
