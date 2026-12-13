/**
 * widgets/index.ts. The list of sources. To add one: write its adapter beside this file and name it here.
 * Nothing else changes: the cron saves it and Home draws it.
 */
import { money } from "./money";
import { paperdesk } from "./paperdesk";
import { sites } from "./sites";
import { social } from "./social";
import type { Adapter } from "./types";

/** Every source, by the name its snapshots are saved under. The order is the order Home shows them in. */
export const ADAPTERS: Record<string, Adapter> = { paperdesk, sites, stripe: money, social };
