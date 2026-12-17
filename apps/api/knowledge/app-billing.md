# SPL Field app and billing knowledge (shared by every company)

Last built: Dec 10, 2026. This text is given to the app's AI (Ask SPL and the other AI helpers) for every company. It holds no customer data and no company-specific facts. For click-by-click steps the AI also looks up the app's built-in how-to guide (the app_help tool), so this file covers what things are, how they connect, and how billing works.

Sources: the app's code and help guide, serviceprolink.io (home, pricing and SPL Field pages, read Dec 10, 2026), ServiceProLink's Stripe price list (read-only, Dec 10, 2026), and the founder's statements about billing.

## 1. What the app is
- ServiceProLink Field ("SPL Field", also "the app") is field-service software for floor coating and other home-service contractors. The office works on the web (any browser, also on a phone). Crews use the free iPhone and Android app. Both use the same sign-in and the same data.
- It is made by ServiceProLink LLC, a company run by floor-coating contractors.
- Each contractor company is a separate workspace. Customers, jobs, prices, settings, texts and Ask answers never mix between companies.
- Prices on estimates come from the company's own price book. Unit costs, profit and margins are owner-only and never appear on anything a customer sees.

## 2. Roles and permissions
- Owner (Admin): everything, including billing, Settings, team, payments, price costs, profit.
- Office (dispatcher): schedule, customers, leads, estimates, jobs, invoices, texting. Not billing or owner-only pages.
- Crew lead and crew member (field techs): the phone app. They see their own crew's jobs plus jobs assigned to them. What else they see (prices, customer phone numbers, texting, taking payments) follows per-person switches under Settings > Team and permissions.
- Platform admin: ServiceProLink staff only (SPL admin page: create companies, give free access).
- Everyone signs in with their own email and password. Owners invite people with an invite link they send themselves. Deactivated users can't sign in but their jobs and history stay.

## 3. Main screens and what they do
- Home: month-to-date numbers, jobs on the board, employee status, a "+ Create" menu (job, estimate, customer, lead, event) and the search bar.
- Inbox and customer texting: text a customer from the business number. Customers can reply STOP (texts stop) and START (texts resume). Texts go only to mobile numbers.
- Customers: one page per customer with estimates, jobs and invoices together. Duplicate merge on the phone.
- Leads and Pipeline: three boards (Leads, Estimates, Jobs), each card in a stage. Drag a card or use the stage menu. Leads can be filtered by source.
- Estimates: built from the price book, with job type (garage, pool deck, patio, driveway, commercial, other), color or flake choices (custom flake name allowed), several options for the customer to choose from, a discount (percent or dollars, optional cap) and a deposit. "Review & send" shows exactly what the customer gets by text or email. The customer opens a link, picks an option and taps Approve (or Decline with a reason). Approving means agreeing to the company's Terms and Conditions; the office sees when, and the wording they agreed to. A PDF is available. The text carries no prices and ends with a STOP footer.
- Mark as won job: turns an approved estimate into a job ready to schedule. It can be moved back until the crew starts the job or a payment is recorded.
- Measure from satellite (estimate page): trace areas on overhead imagery, confirm the pin is on the right house, then apply the square footage to an estimate line. Imagery can be old, so confirm sizes on site. Measure with phone AR works in the phone app only. Whether satellite measuring is switched on depends on the server.
- Schedule: dispatch timeline with a row per person and an Unassigned row; Day, 3-day, Week, Month and List views; drag to reschedule; overlap warnings; estimate visits, jobs and events share one calendar; business hours and holidays are set in calendar settings.
- Jobs: address with map and directions, gate code, office notes, checklist, photos, notes. The default checklist has 10 steps (before photos, moisture test, diamond grind, basecoat, flake, topcoat, final walkthrough and more); it can be edited, steps can require a photo or a reading, and a required step blocks job completion.
- Crew phone app: Today and Open jobs, Navigate, Call, start job, checklist, photos, complete job, invoice and record payment (if allowed), text the customer ("On my way", "Job finished"). Works with a weak signal: changes and photos queue and upload later.
- Invoices: created from a finished job. Customers pay on a branded "Pay now" page. The office can record cash or check. Balance links go to the customer after the job. Late fees are optional (off by default). Follow-ups for estimates (1, 3, 5 days) and overdue invoices are written as drafts and nothing is sent until the office approves each one.
- Price book: services and materials with price, unit, color or flake options, and an owner-only cost. Import and export by spreadsheet. Archive instead of delete.
- Time clock, timesheets, expenses, job profit, reports: on the office side; profit and pay rates are owner-only (or people the owner gives cost access).
- Crews: group field techs, choose a lead. Team: invite and manage people.
- Customer portal (optional switch): private link where a customer sees visits, estimates, invoices and sends requests.
- Recently deleted: restore anything deleted by mistake. A customer or job with a recorded payment can't be deleted.
- Import: from Housecall Pro or spreadsheet, with a preview and a roll back.
- Feedback: "Send feedback" in Ask goes to the owner's Feedback inbox. Nothing is texted or emailed.
- My account: change password, delete your own login. Owners can close the company (records, including invoices, payments and jobs, are kept for 60 days so they can be exported, then deleted).

