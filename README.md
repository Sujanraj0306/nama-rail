# Nama Rail

Your whole train journey, looked after. Nama Rail watches every train in an Indian rail trip, warns you early when a change of trains is at risk, keeps working without a network, and shows every way out — next train with fares, the way back, a room near the station, and the refund deadline.

Built for **Winter Hacks 2026** (WeMakeDevs × AWS Builder Center).

## What it does

| Situation | What Nama Rail does |
| --- | --- |
| Before travel | Paste the booking SMS; any number of trains form one trip. Each train shows its track record and passenger rating. |
| On board | Every connection gets a colour: On track, Tight, At risk, Missed. One alert per change, with the reason and a decide-by time. |
| No network | The same risk engine runs on the phone using GPS and the saved timetable, clearly marked as an estimate. |
| Connection breaks | Onward and return trains with fares, station retiring room, hotels near the station on a map, a 3-hour refund countdown. |
| WhatsApp | Send the trip code, ask "status?": one line and a link back to the app. No PNR or berth in the chat. WhatsApp updates are coming soon. The assistant is built and is pending Meta business verification. Until then, alerts reach you as notifications from this app. |
| Accounts (optional) | Everything works without signing in: trips are kept on the phone (a random device code) and their push alerts reach it. To keep trips on every phone, sign in with your mobile number and a 6-digit code sent to your email (Amazon Cognito). |
| Family | A read-only link to follow the journey. |
| Shared position | Opt-in, anonymous: two phones on the same train in agreement improve its position for everyone. |

## Architecture (AWS, serverless, ap-south-1)

- **CloudFront + S3** serve the installable web app (PWA) and route `/api/*` to **API Gateway (HTTP API)**.
- **Lambda `api`**: trips, PNRs, recovery options, push subscriptions, WhatsApp webhook, reviews.
- **Lambda `tick`** on an **EventBridge Scheduler** rule: fetches train status, runs the risk engine, sends alerts.
- **DynamoDB** (single table, TTL) for trips, observations, alerts, reviews, shared positions.
- **Claude** (Amazon Bedrock, or the Anthropic API) reads pasted tickets and writes a two-sentence plan B. The risk level itself is plain arithmetic in `packages/engine`.
- Open source: MapLibre + OpenFreeMap tiles, OpenStreetMap hotels (Overpass), datameet station coordinates (CC0).

## Repository

```
packages/engine   risk engine, alerts, GPS matching, shared position (shared by server and phone)
packages/sim      trip simulator: 14 scenarios on a fake clock
backend           Lambda handlers, data providers, recovery, WhatsApp, push
apps/web          React PWA (offline, maps, Hindi)
e2e               end-to-end UI test in a phone-sized browser
template.yaml     AWS SAM template
```

## Run and test

```bash
npm ci
npx vitest run        # 20 unit, property and API tests
npm run sim           # 14 journey scenarios
npm run build:web
LOCAL_DB=1 DEMO_SPEED=600 LLM_PROVIDER=off npx tsx backend/src/local.ts   # http://localhost:3001
python3 e2e/flow.py   # 11-step UI test (Playwright for Python)
```

## Deploy

- **GitHub Actions** (`.github/workflows/ci.yml`): tests, simulator, build, then `sam deploy` and upload on every push to `main`. Secrets: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `ANTHROPIC_API_KEY`, optional `RAPIDAPI_KEY`, `VAPID_PUBLIC`, `VAPID_PRIVATE`, `WA_TOKEN`, `WA_PHONE_ID`, `WA_NUMBER`.
- **AWS CloudShell** (no keys): upload the code and run `bash scripts/deploy-cloudshell.sh`.
- **Feasibility** (`.github/workflows/feasibility.yml` or the end of the CloudShell script): checks train, hotel, map and Claude sources and prints a table.

## WhatsApp switch

WhatsApp is off in the app until Meta verifies the business: the app then hides "Continue with WhatsApp", "Save contact" and
"Say hi on WhatsApp" and shows a "Coming soon" card. To switch it on without a new build, put the item
`{ "pk": "CONFIG", "sk": "FLAGS", "waEnabled": true }` in the DynamoDB table (or deploy with `WaEnabled=true`); the app reads
it from `GET /api/config` at start.

## Data sources and honesty notes

- Indian Railways has no open official API. Live status, PNR, fares and seats come from a third-party API (RapidAPI) when a key is set. Without it, use the demo trip.
- The demo trip replays a recorded foggy night at 30× speed; its trains, fares and track record are labelled as samples.
- Hotel prices are not available through an open API; the app links to Booking.com and MakeMyTrip for prices.
- Refund rules: missed-connection refunds need linked PNRs and filing within 3 hours of arrival. Check IRCTC for current rules.

## Credits

OpenStreetMap contributors, OpenFreeMap, MapLibre, datameet/railways (CC0), Workbox, web-push. AI tools used: Claude (product design, code, tests).

## Contributing

Create a focused branch for each change, run the relevant tests, and open a pull request with a short description of the change and its validation results.

Old timetable: `backend/data/timetable2016.json` is built by `scripts/build-timetable.mjs` from the datameet/railways
schedules (CC0, 2016). It is only used to suggest change stations and as a last-resort schedule, labelled "Old timetable (2016), check times".
