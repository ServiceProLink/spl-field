# SPL Field 1.4.0 release test report

Date: Dec 29, 2026  
Branch: `cursor/release-1.4.0-584b`  
Live stores today: Apple build 19 / Google versionCode 9, app version 1.3.0  
This release: **1.4.0**, iOS build **20**, Android versionCode **10**

Nothing in this pass was deployed, submitted to Apple or Google, or run against production data. Local API used mock GoHighLevel, demo payments, and mock lightning.

## What went into 1.4.0

Already on `main` since 1.3.0:

- Visualizer updates (Three.js floor preview, Torginol catalog, depth-aware upload fit, mask/swatch fixes)
- Measuring upgrades (walk-around, self-measure, instant quote)
- Mobile Change Orders (company-admin toggle, off by default)
- QuickBooks sync toggle (company-admin toggle, off by default)

Merged for this release:

- PR #45 branded visualizer snapshots and mobile floor preview, ported onto the current Three.js visualizer
- PR #51 Lightning & Storm Safety (company-admin toggle, off by default; team alerts only)
- PR #52 faster list loads and refresh

## Automated checks

| Check | Result |
| --- | --- |
| `npm test` shared | 148 pass, 0 fail |
| `npm test` API | 764 pass, 0 fail |
| `npm test` web | 30 pass, 0 fail |
| `npm run typecheck` shared / API / web / DealSteward | pass |
| `npx tsc --noEmit -p apps/mobile/tsconfig.json` | pass |
| `npm run lint -w @serviceprolink/web` | still fails on pre-existing Next/React lint in files this release did not introduce. New 1.4 lint in lightning and the visualizer merge was fixed. |

API tests were re-run after the demo-board checklist seed fix: 764 pass, 0 fail.

## Bugs found and fixed

1. **PR #45 conflicted with the Three.js visualizer on main.** Kept the WebGL preview, pan/zoom, and refine tools, and ported branded snapshot download, portrait photo fit, compare-handle drag, and the dismissible floor-detected notice.
2. **Expo web would not load.** `SystemSafeArea` imported a React Native internal module that Metro refuses on web. Android keeps the native inset view in `SystemSafeArea.android.tsx`; web and iOS use the public APIs.
3. **Demo board jobs FT-1101 through FT-1108 had no checklist** (`Checklist 0/0`). Seed now copies the default 10-step coating checklist onto those jobs when they have none. FT-1102 retested at `Checklist 0/10`.
4. **Release lint from the merge:** unused schedule lightning hook, `any` types on the strike map, lightning board set-state in an effect, and visualizer lead preview reading a ref during render.

## Button-by-button results

Local servers: API `http://127.0.0.1:4310`, web `http://127.0.0.1:4311`, Expo web `http://127.0.0.1:4312`. Sign-in used Fortress dispatcher Dawn Menke, owner Rick Mauro, crew lead Adam Keenum, plus Sample Coatings and Demo Floors owners.

### Office web

| Screen / control | Result | Notes |
| --- | --- | --- |
| Login, bad password, first office sign-in | Pass | |
| Home, nav, Create | Pass | |
| Schedule Day / Week / Optimize Route | Pass | Month / Dispatch / Timeline labels differ from the first script; Day and Week loaded |
| Inbox, Pipeline, Leads | Pass | Pipeline board rendered with lead cards |
| Customers list and Pat Sample detail | Pass | Jobs / Estimates / Invoices sections opened |
| Estimates list, EST-1001, Review & send, PDF | Pass | Send was opened as a review screen and not submitted |
| Measure from satellite, Walk-around | Pass | Satellite modal opened with pin confirm |
| Jobs list, FT-1001, checklist, schedule actions | Pass | |
| Change Orders panel and Create change order | Pass | After owner turned the toggle on |
| Invoices, Create invoice, Record cash payment | Pass | INV-1001 paid in full, balance $0.00, no card charge |
| Customer pay page | Pass | Showed Paid in full after the cash record |
| Checklists editor | Pass | 10 coating steps, required switch |
| Settings and every settings subpage listed in the office nav | Pass | Company, features, payments, billing, accounting, roles, crews, reminders, notifications, GHL, sync, integrations, automations, import, trash, onboarding |
| Features: Change Orders, QuickBooks, Lightning default off | Pass | Dispatcher and crew cannot edit; owner can |
| QuickBooks accounting page | Pass | Mock connect only; nothing sent to Intuit |
| Lightning badges on Home, Jobs, Schedule | Pass | Stop Work + countdown on today's jobs |
| Job lightning panel and strike map | Pass | |
| Team Alerts bell | Pass | Stop Work alerts for assigned jobs; no customer copy |
| Public visualizer `/v/fortress` desktop and 390px | Pass | Full photo visible on mobile; swatches and controls reachable |
| Download snapshot | Pass | `fortress-fortress-preview.png` with branded footer |
| Save Design & Get Free Estimate | Pass | Lead modal opened |
| Sample Coatings isolation | Pass | No Fortress customers or FT-1001 |
| Demo Floors isolation | Pass | Own estimate list only |