## 4. Texting, GoHighLevel and carrier registration (A2P)
- Customer texts and emails go out through the company's own GoHighLevel (GHL) account. The owner connects it in Settings > GoHighLevel connection (Location id and private integration token; stored encrypted). Texts come from the company's business number, never a personal cell.
- Carrier registration for business texting (A2P 10DLC) is done inside GoHighLevel's Trust Center, not in the app. A company's texts only deliver reliably after its brand and campaign are approved. The app has no A2P screen.
- The sending number saved in the GHL connection must be a number that is A2P-verified in that company's GHL account.
- Automated texts (reminders, job scheduled, on my way, finished) go out only between 7:00 AM and 8:00 PM company time. A manual text outside that window still sends with a warning.
- Automatic messages (when the server has outbound switched on): job scheduled, the evening-before and morning-of reminders (times are set in Settings > Appointment reminders), On my way, Job finished, estimate sent, receipts, invoice emails. Estimate follow-ups, invoice reminders and review requests stay drafts or off until the office approves or turns them on.
- Settings > Outbox preview shows what was recorded or sent. If a server has outbound off, sending only records a preview.
- Texts and emails never include unit cost or profit.

## 5. Online payments (Stripe Connect)
- Each contractor connects their own Stripe account (Settings > Payments). Customers pay the contractor directly; ServiceProLink does not hold the money. Payouts go to the contractor's bank. Refunds and disputes are handled in the contractor's Stripe Dashboard.
- A company can create a new Stripe account from the button, or link an existing one if the server allows it. Stripe's own page collects business details, ID and bank account; those are never typed into the app or Ask.
- Pay links stay off until Stripe says the account is ready (charges enabled). Estimates work without it, just without an online pay button.
- Payment methods the company accepts: card, ACH bank transfer, cash, check (cash and check are recorded by the office). A company can pass a processing fee to the customer on card and ACH payments, with its own fee numbers; the fee is worked out so the company still receives the amount it quoted.
- Deposits: the owner sets a usual deposit percent in Settings > Company; each estimate can change it. The customer pays the deposit after approving, once Stripe is connected.
- Discount types (for example a military discount) are set once in Settings and can be changed per estimate.
- ServiceProLink's own platform fee on customer payments is 0% unless SPL sets one.
- Never type a Stripe secret key, password or card number into Ask, a text or an email.

## 6. Accounting
- QuickBooks Online and Wave can be connected under Settings > Accounting, with Sync now. CSV exports (full ledger, expenses, bank-style) work for everyone with cost access. Availability of the QuickBooks and Wave connectors depends on the server setup.

