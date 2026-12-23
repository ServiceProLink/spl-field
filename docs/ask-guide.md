# Ask: the in-app guide and how to keep it current

Ask (left menu "Ask", or the search bar at the top) answers how-to questions from a written feature guide and, on servers with
Phase 2 on, questions about the company's own data. It never changes anything.

## How it works
- Engine: `apps/api/src/services/ai/ask.ts`. Questions go through `knowledgePlan`/`planFor` (rules), or, when `AI_PROVIDER=openai_compatible`
  with `AI_API_KEY` and `AI_MODEL` are set (and not DEMO_MODE), a model that picks the read-only tools. With no key (the demo and live today)
  the built-in rules engine answers. The model, if any, only chooses tools and words the answer; permissions are enforced in code.
- Knowledge base: `services/ai/helpGuide.ts` (screens) and `services/ai/helpGuideFeatures.ts` (setup, estimates, payments, texting, crew app...).
  Each article has keywords, ordered steps with the real button/menu names in "double quotes", notes, a link to the screen, and optional
  `requires` flags. Retrieval is `searchHelp` (keyword scoring). The `app_help` tool returns the best articles; `setup_status` returns the
  company's own setup progress; the feature tour is built from the guide itself.
- System prompt: in `ask()` (ask.ts). It tells a model to use the tool steps verbatim, say "That's not turned on yet" for flagged-off features,
  and never ask for or accept keys, passwords or card numbers.
- Feature flags: `services/capabilities.ts` reads the same switches the app uses: payments (`PAYMENTS_PROVIDER` + `STRIPE_SECRET_KEY`),
  existing-Stripe link (`STRIPE_CONNECT_CLIENT_ID`), satellite (`DEMO_MODE`, `SATELLITE_MEASURE=1`, or an Esri token; production without a token hides keyless Esri; the web gate is `NEXT_PUBLIC_DEMO_MODE`),
  Phase 2 (`DEMO_MODE` / `FEATURE_PHASE2=1`), outbound texts and emails (`GHL_ALLOW_OUTBOUND=1`).
  An article (or a single step) with `requires` is only described when its flag is on; otherwise Ask says it isn't turned on yet and gives no steps.
- Help-only mode: `ASK_HELP=1` turns Ask on without the rest of Phase 2. Only the guide and setup status are available; no company data.
- Secrets: `services/ai/askSafety.ts` refuses keys, passwords and card numbers before anything is logged or sent to a model.

## When you add or change a feature (do this every time)
1. Update or add the article in `helpGuide.ts` / `helpGuideFeatures.ts`. Use the exact label from the UI in "double quotes".
2. If the feature is behind a switch, set `requires` and `whenOn`, and add the flag to `capabilities.ts` if it's new.
3. If you add a screen, add its route to an article's `href`/`alsoCovers` (or to `NON_HELP_ROUTES` if it's not a staff screen).
4. Run `npm test -w @serviceprolink/api`. `test/askKnowledge.test.ts` and `test/askGuide.test.ts` fail if a link isn't a real page, a quoted label
   isn't in the web or phone app, a screen or menu item has no article, or the satellite gate changed without updating `capabilities.ts`.

## DealSteward Ask (`/dealsteward/ask`)
DealSteward has its own guide in `apps/api/src/dealsteward/ask.ts`. It is separate from the SPL Field Ask articles above.

When you add or change a DealSteward screen:
1. Add or update the article in that file. Use the exact label from the DealSteward UI in "double quotes".
2. Point `href` at a real DealSteward route (`/listings`, `/settings/onboarding`, and so on).
3. Listing questions may cite `/listings/:id` and the linked `/deals/:id`. Answers stay inside the signed-in brokerage and, for an agent, inside that agent's files.
4. Run `npm test -w @serviceprolink/api`. `test/dealstewardAsk.test.ts` and `test/dealstewardListings.test.ts` cover the guide and listing citations.