### Crew and office phone (Expo web)

| Screen / control | Result | Notes |
| --- | --- | --- |
| Login screen | Pass | After the SystemSafeArea web fix |
| Adam crew: Jobs, Schedule, Inbox, Account/More | Pass | Crew tab is labeled Account and opens More |
| Crew Stop Work badges and job lightning card | Pass | |
| Crew job checklist after seed fix | Pass | FT-1102 shows Checklist 0/10 |
| Rick office: Home, Schedule, Pipeline, Estimates, More | Pass | |
| Office More: Estimates, Invoices, Features, Alerts, Customers | Pass | Lightning radius / all-clear settings visible |

## Screenshots

![Office home](release-1.4.0-screenshots/02-home.png)

![Pipeline](release-1.4.0-screenshots/05-pipeline.png)

![Estimate review](release-1.4.0-screenshots/49-estimate-present.png)

![Job lightning and strike map](release-1.4.0-screenshots/35-job-ft-1001.png)

![Invoice paid](release-1.4.0-screenshots/50-invoice-paid.png)

![Public visualizer](release-1.4.0-screenshots/15-visualizer.png)

![Mobile visualizer](release-1.4.0-screenshots/17-visualizer-mobile.png)

![Branded snapshot](release-1.4.0-screenshots/fortress-fortress-preview.png)

![Crew phone home](release-1.4.0-screenshots/43-mobile-crew-home.png)

![Crew job lightning](release-1.4.0-screenshots/53-mobile-crew-job.png)

![Office phone features](release-1.4.0-screenshots/47-mobile-features.png)

## Not tested here, and why

- Native iOS / Android store binaries, TestFlight, Play internal track, camera, Face ID, and closed-app push on a physical phone. This environment has Expo web only. Closed-app lightning push is covered by API tests; production delivery still needs `PUSH_MODE=expo`.
- Live Stripe charges. Payments ran in demo / cash-record mode. No live card was charged.
- Live GoHighLevel texts or emails. `GHL_MODE=mock`. Review & send and On my way were opened, not sent to a real customer.
- Live QuickBooks or Wave. Accounting stayed on the local mock.
- Live NOAA GLM fetch. Local QA used `LIGHTNING_PROVIDER=mock` and `LIGHTNING_DEMO_STRIKE=1`. Production should leave the provider at the NOAA default.
- Apple / Google store submission. Explicitly out of scope for this pass.

## Production config at deploy

Do not deploy from this PR until Michael says to. When deploying:

1. Deploy API, then web. The API creates lightning tables and list indexes on boot (`CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`). No separate SQL migration file.
2. Set **`PUSH_MODE=expo`** on `serviceprolink-api`. The code sends real Expo / FCM / APNs pushes only when this is exactly `expo`. Unset logs the alert in the app and does not reach a closed phone. Demo already has this in `fly.demo-api.toml`; production `fly.toml` does not.
3. Leave **`LIGHTNING_PROVIDER`** unset (defaults to `noaa`) unless a paid feed is added later. Do not set `LIGHTNING_DEMO_STRIKE` in production.
4. Optional: `EXPO_PUSH_ACCESS_TOKEN` if the Expo project requires it.
5. Keep Change Orders, QuickBooks sync, and Lightning & Storm Safety as company-admin toggles, off until the owner turns them on.
6. Store builds: bump is already in `apps/mobile/app.json` (`1.4.0` / iOS `20` / Android `10`). `eas.json` production `autoIncrement` stays on. Do not submit until asked.
7. Contact email remains `admin@serviceprolink.io`.
