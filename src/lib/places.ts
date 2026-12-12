/**
 * places.ts. Local businesses from Google Maps listings (Places API (New), Text Search), for outreach.
 *
 * A web search only returns businesses that already rank, and those have working sites. A listing search
 * returns the ones with reviews and no site, or a Facebook page where a site should be.
 *
 * What is kept from Google is the place ID only: Google's terms allow that to be stored, and not the name,
 * phone number or rating. Those are asked for fresh when the app shows a lead (placeDetails).
 *
 * Env: GOOGLE_PLACES_KEY, a key restricted to Places API (New).
 * Cost: Text Search Enterprise and Place Details Enterprise, each with 1,000 free requests a month.
 */

/** One listing, as Google returned it just now. Nothing here is stored except `id`. */
export interface Place {
  /** Google's place ID. The one thing that may be kept. */
  id: string;
  name: string;
  /** The phone number as it is written in the United States, or null. */
  phone: string | null;
  /** The average rating out of 5, or null when there are no ratings. */
  rating: number | null;
  /** How many ratings it has. */
  reviews: number;
  /** What the listing gives as the website, or null. It may be a social page. */
  website: string | null;
  /** True when Google lists it as operating. */
  open: boolean;
  /** Where it is, for a pin on the map, or null when Google gave no position. Read fresh, never stored. */
  at?: { lat: number; lng: number } | null;
}

/** Which of the three kinds of lead a listing is, or why it is not one. */
export type LeadGroup = "none" | "social" | "site";

/** Pages that stand in for a website on a listing without being one. */
const SOCIAL = /(^|\.)(facebook|fb|instagram|yelp|linktr|linktree|tiktok|x|twitter|nextdoor|thumbtack|angi|homeadvisor|houzz|yellowpages|google|youtube|linkedin|bbb|porch|taskrabbit|wa|whatsapp)\.(com|ee|me|site|org)$/i;

/** Names of franchises and national chains in the four trades. A name that starts with one of these is not a local owner to write to. */
const CHAINS = ["1-800-got-junk", "1800 got junk", "1-800-got junk", "college hunks", "junk king", "junkluggers", "two men and a truck", "loadup", "waste management", "republic services", "u-haul", "pods", "tommy's express", "mister car wash", "quick quack", "take 5", "ziebart", "tint world", "maaco", "caliber collision", "service king", "safelite", "jiffy lube", "valvoline", "pep boys", "home depot", "lowe's", "lowes", "mr. handyman", "mr handyman", "handyman connection", "ace handyman", "re-bath", "bath fitter", "servpro", "servicemaster", "paul davis", "belfor", "the grounds guys", "trugreen", "brightview", "lawn doctor", "weed man", "davey tree", "bartlett tree", "sav a tree", "savatree", "mr. rooter", "roto-rooter", "merry maids", "molly maid", "the maids", "costco", "walmart", "sears", "aaa "];

/**
 * True when a business's name is a franchise or national chain.
 * @param name The name on the listing.
 */
export function isChain(name: string): boolean {
  const n = name.toLowerCase().replace(/[‘’]/g, "'").trim();
  return CHAINS.some((c) => n.startsWith(c) || n.includes(` ${c.trim()} `) || n.endsWith(` ${c.trim()}`));
}

/**
 * Why a listing is not worth looking at, or null when it is: it must be operating, have at least ten
 * reviews, and not be a chain.
 * @param p The listing.
 */
export function unfit(p: Place): string | null {
  if (!p.open) return "not operating";
  if (p.reviews < 10) return "under 10 reviews";
  if (isChain(p.name)) return "a chain";
  return null;
}

/**
 * Which kind of lead a listing is, by what it gives as its website: nothing, a social or directory page,
 * or a site of its own.
 * @param p The listing.
 */
export function groupOf(p: Place): LeadGroup {
  if (!p.website) return "none";
  let host = "";
  try {
    host = new URL(/^https?:\/\//i.test(p.website) ? p.website : `https://${p.website}`).hostname.toLowerCase().replace(/^(www|m|l)\./, "");
  } catch {
    return "none";
  }
  return SOCIAL.test(host) || /(^|\.)(business\.site|sites\.google\.com)$/i.test(host) ? "social" : "site";
}

/**
 * One listing out of what Google sends.
 * @param raw A place from the API.
 */
/**
 * A listing's position as Google gives it, or null when it is missing or not a pair of numbers.
 * @param raw The listing's `location` field.
 */
function latLng(raw: unknown): { lat: number; lng: number } | null {
  const l = raw as { latitude?: unknown; longitude?: unknown } | undefined;
  return l && typeof l.latitude === "number" && typeof l.longitude === "number" ? { lat: l.latitude, lng: l.longitude } : null;
}

function placeOf(raw: Record<string, unknown>): Place {
  const name = (raw.displayName as { text?: string } | undefined)?.text ?? "";
  return { id: String(raw.id ?? ""), name, phone: typeof raw.nationalPhoneNumber === "string" ? raw.nationalPhoneNumber : null, rating: typeof raw.rating === "number" ? raw.rating : null, reviews: typeof raw.userRatingCount === "number" ? raw.userRatingCount : 0, website: typeof raw.websiteUri === "string" ? raw.websiteUri : null, open: (raw.businessStatus ?? "OPERATIONAL") === "OPERATIONAL", at: latLng(raw.location) };
}

const FIELDS = ["id", "displayName", "nationalPhoneNumber", "rating", "userRatingCount", "websiteUri", "businessStatus", "location"];

/**
 * Searches Google Maps listings for a kind of business in a place. One request, up to 20 listings.
 * @param query What to search for, as a person would type it: "junk removal in San Jose, CA".
 * @returns The listings, or why the search could not be made.
 */
export async function searchPlaces(query: string): Promise<{ ok: true; places: Place[] } | { ok: false; error: string }> {
  const key = process.env.GOOGLE_PLACES_KEY;
  if (!key) return { ok: false, error: "GOOGLE_PLACES_KEY is not set on the website." };
  try {
    const res = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST", headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": FIELDS.map((f) => `places.${f}`).join(",") }, body: JSON.stringify({ textQuery: query, pageSize: 20, regionCode: "US", languageCode: "en" }) });
    const body = (await res.json().catch(() => ({}))) as { places?: Record<string, unknown>[]; error?: { message?: string } };
    if (!res.ok) return { ok: false, error: body.error?.message ?? `Google answered ${res.status}.` };
    return { ok: true, places: (body.places ?? []).map(placeOf).filter((p) => p.id) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Google could not be reached." };
  }
}

/**
 * Reads listings fresh by their place IDs, for showing. One request a listing.
 * @param ids Place IDs, at most 40.
 * @returns The listings that could be read. One that could not is left out.
 */
export async function placeDetails(ids: string[]): Promise<Place[]> {
  const key = process.env.GOOGLE_PLACES_KEY;
  if (!key) return [];
  const got = await Promise.all(
    ids.slice(0, 40).map(async (id) => {
      try {
        const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}`, { headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": FIELDS.join(",") } });
        return res.ok ? placeOf((await res.json()) as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }),
  );
  return got.filter((p): p is Place => !!p && !!p.id);
}
