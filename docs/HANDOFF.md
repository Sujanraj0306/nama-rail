# Nama Rail — full history of the planning and build session

Everything that happened in the first Claude session (Thu 17 Dec 2026, 09:30 IST → Fri 18 Dec 2026, 07:12 IST), in order.
Companion files: `CLAUDE.md` (short working context), `docs/PLAN.md` (the full product and build plan, exported from the Claude Doc),
`docs/media/` (explainer video). Secret values (API keys, tokens, passwords) are deliberately NOT in this file; see "Accounts, keys and IDs".

---

## 1. The event (from wemakedevs.org/aws/winter and its rules page)

- **Winter Hacks 2026**, part of the **Bharat Builds Tour** run by **WeMakeDevs × AWS Builder Center**. Third stop of the tour (after First Commit in Sept and Environmental Hacks in Oct 2026).
- **Deadline: Sunday 20 Dec 2026, midnight IST.**
- **Eligibility:** university students in India, 18+. Teams of 1–4. Student verification is mandatory, done by each teammate on their own AWS Builder Center profile (before or after submitting, but the Amazon interview fast-track terms need a verified profile).
- **Built on AWS is mandatory to win a prize.** Local and deployed projects are scored the same ("We judge what you built, not what you spent"). AWS open-source tools also count (e.g. Strands Agents, SAM CLI, LocalStack, Finch, PartyRock).
- **Submission:** public repository (commit history must match the event dates; libraries, public APIs and templates allowed), a writeup (problem, what was built, where AWS fits), and a YouTube video ≤ 3 minutes that opens in a signed-out browser. AI tools allowed but must be listed in the writeup. Third-party code and data need credit and a permitting licence.
- **Judging criteria:**
  | Criterion | What the page says | What it means for us |
  | --- | --- | --- |
  | Idea and impact | Who it is for and why they'd use it this season | One passenger, one foggy night, one missed connection |
  | Built on AWS | Mandatory; the video must show it | Show the AWS console and architecture on screen |
  | Design and usability | Could someone outside the team use it? | No instructions needed: paste a ticket, get an answer |
  | Execution | One working feature beats five half-working ones | The connection alert must work end to end first |
  | Demo video | 3 min: what it does, who it's for, where AWS fits | Script it on day one |
- Credits request form exists: https://www.wemakedevs.org/forms/winter-hacks-credits-request
- Contact: contact@wemakedevs.org and the WeMakeDevs Discord.

### The six suggested ideas (the page says they are starting points; own ideas allowed if built on AWS)
1. **Fog Mode** — two-leg train journeys: alert if the connection is at risk and suggest the next service. Hard part: when to alert with patchy train updates and variable platform-change times. Suggested stack: EventBridge, Lambda, DynamoDB, SNS.
2. **Shaadi Seating Solver** — seat 400 wedding guests (elderly away from drafts, wheelchair space, keep some apart). Hard part: everyone wants the warm tables; late RSVPs. Stack: Amplify, Step Functions, Lambda.
3. **Clear Air Window** — campus cricket captain picks practice time and ground during smog from nearby air-quality readings. Hard part: comparing a nearby station with a distant, hours-old reading. Stack: EventBridge, Lambda, DynamoDB, Amplify.
4. **Andaaz Se** — record a grandmother cooking gajar ka halwa, turn commentary into a beginner recipe. Hard part: matching words to actions; "thoda sa". Stack: Transcribe, Strands Agents, S3.
5. **Blanket Run** — coordinate donated blankets: stock at collection points, shelter requests, claimed pickups. Hard part: two volunteers claim the same bundle; needs change mid-route. Stack: Amplify, Lambda, DynamoDB.
6. **Secret Santa, Sorted** — gift exchange across cities with budget, private wishlists, off-limits pairs, dropouts without revealing assignments. Stack: Amplify, Cognito, Lambda, DynamoDB.

### Past winners (the tour started Sept 2026, so there is no "last year")
- **Environmental Hacks (Oct 2026):** The Vayu Project (Air track, solo: public air-quality data → "walk, or stay in" for one place; recap called it "a small problem solved well"), WristHeat (Heat and Water: smartwatch data → green/amber/red heat-strain), JunkSnap (Waste and Energy: photo of a dump → AI check → public map → letter to civic office). Runners-up: Dhuaan (smoke forecast), Teesri Shikayat (dirty tap-water tripwire), Quench (refill stations for plastic-free events), ClearSky (paddy straw into income).
- **First Commit (Sept 2026):** Suraksha (Ship It: agentic elder-care companion), Beacon Night Shift (Build It: voice on-call agent for 3 AM incidents), Team 3 Builds (Best UI: two-player browser fire-drill game).
- Source pages: wemakedevs.org/blogs/environmental-hacks-recap-what-india-built-for-the-planet and wemakedevs.org/blogs/announcing-winter-hacks.

