# Tasks from the Monday boards: runbook (T-383)

How the Tasks page (the Monday boards) was switched on in **production**, how to undo each step, and how to do the things that
will come up later: move a board to another company, replace the Monday token, give a person access. Spec: `docs/specs/tasks-monday.md`
(section 14). Backlog items: H-119 to H-124.

You (Saurabh) run every production step yourself. The agent never touches production, never sees the token, and never runs the SQL.

**State on Dec 8, 2026.** Steps 1 to 6 below are done for Pub K Group (`PKG`), which holds every board and the one Monday
connection. The boards show on Nichols Group → Tasks, and an owner can edit them. Steps 7 and 8 are open. You do not need to run
anything in this document again unless you are undoing a step, setting up another company, or the database was rebuilt.

**Two rules for every SQL step.**
1. Open supabase.com → the production project → SQL Editor → New query, paste the **whole** file, Run.
2. The last result of every file is a list of rows. Copy all of them into the chat. If a row says `false`, or the file stops with a
   message, stop and send the message word for word. Every file that refuses says "Nothing was changed", and that is true: each
   runs in one transaction.

## Where the files are

All of them are in `supabase/core/bootstrap/manual-migrations/`. That folder is **not in the repository** (gitignored): the files
hold the real Monday board and workspace ids, which are never committed. They exist only on the build server. If that folder is
lost, the database parts can be rebuilt from the migrations named below; the board list must be rebuilt from the other
application's code.

| File | What it does | It refuses when | Undo |
|---|---|---|---|
| `tasks-monday-state.sql` | Reads only: per company the settings version, the `monday` section, the sending switch, the policy, Monday connections, members. One placeholder for a person's sign-in address; the result never shows it. | (never: it only reads) | none needed |
| `part-53-T-377-precheck.sql`, `part-53-T-377.sql`, `part-53-T-377-check.sql` | Migration `20261216100000`: the three portal tables (project ranks, task priorities, completed projects) and the guard that keeps one board in one company. | the migration before it is not recorded; it already ran (fully or half) | ask the agent for a file (none exists; the tables hold portal data) |
| `part-54-T-378-precheck.sql`, `part-54-T-378.sql`, `part-54-T-378-check.sql` | Migration `20261217100000`: the daily Monday call counter. | part 53 not recorded; it already ran | ask the agent for a file |
| `enable-lane-monday-PKG.sql` | One new settings version for PKG with the `monday` section: the dashboards and boards, the hidden boards, the daily call allowance. | part 53 or 54 missing; PKG not enabled; PKG's settings have a section the file does not know; PKG limits its menu; PKG already has a different `monday` section; a board of the file is already in another company | `undo-enable-lane-monday-PKG.sql` |
| `part-55-T-381-precheck.sql`, `part-55-T-381.sql`, `part-55-T-381-check.sql` | Migration `20261218100000`: changes to Monday go through approvals (six action types and their checks). Changes no setting. | parts 53 and 54 not recorded; it already ran; an approval function in production differs from the repository's | `undo-part-55-T-381.sql` (refuses once any Monday change has been made from the portal) |
| `enable-monday-writes-PKG.sql` | Adds `monday` to the company's allowed writes. For PKG this was already in place, so it writes nothing there. | part 55 not recorded; the company is not enabled, or has no policy row or no settings; no enabled `monday` section; the company's sending switch (`approvals_live`) is not on; drafts are not stored. It never changes those two. | `undo-enable-monday-writes-PKG.sql` |
| `monday-step-up-window-PKG.sql` | One new settings version for PKG: "Unlock editing" lasts 8 hours instead of 5 minutes. | part 55 not recorded; PKG is not enabled; PKG has no settings or no `approvals` block; the value is already set; the number is outside 300 to 43,200 seconds | ask the agent (one settings version without the key) |

The precheck files only read. Run a precheck, then the part, then its check.

The two `enable-monday-writes` files name the company in **two** marked places (the change and the check rows). For another
company change both; if only one is changed, the check rows describe the wrong company.

## The order (first-time setup of a company that holds boards)

1. **State query (H-119).** Run `tasks-monday-state.sql`. The agent writes the later files from its rows, never from the documents:
   production differs from them.
2. **Database part 53, then merge the code that needs it.** Precheck, part, check. Only then merge the pull request of T-377.
   The rule for every part: **the SQL runs in production before the pull request that calls it is merged.** Otherwise the deployed
   page calls functions that do not exist yet.
3. **Database part 54**, then the pull request of T-378.
4. **The company's boards.** Run `enable-lane-monday-<COMPANY>.sql`. Expect: one new settings version, `monday` enabled, the number
   of dashboards and boards the file prints at its top, no board in another company.
5. **Connect Monday (H-120).** In Monday, signed in as the user the portal should act as: avatar → Developers → My access tokens →
   Copy. In the portal: the company → Settings → Connections → Monday.com → enter your authenticator code → paste → Connect. The row
   shows "Connected as …". **The token goes only into that field**: never into a chat, an email, a file or a Vercel variable.
   That Monday user must be a full member who can see and edit every board in the settings.
6. **Editing.** Three things, in this order:
   1. Part 55 (precheck, part, check), then merge the pull request with T-381 and T-382.
   2. `enable-monday-writes-<COMPANY>.sql`: needed only where the company's policy does not list `monday` yet. It refuses when the
      company's sending switch is off. That switch is your decision alone and no file here changes it.
   3. `monday-step-up-window-<COMPANY>.sql`: optional. Without it "Unlock editing" lasts 5 minutes.

   Then reload the Tasks page fully and click **Unlock editing** (your authenticator code). Only owners of the company can edit.
