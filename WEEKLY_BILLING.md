# Weekly billing

Every Friday at 23:00 UTC (3 PM Pacific in winter, 4 PM in summer) the site bills each client that has
**Automatic billing** switched on in the Takeover desktop app. Nobody presses anything.

For each of those clients it:

1. gathers the billable hours that are not on an invoice yet, up to and including that Friday
2. raises the invoice at the client's hourly rate and marks those hours as billed
3. makes the Stripe payment link
4. emails the client the invoice, with the PDF attached, the pay button, and the list of work it covers
5. adds it to the client's timeline and records the run in `billing_runs`

No billable hours means no invoice and no email.

The client never sees the log. The email and the PDF carry a short written account of the work: a paragraph
or two that Axon writes from the entries' notes, then the total time worked. No commit messages, no
repository or file names, no count of commits and no day-by-day list reach the client. The same rule holds
on the client's own page (`/c/<key>`), which shows a few paragraphs covering the last 60 days.

Nobody reviews the account before it goes, so it is kept on a short lead (`src/lib/clientWords.ts`): it may
use only what the notes say, it is capped in length, and anything that still reads like the log is thrown
out. If Axon fails, the account is built from the notes a person typed, and from one plain sentence when
nobody typed any. So write entry notes the way you would want a client to read them: they are what Axon
works from, and what stands in when it is down.

If anything does not go out (a failure, or a client skipped for a missing email or rate), the job emails
`unfold@codewithali.com` the same day with the client and the reason.

## How often

Each client has a schedule, set in the app: every Friday, every other Friday, or the last Friday of the
month. The job still runs every Friday and skips the clients that are not due.

## Copies

The CEO and COO get a blind copy of every invoice the job sends. Their addresses are read from the
employee table (rank 99 and up). `BILLING_COPY_TO` adds more.

## Trying it from the app

On a client's page, the Automatic billing menu has two things that never bill anyone:

- **Preview the next invoice** works out what the next run would bill and changes nothing.
- **Send me a test** emails you the invoice and PDF, marked as a test, with no invoice number and no pay
  button. Nothing is raised, no hours are marked, and the client is not emailed. It can only be sent to
  the CEO or COO's own address.

These go through `POST /api/billing/run`, which cannot run the real billing.

## Reminders for unpaid invoices

A second job runs every day at 17:00 UTC. For a client with **Remind about unpaid invoices** switched on,
it sends a polite reminder 7 days after an invoice went out and one more at 14 days, then stops and emails
you. It only touches invoices linked to that client, never older than 60 days, and never one that is paid.
`/api/cron/invoice-reminders?dry=1` lists what would go without sending.

## The Friday summary

After each full run you and Hanif get one email: what was billed, what was paid in the last seven days,
what is still owed (invoices linked to a client), and the hours each person logged.

## The client's page

A client can be given a private link, made in the app, to a page showing their invoices, what is paid, a
pay button for what is not, and the work done in the last 60 days. Making a new link switches the old one
off. The page is at `/c/<key>`.

## Notifications

Every invoice sent, paid, reminded or failed, and each summary, is written to the `notifications` table.
The phone app will read and push from it.

## Before it can run

- Run `migrations/billing_auto_01.sql` from the desktop repo in Supabase.
- The site's environment needs `CRON_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE`,
  `STRIPE_SECRET_KEY` and `RESEND_API_KEY`. These are the ones the other routes already use.
- `ANTHROPIC_API_KEY` for the written account. Without it the email carries the notes a person typed instead.
- Optional: `BILLING_ALERT_TO`, to send the "did not go out" email somewhere other than
  `unfold@codewithali.com`.
- Optional: `BILLING_COPY_TO`, a comma-separated list of addresses that get a blind copy of every
  invoice the job sends. Worth setting while this is new.
- A client is billed only when it is switched on, marked Active, and has a contact email and an hourly rate.

## Checking it by hand

A dry run works out what would be billed and changes nothing:

```
curl -H "Authorization: Bearer $CRON_SECRET" "https://<the site>/api/cron/weekly-billing?dry=1"
```

Add `&client=<the client's id>` to look at one client. Without `dry=1` the same address does the real
thing, at once, for every client that is switched on.

## When something fails

| What happened | What the job does |
| --- | --- |
| No contact email, no rate, or not Active | Skips the client and records why. |
| Total under $0.50 | Skips. The hours stay unbilled for next week. |
| The hours were invoiced by something else in the same moment | Removes the invoice it just made. Sends nothing. |
| Only some hours could be marked | Keeps the invoice, sends nothing, records it as failed. Check the invoice. |
| Stripe could not make the link | Keeps the invoice and its hours, sends nothing, records it as failed. |
| The email was refused | Same: the invoice stays, nothing is retried. Send it from the app. |

A failed run shows on the client's page in the app and under "Needs you" on Home. Hours are marked the
moment the invoice exists, so a failure never leads to the same hours being billed twice.

The code is in `src/lib/billing/` and `src/app/api/cron/weekly-billing/`. The tests are in
`tests/weekly-billing.test.ts`.
