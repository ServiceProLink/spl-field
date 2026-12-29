# ServiceProLink

Field-service app for coating crews. Dispatchers schedule jobs on the web board. Crews run the checklist, photos, and customer texts on an Expo app. GoHighLevel stays the system of record for the sale, the invoice, and the review request.

Phase 1 is the Fortress Floor Coatings pilot. The customer portal is not in this slice.

Mock GoHighLevel is the default. Development and tests do not text customers or change a live sub-account.

## Layout

| Path | What it is |
| --- | --- |
| `apps/api` | Hono API, SQLite, webhook intake, stage sync, messaging. DealSteward routes live under `/dealsteward`. |
| `apps/web` | Dispatcher console (Next.js) |
| `apps/dealsteward` | DealSteward, the realtor console (Next.js). Separate from the contractor board. |
| `apps/mobile` | Crew app (Expo / React Native). Own `node_modules`, not an npm workspace, so Expo's React is not hoisted. |
| `packages/shared` | Checklist, templates, quiet hours, offline queue, types |

## Requirements

- Node.js 22 (the API uses the built-in `node:sqlite` module)
- npm

## Setup

```bash
npm install
npm install --prefix apps/mobile
cp .env.example .env
```

Leave `GHL_MODE=mock`. Do not put a private integration token in the repo. `.env` is gitignored.

## Run

Three processes. Ports are fixed so they do not collide with common dev servers.

```bash
npm run dev:api      # http://127.0.0.1:4310
npm run dev:web      # http://127.0.0.1:4311
npm run dev:mobile   # http://127.0.0.1:4312  (Expo web). iOS/Android: cd apps/mobile && npx expo start
npm run dev:dealsteward  # http://127.0.0.1:4313
```

### DealSteward

DealSteward is a separate realtor console on port 4313. It uses the same API, sign-in, company isolation, and GoHighLevel connection as SPL Field. It does not show jobs, crews, price book, estimates, or timesheets.

Sign in with a brokerage user (local pilot: Dawn Menke, `dmenke2222@gmail.com`, password `pilot-demo`). Set `NEXT_PUBLIC_API_URL` if the API is not on `http://127.0.0.1:4310`. AI calls use `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, and optional `AI_BASE_URL` — the same OpenAI-compatible settings as the rest of the API. With those unset, contract extraction and listing copy use the built-in rules engine.

Realtors upload their own licensed form PDFs and must check the license attestation before a template can be used. DealSteward does not include Florida FAR/BAR forms. Outbound SMS requires a logged consent record, an A2P 10DLC status of approved on the brokerage settings page, and, for automated texts, the Florida 8:00 AM–8:00 PM window in the brokerage texting timezone. `STOP` opts the party out. Live MLS sync is not in this release.

The realtor console also has a calendar (month, week, agenda, and `.ics` export), a **Listings** tab at `/listings` (separate from Deals) with Coming Soon, Active, Pending / Under Contract, Closed, and Expired / Withdrawn, e-sign links at `/sign/:token`, a document vault and broker compliance queue, a seller net sheet, showing-feedback drafts, a room-to-room photo tour at `/tour/:slug` when published, and Integrations for tenant API keys plus signed outbound webhooks. Inbound leads post to `POST /dealsteward/webhooks/inbound/lead` with a brokerage API key. Managing brokers create brokerage onboarding links from More → Brokerage onboarding. The Harbor & Pine demo preview is `/onboarding/harbor-pine-onboarding-demo`.

Managing brokers (and a platform admin signed into that brokerage) get **Broker oversight**: active deals by stage, files waiting on sign-off, files missing a required document, overdue and next-7-day deadlines, stage blockers, and a per-agent breakdown. From a file they can sign off or request a revision. Agents receive 403 on those routes. A transaction coordinator keeps the compliance queue and does not get the oversight view. Calendar items open a deal drawer (stage, documents, deadlines, and sign-off). **Stage playbooks** (`/playbooks`) set the documents, signatures, and day offsets for each stage. Entering a stage fills any missing checklist rows and dates. `POST /dealsteward/automation/scan-reminders` queues review-only reminder drafts for the next 48 hours and anything overdue. It does not text or email anyone.

The sample brokerage is Harbor & Pine Realty (Demo), company `co_ds_demo`. It is created on API boot unless `DEALSTEWARD_DEMO=0`. It does not share rows with Fortress or with a brokerage someone signs up. Sign in as Maya Chen (managing broker) at `maya@harborpine-demo.example`, Taylor Brooks (transaction coordinator) at `taylor@harborpine-demo.example`, Jordan Hale (agent) at `jordan@harborpine-demo.example`, Priya Shah (agent) at `priya@harborpine-demo.example`, or Luis Ortega (agent) at `luis@harborpine-demo.example`. The same five people are on the login page and in the demo role switcher. `POST /dealsteward/demo/session` defaults to Maya and accepts `persona` or `email` for those five only. Maya lands on Broker oversight, with a file waiting on sign-off, a file missing required documents, an overdue inspection, and a file that is already signed off. The password is `HarborPine-demo` unless `DEALSTEWARD_DEMO_PASSWORD` is set before the first seed. Reset puts only that company back: `POST /dealsteward/demo/reset` as Maya, or the Reset sample data button. Approving a draft there does not text or email anyone.

Production web is the Fly app `dealsteward-web` (`fly.dealsteward.toml`). Deploy it on its own with `bash scripts/deploy-fly.sh --dealsteward`. That command does not deploy `serviceprolink-web` or `serviceprolink-api`. The API allow-list adds `https://dealsteward.ai`, `https://www.dealsteward.ai`, and `https://dealsteward-web.fly.dev` beside the origins in `CORS_ORIGINS`. A production web build uses `https://serviceprolink-api.fly.dev` when `NEXT_PUBLIC_API_URL` is missing or still points at localhost.

