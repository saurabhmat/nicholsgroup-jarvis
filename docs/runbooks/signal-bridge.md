# Signal bridge: the click-by-click runbook

For Saurabh. Every step is a click or a field with the exact text to type, and what the page shows next. There is no command line anywhere in this page.

What the bridge is: a small program that stays switched on in a hosting company's data centre. It is linked to Robert's Signal account like a second phone ("Nichols Portal" in his list of linked devices), and it passes his Signal messages to the portal and his replies back. We use Railway as the hosting company (decision D-128). Its steps are in the backlog as H-126 (account and service) and H-129 (go-live); this page has the same steps in the same order, with more detail.

A note on labels. Railway changes its buttons from time to time. The labels "New Variable", "RAW Editor" (we never use it), "Seal" (in the three-dot menu of a variable), "Deploy" (the button for the changes waiting) and "Railway Config File" were read by the lead on Railway's own documentation on December 9, 2026; "Deploy Latest Commit" (in the list that `Cmd+K`, or `Ctrl+K` on Windows, opens) and "Generate Domain" on December 10, 2026. Every other label below is marked "(the lead confirms this label with you on the day)": if the page shows something different, stop and ask the lead before you click.

## If something went wrong

Use this page first if Robert's phone was lost, the Railway account may have been broken into, the bridge may have leaked something, or anything looks wrong with Signal. Do these in this order. Do not skip the first one.

1. Robert unlinks the bridge on his own phone. This is the step that ends the access. On the phone: Signal, then Settings, then "Linked devices", then the device named "Nichols Portal", then "Unlink", then confirm. After this nobody can read his messages through the bridge or send as him, even if somebody still has a copy of the bridge's files. (The exact words on the phone depend on the phone's Signal version; Robert reads them to the lead if they differ.)
2. In the portal, open the company, then Settings, then Connections, then "Signal bridge". Press "Remove" (the lead confirms this label with you on the day) and confirm with your authenticator code. The portal forgets the secrets.
3. In Railway, delete the volume: open the project, click the volume (the small disk box beside the `signal-bridge` service), open its settings (the lead confirms this label with you on the day), and choose "Delete Volume". A deleted volume can still be restored for 48 hours through the link Railway sends to the account's email address. That is why step 1 comes first: once Robert has unlinked, the files on that volume are useless to anyone.
4. Tell the lead what happened, in words, without copying any message, name or number.
5. When the lead says it is safe, do the Setup below again from step 4 (a new volume, new secrets), and Robert links again.

If you only suspect the Railway account: change the GitHub password and check that two-step sign-in is on (GitHub, your picture, Settings, "Password and authentication"), because Railway signs in with GitHub. Then do steps 1 to 3 anyway.

## Setup

Do this once. Part A is the account and the service (H-126). Part B is the secrets and the link (H-129). The lead tells you when each part may begin: part A when the bridge files are merged into `main` (the pull request called T-392), part B after the portal's pages and the database changes are in place.

### Part A: the account and the service

1. Open railway.com in your browser. Click "Login", then "Login with GitHub". Sign in with the GitHub account that can see the portal's repository and click the button that allows Railway. Check that this GitHub account has two-step sign-in on (GitHub, your picture, Settings, "Password and authentication"). You see the Railway dashboard.
2. Choose the Hobby plan (5 US dollars a month, which includes 5 dollars of use) and add the group's payment card on Railway's billing page (the lead confirms this label with you on the day, and where the page is). Never send a card number to anyone.
3. Click "New Project", then "Deploy from GitHub repo". If Railway asks to install its GitHub app, allow it for the portal's repository only. Pick the portal's repository. Railway creates a service and starts a first build. That first build may fail. That is expected. (Your project already exists from December 9; if it is there, use it and go to step 4.)
4. Click the new service, then "Settings", and set these fields (each label is: the lead confirms this label with you on the day):
   - the service name: type `signal-bridge`
   - Source, Root Directory: leave it EMPTY. Do not type `services/signal-bridge` there; the build needs another folder as well.
   - Branch: `main`
   - Railway Config File: leave it EMPTY. Railway no longer lets a new service use a config file (its settings page says "Config as Code is deprecated"; seen December 10, 2026, and existing config files stop working on January 1, 2027). The file `/services/signal-bridge/railway.json` in the repository only records the values below; Railway does not read it.
   - Deploy, Healthcheck Path: `/healthz`. Leave the healthcheck timeout at its default (300 seconds).
   - Deploy, restart policy: "On Failure", at most 10 retries.
   - Build, Watch Paths: two lines, `/services/signal-bridge/**` and `/packages/signal-wire/**` (so the bridge is rebuilt only when its own code changes, not on every change to the portal).
   - Never switch on "PR environments", and never add a replica.
