# SPL Field: iOS next-update inventory (prepared Dec 10, 2026, ~3:30 PM CT)

Nothing here was built, submitted or published. No EAS iOS build, no App Store Connect change, no iOS OTA.
Build from the tag `ios-next-update-ready` (branch `mobile-role-features-demo`).

## 1. What Apple has today

| Item | Value |
|---|---|
| App Store version 1.0 | build 6, EAS build 822d51fc, commit cdb238e (record commit ac6191d), profile `production` (live API), crew-only store app. Per notes it was WAITING_FOR_REVIEW (review submission 220ee766) as of Dec 8. Not re-checked today. |
| Newest iOS binary | build 17, EAS 39e94a9f, version 1.0.0, profile `demo-testflight` (demo API), commit 88eccf3 (Dec 8, ~6:44 AM CT). SPL Internal TestFlight only. |
| Builds 7 to 17 | all `demo-testflight` (demo API), SPL Internal only. 11 and 14 each also have a canceled duplicate. |
| iOS OTAs | none ever. Build 17 has no expo-updates, so it cannot receive one. All 12 updates on `demo-internal` are Android. |
| Source now | `mobile-role-features-demo` @ HEAD. 172 commits after build 6, 67 after build 17. |

Build 17 predates: push notifications, expo-updates, app version 1.1/1.2.0, location, contacts, Face ID, document picker, clipboard, and every feature and fix below.

## 2. Verdict: the next iOS update needs a NEW BINARY (not an OTA)

Native changes since build 17: expo-notifications + expo-device (push, `aps-environment` entitlement), expo-updates (runtime = app version), expo-location, expo-contacts, expo-local-authentication (Face ID), expo-document-picker, expo-file-system, expo-clipboard, and 3 new Info.plist permission strings. Build 17 cannot load any of that, so an iOS OTA onto build 17 would crash or do nothing. After the new binary ships (runtime 1.2.0), later JS-only fixes can be OTA to iOS.

Tags: N = needs the new binary. J = phone JS (rides in the binary, later fixes can be OTA). S = server or web only, already on the demo servers, iOS gets it from the API with no app change (NOT on live API v17). A = Android-only.

## 3. Everything since build 17 (88eccf3 to HEAD)