The API listens on `0.0.0.0`. The first boot seeds Fortress Floor Coatings, the Housecall Pro team, the Gulf Breeze crew, the 10-step coating checklist, the four approved texts, and two sample jobs (Pat Sample's garage today, Jordan Sample's unscheduled patio). Sample jobs are never texted or stage-synced when `GHL_MODE=live`.

### Pilot sign-in

Dawn Menke is the test dispatcher. Julia's email is still pending. Her login stays `julia@placeholder.serviceprolink.local` until a real address is provided.

| Person | Role | Email |
| --- | --- | --- |
| Dawn Menke | Dispatcher | dmenke2222@gmail.com |
| Julia | Dispatcher | julia@placeholder.serviceprolink.local (email still pending) |
| Adam Keenum | Gulf Breeze crew lead | lukekeenum@gmail.com |
| Rick Mauro | Owner, also on Gulf Breeze | rickmauro1@hotmail.com |

Local development seeds the password `pilot-demo` and requires a new password at the first sign-in. A hosted install does not use that password. Set `PILOT_SEED_PASSWORD` before the first boot. The office board is Dawn's login: Home, Schedule (dispatch, day, week, month), Pipeline, Customers, Estimates, Jobs, and Invoices. Calendar clicks, estimate documents, company branding, and notification templates live in that board. Two extra demo companies, Sample Coatings Co (`owner@samplecoatings.example`) and Demo Floors LLC (`owner@demofloors.example`), keep separate logos and terms. Finishing a job or sending an estimate does not text or email the customer while `GHL_ALLOW_OUTBOUND` is unset. The would-be message is stored in the outbox. The crew phone is Adam's. Rick on the phone sees only Gulf Breeze jobs (`mine=1`). In the office he sees the whole company.

## Environment

