# Nama Rail — context for Claude Code

Read this first. It is the handoff from the planning and build session (17–18 Dec 2026).
Full history of that session: `docs/HANDOFF.md`. Full product and build plan: `docs/PLAN.md`. Explainer video: `docs/media/Fog_Mode_explainer.mp4`.

## The hackathon
- **Winter Hacks 2026** (WeMakeDevs × AWS Builder Center, Bharat Builds Tour). Page: https://www.wemakedevs.org/aws/winter (rules: /aws/winter/rules).
- **Deadline: Sunday 20 Dec 2026, midnight IST.** Submit: public repo (commits dated 17–20 Dec), a writeup (problem, build, where AWS fits, AI tools used, credits), YouTube video ≤ 3 min that plays signed out.
- **Judging:** idea and impact, built on AWS (mandatory, must be visible in the video), design and usability, execution ("one working feature beats five half-working ones"), demo video.
- Team: student(s) in India; every teammate verifies student status on AWS Builder Center.

## The product
Nama Rail (working name was "Fog Mode"): an installable web app (PWA) that follows an Indian rail passenger through a whole trip with any number of trains.
- **Core:** every change of trains gets a risk level: green On track, amber Tight, orange At risk, red Missed. Alert only when the level changes, with the reason and a decide-by time. If train 2 is also late, the level eases.
- **Offline:** the same engine runs on the phone with GPS + the saved timetable, labelled as an estimate; corrects on reconnect with no duplicate alerts.
- **Recovery screen:** continue (next trains with fares), go back, stay the night (station retiring room first, then OpenStreetMap hotels with Booking.com / MakeMyTrip links), refund (3-hour TDR countdown; needs linked PNRs).
- **Extras built:** paste-a-ticket (regex + Claude fallback), track record + reviews (rating shown after 5 reviews), opt-in anonymous shared position (needs 2 phones agreeing, off-route points rejected), family read-only link `/f/<token>`, calendar export, Hindi, WhatsApp agent (trip code `NR-XXXX` links the phone; replies are one line + link, never PNR/berth/names).
- **Demo trip:** replays a recorded foggy night at 30× (`DEMO_SPEED`), labelled as sample data. Used for judges and the video.
- **Business model:** alerts free; hotel pays commission (8–10%), affiliate links first. No fee on the stranded passenger. No payments code in the hackathon build.

## Code map
```
packages/engine   risk engine (risk.ts), alerts hysteresis (alerts.ts), monitor/tick (monitor.ts), GPS route matching (geo.ts),
                  shared position (crowd.ts), PNR extraction (pnr.ts), WhatsApp/status text (reply.ts), stations.json (datameet, CC0)
packages/sim      trip simulator: 14 scenarios on a fake clock (npm run sim)
backend/src       handlers/api.ts (all routes), handlers/tick.ts (every minute), trips.ts, rail.ts (RapidAPI provider, fail-soft),
                  recovery.ts, llm.ts (anthropic | bedrock | off), notify.ts (web push, VAPID keys auto-generated and stored in the table),
                  whatsapp.ts (Meta Cloud API v25), db.ts (DynamoDB single table; LOCAL_DB=1 = in memory), demo.ts,
                  server.ts (one Node server = API + web + tick; CREATE_TABLE=1 creates the table for simulators)
apps/web          React + Vite PWA, MapLibre + OpenFreeMap, offline.ts, sw.ts (push, tile cache), i18n.ts (en/hi)
e2e/flow.py       11-step UI test (Playwright for Python) against a running server
template.yaml     SAM: Lambda (api, tick) + HTTP API + DynamoDB + S3 + CloudFront  ← preferred on a healthy account
template-ec2.yaml EC2 + DynamoDB + CloudFront (written because Lambda was blocked)
scripts/          deploy-cloudshell.sh (SAM deploy, uses ap-south-1), ec2-user-data.sh, feasibility.mjs, local-sim.sh (moto), create-table.mjs
docker-compose.yml + Dockerfile   LocalStack (simulated AWS) + server
.github/workflows ci.yml (test → sim → build → publish 'deploy' branch → deploy job gated by a DEPLOY_AWS file), feasibility.yml, aws-probe.yml
```

