# Takeover on the phone

A web app at `/app` for the two founders, made to be added to the iPhone home screen. It also works in a
browser tab on a computer, where it uses the full width. Sign in with your email and PIN.

- **Dashboard**: the clock (how long you have been on it today, and one button to clock in or out), what is owed, what was paid this month, the wallet, your open tasks, what needs you, unpaid
  invoices, the hours of the last two weeks and the latest updates. When something waits on a yes, a card
  says how many and from where: the steps Claude waits on are ticked there with one tap (a second tap puts
  one back), emails are one tap from Outreach, and keys and posts are read there and answered on the desktop.
  It uses the desktop inbox's rules (`src/lib/approvals.ts`), so the two counts agree.
- **Tasks**: yours or everyone's. Tick one off with a tap, and the tick shows at once. A new task is a title
  and Add, from Tasks or from the Dashboard's own task card. Under the line are four small buttons: who it is
  for and what it is for, which keep their last choice on that phone, and its priority and its day, which are
  for the next task only. The same four can be typed into the line the way the desktop reads them:
  `Fix the footer @hanif #revora ! fri`.
- **Clients**: each client with what they owe, what they paid, time this month, what is not billed yet and
  whether automatic billing is on. A card opens in place for its invoices and contact.
- **Money**: the wallet (the Stripe balance), card payments this month against last, unpaid and paid
  invoices, and payouts to the bank.
- **Chat**: the General channel and your direct messages. Read, and reply.
- **Updates**: everything you were told about, and the switch for notifications on this device.

On a phone the sections are behind the menu button at the top left.

It is limited to the CEO and COO. It can clock you in and out, tick off and add tasks, tick off what Claude waits on and send chat messages. It cannot raise an
invoice, edit hours or change a setting: that stays on the desktop.

The wallet and the Stripe figures come from `GET /api/app/money`, which reads Stripe with the site's own
`STRIPE_SECRET_KEY` and answers founders only.

## Set up, once

1. **Database.** Run `migrations/phone_01_push.sql` (and `clients_hub_09.sql` if not run yet) from the
   desktop repo in Supabase.
2. **A key pair for push.** On your own machine run:

   ```
   npx web-push generate-vapid-keys
   ```

   Put the two values in the site's environment on Vercel as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`.
   The private one is a secret: never commit it and never prefix it with `NEXT_PUBLIC_`.
3. **Sign-in keys.** The site already needs `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   for the offer pages. The app uses the same two.
4. **Deploy**, then on each iPhone: open `https://<the site>/app` in Safari, tap Share, then
   **Add to Home Screen**. Open Takeover from the home screen, sign in, and tap
   **Turn on notifications for this phone**. On an iPhone, notifications only work from the home-screen app,
   not from a Safari tab.

After that, every invoice sent, paid, reminded or failed, and each Friday summary, arrives as a push.

## Notifications for chat, tasks, clients and hand-made invoices (one more step)

Money events from the Friday run and from Stripe push on their own because the site creates them. A chat
message, a task, a new client or an invoice made by hand is written straight to the database by the desktop
app, so the database has to tell the site:

1. Choose a long random value and set it on Vercel as `PUSH_WEBHOOK_SECRET`. Redeploy.
2. Run `migrations/phone_03_events.sql` from the desktop repo in Supabase.
3. Run the one insert shown at the top of that file, with the site's address and the same secret.

If you made the two dashboard webhooks this file used to describe, delete them, or chat pushes arrive twice.

Who is told (`src/lib/pushEvents.ts`):

| What was written | Who gets a push |
| --- | --- |
| A message in General | Everyone with notifications on, but the sender |
| A direct message | The people in that conversation, but the sender |
| A task given by a founder | The people it was given to, not the one who gave it |
| A new client | Both founders |
| An invoice made by hand, or marked paid | Both founders |

Tasks, clients and invoices also show under Updates. A task someone adds for themselves says nothing.

## How the push works

`src/lib/push.ts` is the Web Push protocol written with `node:crypto`: the message is encrypted for the one
phone it is going to, and the request is signed with the site's key pair. `tests/push.test.ts` checks both
by playing the phone's side. Subscriptions live in `push_subscriptions`, which only the site can read.
