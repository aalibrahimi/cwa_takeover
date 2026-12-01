/**
 * Invoice reminder: a short, polite note to a client that an invoice is still unpaid.
 *
 * Rendered on the server by the daily reminders job (src/lib/billing/reminders.ts). The wording is fixed
 * here; nothing in it is written by a model. The second reminder says it is the last one.
 *
 * This component is stateless and only presentational.
 */

import * as React from "react";
import { Action, Amount, Facts, Frame, Para, Small } from "./_parts";

export interface InvoiceReminderEmailProps {
  /** The client's name, for the greeting. */
  clientName: string;
  invoiceId: string;
  /** What the invoice is for. Optional. */
  invoiceTitle?: string;
  /** The amount owed, as text ("$165.20"). */
  amount: string;
  /** When the invoice was sent, as text ("November 27, 2026"). */
  sentOn: string;
  /** The Stripe payment link, if there is one. */
  payUrl?: string;
  /** True for the second and last reminder. */
  last: boolean;
}

export default function InvoiceReminderEmail({ clientName, invoiceId, invoiceTitle, amount, sentOn, payUrl, last }: InvoiceReminderEmailProps) {
  const rows: [string, string][] = [["Invoice", `#${invoiceId}`]];
  if (invoiceTitle) rows.push(["For", invoiceTitle]);
  rows.push(["Sent on", sentOn]);
  return (
    <Frame preview={`A reminder about invoice #${invoiceId}: ${amount}`} brand="CodeWithAli" footer="Sent from CodeWithAli · codewithali.com">
      <Amount status="Still to pay" amount={amount} />
      <Para>{`Dear ${clientName},`}</Para>
      <Para>{last ? `This is a second note about invoice #${invoiceId}, which is still showing as unpaid. If something about it needs changing, tell us and we will sort it out.` : `A quick reminder that invoice #${invoiceId} is still showing as unpaid. If it has already been taken care of, thank you, and please ignore this note.`}</Para>
      <Facts rows={rows} />
      {payUrl ? <Action href={payUrl}>{`Pay online · ${amount}`}</Action> : null}
      <Small>Questions about this invoice? Reach us at unfold@codewithali.com or +1 (408) 690 4009.</Small>
    </Frame>
  );
}
