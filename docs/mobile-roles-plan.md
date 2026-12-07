# SPL Field phone app: features by role (HCP model)

Branch `mobile-role-features` (off `ios-launch-crash-fix-bn6`). Not deployed, not built for the stores.

## Housecall Pro roles (sources)

- Roles & every permission toggle: https://help.housecallpro.com/en/articles/1073431-team-member-roles-permissions (updated Sep 14, 2026)
- Role chosen per person, then each permission is a checkbox per person; permissions can only be edited on the web: https://help.housecallpro.com/en/articles/2865944-manage-team-member-profiles
- Admin/Office see all jobs and all schedules (not changeable); Field Techs see only their own: https://help.housecallpro.com/en/articles/1029139-viewing-your-schedule-in-the-field
- Mobile estimate create (customer, line items, schedule, dispatch, send): https://help.housecallpro.com/en/articles/1185469-how-to-create-an-estimate
- Price book on mobile (only Admin, or Field Tech with "Edit company info", can open Price Book settings; anyone with add/edit picks items on jobs/estimates): https://help.housecallpro.com/en/articles/6467989-price-book-mobile-key-features

HCP summary (from the sources above):
- **Admin/Owner**: full account; add/delete employees, all reporting, all jobs and schedules, company info. Toggles: Dispatch/Messaging POC, online booking availability, chat with customers.
- **Office Staff**: sees all jobs/schedules; toggles: view/edit employee pay, update company account info, Marketing Center campaigns, marketing campaigns, reporting, POC, chat with customers, see job costing margins, Pipeline, online booking availability.
- **Field Tech**: mobile app only (no web). Toggles: add/edit jobs (also estimates; read-only when off), delete/cancel jobs, take payments & see prices (needed to approve jobs and take signatures), mobile check deposit, see customer phone/email, chat with customers, see & edit customer database, update company account info (off by default), online booking availability, show next job only, show full schedule (own jobs only), edit invoice message, show home data, see job costing margins.
- Unconfirmed (not in the sources): which HCP defaults are on for a new Field Tech or Office Staff, and whether Office Staff can be blocked from invoices/estimates.

## SPL mapping

| HCP | SPL role | Phone app |
|---|---|---|
| Admin/Owner | owner | Everything, including cost/profit (see_margins) |
| Office Staff | dispatcher (Dawn, Julia, Kyle) | Everything office-side; cost/profit only if the owner grants see_margins |
| Field Tech | crew_lead, crew_member | Own jobs + schedule, job detail, checklist, photos, notes, signature, messages (build 6, unchanged) |

SPL already stores HCP-like per-person toggles (`PERMISSIONS` in `apps/api/src/services/office.ts`: add_edit_jobs, delete_jobs, see_prices, see_contact, chat_customers, edit_customers, update_company, see_full_schedule, edit_footer, see_margins, manage_price_book), editable on the web Team page. Only update_company, delete_jobs (trash), see_margins and manage_price_book are enforced by the API today; the rest are role-based.

## Built in slice 1

- `packages/shared/src/mobileAccess.ts`: role -> tabs/abilities; fails closed to the crew view; needs both role and server `features.office`.
- Office tabs: Jobs (all crews), Schedule (all crews), Estimates (list/search/filter, new, line items from price book, send with preview + confirm, mark won with confirm), Customers (search, detail, call/text/email, estimates and jobs, new estimate for customer).
- Crew: unchanged tabs and the same `/jobs?mine=1` calls.
- API fixes: `/automations/run` and `/integrations/:kind/test` now office-only; `/calendar` returns only the field user's own jobs/estimates/events.
- Tests: `packages/shared/src/mobileAccess.test.ts`, `apps/api/test/mobileRoles.test.ts`.

## Step 2 (Michael's answers, Dec 6 2026)

Defaults (role defaults; a saved Team-page value for a person always wins):

