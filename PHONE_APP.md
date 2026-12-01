# Takeover on the phone

A small web app at `/app` for the two founders, made to be added to the iPhone home screen. Sign in with
the usual Takeover email and password. Three tabs:

- **Updates**: invoices sent, paid, reminded or failed, and the Friday summary. Notifications are turned on
  for a phone from here.
- **Clients**: each client with what they owe and what they have paid.
- **Chat**: the General channel and your direct messages. Read, and reply.

It is limited to the CEO and COO. It cannot raise an invoice, edit hours or change a setting: that stays on
the desktop.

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

## Chat notifications (optional, one more step)

Money events push on their own because the site creates them. A chat message is written straight to the
database by whoever sent it, so the database has to tell the site:

1. Choose a long random value and set it on Vercel as `PUSH_WEBHOOK_SECRET`.
2. In Supabase: Database > Webhooks > Create. Table `cwa_chat`, event **Insert**, type HTTP Request, method
   POST, URL `https://<the site>/api/push/chat`, and an HTTP header `x-push-secret` with the same value.
3. Make a second webhook the same way for the table `cwa_dm_chat`.

General messages then push to everyone but the sender. Direct messages push to the people in that
conversation but the sender.

## How the push works

`src/lib/push.ts` is the Web Push protocol written with `node:crypto`: the message is encrypted for the one
phone it is going to, and the request is signed with the site's key pair. `tests/push.test.ts` checks both
by playing the phone's side. Subscriptions live in `push_subscriptions`, which only the site can read.
