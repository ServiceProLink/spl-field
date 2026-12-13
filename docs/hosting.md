# Hosting the pilot

Fly.io is the host for the first pilot. The API keeps SQLite and job photos on one machine, and Fly volumes attach to exactly one Machine. That matches a single-writer SQLite file. Render's persistent disk is also single-instance, but two always-on Starter services start at $7 each before the disk. On Fly, two small Machines plus a 10 GB volume land around $9–$15 a month in Ashburn.

Nothing in this repo creates a Fly account or deploys. `GHL_MODE` stays `mock` until you set it yourself.

Prices below are Fly's published Ashburn (`iad`) rates as of their pricing page (checked November 2026): a `shared-cpu-1x` Machine with 512 MB RAM is $3.69 per 30 days while running, a volume is $0.15 per provisioned GB per month, and North America egress is $0.02 per GB. Shared IPv4 is included. A dedicated IPv4 is an optional $2. Confirm the current table at https://fly.io/docs/about/pricing/ before you turn billing on.

| Piece | Choice | About |
| --- | --- | --- |
| API Machine | shared-cpu-1x, 512 MB, always on | $3.69 |
| Dispatcher Machine | shared-cpu-1x, 512 MB, always on | $3.69 |
| Volume `spl_data` | 10 GB at `/data` | $1.50 |
| Egress | a few GB of photos | under $1 to start |
| **Pilot total** | | **about $9–$15 / month** |

Use 1 GB Machines ($6.70 each) if the API starts swapping. Chicago (`ord`) compute is about 1.25× the Ashburn price. Do not add Fly Managed Postgres. SQLite is the database.

## What runs where

- `Dockerfile.api` and `fly.toml` — API on port 4310. `DATABASE_PATH=/data/serviceprolink.sqlite` and `UPLOAD_DIR=/data/uploads` live on the volume.
- `Dockerfile.web` and `fly.web.toml` — Next.js dispatcher on port 4311. It has no disk. `NEXT_PUBLIC_API_URL` is baked in at image build time.
- `GET /health` checks that the process can read SQLite and returns `ghlMode`. Fly uses that path. It does not require a token and it does not call GoHighLevel.

## Production environment

Set these with `fly secrets set` on the API app. Do not commit them.

| Variable | Required in production | Notes |
| --- | --- | --- |
| `NODE_ENV` | yes | `production`. Already in `fly.toml`. |
| `GHL_MODE` | yes | `mock` until Michael turns the pilot live. Live mode also needs `GHL_PIT` and `GHL_LOCATION_ID` as Fly secrets, never in the repo. |
| `GHL_ALLOW_OUTBOUND` | leave unset | Live SMS, email, and calls stay off unless this is exactly `1`. The Dawn pilot must leave it unset. |
| `AUTH_SECRET` | yes | Long random string. The dev default is refused in production. |
| `PILOT_SEED_PASSWORD` | yes | At least 8 characters. Used only when the database is empty. Every seeded user must change it at first sign-in. |
| `CORS_ORIGINS` | yes | Comma-separated dispatcher origin, for example `https://serviceprolink-web.fly.dev`. `*` is refused in production. |
| `FORTRESS_FROM_NUMBER` | no | E.164 outbound number. Default `+18508601181`, which displays as (850) 860-1181. |
| `GHL_WEBHOOK_SECRET` | before live webhooks | Header `X-Webhook-Secret`. |
| `GHL_IN_PROGRESS_STAGE_ID` | before live stage sync | Applied on boot only when the saved id is still blank. |
| `PUBLIC_API_URL` | yes | Public API origin used in photo and share links. |
| `DATABASE_PATH` | yes | `/data/serviceprolink.sqlite` |
| `UPLOAD_DIR` | yes | `/data/uploads` |

The web image needs `NEXT_PUBLIC_API_URL` at **build** time and `NEXT_PUBLIC_DEMO_HINT=0` so the local password is not shown.

Local development still defaults to `GHL_MODE=mock`, CORS `*` when `CORS_ORIGINS` is unset, and the local seed password `pilot-demo` with a forced change on first sign-in.