| Switch | Owner | Dispatcher | Installer (crew lead / member) |
|---|---|---|---|
| see_margins (job cost / profit) | always | off | off |
| see_prices (prices, payments, signatures) | always | on | on |
| see_contact (customer phone / email) | always | on | on |
| chat_customers (text customers) | always | on | on |
| see_full_schedule | always | n/a (office sees all) | on (off = today + active jobs only) |
| add_edit_jobs | always | on | on (role still blocks field edits until step 4) |
| edit_customers | always | on | off |
| manage_price_book / update_company | always | on | off |
| see_all_estimates (new, "sales estimator") | always | on | off |

Enforced server-side: price + contact scrub on jobs/estimates/customers/pipeline/leads/calendar, chat on
/jobs/:id/messages, see_prices on /price-book and signatures, full schedule on /jobs and /calendar,
add_edit_jobs on job/estimate writes, edit_customers on customer list/edit. /team, /settings and
/settings/payments reads are office-only. /auth/me returns effective permissions for the phone.

Phone: office tabs are Jobs, Schedule, Pipeline, Estimates, More (Customers + Account). Pipeline board has
Leads / Estimates / Jobs, stage chips with counts, and "Move to" (Won Job confirms and marks won; moving out
of Won confirms and undoes). Job detail hides Text, Call and Signature when those switches are off.

Known gaps: GET /jobs/:id still opens a future job for a schedule-limited installer if they have the id;
an office user with see_prices off can still edit line items (values scrubbed).

## Step 3 (Dec 6 2026): dispatch, Team on the phone, no signatures

- Signatures: Fortress doesn't collect them (customers approve the estimate online). The phone's signature pad is gone and
  `canSign` is removed; `POST /jobs/:id/signature` stays for older builds/offline queue with no prices gate.
- Dispatch (owner / office): the office Schedule tab is now a day view by person (GET /calendar) with Prev / Today / Next,
  a Google Maps route per person through the day's stops in time order, and "Reassign / move" (person, crew for jobs, day,
  start time; visit length kept) using the web's own endpoints: POST /calendar/move and PATCH /jobs/:id {crewId}.
  /calendar/move now also needs "Add and edit jobs" for office users. Crew keep the build 6 schedule.
- On my way: job detail (everyone) and dispatch cards (office) show the exact text and number first; sending needs a
  second confirm. "Mark on my way, no text" uses POST /jobs/:id/en-route. Sending needs "Chat with customers"; the preview
  hides the number when "See customer phone and email" is off.
- Team (More → Team, office with "Update company account info"): role chips Admin / Owner, Office staff, Field tech (crew
  lead preserved) plus the per-person switches, via PATCH /team/:id. Picking a new role starts from that role's defaults;
  owner-only switches (margins, company settings) and the Admin / Owner role are locked for non-owners.
- Gaps closed: GET /jobs/:id 404s for a future job when "Show the full schedule" is off; the selected Pipeline stage chip
  scrolls into view; with prices off, PUT /jobs/:id/lines and PATCH /estimates/:id price fields return 403 and the phone
  shows line items view-only.

## Step 3b (Dec 6 2026, Michael t2708u / t2709u)

- On my way text is editable: the box starts with the server's suggested text (`draft`, without the opt-out line), the
  confirm shows exactly what will go out (edited text + "Reply STOP to opt out"), and POST .../on-my-way takes `body`
  (trimmed, empty refused, 480-character cap, opt-out line added once). It still only goes to the job/estimate
  customer's number, still needs "Chat with customers", and the number stays hidden without contact access.
- Office Schedule tab has a Day / Week / Month switch (remembered on the phone). Week: Sunday–Saturday, each day's visits
  grouped by person with counts. Month: calendar grid with a count and job/estimate dots per day. Tapping a day opens the
  Day board (reassign/move, route, On my way). "Needs scheduling" is on the Day board and linked from Week and Month.
  Data comes from the same GET /calendar (already role-filtered); installers keep their own schedule.