| Variable | Purpose |
| --- | --- |
| `GHL_MODE` | `mock` (default) or `live`. Live also requires the two variables below. Tests refuse live unless `GHL_ALLOW_LIVE_TEST_DOUBLE=1`. |
| `GHL_PIT` | Private integration token. Empty in this repo. |
| `GHL_LOCATION_ID` | Fortress location `ozxZB5ggd8OVEMUDsG5r` when you go live. |
| `GHL_IN_PROGRESS_STAGE_ID` | Stage id for the new In Progress stage. Leave blank until that stage exists in GoHighLevel. This app will not create it. You can also paste the id on the GHL sync page. |
| `GHL_WEBHOOK_SECRET` | Shared secret for `X-Webhook-Secret` on `POST /webhooks/ghl`. Seed default is `dev-webhook-secret`. |
| `AUTH_SECRET` | HMAC key for session tokens. Required in production. The dev default is refused there. |
| `PILOT_SEED_PASSWORD` | Required before a production database is seeded. At least 8 characters. Not used for local dev. |
| `FORTRESS_FROM_NUMBER` | Outbound SMS number. Default `+18508601181`, (850) 860-1181. |
| `CORS_ORIGINS` | Comma-separated dispatcher origins. Unset locally allows any origin. Production refuses `*`. |
| `API_PORT` | API port. Default `4310`. |
| `PUBLIC_API_URL` | Absolute API origin used in photo and share links. |
| `DATABASE_PATH` | SQLite file. Default `apps/api/data/serviceprolink.sqlite`. On Fly this is `/data/serviceprolink.sqlite`. |
| `UPLOAD_DIR` | Photo and signature files. Default `apps/api/data/uploads`. |
| `NEXT_PUBLIC_API_URL` | API origin the dispatcher browser calls. Baked in when the web image is built. |
| `NEXT_PUBLIC_DEMO_HINT` | Set to `0` to hide the local password on the sign-in page. Production images set this to `0`. |
| `EXPO_PUBLIC_API_URL` | API origin the crew app calls. Use the machine's LAN address for a physical phone. |
| `EXPO_PUBLIC_DEMO_HINT` | Set to `0` on store builds so the local password is not prefilled. |
| `PUBLIC_WEB_URL` | Web origin used in customer Pay now links (`/pay/:token`). Defaults to the first `CORS_ORIGINS` entry. |
| `PAYMENTS_PROVIDER` | `stripe` turns on real Stripe (also needs `STRIPE_SECRET_KEY`). `demo` uses the fake card form, outside production only. Unset means online payments are off; cash and check can still be recorded. `DEMO_MODE=1` always forces `demo`. |
| `STRIPE_SECRET_KEY` | Platform restricted key (`rk_...` preferred). Never set in the public demo. |
| `STRIPE_WEBHOOK_SECRET` | Signing secret of the Connect webhook endpoint `POST /webhooks/stripe` (listens to connected-account events). |
| `STRIPE_API_VERSION` | Optional override. Default `2026-11-18.endive`. |
| `SPL_APPLICATION_FEE_PERCENT` | ServiceProLink platform fee per online payment. Default 0 (no fee). |
| `FEATURE_PHASE2` | `1` turns on the AI rep, Ask, expenses, profit, accounting, time clock, timesheets, and the reporting dashboard outside the demo. Unset on live: those API routes return 404 and the nav hides them. `DEMO_MODE=1` and tests always have them on. |
| `OPENAI_API_KEY` | Optional. When set (and the process is not a test or `DEMO_MODE=1`), Visualize Floor sends the bare-concrete photo to OpenAI image edits. Empty uses the local mock preview so UI and tests still work. Never commit a real key. |
| `OPENAI_IMAGE_MODEL` | Optional image-edit model. Default `gpt-image-1`. |
| `FLOOR_VISUALIZER_MODE` | Set to `mock` to force the local preview even when `OPENAI_API_KEY` is present. |
| `AI_PROVIDER` | `openai_compatible` uses a real LLM for Ask (tool-calling over `/chat/completions`). Unset uses the built-in rules-based demo provider. Removed in the demo. |
| `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL` | Key, model id, and base URL for that provider. Never set in the public demo. |
| `AI_REP_SIMULATOR` | `1` shows the "play the lead" simulator outside demo and test. |
| `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_REDIRECT_URI`, `QBO_ENVIRONMENT` | Intuit developer app. Redirect URI is `{PUBLIC_API_URL}/integrations/accounting/quickbooks/callback`. `QBO_ENVIRONMENT=sandbox` uses the sandbox host. Unset means QuickBooks runs as a mock. |
| `WAVE_CLIENT_ID`, `WAVE_CLIENT_SECRET`, `WAVE_REDIRECT_URI` | Wave OAuth app. Redirect URI is `{PUBLIC_API_URL}/integrations/accounting/wave/callback`. Unset means Wave runs as a mock. |
| `ACCOUNTING_TOKEN_KEY` | Key used to encrypt QuickBooks and Wave tokens at rest (AES-256-GCM). Defaults to one derived from `AUTH_SECRET`. |
| `ESRI_API_KEY` / `ARCGIS_TOKEN` | ArcGIS token for Esri World Imagery. The API proxies every tile; the token never goes to the browser or phone. Production hides keyless Esri when this is empty. Demo, tests, and local development still allow keyless tiles. |
| `SATELLITE_MEASURE` | `1` shows Measure from satellite when imagery is allowed. Demo (`DEMO_MODE=1`) always shows it. |
| `OPENAI_TRANSCRIBE_MODEL` | Optional. Walk & Talk default `gpt-4o-mini-transcribe`, with `whisper-1` as the retry. `AI_AUDIO_MODEL` is also read. |
| `OPENAI_MODEL` | Optional chat model for Walk & Talk extraction. Default `gpt-4o-mini`. `AI_MODEL` is also read. |
| `LIGHTNING_PROVIDER` | `noaa` (default outside tests/demo) reads NOAA GOES GLM flashes and NWS alerts. `mock` is used in tests and `DEMO_MODE=1`. `xweather` and `vaisala` are reserved stubs for a later paid feed. |
| `LIGHTNING_DEMO_STRIKE` | `1` with the mock provider places a sample strike near Gulf Breeze so Stop Work can be shown in the demo. |
| `PUSH_MODE` | `expo` sends team alerts, including lightning Stop Work and all-clear, through Expo to FCM / APNs so a closed phone can still be notified. Unset logs the alert in the app only. |
| `OPENAI_BASE_URL` | Optional OpenAI-compatible host. Default `https://api.openai.com/v1`. `AI_BASE_URL` is also read. Walk & Talk falls back to `AI_API_KEY` when `OPENAI_API_KEY` is empty. |

## What the pilot does

