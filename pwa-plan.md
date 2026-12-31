# DealSteward installable app with lead alerts

Branch: `feature/ds-installable-app` (off origin/main 404e966). Draft PR only. Nothing is merged, deployed, or switched on.

Everything here is behind **`DEALSTEWARD_PWA=1`**, which is off by default. The flag is read by both servers:
- the shared API (`serviceprolink-api`), for the push, settings and phone inbox routes;
- the DealSteward web server (`dealsteward-web`), for the manifest link, theme color and Apple home-screen tags. The layout renders per request, so the flag is read at runtime and does not need a rebuild.

## What was built

### 1. PWA basics
- `GET /manifest.webmanifest`: name "DealSteward", standalone display, theme color #0f6e62, start URL `/m/leads`, 192/512 icons plus maskable versions, and shortcuts to the lead inbox and lead alerts. It returns 404 while the flag is off.
- Icons are rendered from the existing DealSteward logo mark (teal rounded square with the white house) in `apps/dealsteward/public/icons/`, including the Apple touch icon.
- `public/sw.js` service worker:
  - Precaches the offline page and icons.
  - Page loads always go to the network. When offline, the branded `offline.html` is shown. Pages are not cached, because a stale page paired with newer scripts caused hydration errors, and cached pages could show an old signed-in view.
  - Static assets and icons are cached.
  - API responses are never cached, so lead names and phone numbers are not stored in the cache.
  - Handles `push` (shows the notification), `notificationclick` (opens the lead, falling back to a new window) and `pushsubscriptionchange`.
- `PwaManager` registers the service worker only when the API reports the flag on. It shows the "Install app" prompt:
  - Android/Chrome/Edge: uses `beforeinstallprompt` with an Install app button.
  - iPhone/iPad: shows the Share, then Add to Home Screen steps.
  - "Not now" hides it for 14 days. It is hidden when the app is already installed, on public homeowner pages, and on the alert settings page, which has its own install section.
- More menu gets "Phone lead inbox" and "Lead alerts and install app" links when the flag is on.

### 2. Web push for new seller leads
- New additive tables, created whether or not the flag is on:
  - `dealsteward_push_subscriptions`: one row per phone/browser.
  - `dealsteward_push_settings`: per agent.
  - `dealsteward_push_lead_contacts`: first contact per lead.
  - `dealsteward_push_deliveries`: a log of sent, skipped and failed alerts.
- Endpoints (signed in):
  - `GET /dealsteward/pwa/status`: works with the flag off and reports whether it is on.
  - `GET`/`PUT /dealsteward/pwa/push/settings`
  - `POST /dealsteward/pwa/push/subscribe`
  - `POST /dealsteward/pwa/push/unsubscribe`: needs the device endpoint, or `all: true`.
  - `POST /dealsteward/pwa/push/test`
- Sending uses the `web-push` library. It is loaded only when a push is sent, so a problem loading it cannot stop the shared API from starting. Keys come from `DEALSTEWARD_VAPID_PUBLIC_KEY`, `DEALSTEWARD_VAPID_PRIVATE_KEY` and `DEALSTEWARD_VAPID_SUBJECT` (defaults to mailto:admin@serviceprolink.io). The private key is never returned by the API. Dev keys were generated only on the box, outside the repo.
- Triggers: a new seller lead from any of the seven tools.
  - Seller Readiness Report and Military Move Planner: hooked after their save transaction, and only when a new lead was created, not a repeat send.
  - The five seller modules: hooked in the shared `createSellerModuleLead`. A repeat lead from the same agent, tool, address and contact within 24 hours does not alert again.
- Timing: the alert is queued and runs on the next event-loop turn, and only once no save transaction is open. If the lead was rolled back, nothing is sent. A failure to send never breaks lead capture.
- The notification shows "New seller lead: <name>" and "From the <tool>. Tap to call or text." Tapping it opens `/m/leads/<dealId>`.
- Per-agent settings: alerts on/off, and quiet hours with a start and end time in the agent's time zone (windows across midnight work). Leads that arrive during quiet hours still show in the inbox.
- The alert goes to the lead's assigned agent.
- Safety:
  - Only the browser push services are accepted as endpoints: FCM, Mozilla, Apple and Windows, on port 443.
  - The sample brokerage cannot subscribe.
  - At most 10 devices per agent.
  - The test route is rate limited.
  - Each push has a 15-second deadline.
  - Subscriptions the push service reports as gone (404/410) are removed.
- Shared phones: signing out, or switching demo persona, releases this phone's subscription first. When the app loads, an existing browser subscription is saved again for the agent who is signed in now.

### 3. Mobile lead inbox
- `/m/leads`: phone-sized list of the agent's leads (stage "lead"), newest first.
  - Summary: waiting, contacted, and median speed-to-lead.
  - Filters: All, Not contacted, Contacted.
  - Each row shows the lead name, the tool it came from, the address, and how long it has been waiting (red after 5 minutes) or how fast it was contacted.