7. **A person's access (H-123, open for Robert).** See "Give a person access" below.
8. **Hand check (H-124, open).** On a test task: change a status and a date, rename it, move it to another group, add a task and a
   subitem, post a comment, clear a date, archive it. Look at each in Monday: it shows under the Monday user of step 5, and the
   comment ends with your portal address. Also open the page on the iPhone. Tell the agent anything that does not match.

## Undo, step by step (newest first)

| To undo | Do this | Effect |
|---|---|---|
| The 8-hour unlock | Ask the agent for the file. | "Unlock editing" lasts 5 minutes again. |
| Editing for a company | `undo-enable-monday-writes-<COMPANY>.sql` | The boards are view-only for everyone. Nothing in Monday is undone. |
| Part 55 | `undo-part-55-T-381.sql`, and only after the code that calls it is reverted | Refuses once a Monday change exists. Then switch editing off with the line above instead. |
| The Monday connection | Portal → the company → Settings → Connections → Monday.com → Disconnect. Then in Monday: Developers → My access tokens → Regenerate (Monday cannot end a token any other way). | The token is deleted from the Vault. The Tasks page says Monday is not connected. |
| The company's boards | Disconnect first (line above), then `undo-enable-lane-monday-<COMPANY>.sql` | A new settings version without the `monday` section: no boards in the portal. Ranks, priorities and completed marks stay in the database. |
| Parts 53 and 54 | Ask the agent. | Not needed for switching the page off: the two lines above do that. |

Fastest way to switch everything off without SQL: Disconnect in Settings. Reading and editing both stop at once.

## Move a board to another company later

Today every board sits in PKG's settings and shows on the Nichols Group page. A board moves by **settings only**, no rebuild:

1. Tell the agent which boards go to which company. Run `tasks-monday-state.sql` again and paste the rows.
2. The agent writes one file for that move from those rows (none exists yet). It writes two settings versions in one transaction:
   the board's entry leaves the old company's `monday` section and enters the new company's. The database guard refuses a board
   that would be in two companies.
3. **The new company needs its own Monday connection, and it cannot use the same token.** The portal allows one Monday account
   user in one company. So before the first move, decide (open question Q-1 in the spec): (a) a second Monday user's token for the
   new company; (b) lift that rule for Monday, which needs a database change and your yes; or (c) keep all boards in one company
   and only limit who sees which dashboard. Until you decide, boards stay where they are.
4. The new company needs Tasks in its menu. Nichols Capital and Nichols Law limit their menus, so their settings need `projects`
   added: the same file does it.
5. To show the boards on the company's own Tasks page, the file sets `show_on_company_page` to true for that company. The group
   page then lists them under that company.
6. **Editing in the new company** follows that company's own switches: its sending switch, `monday` in its policy
   (`enable-monday-writes-<COMPANY>.sql`), and the owner role there. **Nichols Law's sending switch is off today. It matters only if
   boards move to Nichols Law and should be editable there.** Boards moved to a company with the switch off are view-only and say so.
7. Ranks, task priorities and completed marks are kept per company, so a moved board starts without them in the new company. They
   can be copied in the same file if you ask.

## Replace the Monday token

When the Tasks page says "Monday needs a new token", or the Monday user changes:

1. In Monday, as the user the portal should act as: avatar → Developers → My access tokens → Copy (Regenerate first if the old one
   may have leaked; regenerating ends the old one at once, also for the other application if it uses the same token).
2. Portal → Pub K Group → Settings → Connections → Monday.com → **Replace token** → authenticator code → paste → Connect.
3. The row shows "Connected as …" and the Tasks page loads again. No SQL.

A token of a **different Monday account** is a new connection: Disconnect first, then Connect.

## Give a person access (Robert: H-123)

The boards are seen by members of the company that holds them (PKG) who have Tasks there. The **Nichols Group** page appears only
for a person who is a member of two or more group companies. Only **owners** of PKG can edit.

1. The person needs a portal sign-in (invited the usual way; they sign in once with the email code and set up the authenticator).
2. Tell the agent the companies and the role. Default for Robert: owner of Pub K Group and of Nichols Capital.
3. Put the person's address into the placeholder of `tasks-monday-state.sql`, run it, paste the rows, put the placeholder back,
   and close that query tab in the SQL Editor without saving it (the address stays in an open tab otherwise).
4. The agent writes the membership file from those rows; run it; paste the rows.
5. The person signs in: Nichols Group is in the company list, Tasks in its menu. An owner clicks "Unlock editing" to edit.

No dashboard is owners-only today: everyone with Tasks in PKG sees all of them. Say so before a person who should not see every
dashboard is added.

## The daily Monday allowance

Monday allows the account 10,000 calls a day on the Pro plan, shared with the other application. The portal's share is set to
5,000 in PKG's settings (`monday.daily_call_budget`), the most the spec allows (half the plan).

- Reading: about 4 calls a minute for each open dashboard; the page pauses after 10 idle minutes.
- Editing: about 8 calls for each change. Archiving 50 tasks at once is about 400.
- At 80% the page refreshes every 5 minutes and says so. At 100% it stops refreshing by itself until midnight UTC; the Refresh
  button and editing still work.

Recommendation: leave it at 5,000. One or two people working a full day stay well below it. After a normal working day, look at
Monday → Administration → Usage and tell the agent the day's count (H-124 step 7); change the number only if that count or the
"Refreshing less often today" line says it is needed. A change is one new settings version; ask the agent for the file.

## Known gaps (Dec 8, 2026)

- New boards created in Monday do not appear by themselves: the folder ids for discovery are not in the settings yet.
- A person who is not an owner may see "Tasks" in the group menu even where no company has Monday switched on (the page then
  says so). The exact fix needs a small database part and is logged in `docs/plan-review.md`.
- Not yet confirmed by hand: that each kind of edit arrives in Monday as shown (step 8), and the iPhone.