- An opportunity on pipeline **Field Management** (`SGVSTRxbNr26MyqYdkg2`) that lands in **Job Scheduled** (`b1efe1dd-7b72-441b-9515-1b61a2ab1b6a`) creates one job. Later webhooks update that job. They do not open a second one.
- Starting a job moves the deal to **In Progress** when that stage id is configured. Until then the job still goes in progress locally and the sync log says the stage was skipped.
- Completing a job moves it to **Job Completed** (`ad029c37-f95f-4021-80f1-86dc47930139`). That stage is what fires the existing invoice and review workflows. This app does not send invoices or review requests.
- Job fields are written to the opportunity and to the contact (latest job). Live writes omit custom fields until their GoHighLevel ids are saved on the sync page. A contact note still carries the snapshot.
- Customer texts go out through the conversations API from **(850) 860-1181** (`FORTRESS_FROM_NUMBER`, default `+18508601181`). Every crew member can text. Automated texts send only from 7:00 AM inclusive to 8:00 PM exclusive, America/Chicago, and wait until the next morning otherwise. A manual text outside that window still sends, with a warning.
- Approved texts: day-before reminder at 9:00 AM Central, job scheduled, on my way, and the finished-floor text: "Your new floor is finished! You can walk on it in 24 hours and drive on it in 48. Thanks for choosing Fortress Floor Coatings."
- The default checklist is the eight coating steps from the plan plus before photos and after photos (10). Admins edit the template. Jobs already created keep the copy they were given. A required photo or moisture reading blocks that step and blocks job completion.
- Calls are not placed from the phone. The crew app tells the tech to call from LeadConnector so the customer sees the business number.
- Offline work is an on-device queue. It sends in order and stops at the first failure, so a completion cannot pass a photo that has not uploaded.
- Schedule › **Optimize Route** orders one person's stops for a day (saved pins or geocoding, Haversine nearest-neighbor + 2-opt). **Apply Order** saves the stop sequence. Optional `GOOGLE_ROUTES_API_KEY` uses Google Routes when set.
- **On my way** can start a public `/track/<token>` link with the tech's first name, ETA, and status. The link expires on Arrived or Complete and never shows customer details or other jobs.
- Follow-ups can turn on **Unopened estimate follow-up** (default off). Estimates sent more than 24 hours ago with 0 views appear in that queue.

## Tests

```bash
npm test
npm run typecheck
```

Tests use an in-memory database and the mock GoHighLevel client.

## Hosting, stores, and GoHighLevel

- [docs/hosting.md](docs/hosting.md) — Fly.io, about $9–$15 a month, persistent disk, health check, CORS. No account is created by this repo.
- [docs/gohighlevel-setup.md](docs/gohighlevel-setup.md) — In Progress stage, custom fields, and the webhook payload to create in the Fortress sub-account.
- [docs/store-submission.md](docs/store-submission.md) — EAS profiles, privacy policy URL, data-safety answers, and screenshots.

The office can turn a Google AI Mode request preference on or off under Booking. It defaults to off. The provider status stays **Not connected**. Saving it does not connect Google or accept Google booking events. An approved coating estimate stays off the calendar.

## Remaining steps before a live pilot

1. Create the In Progress stage, custom fields, and webhook described in `docs/gohighlevel-setup.md`, then send the ids.
2. Replace Julia's placeholder email and phone. Her email is still pending.
3. Apple Developer and Google Play accounts under Service Pro Link LLC, then an EAS production build. See `docs/store-submission.md`.
4. Host the API and dispatcher with `docs/hosting.md`. Keep `GHL_MODE=mock` until the webhook, stage id, and one test contact are confirmed.

Not in this slice: customer portal, PDF completion packets (the share link is HTML), push notifications, S3, a self-serve account-deletion screen, and a live Google booking connection.


## Company feature toggles

The company owner turns optional tools on or off in **Settings > Features**. When a tool is off, its buttons, estimate panels, schedule controls, job sections, and customer estimate widgets stay hidden. Saved data stays in place if the tool is turned back on. **24-hour unopened estimate follow-up**, **Change orders**, and **QuickBooks Online sync** start off. The other optional tools start on.

## Floor visualizer

- On an estimate, lead, or job, **Visualize Floor** lets the estimator upload or snap bare concrete, pick a surface (garage, patio, pool deck, porch, commercial) and a flake blend, then compare before and after.
- Built-in blends are authentic Torginol 1/4" flake, grouped as stocked flakes, Premium Flakes, and All Torginol Blends. Companies add their own under Settings > Floor swatches.
- `POST /visualizer/generate` stores the pair under the signed-in company. **Attach to Estimate** puts it on the customer estimate link with an Illustrative preview caption.
- Set `OPENAI_API_KEY` for live OpenAI image edits (`OPENAI_IMAGE_MODEL` defaults to `gpt-image-1`). With no key, tests, or `DEMO_MODE=1`, the API returns a local mock coating so the flow never depends on a paid key.
- Photos must be JPEG, PNG, or WebP and under 8 MB. Previews, uploads, and custom swatches are isolated by `companyId`.

## Walk & Talk voice-to-estimate

