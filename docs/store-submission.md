# Store submission checklist

App name: **ServiceProLink** (named by Michael Nov 30, 2026)  
Bundle id / package: `io.serviceprolink.crew`  
Version: `0.1.0` (`eas.json` production builds bump `ios.buildNumber` and `android.versionCode` from `app.json`)

Profiles in `apps/mobile/eas.json`:

| Profile | What it is |
| --- | --- |
| `development` | Dev client, internal, points at `http://127.0.0.1:4310`, local password hint on |
| `preview` | Internal APK / ad hoc, demo hint off, API URL placeholder `https://serviceprolink-api.fly.dev` |
| `production` | Store build, demo hint off, same API URL placeholder |

Change `EXPO_PUBLIC_API_URL` in the preview and production profiles to the real API before building. This repo does not submit to Apple or Google.

```bash
cd apps/mobile
npx eas build --profile preview --platform android
npx eas build --profile production --platform all
```

You need an Apple Developer account and a Google Play Console account under Service Pro Link LLC, plus the D-U-N-S number, before those commands can succeed. Do not run them until the accounts exist.

## Privacy policy URL

Publish the dispatcher, then use:

`https://app.serviceprolink.io/privacy`

Until that hostname is live, the same page is on the web app at `/privacy`. Apple and Google both reject a missing or unreachable policy URL. The page describes the data listed below.

## Data safety (what this app actually collects)

Answer from the current crew app, not from a future build.

| Play data type | Collected? | Why |
| --- | --- | --- |
| Name, email address, phone number | Yes | Staff sign-in, and customer name, phone, and email on the job |
| Address | Yes | Job site address shown to the crew |
| Photos | Yes | Camera and photo library, attached to checklist steps |
| App activity (other user-generated content) | Yes | Notes, checklist readings, clock-in and clock-out times |
| Messages | Yes | Texts the crew sends through the business number, and replies stored on the job |
| Audio, video files, files and docs | No | Signature is an SVG stored on the server, not a video |
| Location | No | The current app does not send GPS. The API can store coordinates if a later build sends them |
| Financial info, contacts from the phone, advertising ID, health | No | |

Data is not sold. It is stored on the company API. When the office sets `GHL_MODE=live`, job fields and those texts are also sent to that company's GoHighLevel sub-account (LeadConnector). For Play's "data shared" questions, mark GoHighLevel as a service provider used only when the office enables live mode. The default build of the server is mock and does not call GoHighLevel.

Encryption in transit: HTTPS to the API. The app does not implement its own extra encryption. `ITSAppUsesNonExemptEncryption` is false.

Account deletion: in the app, Account → Delete my account (password + type DELETE, `POST /account/delete`). Web request page for people who can't sign in: `/delete-account` on the web app (use it as the Play data-deletion URL). Both ship with the pending live release.

## Screenshots to capture

Use a signed-in preview build against mock data. Do not show a real customer's address or phone.

Apple (required sizes change; check App Store Connect the week you submit):

- iPhone 6.9-inch (or the current largest required iPhone class), at least 3: job list, job detail with gate code, checklist
- iPhone 6.5-inch if Connect still asks for it
- iPad 13-inch because the app supports tablet: the same three screens

Google Play:

- At least 2 phone screenshots, 1080×1920 or another accepted 9:16 size: job list and checklist with a photo prompt
- Feature graphic 1024×500 with the name ServiceProLink
- No tablet requirement unless you enable a tablet listing

Permission prompts that should appear in review: camera ("photograph the floor before, during, and after a coating job") and, on iOS, photo library ("attach existing job-site photos"). Android uses the system photo picker (no media/storage permission). The app does not request location, contacts, or microphone (RECORD_AUDIO blocked, no iOS microphone prompt).

Full draft packet (listing text, data safety answers, ratings, screenshots, icons): `/workspace/spl-field-app-deploy/store-drafts/` on the ops box.
