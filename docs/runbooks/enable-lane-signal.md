# Signal for one company: switching it on (T-399)

How Signal is switched on for a company in **production**, in order, and how to undo each step. Spec: `docs/specs/signal.md`
(sections 4.4, 8, 14). Backlog items: H-126 (the bridge service), H-127 (Robert's yes), H-128 (the database parts), H-129 (this go-live).
The bridge service itself (Railway) is described in `docs/runbooks/signal-bridge.md`.

You (Saurabh) do every production step yourself. The agent never touches production, never sees a secret, and never runs the SQL.

**State on Dec 10, 2026.** The bridge service runs on Railway and answers its health check (H-126; only the Hobby plan is left).
Robert agreed (H-127). The company is Pub K Group (`PKG`, D-124). You link your own Signal account first as the test; Robert links
after your test passes. Nothing below has run yet.

**Two rules for every SQL step.**
1. Open supabase.com → the production project → SQL Editor → New query, paste the **whole** file, Run.
2. The last result of every file is a list of rows. Copy all of them into the chat. If a row says `false`, or the file stops with a
   message, stop and send the message word for word. Every file that refuses says "Nothing was changed", and that is true: each
   runs in one transaction.

## Where the files are

All SQL files are in `supabase/core/bootstrap/manual-migrations/`. That folder is **not in the repository** (gitignored): the
settings file holds the bridge service's real address, which is never committed. The files exist only on the build server.

| File | What it does | It refuses when | Undo |
|---|---|---|---|
| `part-56-T-393-*` to `part-61-T-398-*` (precheck, part, check; H-128) | The six database parts of the portal's Signal code: tables, row security, readers, the send action, "New message". | the part before it is missing; production's functions differ from the repository's (part 60) | `part-61-…-undo.sql` back to `part-56-…-undo.sql`, in that order, only when the agent asks |
| `signal-state.sql` | Reads only: the six parts, per company the settings, the sending switch, the policy, Signal connections, bridge secrets, members by role. Never an address, a name or a number. | never (it only reads) | none needed |
| `enable-lane-signal-PKG.sql` | One new settings version for PKG with the section `signal`: on, read and send, one account per person, only owners link, the bridge's id and address, shown on the group page. | a part missing; PKG not enabled; PKG already has a different `signal` section; the address is not plain `https://` | `undo-enable-lane-signal-PKG.sql` (refuses while a Signal connection or the bridge secrets exist) |
| `enable-signal-policy-PKG.sql` | PKG's policy: Signal text may be kept (only its owner can read it) for 90 days; `signal_send` allowed. | no enabled `signal` section; the sending switch (`approvals_live`) or stored drafts not on: this file never turns them on | `undo-enable-signal-policy-PKG.sql` (the next purge deletes every kept message) |
| `signal-step-up-window-PKG.sql` | The authenticator code counts 8 hours for Signal sends in PKG (D-125). | part 60 missing; the window is already set | ask the agent |

## The order

1. **The database parts, before the portal's Signal pull request is merged (H-128).** For each part from 56 to 61: its
   `-precheck.sql`, then the part, then its `-check.sql`. Paste the rows of each. Then the agent gives you the merge steps.
2. **After the merge and Vercel's deployment:** sync the app in Inngest (the agent gives you the steps; the Signal jobs are new).
3. **State:** run `signal-state.sql`; paste the rows. The three CHECK rows at the end must say `true`.
4. **Settings:** run `enable-lane-signal-PKG.sql`; paste the rows.
5. **Policy:** run `enable-signal-policy-PKG.sql`; paste the rows.
6. **Window:** run `signal-step-up-window-PKG.sql`; paste the rows.
7. **The secrets.** In the portal: Pub K Group → Settings → Connections → the card "Signal bridge" → "Create secrets". The portal
   shows two names and two values, once. Keep that page open. In another tab open Railway → the project → the service →
   "Variables" → "New Variable", and create, by copying each name and value from the portal ("Copy" next to each):
   - `SIGNAL_LANE_PKG_TO_BRIDGE` with its value
   - `SIGNAL_LANE_PKG_FROM_BRIDGE` with its value
   - `SIGNAL_LANES` with the value `PKG`
   - `PORTAL_ORIGIN` with the address you open the portal at: `https://` and the host name, nothing after it

   Then seal the two secret variables (the three-dot menu at the end of the row → "Seal"), press "Deploy" and wait until the
   deployment is active. Back in the portal press "I have copied them", then "Check now": the card says "Reachable".
   Never paste a secret anywhere else: not in the chat, Railway's assistant, an email, a note or a file.
8. **Link (your own Signal first).** Pub K Group → Settings → Connections → the card "Your Signal" → "Link your Signal". A QR code
   appears. On your phone: Signal → Settings → Linked devices → Link new device → scan the code. Keep the portal page open until it
   says "Linked".
9. **The hand check.** From another phone, send a Signal message to the linked account: it shows on Pub K Group → Messages within
   a minute. Reply from the portal: "Unlock sending with your authenticator code", then "Send": the reply arrives on the other
   phone and shows on your own phone as sent by you. Then tell the agent what you saw.
10. **Robert.** When your test is good, Robert signs in to the portal as an owner of Pub K Group and does step 8 with his own phone.
    Your own link can stay (each person sees only their own messages) or be removed with "Disconnect".

## Undo

- **Stop one person's Signal:** on the phone, Signal → Settings → Linked devices → the portal's device → Unlink; then in the
  portal "Your Signal" → "Disconnect". Disconnect deletes that person's kept messages.
- **Stop Signal for the company:** every person disconnects; "Signal bridge" → "Remove"; in Railway delete the two secret
  variables and set `SIGNAL_LANES` to empty, then "Deploy"; then `undo-enable-signal-policy-PKG.sql` and
  `undo-enable-lane-signal-PKG.sql`, only when the agent asks.
- **Something went wrong** (a lost phone, a leak, a broken-into Railway account): follow the first page of
  `docs/runbooks/signal-bridge.md`.