Office users can open **Walk & Talk Voice Estimate** on a new estimate, an estimate, a lead, or a job. Record in the browser, upload audio from the phone, or paste the walkthrough. SPL Field matches the signed-in company's price book, shows a review drawer, and **Populate Estimate** writes the reviewed lines and notes. Nothing is sent to the customer.

- `POST /estimates/walk-and-talk/parse` accepts a transcript or `audioBase64`.
- `POST /estimates/walk-and-talk/audio` accepts a multipart audio file (browser MediaRecorder or Expo upload).
- `POST /estimates/walk-and-talk/apply` writes the reviewed lines. Price-book prices are re-read on the server. Unmatched items stay as editable custom lines.
- With `OPENAI_API_KEY` unset, transcription is skipped and the local parser runs, so tests and demo mode do not need a live key.

## Walk-around measuring and homeowner self-measure

Alongside satellite tracing and on-site AR / LiDAR corner taps, estimators can use **Walk-around perimeter**. On the phone they walk each corner and drop a point; on the web they tap the 2D plan. SPL Field stores the polygon, each side length, square feet, and perimeter linear feet, and the office can apply that square footage to the estimate. **Homeowner self-measure** creates a share link (`/m/<token>`) from a lead or estimate. The homeowner traces the area or types dimensions (and can attach a photo). Submitted measurements land on that lead or estimate.

## Public Floor Visualizer

Each company can share a white-label homeowner visualizer at `/v/<company-slug>` when Settings > Features > Public Floor Visualizer is on. The page uses that company's logo, name, and phone, a Torginol 1/4" flake catalog in three sections (stocked flakes, Premium Flakes, and All Torginol Blends), and sample rooms. Homeowners can upload a floor photo, compare before and after, build a custom flake mix, and submit Save Design & Get Free Estimate. That creates a Lead tagged Public Floor Visualizer for that company only. Settings > Features shows the public URL, website embed snippet, and an optional custom hostname. Turning the feature off hides the setup card and makes the public page unavailable. A Visualizer Only company can leave this on and turn the other optional tools off.

The same visualizer is paired with an **Instant Quote Widget** at `/v/<company-slug>/quote` (also opened from the visualizer). The homeowner picks the space, square feet, and floor system, sees Good / Better / Best ranges from the company price book, can open the Wisetack prequal link when financing is configured, and submits a qualified lead tagged Instant Quote Widget. Settings > Features includes the quote URL and embed snippet.

## Change orders

When Settings > Features > **Change orders with customer e-sign** is on, the job page can create a change order with add / adjust / remove lines. The customer signs in person or on `/co/<token>`. SPL Field stores the signed PDF, updates the job lines and job total, and keeps the feature completely hidden when the toggle is off.

## Lightning & Storm Safety

When Settings > Features > **Lightning & Storm Safety** is on, SPL Field watches today's scheduled job sites. A strike inside the company radius (default 10 miles) puts the job in **Stop Work** and starts an all-clear countdown (default 30 minutes). Every new strike inside the radius resets the countdown. Strikes or a Severe Thunderstorm Warning / Special Weather Statement inside a wider ring show **Watch**. Assigned crew and office admins get a team push / in-app alert at Stop Work and again at all-clear. Customers are never texted or emailed.

The v1 feed is free: NOAA GOES GLM lightning flashes from the public AWS buckets plus active alerts from `api.weather.gov`. The provider is pluggable (`LIGHTNING_PROVIDER=noaa|mock|xweather|vaisala`) so a paid feed can replace it later. GLM has about 8–14 km resolution and is incomplete, so the UI says the alerts are supplemental and crews still follow "When thunder roars, go indoors." The feature starts off.

The 60-second server watch sends Stop Work and all-clear through the existing Expo push path (`PUSH_MODE=expo`), so a registered crew phone can be notified with the app closed. Those two safety alerts still respect the person's Lightning alert switches, and they are not held for quiet hours.

## QuickBooks Online sync