## Commands
```bash
npm ci
npx vitest run                 # 20 tests (engine incl. property tests, API with in-memory DB)
npm run sim                    # 14 scenarios, must all PASS
npm run build:api && npm run build:web
LOCAL_DB=1 DEMO_SPEED=600 LLM_PROVIDER=off npx tsx backend/src/local.ts   # quick local run on :3001
python3 e2e/flow.py            # needs the server running on :3001
bash scripts/local-sim.sh      # simulated AWS with moto
```
Rule: after any change run tsc (engine, backend, web), vitest, sim, and e2e before pushing.

## Status at handoff (18 Dec, 07:10 IST)
- Repo: https://github.com/Sujanraj0306/nama-rail (public). CI green. `deploy` branch = ready-built bundle (server/index.mjs + web/).
- Original AWS account 379454270135 ("New Project", Free plan, under org 653865282535) is **blocked by AWS**
  ("This account is currently blocked and not recognized as a valid account"). Lambda, EC2, Amplify refused. Support case 179755760400408 open.
  Do not spend more time on that account.
- **Plan now: deploy to a friend's healthy AWS account.**
- Feasibility (from GitHub Actions): OpenStreetMap hotels PASS (slow ~30 s, now cached per station/day), OpenFreeMap tiles PASS,
  Anthropic API PASS, Bedrock lists Claude models. Train API (RapidAPI) not tested: no key yet. Hotel prices: no open API, use links.

## Next steps (in order)
1. **Deploy to the friend's account.** With their IAM keys configured locally (`aws configure`, region `ap-south-1`):
   - Preferred: serverless SAM. `sam build` is not needed (we bundle with esbuild): run `npm run build:api && npm run build:web`, then the
     `sam deploy` + `s3 sync` + CloudFront invalidation steps from `scripts/deploy-cloudshell.sh` (that script runs end to end; VAPID/SSM part is optional now
     because the app generates push keys itself).
   - Then update `.github/workflows/ci.yml` deploy job to SAM in ap-south-1 (the job currently targets the EC2 template in ap-southeast-2), set GitHub
     secrets `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` to the friend's IAM user, add the `DEPLOY_AWS` file, push, confirm the smoke test.
   - Set an AWS Budgets alert ($25) on the friend's account.
2. Run `scripts/feasibility.mjs` against the live account; report the table.
3. WhatsApp: Meta app "Nama Rail" (app 1939718933701592), test number +15556465795, phone ID 1590480854138212, WABA 1737884534537764.
   Needs `WA_TOKEN` (system-user token) as a secret/env. Webhook = `<app url>/api/whatsapp`, verify token `nama-rail-verify`, subscribe to `messages`.
   Test number can only message 5 allowlisted numbers. Business-initiated alerts need an approved template (`WA_TEMPLATE`).
4. `RAPIDAPI_KEY` for real PNRs (an Indian Railways API on RapidAPI; endpoint paths in backend/src/rail.ts may need adjusting to the chosen API —
   check with scripts/feasibility.mjs first).
5. Strands Agents for the recovery agent is a nice "Built on AWS" point (Python); currently llm.ts calls Claude directly. Optional.
6. Writeup + 3-minute video script (scenario: Ankit, Delhi → Lucknow → Darbhanga, fog midway; show AWS console). Video in the team's own voice.
7. After the event: rotate the AWS keys and both Anthropic keys that were pasted into chat.

## Rules for the agent
- Never write secrets into the repo or logs. Secrets go in GitHub Actions secrets or the server's env file.
- Keep the demo trip working at all times; it is the judges' path.
- Keep the risk level as plain arithmetic (no model); Claude only reads tickets and writes the two-sentence plan B.
- Sample data must stay labelled as sample.
- Planning doc (product decisions, scope, testing plan): Claude Docs "Nama Rail: product and build structure"
  https://claude.ai/artifact/3qtUhqQb8HWbZJTGD2sUB2