- `/m/leads/<dealId>`:
  - Speed-to-lead card.
  - **Call** (`tel:`) and **Text** (`sms:`) buttons, plus email when there is one.
  - **Mark contacted**, and Undo.
  - Link to the full deal file.
- Tapping Call, Text or email records the first contact. Only the first contact counts, so speed-to-lead is the time from lead created to first contact.
- Text is hidden, and replaced with "Opted out of texts (STOP)", when the lead opted out or the same phone replied STOP on any record in the brokerage.
- Agents see only their own leads. Brokers who can see every deal see all of them. Access uses the same checks as the rest of DealSteward.
- API: `GET /dealsteward/pwa/leads`, `GET /dealsteward/pwa/leads/:dealId`, `POST`/`DELETE /dealsteward/pwa/leads/:dealId/contacted`.

## Tests
- `apps/api/test/dealstewardPwa.test.ts`: 16 tests covering:
  - the flag being off;
  - the additive tables;
  - subscribe, settings and unsubscribe;
  - quiet-hours math;
  - a push from each of the seven tools, sent outside the transaction;
  - no second alert for repeats;
  - the on/off switch, quiet hours and rollback;
  - missing VAPID keys;
  - removing gone subscriptions;
  - call/text links, STOP, and speed-to-lead;
  - agent isolation;
  - the endpoint allowlist;
  - the demo brokerage being blocked;
  - a repeat lead still alerting when the earlier alert was skipped, and the failure count being kept when the same phone is saved again;
  - the real `web-push` library loading the way the sender loads it.
- `apps/dealsteward/src/lib/pwa.test.ts`: 5 tests covering duration formatting, VAPID key decoding, the manifest with the flag on and off, and the service worker.

## Before launch (Michael)
1. Generate VAPID keys once, for example with `npx web-push generate-vapid-keys`. Set `DEALSTEWARD_VAPID_PUBLIC_KEY`, `DEALSTEWARD_VAPID_PRIVATE_KEY` and `DEALSTEWARD_VAPID_SUBJECT=mailto:admin@serviceprolink.io` as secrets on the API app (`serviceprolink-api`). Keep the same keys afterwards: changing them breaks existing phone subscriptions.
2. Set `DEALSTEWARD_PWA=1` on both `serviceprolink-api` and `dealsteward-web` when ready to turn it on. Deploying the API creates the new tables automatically. They are additive.
3. iPhone and iPad need **iOS/iPadOS 16.4 or newer**, and DealSteward must be added to the Home Screen first. Push does not work from a Safari tab.
4. Push needs HTTPS, which dealsteward.ai already has.
5. Try it on a real Android phone and a real iPhone before telling agents. The box has no phone, and its browser cannot show the system notification shade.
6. Known older gap, not caused by this branch: a STOP text from a number that has no deal record yet is ignored by inbound handling. A later lead from that number could still show the Text button.

## Local preview
- API on port 4320 and DealSteward dev server on port 4323, because 4310 and 4313 were used by the earlier preview.
- Screenshots are in `/workspace/seller-lead-tool/pwa-screens/`.

## Claude Code review

First review found:
- `public/` missing from the Docker image.
- The web flag frozen at build time.
- Push endpoints not restricted (SSRF) and no abuse limits.
- A failed status check unregistering the service worker.
- A shared phone keeping the previous agent's alerts.
- Duplicate module leads alerting twice.
- An empty unsubscribe removing every device.
- Inbox query cost.
- Phones not recovering after a VAPID key change.

All were fixed.

Second review confirmed those fixes and found:
- A gap in the shared-phone fix: a rejected session cleared the token without releasing push. Fixed: a 401/403 now releases this phone's alerts first.
- Phones with an old VAPID key not recovering on load. Fixed: the sync checks the key and resubscribes, and re-saving the same phone no longer resets its failure count.
- A subscribe write on every page change. Fixed: sync runs once per sign-in and endpoint per page session.
- The Install button being reusable after a dismissed dialog. Fixed: the prompt event is cleared when used.
- Repeat suppression when the first alert never arrived. Fixed: suppress only if the earlier alert was sent or is still queued.
- No retry when the status check failed. Fixed: a Try again button, plus a re-check when the phone comes back online or the app becomes visible.
- `pushsubscriptionchange` not resubscribing. Fixed: the service worker subscribes again with the same key, and the next app open saves it.
- A question about loading `web-push` 4, which is an ES module. Checked: it loads through `require` under the API's tsx runtime, and a test now covers that.

Left as is: the inbox can still run several queries per lead (at most 300 leads). It only runs while the flag is on. The older STOP gap in inbound handling predates this branch.