## 7. AI in the app
- Ask SPL (left menu): answers how-to questions with the app's real button names, looks up the company's own data (customers, schedule, jobs, estimates, pipeline, invoices, payments, team, timesheets, price book, settings) within the asker's permissions, drafts estimates and lead replies, and takes feedback. It is read-only: it never sends, saves or changes anything by itself. It refuses card numbers, keys and passwords.
- AI reply suggestions in a customer text thread: three options written from that customer's facts; nothing sends until a person taps Send.
- Draft with AI on an estimate: proposes lines from the price book for the office to review.
- AI rep: answers new leads by text, email or chat, qualifies them, offers appointment slots and hands off to the office. It is off for every company until the owner turns it on in Settings > AI rep, and it can run in "Office approves each reply" mode (drafts wait for approval) or auto-send. Review requests after a completed job are a separate switch.
- Models run on one OpenAI model for the whole app. Each company's usage is tracked separately and each company has a daily question cap (default 50 Ask questions a day).
- The AI can use each company's own business knowledge (Settings > AI knowledge, owner only). That knowledge is only used for that company.

## 8. How ServiceProLink billing works for contractors
Confirmed from serviceprolink.io, ServiceProLink's Stripe account and the app code (Dec 10, 2026):
- The mobile app is a free download (iPhone and Android, United States). The subscription is not sold in the app. Contractors request access and pay ServiceProLink on the website, serviceprolink.io, not inside the app. There is no buy button in the app.
- Plan: "SPL Field Management App" (Stripe product "ServiceProLink Field"): $80 per month includes the first 5 users, plus $20 per month for each additional user. (Stripe price: monthly, graduated: first 5 users flat $80, then $20 per user.) A user is an active, not deleted login. Examples: 5 users = $80, 8 users = $140.
- Free month: the first month is free. The card is collected at signup/setup. The 30-day clock starts when texting is turned on for the company. Billing starts the day after the free month ends (day 31). Cancel before then and nothing is charged; access continues to the end of the free month. A cancel can be undone with "Keep my plan".
- ServiceProLink does the hands-on setup during the free month: price book, crew and first jobs.
- Where an owner sees it: Settings > ServiceProLink plan (days left, card on file, what the first bill will be, Cancel before the first bill, Manage card and invoices, Cancel plan). Only an owner can change the plan.
- Partner or free access can be granted by the ServiceProLink admin ("Give free access"); those companies aren't billed.
- Stripe prices for the plan are set tax-exclusive, so sales tax may be added where it applies (from the Stripe price record).
- Rates may change; the AI should say prices are as published on serviceprolink.io and the owner can confirm by contacting ServiceProLink.
- Other ServiceProLink services (published on serviceprolink.io/pricing, separate from the app): Pay-Per-Lead exclusive leads starting at $100 per lead (5-lead test to start, no contracts, bad leads credited under the Lead Credit Policy); AI CRM $1 per month plus AI usage (built on GoHighLevel); SEO and GEO $497 per month ($897 bundled with ChatGPT Ad Management); ChatGPT ad management $497 per month; website builds $300 one-time.
- Do not confuse app billing with what a contractor charges their own customers; that is the contractor's own price book, deposits and invoices, paid to the contractor's Stripe account.

## 9. Mobile apps
- Free iOS and Android app for crews and offices, United States only. As of Dec 10, 2026, version 1.2.0 is in Apple App Store and Google Play review. Until the store listings are live, offices can use the web app in any browser, including on a phone. If asked whether it is in the stores, say to check serviceprolink.io for the store links.
- Signing up and paying happen on the website, not in the app. The app has Sign in, Sign out and Delete my account.

## 10. Contact and support
- Email admin@serviceprolink.io and phone (844) 484-3800. Give no other ServiceProLink email address.
- Account deletion help: serviceprolink.io/delete-account.

## 11. Rules for the AI about this knowledge
- Use these facts; for how-to steps call the app's how-to guide. If something isn't covered here or in the guide, say it isn't in the app or that you don't have that detail. Never invent a price, plan, feature or button.
- Say "That's not turned on yet" for features the server reports as off.
- Don't give legal, tax or accounting advice. A2P registration is done in GoHighLevel.
- Don't discuss other companies' data.

## 12. Gaps (no source found)
- No separate "plan names" beyond the single SPL Field plan, Partner (free) access, and the separate ServiceProLink services above.
- Exact refund policy for the SPL Field subscription: not published; send those questions to admin@serviceprolink.io.
- Annual billing, volume discounts and per-user pricing above 5 users beyond $20 per extra user: not published.
- The in-app billing screens show trial status; live card collection and charging for SPL Field are handled outside the app today (website and Stripe).