### 3a. Native and config (N)
| Commit | What |
|---|---|
| e31ef12 | Push notifications ON (Michael OK'd Dec 8): expo-notifications, expo-device, real pushNative.ts. iOS needs the Push capability on the App ID and an APNs key (EAS creates it on the next iOS build). |
| ab070a8 (S) | Server side of push: reads Expo tickets, drops dead tokens, 10 s timeout. |
| c2dac5d | expo-updates added (runtime = app version, channel `demo-internal` only on `demo-testflight`). |
| e71fe8e | New modules: expo-location (GPS stamps, when-in-use only), expo-document-picker, expo-file-system, expo-clipboard. |
| 3768a7c | New modules: expo-contacts (import from contacts), expo-local-authentication (fingerprint/Face ID unlock). App version 1.2.0. New plist strings: NSLocationWhenInUse, NSContacts, NSFaceID. |
| e867f67 | App version 1.1.0 (superseded by 1.2.0 in 3768a7c). |
| 4b875e8, a85e758, f840651, da2946a | Android versionCode bumps only (A). |

### 3b. Phone features and fixes (J, shipped inside the binary)
| Commit | What, in plain English |
|---|---|
| 199ff73 | New estimate: pick an existing customer with live search, address and house photo. |
| aee2787 | Show customer (with QR), pay QR, review request drafts with delay, notify toggle on finish, several options approved. |
| 3713a94 | Day route in Maps (dispatch and crew schedule), + Event on the phone. |
| 3164ad1 | Pipeline search by name, phone, address, number across all boards. |
| ca200c6 | Estimate templates, add-on estimates, job tags, extra customer addresses, show-customer photos. |
| 8b5bc6e | "Sync now" row on More with last-synced time and waiting count. |
| 2ff5cf4 | Several people on one job (multi-select Assigned to, schedule and dispatch show everyone). |
| 878ac53 | Customer message center: Inbox tab, two-way texting, unread badge, push on replies. |
| b6e54e4 | AI suggested replies on the texting screen (3 options, never sends). |
| 7b86c6c | Quick-add + button, tap an empty schedule slot to add, full-screen New event, blank-chip fix, schedule scroll fixes. |
| f5253a1 | Alerts settings, HCP-style time clock, photo issues, job lines to invoice, expected job costs, in-app Send feedback. |
| e71fe8e | HCP parity screens: checkout, refunds, in-person approval, attachments, tasks, team chat, service plans, GPS stamps, job extras, checklist types. |
| 3768a7c | Round 2: Spanish, fingerprint/face unlock, contacts import, job fields, batch invoice, merge customers, late fees, estimate checklists + PDF, photo markup, reports and leaderboard, team schedule, team map, invite from phone. |
| c9590ba, b28eec4 | R20 QA: Spanish for every screen (1,188 strings), job action message near Complete, chip pill shape, invite link card, photo viewer buttons, checkout result with card fee. |
| 66f603b | Checklist: owner switch "Techs must finish the checklist", owner-editable steps with reorder/required, apply to open jobs. |
| 3fb7f59 | Checklist editor shows the Save result under the button; no duplicate "On my way" quick text. |
| 1902623 (phone part) | Dispatcher without add/edit/delete permission loses those controls; per-step Required toggle is owner-only. |
| 2c8a94e | Keyboard no longer covers Team chat and Ask; 14 form screens scroll lower fields above the keyboard. |
| f682632 | Chip rows (Price book, Pipeline, Jobs, Invoices, Customer tabs, Conversation pills) wrap instead of running off the screen. |
| (this commit) | iOS hardening of the new keyboard hook (see section 5). |

### 3c. Android-only (A)
| Commit | What | iOS counterpart? |
|---|---|---|
| 8caa7e7 | SystemSafeArea: Android edge-to-edge tab bar and sheets above the nav bar. | None needed. iOS branch uses the same RN SafeAreaView the app used in build 17 (verified in code). New Job multi-assignee part is JS (J). |
| ad31b93, 37c30f5 | Android push (google-services via EAS file env), `demo-android` EAS profile. | None. app.config.js only touches `android`. |
| 2c8a94e (Android half) | Android 15 edge-to-edge does not resize the window for the keyboard. | iOS never resizes the window either, so the old iOS Team chat KeyboardAvoidingView was the only iOS handling and Ask had none. New hook covers iOS too, see section 5. |
| Photos.tsx / Checklist.tsx | Android uses the system photo picker (no storage permission). | iOS still requests photo library permission (string present). |

### 3d. Server and web only (S, live on demo API v102 / web v95, NOT on live API v17)
- Pipeline/persistence: 00a214b (demo DB survives deploys), 25253d0 (404 on missing template/address delete).
- API for the phone features above: bb77ca0 (templates, add-ons, tags, addresses), 4d4b1ef, 57e56f3, 87c7270, 401f9ac (card-fee quote, late fee, batch invoice), bfe8d93 (refund push text), 66f603b/3fb7f59/1902623 server parts (403s for crew and dispatcher lockdown).
- Web: e0f2b73, 0102a33, 0865fdb, 31c8284, 2642d9b, 01466eb, 9192faf, 55db34d, a7bead1, f6b8b8d, f77e91e, af855f0 (demo sign-out loop), 65743a4 (schedule crash React #310), 1902623 (web part).
- Go-live hardening on the server (merged branches): 46bd6bf, cdd4709 (QuickBooks sandbox), 1f9e42c (GHL), 0790fc8 (Stripe Connect), 0837988 (SPL billing), ab070a8 (push), c7b480f (AI cap), 5d8becf (HCP), b8d20ac (Wave), 39e09dd, 21553b2 (AI provider), 8d4ff53 (shared feature switches).
- 0a9ae3f (build 17 record), the Dec 8 house-photo fixes 30395db/4a1215f are IN build 17 already.

## 4. Source consistency (verified Dec 10)
- Repo working tree was clean (only the untracked `apps/mobile/node_modules` symlink). Every local branch with mobile or shared changes was compared by patch-id: nothing mobile-related exists only on another branch (`ask-ai-helper`, `ai-suggest`, `connectors-golive`, `checklist-optional-editable`, `qbo-sandbox` are already merged or ancestors; `demo-pin-jobtype-flake`, `comped-free-access`, `terms-consent-approve-decline`, `mobile-role-features` differ only by patch-id because the same changes were re-applied under new hashes, e.g. 9d3d5c2, 820f6aa, icons and the admin@ rename).
- `/workspace/spl-mobile-roles/ota-stage` (mobile + shared) is byte-identical to the repo (before and after the iOS hardening commit; synced).
- `/workspace/spl-mobile-roles/deploy-31-src` is exactly commit 65743a4 (web/API deploy snapshot). The only differences from HEAD are the mobile screens and `keyboardOverlap` helper from 2c8a94e and f682632. Those commits changed no web or API code, so demo web/API match HEAD.
- Local worktrees with uncommitted files (`spl-field-ai`: AI-HELPER-NOTES.md and a handoff folder; `spl-field-demo`: 1 file) are notes only, no source.

## 5. iOS-specific checks
- KeyboardLift (Team chat, Ask): it listened to `keyboardWillShow` on iOS. Made iOS use `keyboardWillChangeFrame` (follows height changes such as the predictive bar and docked/undocked iPad keyboard, and the hide frame gives overlap 0) and treat an iPad floating keyboard as no overlap. Android path unchanged. Logic only, not run on an iPhone.
- KeyboardScrollView (forms): already iOS-aware (`keyboardWillChangeFrame`, interactive dismiss), was in builds 15 to 17.
- Safe area: iOS path unchanged.
- Chip wrap: plain flexWrap, platform neutral.

## 6. iOS config for the next build (apps/mobile/app.json, eas.json)
- Bundle id `io.serviceprolink.crew` (unchanged). Version now 1.2.0 (was 1.0.0). iOS buildNumber in file is 17; EAS autoIncrement makes the next build 18.
- Version 1.2.0 is a new App Store version. Version 1.0 (build 6) is a different version train; 1.2.0 builds can go to TestFlight now, but submitting 1.2.0 to App Review needs a 1.2.0 version record in App Store Connect (Michael/Apple decision, not done).
- Privacy strings present: camera, photo library, location when-in-use, contacts, Face ID. No microphone, no background modes. `ITSAppUsesNonExemptEncryption=false`.
- Entitlement: `aps-environment=production` (Push). App Privacy answers in App Store Connect need updating for location, contacts, push, diagnostic/feedback data before App Review.
- `production` profile has no update channel, so a store build could never receive an OTA. If OTA to App Store builds is wanted, add `"channel": "production"` to the production profile before building (not done, Michael's call).
- `demo-testflight` (demo API, channel demo-internal) and `production` (live API) are two different binaries. 2 free iOS builds are left until Dec 31, 2026 6 PM CT: one of each, no retry margin.
- Live API serviceprolink-api v17 (image ebf5ae1) is 147 commits and 79 API files behind this branch (new tables, routes). A `production` iOS build of this app needs the live API/DB brought up first (Michael's go-live decision), or the phone screens will 404 against v17.
- Dependencies pinned on purpose to the set that fixed the build 5 launch crash: expo 58.1.1, expo-modules-core 58.2.1, expo-font 58.0.12, react-native 0.88.1 (lockfile verified). `expo install --check` suggests patch bumps (expo 58.1.2, RN 0.88.2); do not apply them right before the last builds.

## 7. Checks run Dec 10 (from this commit's tree)
- shared tests 79/79, API tests 477/477, API/shared/web typecheck clean, mobile typecheck clean (run in ota-stage, which has the correct shared link).
- `expo export --platform ios` OK for prod env (live API URL, no `/auth/demo`) and demo env (demo URL, has `/auth/demo`), Hermes bundle about 3.6 MB each, 0 `support@serviceprolink` strings.
- `expo prebuild --platform ios --no-install` OK in a scratch copy: version 1.2.0, push entitlement, all plist strings, updates runtime 1.2.0.
- gitleaks 88eccf3..HEAD clean. ac6191d..HEAD reports 1 hit: a fake `sk_live_` sample inside the secret-detector unit test (apps/api/test/askGuide.test.ts, commit 0ed8aa8, already on the GitHub branch). Not a real key.
- Not verifiable here: nothing was run on an iPhone or iPad or in the iOS simulator, no EAS iOS credentials/provisioning check, no ASC check today.
