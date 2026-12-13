/**
 * widgets/types.ts. The one plain shape every outside source is turned into, so Home can draw any of them
 * with one tile and never needs to know which service the numbers came from.
 *
 * An adapter is one file here: it asks its source and gives back a Widget. The cron (/api/cron/widgets) runs
 * every adapter and saves each answer in `widget_snapshots` with the time. Home reads that table.
 */

/** How a source stands: fine, worth a look, needing someone, or not set up yet. */
export type WidgetStatus = "ok" | "watch" | "bad" | "waiting";

/** One line under the figure. */
export interface WidgetRow {
  label: string;
  value: string;
  /** How the row stands, when it has a standing of its own. */
  status?: WidgetStatus;
}

/** What a source looks like right now. */
export interface Widget {
  /** The tile's name: "Paperdesk", "Sites". */
  title: string;
  /** The one number or word that leads: "$1,204.10", "3 up". */
  figure: string;
  /** What the figure is, in a few words. */
  caption: string;
  /** Points over time, oldest first, for a line. Empty when the source has no history. */
  line: { label: string; value: number }[];
  /** Up to six lines of detail. */
  rows: WidgetRow[];
  status: WidgetStatus;
  /** One sentence: what is wrong, or what it is waiting for. Empty when all is well. */
  note: string;
}

/** An adapter: asks one source and gives back its widget. It never throws; a failure is a widget that says so. */
export type Adapter = () => Promise<Widget>;

/**
 * The widget for a source that could not be read.
 * @param title The tile's name.
 * @param note Why, in a sentence.
 * @param status "waiting" when it is not set up yet, "bad" when it failed.
 */
export const unread = (title: string, note: string, status: WidgetStatus = "bad"): Widget => ({ title, figure: status === "waiting" ? "Not set up" : "No answer", caption: "", line: [], rows: [], status, note });

/**
 * A number of dollars as money: 1204.1 is "$1,204.10".
 * @param dollars The amount.
 */
export const usd = (dollars: number) => dollars.toLocaleString("en-US", { style: "currency", currency: "USD" });