### Idea choice
- Recommendation: **Fog Mode** (fits the winning pattern: messy real-world data → one clear signal for one person; high impact every winter; clean event-driven AWS build). Backup: **Andaaz Se** (best 3-minute video; uses Strands Agents). Skip Clear Air Window (too close to Vayu) and Secret Santa (weakest impact).
- Ranking given: Fog Mode (high impact, strong demo, high uniqueness, risk = train data) > Andaaz Se > Blanket Run > Shaadi Solver > Clear Air > Secret Santa.
- **User decision (17 Dec 21:12):** team registered; building Fog Mode, **focused on India**.

---

## 2. Product decisions, in the order the user asked for them

### 17 Dec 21:12 — the problem and what we build
- Story used everywhere: **Ankit**, a student in Delhi going home to **Darbhanga** for the winter break. No direct train, so two tickets: **New Delhi → Lucknow (arr 6:00 AM)** and **Lucknow → Darbhanga (dep 8:30 AM)**, a 2 h 30 min buffer. Fog delays train 1 from 1 h to 3 h; he reaches Lucknow at 9:10, train 2 has gone; cold platform, no seats, no plan.
- Gap: apps answer "how late is my train?", nobody answers "will I make my connection, and what should I do now?"
- Four levels: On track / Tight / At risk / Missed. Alert only on change. Data via an adapter: live API if available, recorded "replay" timeline for the demo (said honestly in the writeup). Not building: in-app ticket booking, own ML model, all-India coverage, unused logins.

### 17 Dec 21:16 — the user's requirements (verbatim intent)
- Read the **whole hackathon website** for expectations. **$100 AWS credits**.
- Platform must be **native to all OS** → decision: **one installable PWA** (Android, iPhone, Windows, Mac, Linux from one codebase); native wrapper after the hackathon.
- **Simple UX**: "the user should not wonder what to do"; autonomous.
- **Business model** from the user: when stuck/late/missed → give access to a **booking portal**: (a) **book a future/onward ticket now** (incl. Tatkal — brainstorm), (b) **book a return ticket** back to the origin; all **based on the PNR**. Second business line: **"locate rooms"** near the station (popular rooms), initially redirect to **Booking.com / MakeMyTrip**; later **onboard hotels** (email them, or an **AI agent that calls them**), take a **small platform fee** (user suggested ~₹50–60 on a ₹1,000 room; asked Claude to decide by market).
- Claude's decisions recorded in the plan: hand-offs to IRCTC / booking sites in the hackathon build (not a booking partner); **Current Booking** for same-day seats (sold after chart preparation until ~30 min before departure) vs **Tatkal** (opens the day before, only helps for tomorrow); charts now prepared the evening before for morning trains / ~8 h ahead otherwise; **station retiring rooms first** (booked with a confirmed/RAC PNR, 12–48 h, at the source or destination station of that PNR); **refund (TDR)** for a missed connection needs the two PNRs **linked** and filing **within 3 hours** of train 1's actual arrival; some third-party-app tickets can't use that reason.
- Money: **take the fee from the hotel, not the passenger**: 8–10% commission (₹80–100 on ₹1,000); affiliate first (Booking.com ≈4% via Travelpayouts; MakeMyTrip fixed ≈₹120–180 via vCommission/EarnKaro); later own checkout. Other income: partner referrals, "Fog Mode Plus" ≈₹29/journey, connection-risk API, insurance (regulated, long-term). AI calling agent must say it's automated; telecom rules to check.
- Alerts: web push (main), email (SES), SMS demo-only (India DLT registration needed for local routes; without it AWS uses international routes, random sender ID, higher price), WhatsApp later.
- Deliverable: Claude Doc **"Nama Rail: product and build structure"** (originally "Fog Mode: …") → https://claude.ai/artifact/3qtUhqQb8HWbZJTGD2sUB2 (full text in `docs/PLAN.md`).

### 17 Dec 22:00 — full train app
- First PNR → ask "**is this your whole trip or do you change trains?**"; **any number of trains (n)**, ordered; mismatched stations warned (same-city different station gets longer transfer); later trains marked "depends on plan B" when an earlier connection breaks.
- **Calendar** of all trips/trains (timeline + export to phone calendar; month grid later).
- PNR can be added **days before, the day after, or while on the train**.
- **Offline**: network drops on trains → use **GPS** + stored timetable to **predict position**; when network returns, update live and **reconcile with the offline prediction**.
- **Mid-journey delay alerts** with colour risk; recommend **alternative train** or **return train**; show **nearby accommodation**.
- "A full-on train app that helps throughout the journey."
- Limits stated: a web app reads GPS only while open (background needs native); push needs data (offline phone gets a local notification while the app is open); demo replays recorded GPS.

