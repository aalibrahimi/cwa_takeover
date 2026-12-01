/**
 * Weekly summary: the email the founders get every Friday after the billing run.
 *
 * One look at the week: what was billed, what was paid, what is still owed, and who put in the hours.
 * Rendered on the server by src/lib/billing/summary.ts. Stateless and only presentational.
 */

import * as React from "react";
import { Amount, Facts, Frame, Para, Small } from "./_parts";

export interface WeeklySummaryEmailProps {
  /** The week's last day, as text ("December 4, 2026"). */
  weekEnding: string;
  /** What was billed in this run, as text ("$515.20"). */
  billed: string;
  /** One row per fact: a label and its value. */
  rows: [string, string][];
  /** Lines that need a person: failures and skipped clients. Empty when there are none. */
  attention: string[];
}

export default function WeeklySummaryEmail({ weekEnding, billed, rows, attention }: WeeklySummaryEmailProps) {
  return (
    <Frame preview={`Week ending ${weekEnding}: ${billed} billed`} brand="Takeover" footer="Sent by Takeover every Friday after the billing run.">
      <Amount status={`Billed this week, ending ${weekEnding}`} amount={billed} />
      <Facts rows={rows} />
      {attention.length > 0 ? <Para>{`Needs you: ${attention.join(" ")}`}</Para> : <Para>Nothing needs you from this run.</Para>}
      <Small>The details are on each client&apos;s page in Takeover.</Small>
    </Frame>
  );
}