5. Add the volume: on the project page click "+ Create" (or right-click the empty space), then "Volume" (the lead confirms this label with you on the day). Attach it to `signal-bridge`. For the Mount Path type `/data`. Choose the smallest size (1 GB is plenty). The volume appears as a small box joined to the service.
6. Click `signal-bridge`, then "Variables", then "New Variable" four times:
   - name `RAILWAY_DOCKERFILE_PATH`, value `/services/signal-bridge/Dockerfile` (tells Railway which build recipe to use; without it Railway guesses and the build fails with "No start command detected")
   - name `PORT`, value `8080`
   - name `SIGNAL_BRIDGE_ID`, value `bridge-1`
   - name `PORTAL_ORIGIN`, value: the address you open the portal at, starting with `https://` and with nothing after the name (no `/` and no page)
   Do NOT create `SIGNAL_LANES` or any secret now: that is part B.
7. Railway only notes these as changes waiting. Press "Deploy" at the top (nothing happens until you do). If no new deployment appears under "Deployments", press `Cmd+K` (`Ctrl+K` on Windows) and choose "Deploy Latest Commit". If that entry is missing, or Settings → Source shows the repository in red with "Auto deploy unavailable" and "Could not load branches", Railway's GitHub App has no access to the repository: open github.com/apps/railway-app, press Install (or Configure), choose the repository, save, then press "Retry" in Railway (Dec 10, 2026: this was the fix). Never use "Redeploy": it builds the old code again. Wait until the deployment shows as active (a few minutes). If it shows as failed, tell the lead what the page says.
8. Click "Settings", then "Networking", then "Generate Domain" (the lead confirms this label with you on the day). Railway shows an address ending in `.up.railway.app`. Open `https://` followed by that address and then `/healthz` in your browser. It shows `ok`. If it does not, wait a minute and reload.
9. Tell the lead only that address. Not your Railway password, not a card number, not any variable value.

### Part B: the secrets, the settings files and the link

The company is the one of decision D-124. Below, `<CODE>` stands for the company's short code; the lead tells you the code and writes it into every file and name for you.

1. Open supabase.com, then the production project, then "SQL Editor", then "New query". Paste the whole file the lead gives you called `signal-state.sql`, press "Run", and paste the rows you see into the chat. (The lead gives you the text to paste; never type SQL yourself.)
2. The same way, run `enable-lane-signal-<CODE>.sql`, which has the address of part A, step 8 in it. Paste its check rows into the chat.
3. In the portal: open the company, then Settings, then Connections, then "Signal bridge", then "Create secrets", and enter your authenticator code. The page shows two long values, each beside its name, `SIGNAL_LANE_<CODE>_TO_BRIDGE` and `SIGNAL_LANE_<CODE>_FROM_BRIDGE`, each with a "Copy" button. Keep this page open: the values are shown only once.
4. Open a second browser tab with railway.com, then the project, then `signal-bridge`, then "Variables", then "New Variable":
   - name `SIGNAL_LANES`, value `<CODE>`, add it
   - name `SIGNAL_LANE_<CODE>_TO_BRIDGE`: press "Copy" beside that name in the portal tab, then paste as the value, add it
   - name `SIGNAL_LANE_<CODE>_FROM_BRIDGE`: the same
   Check that each name is exactly as shown. Then, for each of the two secret variables, open the three-dot menu at the end of its row, click "Seal", and confirm. After this nobody, you included, can read the value in Railway again. That cannot be undone, and that is wanted. Then press "Deploy" at the top (nothing happens until you do) and wait until the deployment is active. Then close the portal tab. Never paste these values anywhere else: not in the chat, an email, a note or a file.