### 17 Dec 22:09 — WhatsApp and maps
- A **dedicated WhatsApp number**; WhatsApp icon in the app to save/open it; the agent asks for a PNR or knows the trip from the DB; answers "what's the current status"; **each message has a link** back to the platform; **don't show all details in WhatsApp** (no PNR, names, berth) so users come back to the site; the website shows **maps**.
- Use **open source / free tiers** wherever possible. Add **unique features**.
- Decisions: trip code (e.g. `NR-7K2Q`) prefilled by the app button links phone ↔ trip; 24-hour customer-service window means Fog Mode can't message first without an approved template; Meta test number allows 5 recipients; AWS End User Messaging Social is the AWS-native route (WABA linked to AWS). Maps: **MapLibre GL + OpenFreeMap** tiles (no key), **datameet/railways** stations (CC0), **Turf.js**-style matching (implemented in engine/geo.ts).
- Unique features table (forward-your-ticket, colour per connection, works offline, family on WhatsApp, wake-me before junction, seats-are-going, passengers as sensors, voice status in Hindi via Polly, connection score before booking, platform walk guide).

### 17 Dec 22:14 — video, task plan, reviews, shared location, "100% sure"
- User asked for an **explainer video with voice, text and UI** + a **structured task plan**, scenario-based.
- New features: **train track record / reviews** ("usually delayed or on time", from internet data) and **share live location** so people on the same train get an accurate position even if they don't share.
- "We can't test in the real world, so we need to be 100% sure it works" → answer: no team can be 100% sure; a **trip simulator** + **14 scenarios** + unit/property/E2E tests gets close; real GPS in a coach, real network patterns and the train API on a busy foggy night can't be tested here.
- Delivered: `Fog_Mode_explainer.mp4` (5 min 40 s, 1920×1080, offline TTS voice "lessac", 12 scenes: intro, problem, 5 scenarios, money, architecture, build plan, testing, close) — copy in `docs/media/`. Doc sections added: track record & reviews, shared live position, testing without a real train, task breakdown by milestone (M0 Thu night foundations, M1 Fri trip + risk engine gate 10 PM, M2 Sat recovery/offline/map/WhatsApp, M3 Sat evening extras + freeze 10 PM, M4 Sun ship: video 4 PM, writeup 7 PM, submit 9 PM).

### 17 Dec 22:40 — budget and way of working
- Budgets: **coding API key ≈$70**, **app API key ≈$60** (Claude), **AWS +$50**. Use coding credits only when the plan runs low; save everything.
- Finish as much as possible **before Friday afternoon** to leave time for testing and fixes. **CI/CD** with tests and simulations after each feature. Use few tokens (Max plan; Opus 5.5 high, Fable for deep tasks).
- **Feasibility run first**: train data, hotels, etc. **Show prices** on alternative trains.
- Findings: neither the Claude workspace nor the laptop shell could reach railway/hotel/AWS sites (network allowlist), so feasibility moved to GitHub Actions.

### 17 Dec 23:10 — keys, rename, autonomy
- App renamed **Nama Rail** (was Fog Mode).
- User pasted an AWS IAM key pair (user "one-rail-app") and two Anthropic keys (coding, app) in chat → **must be rotated after the event**. Values are not stored in the repo.
- Accounts: **sujanraj06032005@gmail.com** = AWS (and later the Meta app); **sujanraj.seyarkai@gmail.com** = GitHub access; Chrome with Claude in Chrome runs in the **Versalence work profile** (GitHub signed in there; AWS/Meta are in the other profile). GitHub user: **Sujanraj0306**.
- Claude may not type passwords, API keys or tokens into any website field (including GitHub secrets), even when asked; the user added secrets themselves.

---

## 3. What was built overnight (17–18 Dec)