When Settings > Features > **QuickBooks Online sync** is on, Settings > Accounting can connect QuickBooks Online (OAuth when `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, and `QBO_REDIRECT_URI` are set; otherwise a local mock). Sync pushes customers, invoices, and payments, pulls a QuickBooks invoice and payment status check, and keeps a sync log with retry. The Accounting entry stays hidden while the toggle is off.

## Price book and payments (GB-3, GB-6)

- Price book: Settings > Price book (`/price-book`). Each company has its own services and materials with category, unit (sq ft, linear ft, each, hour), customer price, owner-only unit cost, and optional color/flake options. Items can be added, edited, archived, and reordered, and they show up in the estimate "Add from price book" picker. Line prices stay editable on the estimate. Unit cost is returned only to roles with `see_margins`.
- Payments: each contractor connects its own Stripe account (Stripe Connect, Accounts v2, full Stripe Dashboard, direct charges on the connected account with `Stripe-Account`). The contractor pays Stripe fees and owns disputes. ServiceProLink can take an application fee through `SPL_APPLICATION_FEE_PERCENT` (default 0).
- Deposits: set a deposit on the estimate. After the customer approves on `/e/:token`, they can pay it right away or later from the same link.
- Invoices: Create invoice from a job or from the Invoices list. Send pay link texts and emails a link to `/pay/:token`, a branded public pay page with partial payments. While `GHL_ALLOW_OUTBOUND` is unset, those messages stay in the outbox. The office can record cash, check, or other payments. Status (paid, partial, unpaid) and payment history show on the estimate, job, and invoice.
- Stripe webhook: `POST /webhooks/stripe` handles `checkout.session.completed`, `checkout.session.async_payment_succeeded`, and `checkout.session.async_payment_failed`. It is idempotent on the Checkout Session id and does nothing unless `PAYMENTS_PROVIDER=stripe`.

## AI rep, Ask, profit and accounting (GB-7, GB-8)

These features are on only when `DEMO_MODE=1` or `FEATURE_PHASE2=1`.

- AI rep (`/ai-rep`, rules under Settings > AI rep): each company turns it on or off. It sets hours, service area (cities and ZIPs), minimum sq ft, booking window, tone, estimator, and channels. A new lead gets a first reply right away. The AI asks for service, size, location, and timeline, then offers estimate slots from the estimator's free time and books the estimate. The flow continues as estimate, job, then a review request after completion (if turned on). "Talk to a person", an out-of-area address, or a call hands off to the office. STOP closes the thread. Take over stops the AI, and Hand back resumes it. Every AI or office message is written to the outbox. Nothing is sent: messages are `blocked` while `GHL_ALLOW_OUTBOUND` is unset. The live inbound webhook and the live send path are not wired yet.
- Ask (`/ask` and the Ask button in the header): typed or browser-voice questions about schedule, open jobs, customers, leads, unpaid invoices, revenue, profit, job profit, and expenses. It is read-only. Suggested actions are links, or an action that needs an Approve tap. Tools enforce the role: crew see only their crew's jobs, and revenue, profit, and costs need `see_margins` (owner). The demo uses the rules-based provider. Set `AI_PROVIDER` to use an LLM through the same tools.
- Expenses (`/expenses`): anyone can log an expense with a receipt photo, vendor, category, and optional job. People without `see_margins` see only their own.
- Job costs and profit: the job page has a Costs and profit panel (owner only). Materials can come from the estimate; labor comes from approved time clock hours (see GB-9). `/profit` shows profit by period, the last 6 months, overall, expenses by category, and profit per job. Revenue is the invoiced amount (or the job value) of completed jobs. This is not bookkeeping: no tax, payroll, or bank reconciliation.
- Accounting (Settings > Accounting): each contractor connects its own QuickBooks Online (OAuth2; syncs customers, invoices, payments, expenses) or Wave (OAuth2 + GraphQL; customers, invoices, expenses. Wave's API cannot record invoice payments). A connector runs as a mock until its env vars are set. CSV export comes in three forms: full ledger, bank-style (Date, Description, Amount), and expenses.
- Costs and profit never appear on customer pages, PDFs, messages, or the public pay page.

## Time clock, timesheets, reporting, lead sources (GB-9)

Time clock, timesheets and the reporting dashboard are phase-2 features (`DEMO_MODE=1` or `FEATURE_PHASE2=1`). The lead source picker is a core feature.

- Time clock (`/time`, everyone): clock in and out, optionally on a job (switching jobs closes one entry and opens the next), unpaid breaks, and an optional browser GPS stamp on clock in and out. The job page OMW/Start/Finish clock also writes time clock entries. People see their week, request a change to an entry, or add missed time; every request needs a reason.
- Timesheets (`/timesheets`, owner and dispatchers): Monday–Sunday week per person and per day, overtime flag over 40 h (not payroll), open and pending badges, entries with GPS map links, approve per entry, person or week, unapprove, edit with a reason, add time, and history (audit trail). Change requests are approved or rejected here. Office staff can't approve, edit-approve or add-approve their own time; an owner does. Manager-added time for someone else is approved right away.
- Pay (owner only): hourly rate per person (Timesheets rate column, `PATCH /time/pay/:userId`). The rate is saved on each entry when it's approved. Rates and labor cost never appear for dispatchers or crew, or on customer pages.
- Labor cost: approved hours × rate feed the job profit panel (Time clock labor) and `/profit`. Approved time not on a job counts as overhead labor ("shop labor") on `/profit`. The old manual "labor from time clock" import was removed.
- Reporting (`/reporting`, owner and dispatchers): KPI strip with % change vs the previous period (revenue, jobs completed, average job size, jobs booked, leads, estimate win rate); 12-month charts for revenue, jobs booked vs completed, estimates sent vs approved, average job size; lead source conversion (leads → estimates → won → jobs → revenue); estimate win rate per estimator; revenue by service type; team leaderboard; open invoices by age; time tracking; CSV export. Dollar figures are owner only (`see_margins`); dispatchers get counts and rates. Invoice aging balances are visible to the office, same as the Invoices page.
- Estimators: assign a team member on the estimate (or when creating it). Win rate = won ÷ assigned; close rate = won ÷ (won + lost).
- Lead sources (Settings > Lead sources): add, rename (carries over to every lead, estimate and job that used the name), archive or restore, reorder. Pickers on leads, estimates (new and detail) and jobs (new and detail). Any new source name that arrives on a webhook lead joins the list. Jobs also have a service type (auto-filled from estimate lines when an estimate is copied to a job).
- Demo only: `/login?as=dispatcher` and `/login?as=crew` sign in as the sample dispatcher or crew member to show role views.

## GB-7 decisions: review requests, reply approval, booking holds

- **Review requests come from the app.** Settings › AI rep › "Send a review request when a job is complete" is on by default. Each job completed after the setting was turned on gets one request (never past history). It goes by text, or by email when the customer opted out of texts, and uses the Review request template. It goes to the outbox, where it is blocked while outbound is off. It doesn't need approval and is sent even when the AI rep is off. It stays behind the Phase 2 gate.
- **AI replies: Auto-send or Office approves each reply**, set per business. New businesses start in approve mode. In approve mode each AI reply is a draft in the conversation, with Approve, Edit and Discard. Only approved replies reach the outbox, and edits keep the AI's original wording. Taking over a conversation, or the lead texting STOP, discards any waiting drafts. Dispatchers and owners can approve; crew get 403.
- **Bookings are holds.** When the lead picks a time, the AI creates the estimate as "Pending confirmation" (`estimates.booking_hold = 'pending'`) on the estimator's calendar. The slot stays blocked, and the lead is not marked Won.
  - The office can Confirm, Reschedule (books the new time) or Decline (frees the slot and hands the lead to the office). These actions are in the AI rep inbox hold panel, the conversation banner, and the estimate page.
  - The schedule shows a hold as a dashed amber block labeled "Pending confirmation".
  - Routes: `POST /ai/conversations/:id/drafts/:messageId` and `POST /ai/holds/:estimateId/confirm|reschedule|decline`.
- Unchanged: estimate line costs stay visible to dispatchers and crew, and night hours stay 7 AM–8 PM CT. No paid AI account; the demo uses the built-in engine.

## Route-based estimator scheduling (demo, Phase 2)

- **What it does:** when the AI rep (or the office) books an estimate, the app places the lead and checks each estimator's calendar over the booking window. It then ranks open times by drive distance:
  - On a day the estimator already has estimates or jobs, distance is measured to the stop just before or after the slot.
  - On an empty day, distance is measured from the estimator's home base. Open days carry a penalty.
  - Being in the estimator's territory earns a small bonus. Sooner days earn a slight preference.
  - The AI offers the best-ranked times first, for example "1) Tue Nov 24 at 12:00 PM with Kelly".
  - Booking still creates a **Pending confirmation** hold that the office confirms.
- **Why this estimator:** every AI hold and every office route booking stores a reason, for example "Kelly Office is already in Pace Tuesday (EST-1206 at 1:00 PM), about 0.6 mi from the lead. Pace is in Kelly Office's territory", plus the nearby stops that day.
  - The reason shows in the AI rep hold panel, the conversation banner and the estimate page's Route planning card.
- **Route & map:** shows the ranked times with reasons and a map of the estimator's day (numbered pins in time order, a route line and the home base). Clicking a time books it ("Move hold here & confirm" for holds, "Book this time" otherwise).
  - The map uses Leaflet with OpenStreetMap tiles: free, no key.
- **Settings › AI rep › Estimators and territories** (per business): turn ranking on or off, set a default max drive from home base, and list each estimator with a home base (town + ZIP), territory (towns or ZIPs) and an optional max-miles override.
  - Leads beyond an estimator's max drive never go to that estimator.
  - With no estimators listed, the app falls back to the single default estimator, using the company address as home base.
- **Conflicts (the GB-7 gap is fixed):**
  - Reschedule, office booking and AI booking all check the estimator's estimates, open jobs and calendar events, and return 409 with the clashing record.
  - Reschedule can also switch the estimator (`estimatorUserId`).
  - Confirm refuses if something landed on the held time after the hold was made.
- **Routes** (under `/ai/`, so the Phase 2 gate applies, office only):
  - `GET /ai/routing/suggest?estimateId=|q=`
  - `GET /ai/routing/day?userId=&date=|estimateId=`
  - `POST /ai/routing/book/:estimateId`
- **Geocoding in the demo and tests is offline:** `services/places.ts` holds approximate town and ZIP centroids for the Pensacola, Gulf Breeze, Navarre, Pace and Milton area (plus a few out-of-area towns). Street addresses get a small stable offset. The existing schedule-map geocoder uses the same table when `DEMO_MODE=1`, in tests, or with `GEOCODER=offline`. No outside lookup and no API key.
- **Distances** are straight line x 1.3, not real drive times or traffic.

**What live would need:**
1. A geocoding provider to place real street addresses at lead intake, cached in `geocodes`. Options:
   - Google Geocoding: 10,000 free lookups a month, then $5 per 1,000 (Google's list price, checked Nov 2026).
   - Mapbox: about 100k free lookups a month, then about $0.75 per 1,000 (not re-checked).
   - Free Nominatim is fine for light office use, but its usage policy rules out bulk or automated lookups.
2. Optional real drive times from a matrix or routing API: Google Route Matrix about $5 per 1,000 elements after its free monthly allowance, or a self-hosted OSRM (free, needs a server).
3. A tile provider with an SLA if OpenStreetMap's volunteer tile servers are not acceptable for production, for example Mapbox or MapTiler free tiers, then paid.

At SPL's lead volume (hundreds of leads a month) the geocoding stays within Google's 10,000 free lookups, so about $0 a month. A paid account would still need Michael's OK.

## Multi-company (demo build)

- **Tenancy:** every business table has `company_id`; child tables (crew members, checklist items, estimate options and lines, time breaks) got it with a backfill and an insert trigger. `test/multiCompany.test.ts` probes every authed GET and write route with another company's ids.
- **GoHighLevel per company:** `ghl_connections` holds the location id, the private integration token (AES-256-GCM; key `GHL_TOKEN_KEY`, else derived from `AUTH_SECRET`), the from-number and the outbound switch (`companies.ghl_direct_send`). `ghlFor(deps, companyId)` picks the company's client; webhooks route by `locationId`. A 429 pauses only that company (60 s doubling to 15 min). On start, an env `GHL_PIT` + `GHL_LOCATION_ID` is adopted into the matching company's record (`connection_source = env-migrated`). Outbound still needs the server-wide `GHL_ALLOW_OUTBOUND` too.
- **Neutral defaults:** templates use `{company_name}` / `{company_phone}`; each company has `default_office_id` and its own job prefix; /privacy and /terms are ServiceProLink platform pages; each contractor's estimate terms stay at /terms/[slug].
- **Signup and onboarding:** `POST /public/signup` (trial), `/onboarding/*` wizard, `/team/invite` + `/public/invites/:token`.
- **Billing:** one plan, $80/month including 5 users + $20/month per extra user (`SEAT_PRICING` in `services/stripeBilling.ts`), Partner free. Mock by default; Stripe Billing in TEST mode only with `SPL_BILLING_PROVIDER=stripe_test`, `SPL_BILLING_STRIPE_KEY=sk_test_...`, `SPL_BILLING_PRICE_ID` (graduated tiers) and `SPL_BILLING_WEBHOOK_SECRET`; live keys stop the API at startup. `/billing/checkout`, `/billing/portal`, `/webhooks/spl-billing`. Trial -> past due -> read-only after the grace period (writes return 402 READ_ONLY; customer links and payments keep working). Free (Partner) access has no end date unless an admin sets one, no user cap, and $0 seats; ending it makes the company read-only immediately (no 14-day trial). SPL admins can create a company already free. `/platform` shows estimated AI usage (real provider tokens only) for free accounts, which SPL covers.
- **Free trial (30 days, Dec 5 2026):** `TRIAL_DAYS = 30` in `services/platform.ts`. First month free. The clock starts when texting is turned on for the company (`companies.ghl_direct_send`, also a platform admin `enable-texting` action), not at signup. Until then the trial shows as not started (full access after the card, no billing date). Billing starts the day after the trial ends unless the owner cancels. `services/trial.ts` has the card, start-on-texting, cancel/resume and conversion logic. Platform "extend-trial" still resets the dates. `SPL_TRIAL_CARD_REQUIRED=1` makes a new trial company read-only (`CARD_REQUIRED`) until a card is added (off by default; live is unaffected until set). Mock billing (demo and tests): `POST /billing/card` takes only Stripe TEST cards (4242... works, 4000...0002 declines at the first bill), stores brand and last four only, and is refused unless `DEMO_MODE=1` or a test run. Stripe test mode: Checkout always collects a card; if the clock has not started, Stripe gets a long hold `trial_end` that is updated to now+30 when texting is turned on. `/billing/cancel` and `/billing/resume` set `cancel_at_period_end`. `/auth/me` and `/billing` carry `trial` (started, days left, card on file, cancel scheduled; prices only on `/billing`). Live Stripe billing is still not wired (live keys are refused at startup).
- **Login:** email is unique per company. One email in several companies gets a company picker; each membership keeps its own password.
- **Platform admin:** `users.platform_admin` (or `PLATFORM_ADMIN_EMAILS`), `/platform/*` returns 404 to everyone else and shows metadata only.
- **Deletion:** `/account/delete`, `/company/close` (30-day purge), public `/public/deletion-requests` and the /delete-account page.