5. In the portal tab, Settings, Connections, "Signal bridge", press "Check now". It shows reachable, the program version and its age, and one instance. If it says not reachable after 10 minutes, tell the lead what it says. If more than 30 minutes have passed since step 3, press "Replace secrets" and do step 4 again with the new values.
6. Run `enable-signal-policy-<CODE>.sql` and `signal-step-up-window-<CODE>.sql` the same way as step 1, and paste the check rows of each.
7. Robert signs in to the portal, opens Messages, then Messages again, then "Link your Signal", and scans the QR code with his phone (Signal, Settings, "Linked devices", the plus sign). The page shows "Linked as the Signal account ending in" two digits, and his phone lists "Nichols Portal" under Linked devices.
8. The hand check: a message sent to Robert from another phone appears on the page within a minute; a reply from the portal (Send, with the authenticator code if asked) arrives on that phone and shows on Robert's phone too; a disappearing message vanishes when its timer ends; on the iPhone app the page opens and the composer works.
9. Tell the lead what you saw. Never message text, names or numbers.

## The update every three months

signal-cli, the program inside the bridge, must be updated at least every three months. The portal warns you from 75 days on and says "too old" at 90.

1. The lead sends you a pull request called "Signal bridge update". Merge it on GitHub (the green button; the lead tells you which).
2. In Railway open the project, then `signal-bridge`, and wait until the newest deployment shows as active (a few minutes; the lead confirms this label with you on the day). Messages are not received for about a minute during the switch; Signal holds them and delivers them afterwards.
3. In the portal: Settings, Connections, "Signal bridge", "Check now". It shows the new program version and a small age.

## Change a secret

1. In the portal: Settings, Connections, "Signal bridge", "Replace secrets", authenticator code. Two new values appear, once, each with its name and a "Copy" button.
2. In Railway: the project, `signal-bridge`, "Variables". For each of the two names, open the variable (the three-dot menu may offer "Edit"; the lead confirms this label with you on the day), paste the new value, and save. Seal each one again with "Seal". Press "Deploy" and wait until the deployment is active.
3. In the portal press "Check now" within 30 minutes (the old secrets still work for 30 minutes, then the portal forgets them). If it is later than that, press "Replace secrets" again and start over.

## Unlink

1. First on Robert's phone: Signal, Settings, "Linked devices", "Nichols Portal", "Unlink".
2. Then in the portal: Settings, Connections, "Signal bridge", "Disconnect" (the lead confirms this label with you on the day). The portal removes what it kept.
3. If the bridge is to stay unused, the lead tells you whether to delete the service as well.

## Move the bridge

For another Railway account, another project or another hosting company. Never copy the volume.

1. Create the new service with Setup, part A, in the new place.
2. Create new secrets (part B, step 3) and put them into the new service.
3. Robert unlinks the old device on his phone and links again against the new bridge.
4. Only when the new one works: delete the old service and its volume.

## Never do these

- Never switch on "PR environments".
- Never add a replica or raise the number of instances. Two copies with the same keys would fight and break the link.
- Never switch on volume backups. An old copy of the keys is one more place they can leak from.
- Never attach the volume to another service.
- Never paste a secret anywhere except the Variables page of `signal-bridge`: not in the chat, an email, a note, a file or the portal's other pages. Railway's own assistant may do the other steps for you (the volume, the plain variables, Deploy), but never give it a secret: type the two secrets into the Variables form yourself.
- Never turn on a setting that makes the service reachable from other services or from outside beyond its one generated address.
- Never delete the volume casually. Deleting it breaks the link; Robert would link again. If it was deleted by mistake, Railway's email link can restore it for 48 hours.

## Logs

In Railway: the project, `signal-bridge`, then its deployment, then the log view (the lead confirms this label with you on the day). The lines hold codes and counts only. If you ever see a line with a name, a number or the text of a message in it, that is a bug: tell the lead, and do not copy the line anywhere.

## Cost

About 5 to 15 US dollars a month (the lead's estimate, to be confirmed on the first bill). Look at Railway's billing page once a month (the lead confirms this label with you on the day) and tell the lead if it is above that.

## What this page does not cover

No virtual machine and no command line are needed or described. If Railway stops being suitable, decision D-128 lists the alternatives; the lead rewrites these steps for the new place first.