- Monorepo `nama-rail` (npm workspaces). Engine: risk levels by margin (>60 green, 20–60 amber, 0–19 orange, <0 red), transfer time (15 min small station, 30 min big junction, 75 min different station same city), delay projection (half the recent growth, capped +60 min; a projection alone never says "Missed"), uncertainty when data > 45 min old while running (bumps to at least amber, never alerts on its own), alerts: worse = immediate, better = 2 consecutive checks, one alert per change, decide-by = 60 min before projected arrival. Property tests: 2,000 + 300 random runs.
- Simulator: 14 scenarios all pass (on time; delayed midway → amber, orange, red; both late → amber, orange, amber, green; recovers; feed silent; offline 2 h no duplicate alerts; GPS jump rejected; four trains/plan B; PNR added on board; other station same city (75 min); cancelled; across midnight; shared position 3 phones/1 bad; WhatsApp no personal details).
- Backend: API (trips, legs, recovery, push, position, review, track record, config, WhatsApp webhook), tick every minute, RapidAPI provider (fail-soft; endpoints irctc1.p.rapidapi.com paths in rail.ts), OSM Overpass hotels (cached per station/day), Claude via Anthropic API or Bedrock (haiku, small prompts), web push with auto-generated VAPID keys, demo trip at 30×.
- Web app: home/paste, "whole trip or change trains?", live status with level card, map, timeline with connection chips, track record dots + rating, alerts history, push button, WhatsApp button, family link, calendar export, share-position toggle, review prompt, recovery tabs (continue/back with fares, stay with retiring room + hotel map, refund countdown), Hindi, offline mode (local engine + GPS + stop list; never shows a better level than the last server-confirmed one without live data).
- E2E: 11 steps pass in a phone-sized browser (home, bad PNR error, demo green, worsens, alerts, recovery trains/fares, stay, refund, Hindi, offline, family read-only).
- Infra: SAM template (Lambda + HTTP API + DynamoDB + S3 + CloudFront), EC2 template, CloudShell deploy script, feasibility workflow, CI/CD, single Node server mode, LocalStack docker-compose, moto script, self-updating EC2 user-data, `deploy` branch with a ready-built bundle (tested standalone).

## 4. The AWS account saga

1. GitHub repo created via Chrome: **github.com/Sujanraj0306/nama-rail** (public). User granted the Claude GitHub app access; code pushed; user added secrets `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `ANTHROPIC_API_KEY`.
2. First deploy (ap-south-1) failed: empty SAM parameters; then **SCP explicit deny** on SSM/CloudFormation.
3. Probe (us-east-1, ap-south-1): almost everything denied by SCP `p-yxmau85a` of organization **653865282535** (management account = sujanraj06032005@gmail.com); member account **379454270135** ("New Project", new AWS "projects" experience, **Free plan**, $120 credits, 183 days, region **ap-southeast-2**).
4. AWS Settings → Billing shows a red banner: "Actions are currently unavailable. To protect your account, some actions have been disabled. Contact AWS Customer Support."
5. Probe in **ap-southeast-2 (Sydney)**: CloudFormation, DynamoDB, API Gateway, EventBridge, SSM, Amplify list, S3, CloudFront, IAM, Bedrock allowed; **Lambda denied**; Amplify create: "We've noticed an issue with your AWS account"; EC2 dry-run allowed.
6. EC2 stack: "**This account is currently blocked and not recognized as a valid account.** Please contact AWS Support." Same at 06:35 on 18 Dec. Manual EC2 launch by the user (18 Dec ~07:10) also errored.
7. Support case **179755760400408** opened (account 379454270135, severity low); AWS added two correspondences (read them in the Support Center).
8. Cleanup: probe IAM role, probe S3 bucket, probe DynamoDB table and the failed stacks were deleted. One private bucket `nama-rail-app-379454270135-apse2` (app bundle) remains.
9. **Decision (18 Dec 07:10):** move to **Claude Code locally (Antigravity)** and deploy to a **friend's AWS account**.

## 5. Accounts, keys and IDs (no secret values here)

| Item | Value / where |
| --- | --- |
| GitHub repo | https://github.com/Sujanraj0306/nama-rail (public) |
| GitHub secrets set | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (blocked account; replace with the friend's), `ANTHROPIC_API_KEY` (app key) |
| Secrets still needed | `RAPIDAPI_KEY`, `WA_TOKEN` (optional `WA_TEMPLATE`) |
| Meta app | "Nama Rail", app ID 1939718933701592, business portfolio 1179852071115708 |
| WhatsApp | test number +15556465795, phone number ID 1590480854138212, WABA ID 1737884534537764, Graph API v25.0, verify token `nama-rail-verify`, system user "Nama Rail Bot" (token pending) |
| Blocked AWS | account 379454270135, org 653865282535, SCP p-yxmau85a, support case 179755760400408 |
| Planning doc | https://claude.ai/artifact/3qtUhqQb8HWbZJTGD2sUB2 |
| Keys to rotate after the event | the AWS key of IAM user "one-rail-app" and both Anthropic keys (they were pasted in chat) |

## 6. Open items, in order
See `CLAUDE.md` → "Next steps". Summary: deploy to the friend's account (SAM in ap-south-1 preferred), feasibility table on live, WhatsApp token + webhook, RapidAPI key, optional Strands Agents, writeup + 3-minute video in the team's voice (show AWS console), rotate keys after the event.
