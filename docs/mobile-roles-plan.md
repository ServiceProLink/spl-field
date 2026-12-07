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
