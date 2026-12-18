# Build contract: real data, accounts, WhatsApp, new trip flow (18–19 Dec 2026)

Every unit builds against this file. If you must change a shape here, keep it backward compatible and say so in your report.

## Ground rules (all units)
- Read CLAUDE.md. Risk level stays plain arithmetic. Keep the demo trip working (it is the judges' path).
- Sample data appears ONLY on the demo trip, labelled. On a real trip a failed source shows an honest note, e.g.
  `dataNote: "Live data unavailable, showing timetable"`; never sample trains, never invented times.
- Never print, log or commit secrets (RAPIDAPI_KEY, WA_TOKEN, ANTHROPIC_API_KEY, Cognito secrets). Never log full phone
  numbers, OTP codes, PNRs or passenger names: use `maskPhone()` (last 4 digits) and `maskPnr()`.
- WhatsApp replies never contain PNR numbers, coach/berth or passenger names.
- Local mode must keep working with no AWS and no keys: `LOCAL_DB=1 DEMO_SPEED=600 LLM_PROVIDER=off npx tsx backend/src/local.ts`.
  Anything that needs AWS (Cognito) or a key (RailKit, WhatsApp) has a local/fake path so tests and e2e run offline.
- Checks before you report done (all must pass): `npx tsc -p packages/engine/tsconfig.json && npx tsc -p backend/tsconfig.json &&
  npx tsc -p apps/web/tsconfig.json && npx vitest run && npm run sim && npm run build:api && npm run build:web`, then e2e:
  start the server on YOUR port (`PORT=<port>` env) and run `BASE=http://localhost:<port> <python> e2e/flow.py`.
  Python with Playwright: `/private/tmp/claude-501/s/063136562956/scratchpad/venv/bin/python`.
- Add vitest tests for every new piece of logic (backend tests live next to code as `*.test.ts`; engine tests in
  `packages/engine/src/*.test.ts`). Use the fixtures in `backend/src/fixtures/railkit/` (real RailKit responses).
- Commit on your own branch only (`git checkout -b wip/<unit>`), small commits, one feature each. Do not push, do not deploy,
  do not touch `main`. Git identity is already set in the repo config; do not add Co-Authored-By lines.
- Touch files you do not own only with small, clearly separated additions (a route line, an import, an i18n key block).

## Data sources
- **RailKit** via the npm SDK `railkit` (already installed in backend). `import * as rk from 'railkit'; rk.configure(process.env.RAPIDAPI_KEY)`.
  The REST API is not allowed on our plan; only the SDK works. Functions and real response shapes: see fixtures and
  `node_modules/railkit/index.d.ts`. Every response is `{ success: boolean, data?: any, error?: string }`.
  - `searchTrainBetweenStations(from, to, 'DD-MM-YYYY')` → data[] with train_no, train_name, from_stn_code, to_stn_code,
    from_time 'HH:MM', to_time, travel_time '18:15 hrs', running_days '0100101' (Mon..Sun), classes_of_travel 'SL,3A,…'.
    Note it returns trains from same-city stations too (GTNR, ASH for LKO).
  - `getTrainInfo(no)` → data.trainInfo + data.route[] {stnCode, stnName, arrival '--'|'HH:MM', departure, day '1', haltMinutes,
    distance, coordinates{latitude,longitude}}. Use this as the CURRENT timetable (cache 30 days per train).
  - `trackTrainV2(no, 'DD-MM-YYYY')` (start date of the run, today back to 5 days) → data.route[] {stnCode, isHalt, status
    'passed'|'at-station'|'upcoming', arrival{scheduled '20:40 17-Dec', actual, delay}, departure{…}}, data.delayMinutes,
    data.currentLocation {stnCode, status, delayMinutes}, data.isLive. V1 `trackTrain` returned "not available"; use V2.
  - `checkPNRStatus(pnr)` (slow, ~10 s) → data{pnr, train{number,name}, journey{dateOfJourney, class, boardingPoint{code},
    source{code}, destination{code}}, chart{status}, passengers[]{current{status}}}. Error shape in fixtures.
  - `fareLookup(no, from, to, 'DD-MM-YYYY', cls, 'GN')` → data.totalFare (number). `getAvailability(no, from, to, date, cls, 'GN')`
    → data.availability[]{date, status, availabilityText, canBook}. Both fail for days the train does not run from that station:
    only call them for a date matching running_days. Many trains have no fare data: fail soft (no fare shown, not an error).
- **Budget**: plan limit `RAILKIT_MONTHLY_LIMIT` (default 10000). Count every SDK call per day and per month in DynamoDB
  (`pk: 'RAILKIT', sk: 'D#YYYY-MM-DD'` and `'M#YYYY-MM'`, atomic ADD). At 90% of the monthly limit stop calling and fall back
  to cache/timetable with an honest note. Log one line per call: `railkit <fn> <ms> ok|fail month=<n>` (no keys, no PNRs).
- **Cache** (DynamoDB, `pk: 'RKCACHE#<fn>#<args>'`): PNR 10 min, live status 5 min, between/fares/seats 15 min, train info 30 days.
- **Old open timetable** (datameet 2016, CC0) only for: (1) suggesting candidate change stations for one-change routes,
  (2) last-resort schedule when RailKit is unavailable, labelled `"Old timetable (2016), check times"`.
- **Hotels**: OpenStreetMap (Photon, then Overpass), fetched only in the background (never inside a user request).
  With `GOOGLE_MAPS_KEY`: Google Places API (New), fetched live when the stay screen opens (4 s budget, then OpenStreetMap),
  max `GOOGLE_PLACES_DAILY_CAP` (200) calls per IST day (`pk: 'GPLACES', sk: 'D#YYYY-MM-DD'`). Google's terms: only place IDs
  are stored (`GPLACES#<code>`), never names/ratings; Google items carry no coordinates and must not be drawn on our
  MapLibre map; show "Hotel data from Google Maps" when `attribution: 'google'`.
- **Web search for rooms** (websearch.ts): with `SEARCH_API_KEY` (Tavily; `SEARCH_PROVIDER=serper` for Serper), the hotels
  function searches "hotels near <station> railway station <city>": booking/hotel sites first (`include_domains`), one open
  search when they give fewer than 3 cards. Never scrape search result pages. Background only (queued with `web` where hotels
  are queued when a connection is no longer green, and by a stay request that finds no cached answer); cached 12 h
  (`pk: 'WEB#<code>', sk: 'LIST'`); `SEARCH_DAILY_CAP` 30 per IST day and `SEARCH_MONTHLY_CAP` 900 per IST month
  (`pk: 'WEBSEARCH', sk: 'D#…' / 'M#…'`), then empty with `source: 'none'`. Only the hotels function holds the key; the API
  and tick get `WEB_SEARCH_ON=1`. Log `websearch <code> <provider> <status> <n>` (no key, no query).

## HTTP API (all under /api; JSON). New or changed endpoints
- `GET /stations?q=luck` → `{ stations: [{ code, name }] }` (local stations.json, max 8; prefix/substring match on name or code).
- `GET /search?from=LKO&to=DBG&date=YYYY-MM-DD&pax=1..20&cls=SL|3A|2A|1A|CC` →
  `{ checkedAt, source: 'live'|'timetable', note?, direct: Option[], oneChange: Route[] }`
  - `Option = { trainNo, trainName, from, to, fromName, toName, dep, arr, durationMin, classes: string[], runsOnDate: boolean,
     fare?: { cls, perPerson, total }, seats?: string }` (dep/arr epoch ms, IST-correct)
  - `Route = { legs: [Option, Option], changeAt, changeName, changeMin, level: Level, totalFare?, perPerson? }`
    level from the engine's transfer rules (`defaultTransfer`) and `levelForMargin(changeMin - transfer)`.
  - Fares/seats fetched only for the top 3 options (budget). Group total = perPerson × pax.
  - `bookUrl` for IRCTC on each Option (prefilled where possible).
- `POST /trips` accepts any of (backward compatible): `{ demo: true }`, `{ text }`, `{ pnrs: [] }`,
  `{ trains: [{ trainNo, date: 'YYYY-MM-DD', from, to }] }` (track a searched route or a train without PNR),
  `{ image: 'data:image/...;base64,...' }` (ticket screenshot → PNRs via llm.ts vision; LLM off → clear error).
  Response: `{ token, code, warnings, trips?: [{ token, code }] }`: when several tickets do not connect they become
  several trips (`trips` lists all; `token` is the first). If the request carries a valid `Authorization: Bearer <idToken>`
  the trips are linked to the user's account.
- `GET /trips/:token` view adds: `tracking: { from: epoch, started: boolean }`, `dataNote?: string`,
  `legs[].scheduleSource: 'live'|'railkit'|'timetable2016'|'demo'`, `legs[].checkedAt?`,
  `arrivals: [{ code, name, etaAt, minutesAway, final: boolean }]` (stations where the user gets down).
- `POST /trips/:token/track` → start tracking now (otherwise tracking starts 2 h before the first departure).
- `POST /trips/:token/split { legId }` and `POST /trips/merge { tokens: [a, b] }` → fix grouping by hand.
- Recovery response adds `checkedAt` and `note?`; real trips never contain `trainNo: 'SAMPLE'`. `stay.hotelsPending` exists already.
- `GET /hotels/:code?night=` → `{ hotels: Hotel[], pending, attribution: 'google'|'osm', googleMapsUrl, bookingUrl, mmtUrl }`
  (station-level links always present, no key needed). Recovery `stay` has the same fields (`hotelsPending` for `pending`),
  retiring room first. `Hotel = { name, source: 'google'|'osm', rating?, ratingCount?, priceLevel? (0-4), openNow?, phone?,
  distM, walkMin, lat?, lon?, kind? (OpenStreetMap only), mapsUrl, directionsUrl (walking, from the station), bookingUrl,
  mmtUrl, partnerId: null, commissionPct: null, bookUrl: null }` (partner slots for later; no payments code).
  Both also carry `web: { results: WebResult[], pending: boolean, source: 'tavily'|'serper'|'none', checkedAt? }` with
  `WebResult = { title, url, domain, iconUrl?, snippet, price?: { amount, text } }`: at most 8, booking sites first, no social
  media or video, blogs only when fewer than 3 listings; `price` only when the result shows a rupee price (₹, Rs., INR;
  200–50,000), `text` like "from ₹684 / night (as shown on the site)"; no price -> the app says "See price on site".
  The app polls `GET /hotels/:code` while `pending` or `web.pending`.
- Auth (phone number = identity; Cognito user pool, custom auth, tokens issued by the backend):
  - `POST /auth/start { phone }` (E.164 or 10-digit Indian) → `{ loginId, waLink, waText: 'LOGIN 482913', codeSent: boolean }`
  - `POST /auth/verify { loginId, code? }` → 200 `{ idToken, accessToken, refreshToken, expiresIn, phoneMasked }`,
     202 `{ pending: true }` while waiting for the WhatsApp message, 4xx with a clear error (wrong code, locked, expired).
  - `POST /auth/refresh { refreshToken }` → `{ idToken, accessToken, expiresIn }`. `POST /auth/signout` (revokes refresh token).
  - Limits: max 3 starts per number per 10 min; 4 wrong codes → locked 15 min; codes stored only as hashes, TTL 5 min.
  - `GET /me` → `{ phoneMasked, waOptIn, onboarded }`; `GET /me/trips` → `{ trips: [{ token, title, firstDep, lastArr, legs: n }] }`;
    `POST /me/claim { tokens }` (device trips into the account); `POST /me/prefs { waOptIn?, onboarded? }`;
    `DELETE /me` (delete profile, unlink trips, stop WhatsApp alerts).
  - Auth header: `Authorization: Bearer <idToken>`. Local mode (no COGNITO_POOL_ID) signs its own HMAC tokens with the same API.
- WhatsApp webhook `POST /whatsapp`: a message `LOGIN <6 digits>` completes a pending login for that WhatsApp number.

## Backend modules (who owns what)
| Unit | Owns (create/rewrite) | Small hook-ins allowed in |
| --- | --- | --- |
| realdata | backend/src/rail.ts, railkit.ts, budget.ts, recovery.ts, handlers/hotels.ts, handlers/tick.ts | trips.ts (refreshFeed, view fields), template.yaml (HotelsFn, env), build.mjs |
| trips | backend/src/timetable.ts, search.ts, grouping in packages/engine/src/group.ts, scripts/build-timetable.mjs, packages/engine/data/timetable.json | trips.ts (createTrip inputs, split/merge, tracking), api.ts routes |
| auth | backend/src/auth.ts, accounts.ts, handlers/authTriggers.ts, Cognito in template.yaml | api.ts routes, whatsapp webhook hook `handleLoginMessage(from, text): Promise<boolean>` |
| whatsapp | backend/src/bot.ts (menu, intents, answers), whatsapp.ts (interactive messages) | api.ts webhook wiring, notify.ts (WhatsApp alerts + 24 h window/template) |
| arrivals | packages/engine/src/arrival.ts (+tests), packages/sim scenarios | tick/notify hook-in, trips.ts view `arrivals` |
| web-flow | apps/web: split App.tsx into Home/Search/MyTrips/Live/Recovery components, countdown, risk line | api.ts (web), i18n.ts, styles.css, e2e/flow.py |
| web-account | apps/web: Login, session (IndexedDB tokens + silent refresh), Onboarding pop-up (.vcf + wa.me), Menu, /privacy, station banner | api.ts (web: auth header), i18n.ts |

Shared helpers (create if missing, same names): `backend/src/privacy.ts` exports `maskPhone(e164)`, `normalisePhone(input)` → E.164 or null.

## Ports for local server + e2e per unit
realdata 3101, trips 3102, auth 3103, whatsapp 3104, arrivals 3105, web-flow 3106, web-account 3107, integration 3110.
