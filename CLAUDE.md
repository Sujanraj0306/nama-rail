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
packages/engine   risk.ts (change levels; defaultTransfer: 30/15 min, cross-town per city, different cities = impossible),
                  cities.ts (42 city groups + 12 km rule), alerts.ts (hysteresis), monitor.ts, arrival.ts ("station coming" 20/10 min),
                  group.ts (tickets -> trips), geo.ts, crowd.ts, pnr.ts, reply.ts; data/: stations.json (datameet, CC0),
                  station-overrides.json (current codes, old codes as aliases), junctions.json (busy stations, all zones)
packages/sim      trip simulator: 24 scenarios (1-19 north + demo, 20-24 south/west/north-east) (npm run sim)
backend/src       handlers/api.ts (all routes), tick.ts (every minute: live status for tracking trips, alerts, arrivals),
                  hotels.ts (every 2 min: OSM hotels, Google place IDs, web search), authTriggers.ts (Cognito custom auth)
                  railkit.ts (RailKit SDK wrapper: cache, monthly/daily budget, per-address shares), rail.ts (stations incl. learned
                  ones, PNR, schedule, live, trains between, fare, seats), timetable.ts (2016 datameet timetable, fallback + change places),
                  search.ts (direct + one-change, city-wide), trips.ts, recovery.ts, stay.ts + places.ts + websearch.ts (hotels:
                  Google Places if key, OSM/Photon, Tavily "rooms online" cards), auth.ts + accounts.ts (phone login via WhatsApp,
                  Cognito tokens), bot.ts + whatsapp.ts (WhatsApp menu/intents/alerts, signed webhook), notify.ts, limits.ts, llm.ts
backend/data      timetable2016.json (compact datameet timetable, CC0)
apps/web          React + Vite PWA: Home (search, add tickets, my trips), Live, Recovery (stay cards), Login, Privacy, session.ts
e2e/flow.py       36-step UI test (Playwright for Python) against a running server
template.yaml     SAM: Lambdas (api, tick, hotels, auth trigger) + HTTP API + DynamoDB + Cognito + EventBridge Scheduler;
                  UseCdn=false serves the app from API Gateway (CloudFront needs a verified account)
scripts/          coverage-check.mjs (20 city pairs through /api/search), railkit-probe.mjs / search-probe.mjs (run in GitHub
                  Actions with the secrets), build-timetable.mjs, build-junctions.mjs, feasibility.mjs
docs/BUILD-CONTRACT.md  API shapes and rules for all units (read before changing the API)
.github/workflows ci.yml (test, sim, build:lambda, publish 'deploy' branch, SAM deploy to ap-southeast-2 when DEPLOY_AWS exists)
```

## Commands
```bash
npm ci
npx tsc -p packages/engine/tsconfig.json && npx tsc -p backend/tsconfig.json && npx tsc -p apps/web/tsconfig.json
npx vitest run                 # ~400 tests
npm run sim                    # 24 scenarios, must all pass
npm run build:lambda           # api/tick/hotels/authTriggers bundles + web, web copied into the api function
LOCAL_DB=1 DEMO_SPEED=600 LLM_PROVIDER=off npx tsx backend/src/local.ts   # local run on :3001 (no keys needed)
python3 e2e/flow.py            # needs the server running; BASE=http://localhost:<port> to change
BASE=<app url> node scripts/coverage-check.mjs   # live check, about 150 RailKit calls at most
```
Rule: after any change run tsc (engine, backend, web), vitest, sim, and e2e before pushing. Pushing main deploys.

## Status (19 Dec 2026, 01:00 IST)
- Live: https://namarail.app (and www; custom domain at name.com, ACM cert in ap-southeast-2, API Gateway regional domains;
  the old https://lu58qruhgf.execute-api.ap-southeast-2.amazonaws.com still works) on Agilaa's AWS account 829075844143, Sydney only
  (the Free-plan project allows only ap-southeast-2). CloudFront refused until AWS verifies that account. Budget alert $25.
- Accounts 379454270135 (Sujanraj) and Sujitha's are on hold/closed by AWS fraud review; documents re-uploaded, case
  179760698700265 open. Do not deploy there.
- GitHub secrets: AWS_ACCESS_KEY_ID/SECRET (Agilaa's IAM user nama-rail-deploy), ANTHROPIC_API_KEY, RAPIDAPI_KEY (RailKit),
  WA_TOKEN, WA_APP_SECRET, SEARCH_API_KEY (Tavily). Not set: GOOGLE_MAPS_KEY (optional), WA_TEMPLATE.
- RailKit: SDK only (REST not on the plan). The current key is on the 50-call free plan and is used up for this month, so
  live search/fares fall back to the 2016 timetable with a note until the plan is upgraded.
- Bedrock: "Operation not allowed" in this account (model access not granted); LLM runs on the Anthropic API.
- WhatsApp: webhook verified and signed; Meta app not yet published (needs the /privacy URL in app settings), so real
  phone messages do not arrive yet. Test number can message only 5 allowlisted numbers.
- Commits: author Sujanraj <170791046+Sujanraj0306@users.noreply.github.com> (repo-local git config); no Co-Authored-By lines.

## Next steps (in order)
1. Upgrade RailKit to a paid plan (Pro 5,000 or Advance 10,000 calls/month) and put that account's key in RAPIDAPI_KEY;
   set RailkitMonthlyLimit to match. Then run scripts/coverage-check.mjs against the live URL and check real PNR/fare/seat parsing.
2. Meta: add <app url>/privacy as the Privacy Policy URL, publish the app; submit the alert template (WA_TEMPLATE).
3. Testers (Sujitha, Agilaa) follow the steps in Notion; their fixes come on branches fix/<name>-<topic>, merged by the agent after checks.
4. Optional: Bedrock model access in ap-southeast-2 (then LlmProvider=bedrock), GOOGLE_MAPS_KEY for Google hotel lists,
   CloudFront once AWS verifies the account (vars.USE_CDN=true).
5. Writeup + 3-minute video (team's own voice; show the AWS console: Lambda, DynamoDB, Cognito, CloudWatch dashboard).
6. After the event: rotate every key pasted into chat (AWS, Anthropic, WhatsApp app secret, RailKit, Tavily).

## Rules for the agent
- Never write secrets into the repo or logs. Secrets go in GitHub Actions secrets or the server's env file.
- Keep the demo trip working at all times; it is the judges' path.
- Keep the risk level as plain arithmetic (no model); Claude only reads tickets and writes the two-sentence plan B.
- Sample data must stay labelled as sample.
- Planning doc (product decisions, scope, testing plan): Claude Docs "Nama Rail: product and build structure"
  https://claude.ai/artifact/3qtUhqQb8HWbZJTGD2sUB2
