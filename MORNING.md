# Morning checklist (about 10 minutes)

Pick ONE of these to unblock deployment, then tell Claude "done".

## Option A: GitHub (recommended, gives CI/CD)
1. github.com/settings/installations → Claude → Configure → Repository access → add `nama-rail`.
2. github.com/Sujanraj0306/nama-rail → Settings → Secrets and variables → Actions → New secret:
   - `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (the one-rail-app IAM user)
   - `ANTHROPIC_API_KEY` (the app key)
   - optional now: `RAPIDAPI_KEY` (subscribe to an Indian Railways API on rapidapi.com, free plan)
   - optional now: `WA_TOKEN`, `WA_PHONE_ID`, `WA_NUMBER` (WhatsApp test number)
Claude pushes the code; every push then tests, simulates and deploys automatically.

## Option B: AWS console
Sign in to the AWS console in Chrome (Mumbai region). Claude deploys through CloudShell with no keys.

## Already done overnight
- Risk engine + 14 journey scenarios + 20 tests + 11-step UI test: all passing
- Backend (API, alerts every minute, WhatsApp webhook, push, recovery with fares, hotels, refund)
- Web app (PWA, offline mode, map, Hindi, family link, track record, reviews, calendar export)
- Demo trip that replays a foggy night at 30× speed (for judges and the video)