## Deploy from your own machine

`scripts/deploy-fly.sh` is the supported path. It does not buy reserved Machines, dedicated IPv4 addresses, or credits. It uses `FLY_API_TOKEN` and `GHL_FORTRESS_PIT` from the environment, creates `serviceprolink-api` and `serviceprolink-web` in the `personal` org if they are missing, creates the 10 GB `spl_data` volume in `iad` if it is missing, and sets Fly secrets. Generated `GHL_WEBHOOK_SECRET`, `PILOT_SEED_PASSWORD`, `AUTH_SECRET`, and the working `DAWN_PASSWORD` are written only to `~/.spl-field-app/pilot-secrets` (mode 600) and, except `DAWN_PASSWORD`, to Fly secrets. The script does not print those values.

`GHL_ALLOW_OUTBOUND` and `FEATURE_PHASE2` are left unset. `GHL_MODE=live` is a Fly secret and overrides the `mock` default in `fly.toml`. The smoke test only reads `/health`, the web sign-in page, and `GET /jobs` after Dawn's seed login. If the app requires a first-login password change, the script changes it on the ServiceProLink database only and stores the new value as `DAWN_PASSWORD` in the secrets file. It does not move a GoHighLevel stage or write a contact or opportunity.

```bash
git clone https://origin.cursor.com/git/fortressfloorcoatings/tmp-2a03f6e1b54079aa.git
cd tmp-2a03f6e1b54079aa
git checkout main
export FLY_API_TOKEN="..."
export GHL_FORTRESS_PIT="..."
bash scripts/deploy-fly.sh
```

Expected URLs after a successful run: `https://serviceprolink-api.fly.dev` and `https://serviceprolink-web.fly.dev`. The webhook to add later in GoHighLevel is `POST https://serviceprolink-api.fly.dev/webhooks/ghl` with header `X-Webhook-Secret` set to `GHL_WEBHOOK_SECRET` from the secrets file.

Use the script above instead of setting secrets by hand. Leave `GHL_ALLOW_OUTBOUND` and `FEATURE_PHASE2` unset. A volume snapshot (`fly volumes snapshots create`) is the backup for SQLite and photos. Fly volumes are not replicated across Machines, so do not scale the API past one Machine. Point `app.serviceprolink.io` at the web app and `api.serviceprolink.io` at the API when DNS is ready, then set `CORS_ORIGINS` and `PUBLIC_API_URL` to those names and rebuild the web image so `NEXT_PUBLIC_API_URL` matches.

## DealSteward (`dealsteward.ai`)

The realtor console is a separate Fly app, `dealsteward-web`, from `Dockerfile.dealsteward` and `fly.dealsteward.toml`. It listens on port 4313. `bash scripts/deploy-fly.sh --dealsteward` deploys only that app. It does not set API secrets and it does not deploy `serviceprolink-web`.

The API image still has to be redeployed once so the process allow-list includes `https://dealsteward.ai`, `https://www.dealsteward.ai`, and `https://dealsteward-web.fly.dev` next to the existing `CORS_ORIGINS`. That redeploy is `fly deploy --config fly.toml` for `serviceprolink-api`. Do not point the DealSteward script at `fly.web.toml`.

| DNS | Record |
| --- | --- |
| `dealsteward.ai` | CNAME `dealsteward-web.fly.dev` (or the A/AAAA records `fly certs add dealsteward.ai` prints) |
| `www.dealsteward.ai` | CNAME `dealsteward-web.fly.dev` |

After the app exists: `fly certs add dealsteward.ai -a dealsteward-web` and the same for `www`. The web image bakes `NEXT_PUBLIC_API_URL=https://serviceprolink-api.fly.dev`. Health checks are `GET /api/health` and `GET /health`. Leave `DEALSTEWARD_DEMO` unset (or `1`) on the API so the Harbor & Pine sample brokerage is there. Set `DEALSTEWARD_DEMO=0` only if that sample company should not be created. Set `DEALSTEWARD_DEMO_PASSWORD` before the first boot if the published sample password should not be used. The sample company never shares rows with Fortress.
