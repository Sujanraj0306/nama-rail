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
- **Budget**: plan limit `RAILKIT_MONTHLY_LIMIT` (default 20000, the Scale plan; 600 calls per 10 min). Count every SDK call per day and per month in DynamoDB
  (`pk: 'RAILKIT', sk: 'D#YYYY-MM-DD'` and `'M#YYYY-MM'`, atomic ADD). At 90% of the monthly limit stop calling and fall back
  to cache/timetable with an honest note. Log one line per call: `railkit <fn> <ms> ok|fail month=<n>` (no keys, no PNRs).
  An answer saying the quota is used up (or the key is not subscribed) pauses every call for an hour, a plain 429 for a
  minute (`pk: 'RAILKIT', sk: 'OFF'`, log `railkit off quota|rate <n>m`); paused calls fail as `budget` and cost nothing.
- **Cache** (DynamoDB, `pk: 'RKCACHE#<fn>#<args>'`): PNR 10 min, live status 5 min, between/fares/seats 15 min, train info 30 days.
- **Old open timetable** (datameet 2016, CC0) only for: (1) suggesting candidate change stations for one-change routes,
  (2) last-resort schedule when RailKit is unavailable, labelled `"Old timetable (2016), check times"`.
- **Hotels**: OpenStreetMap (Photon, then Overpass), fetched only in the background (never inside a user request).
  With `GOOGLE_MAPS_KEY`: Google Places API (New), fetched live when the stay screen opens (4 s budget, then OpenStreetMap),
  max `GOOGLE_PLACES_DAILY_CAP` (200) calls per IST day (`pk: 'GPLACES', sk: 'D#YYYY-MM-DD'`); each client address gets at most
  5 live Google lists an hour and 20 a day (`limits.ts` kinds `PLACES`/`PLACESD`, on `/hotels` and recovery), then OpenStreetMap;
  the app's polls send `google=0` (never a Google call) and keep a Google list already shown. Google's terms: only place IDs
  are stored (`GPLACES#<code>`), never names/ratings; Google items carry no coordinates and must not be drawn on our
  MapLibre map; show "Hotel data from Google Maps" when `attribution: 'google'`.
- **Web search for rooms** (websearch.ts): with `SEARCH_API_KEY` (Tavily; `SEARCH_PROVIDER=serper` for Serper), the hotels
  function searches "hotels near <station> railway station <city>": booking/hotel sites first (`include_domains`), one open
  search when they give fewer than 3 cards. Never scrape search result pages. Background only (queued with `web` where hotels
  are queued when a connection is no longer green, and by the recovery screen for the trip's change station; never by
  `GET /hotels/:code`, which only reports a search already queued as `pending`); cached 12 h
  (`pk: 'WEB#<code>', sk: 'LIST'`); `SEARCH_DAILY_CAP` 30 per IST day and `SEARCH_MONTHLY_CAP` 900 per IST month
  (`pk: 'WEBSEARCH', sk: 'D#…' / 'M#…'`), then empty with `source: 'none'`. Only the hotels function holds the key; the API
  and tick get `WEB_SEARCH_ON=1`. Log `websearch <code> <provider> <status> <n>` (no key, no query).
- **Road times** (road.ts, Group 4) for a change between two different stations (same city or a nearby town): Google Routes
  API (`computeRoutes`, DRIVE, TRAFFIC_UNAWARE, field mask `routes.distanceMeters,routes.duration`) when `GOOGLE_MAPS_KEY` is
  set, `GOOGLE_ROUTES_DAILY_CAP` (200) per IST day; else, and when Google fails, the public OSRM server
  (`https://router.project-osrm.org/route/v1/driving/lon1,lat1;lon2,lat2?overview=false`, `OSRM_URL` to change it,
  User-Agent `NamaRail/0.1 (hackathon)`, one request at a time, `ROAD_DAILY_CAP` 1000 per IST day; counters
  `pk: 'ROADAPI', sk: 'OSRM#D#…' / 'GROUTES#D#…'`). Stored `road.min` is the provider's own driving time (one decimal);
  provider times assume empty roads, so the engine multiplies them by `providerTimeFactor` (1.2) each time a change is
  evaluated (`roadMinutes()`): a new factor applies at once to cached pairs and saved trips. An estimate's `min` is final.
  OSRM answers are cached per station pair 30 days (`pk: 'ROAD#<a>#<b>', sk: 'META', road: { km, min, source }`); Google
  answers are not put in that shared cache (Google's terms), only on the trip that asked. Asked at `POST /trips` (4 s for
  the whole request, then the estimate, and never past the request's 26 s budget: slow PNR or schedule lookups leave less
  or none) and by the tick for a trip whose change still has no road time (each pair at most hourly, before tracking
  starts too; at most 3 trips per tick run, after every trip has been evaluated and alerted, with the run's time left).
  Searches read the cache only. Recovery's onward list keeps trains from the same station or the same city only (a train
  from a nearby town is not offered there).
  Failure, timeout or a cap: the engine's estimate, labelled. `ROAD_PROVIDER=off` turns the calls off (unit tests are off
  unless `ROAD_PROVIDER=on`). Log `road <a>-<b> <provider> ok|fail <ms>` (station codes only).
- **Weather** (weather.ts, Group 5): Open-Meteo forecast API (free, no key, data CC BY 4.0; the app credits
  "Weather data by Open-Meteo.com" with a link to https://open-meteo.com/). Fetched ONLY in the tick, never in a request,
  never for the demo: first check within 24 h of the first departure, again within the hour before it, then every hour
  while the trip runs, until every train has arrived (a failed try is retried after 10 min). The tick runs the weather
  in its own pass after every trip's live status and level alerts (a check starts only in the first 42 s of the run),
  and after one Open-Meteo failure or the day's cap it tries no more weather checks in that run. Places: where the passenger boards, a stop about every
  120 km, and where they get off (at most 8 per train), each at the hour the train is due there (timetable + latest
  delay, never earlier); places passed more than 30 min ago are skipped. One request carries many places
  (`latitude=a,b,c&longitude=...&hourly=visibility,precipitation,weather_code,temperature_2m,snowfall&timezone=Asia/Kolkata
  &timeformat=unixtime&start_hour=&end_hour=`), the whole IST hour nearest the due time is used (India is UTC+5:30, so
  hours are rounded in IST; the reading and the hour in the text are the same hour). Cache per place (0.1 degree) and
  hour for 1 hour (`pk: 'WXC#<lat>,<lon>', sk: 'H#<UTC time of that IST hour, YYYY-MM-DDTHH>'`). Places are counted per IST day (`pk: 'WEATHER',
  sk: 'D#YYYY-MM-DD'`, `WEATHER_DAILY_CAP`, default 2000), then no fetch (the last forecast stays). `WEATHER=off` stops
  it. Log `weather <n> places <ms> ok|fail day=<n>`. Thresholds (one place, `WX` in weather.ts): fog visibility < 1000 m
  watch, < 200 m warning (WMO codes 45/48 when there is no visibility); rain >= 7.6 mm/h watch, >= 25 warning; weather
  code 95 watch, 96/99 (hail) warning; temperature >= 45 C watch, >= 47 warning; snowfall > 0 at a forecast elevation
  >= 1500 m watch, >= 2 cm/h warning. "This train has often run late lately (N min on average over R runs)" only when
  `legs[].history` (RailKit getTrainDelays) or the train's own record (`RECORD#<trainNo>`, last 30 days, one run per
  date: rows for different stations on one day are the same run) has 3+ runs averaging 15+ min. The weather NEVER changes the level or the connections.
  Alerts: push (url `/t/<token>?wx=1`, its own notification tag) and WhatsApp (one line + link, no PNR, no names; template
  outside the 24 h window) once per change of the forecast level per trip (`weather.sentLevel`, claimed under
  `SENT#<token>` / `WX#<seq>#<from>><to>`); a first 'none' sends nothing. A higher level is sent at once. A lower level
  (down to 'none': "Weather watch cleared") is sent only when it is seen on two checks in a row AND a place behind the
  level last sent (`weather.sentPlaces`, `<legId>|<code>`) is still ahead of the train, so the forecast there really
  changed; a reading near a threshold never flip-flops (`weather.downAt` marks the first lower check). When the level
  falls only because those places are behind the train (or the trip is over), `sentLevel` is updated with no message.
- **Landslide / flood watch** (hazards.ts, Group 5b): rain over the 48 h up to the hour the train is due at a place, from
  the SAME Open-Meteo request (its `start_hour` is 48 h before the first hour asked; no extra call, same cache and cap).
  Each cached reading carries `rain48`, `rain24max` (wettest 24 h in it) and `rainPast` (the part with times up to now).
  Hill and ghat sections live in `backend/data/hill-sections.json` (name, nameHi, station codes; Mettupalayam–Ooty,
  Kalka–Shimla, Konkan Roha–Thokur, Lumding–Badarpur, Darjeeling, Bhor, Thal, Sakleshpur, Braganza ghats): a section is on a
  leg when at least `minStations` (default 2) of its codes are stops between boarding and getting off (a train that only
  ends at NJP or KLK is not on the hill line); `mustInclude` (Darjeeling: SN..DJ) needs one real hill station among them
  (NJP and Siliguri alone are main-line stops); `otherSide` (Thal ghat) counts the boarding or alighting station only when
  the ride also has a station on the far side (Igatpuri to Nashik is not on the ghat, Kalyan to Igatpuri is); its first, middle and last station on the route are added to the sampled
  places. Thresholds (IMD): watch at 64.5 mm in a day or 100 mm in 48 h, warning at 115.6 mm in a day or 200 mm in 48 h;
  fewer than 40 of the 48 hours known: no claim. Hill place: kind `landslide`, "Heavy rain on the <section> hill section in
  the last 2 days. Landslides and cancellations are possible. Check before you leave." (a heavy day's worth already
  fallen), else "Heavy rain forecast on the <section> hill section before your train gets there. ..."; other places: kind
  `flood`, "Heavy rain near <place> in the last 2 days. Flooding and delays are possible." (or the forecast wording). At most
  2 such items (one per train and section, one flood per train), besides the 4 hourly ones. They are weather items: same
  level, same one-alert-per-change rule, push only (no WhatsApp when a landslide/flood item is the one sent), never the
  arithmetic level.
- **Official warnings** (official.ts, Group 5b): NDMA SACHET (the national CAP alert system: IMD and every SDMA publish
  there). The list of current alerts is one POST to `https://sachet.ndma.gov.in/cap_public_website/FetchAllAlertDetails`
  (public JSON the SACHET map uses: text, source, area, centroid, area km2, validity), at most every 30 min for all trips
  (`pk: 'SACHET', sk: 'LIST'`; a failure keeps the last list and waits 30 min), only in the tick's weather check. Forest-fire
  pre-warnings are left out. A stop on the passenger's part of a train, due while the alert is valid (from 2 h before it
  starts), near the alert's area (centroid within 2.5 x its radius + 100 km), is tested against the alert's CAP polygons
  (`FetchPolygonXMLFile?identifier=`, at most 4 fetches per check, cached until the alert ends: `pk: 'SACHETPOLY#<id>',
  sk: 'P'`; thinned to 6,000 vertices in all per alert (24 to 400 per district polygon), 4-decimal coordinates, so a
  state-wide alert fits one DynamoDB item; an answer with no polygon, a failed fetch or a failed store waits 30 min). At most 3, soonest first; text shown exactly as
  published, with the source and a link to https://sachet.ndma.gov.in/. Display only: no level, no push. `OFFICIAL=off`
  stops it. IMD's district-warning API answers 401 "IP needs to be whitelisted", so it is not used. Indian government
  sites may refuse requests from abroad: from Lambda in ap-southeast-2 the list may fail (logged `sachet <ms> fail`), and
  the card then simply has no official part.
- **Train facts** (facts.ts, Group 5b): the live status the tick already reads (`trackTrainV2`, no extra RailKit call; no
  `cancelList`) says the train is cancelled, diverted or rescheduled (words in `status`/`statusText`; RailKit has no other
  field for them). Kept on the leg (`legs[].fact`; a new kind replaces it; a later live running reading without those
  words clears it, `factSent` stays) and pushed once per leg and kind (`SENT#<token>` / `FACT#<legId>#<kind>`, url
  `/t/<token>?fact=<legId>`, push only). A cancelled train on a trip with more than one train gets no fact push: the
  change's level alert ("Train X is cancelled.", red) already says it. A
  rescheduled run that is not live yet still counts. Never inferred from weather or delays; never for the demo.

## HTTP API (all under /api; JSON). New or changed endpoints
- `GET /stations?q=luck` → `{ stations: [{ code, name, city? }] }` (max 8; backward compatible: `city` is new).
  Order: exact code (old codes too: `cstm` → CSMT); then, when the text is a city or one of its spellings (Madras, Bombay,
  Calcutta, Bangalore, Trivandrum, Cochin, Poona, Baroda, Benares, Gurgaon, Mangalore, Hubli, Belgaum, Vizag, Pondicherry,
  Gauhati, Trichy, Goa, ...), all its stations, main station first, then the busiest; then names (current or old: Habibganj →
  RKMP) or codes starting with the text in any spelling; then names containing it. `name` is the current name
  (`MGR Chennai Central (Chennai Central)`), `city` the city group's name (`Chennai`) when the station is in one. No separate
  "all stations" entry: a search from any station of a city already covers the whole city. Fewer than 3 local matches →
  RailKit `stationsByName` adds new stations.
- `GET /search?from=LKO&to=DBG&date=YYYY-MM-DD&pax=1..20&cls=SL|3A|2A|1A|CC&changes=0|1&fares=0|1` →
  `{ checkedAt, source: 'live'|'timetable', note?, direct: Option[], oneChange: Route[], meta }`
  - Old codes work (`CSTM` = CSMT). A search covers every station of both cities: RailKit lists them itself (MDU→MAS has
    trains to MS and TBM; each Option keeps its real `from`/`to` code and current name); the 2016 fallback asks each pair.
    Two stations of ONE city (MAS→MS): only trains between exactly those two, no one-change routes, `meta.sameCity` = the
    city's name, `noteCode: 'sameCity'` when none run.
  - Each client address may spend 150 RailKit calls an hour and 300 a day on searches (`meta.railkitCalls`, kinds `RK`/`RKD`),
    then 429; cached searches cost nothing.
  - `changes`: omitted = look for one-change routes only when fewer than 3 direct trains run that day; `1` = always (the UI's
    "Show routes with one change"); `0` = never. `fares=0` skips fare and seat lookups (default 1). Anything else → 400.
  - `meta.directFailed: true` (new): the live direct search failed (an empty `direct` is not "no train"); then
    `meta.directSource: 'timetable2016'` when the 2016 timetable's direct trains fill `direct` (running days unknown, no fares).
    Routes where a train lacks the class asked for (classes known) are ranked after the others.
  - `meta = { railkitCalls, changesSearched, changePlaces, changePlaceNames, faresSearched }`: `railkitCalls` = RailKit SDK
    calls this search made (cache hits not counted); `changePlaces` = main station of each change city asked about (best
    first, up to 4); `changePlaceNames` = their current names, same order.
  - Changes by road (Group 4): when fewer than 4 same-place change places exist, the places left are filled with
    `[A, B]` pairs (`roadChangePairs` in timetable.ts): a train ends at A, the next leaves B, another town within 60 km
    where no train meets (Madurai → Udagamandalam: Coimbatore Jn by road to Mettupalayam). `changePlaces[i]` is then A
    (one code may appear twice) and `changePlaceNames[i]` reads `Coimbatore Jn → Mettupalayam`; the route has `transfer`.
  - One-change places come from the whole network by city (`rankCandidates` in timetable.ts). A change may arrive at one
    station of a city and leave from another: `transferMin` is then the cross-town time and `changeName` reads
    `Chennai Egmore → MGR Chennai Central (Chennai Central)`; `changeAt` stays the arrival station.
  - `Option = { trainNo, trainName, from, to, fromName, toName, dep, arr, durationMin, classes: string[], runsOnDate: boolean,
     fare?: { cls, perPerson, total }, seats?: string }` (dep/arr epoch ms, IST-correct)
  - `Route = { legs: [Option, Option], changeAt, changeName, changeMin, level: Level, totalFare?, perPerson?, transfer? }`
    level from the engine's transfer rules (`defaultTransfer`) and `levelForMargin(changeMin - transfer)`.
    `transfer` (new, optional): the change is between two different stations by road (same city or a nearby town), the
    same `TransferInfo` as a trip's connection (below); its road time is the cached one or the estimate, never a live call.
  - Fares/seats fetched only for the top 3 options (budget). Group total = perPerson × pax.
  - `bookUrl` for IRCTC on each Option (prefilled where possible).
- `POST /trips` accepts any of (backward compatible): `{ demo: true }`, `{ text }`, `{ pnrs: [] }`,
  `{ trains: [{ trainNo, date: 'YYYY-MM-DD', from, to }] }` (track a searched route or a train without PNR),
  `{ image: 'data:image/...;base64,...' }` (ticket screenshot → PNRs via llm.ts vision; LLM off → clear error).
  New, optional (live-fix, 19 Dec): each `trains[]` item may carry the searched `dep`/`arr` (epoch ms) and `source`
  (`'live'|'timetable'`); without a current timetable they pick the 2016 run leaving within 60 min of `dep` (exact stations),
  else they are the leg's times (labelled `railkit` when the search was live). `route: true` (search → Track this trip):
  the trains stay one trip in the given order, with warnings, never split. A body that is not JSON, or `pnrs`/`text` of the
  wrong type → 400. `{ demo: true }`: 20 per client address an hour; a demo opens at trip minute 120 (`DEMO_START_MIN`).
  Recovery takes `?lang=en|hi` for the plan B text.
  Part 2 (19 Dec): `GET /trips/:token/recovery` on a one-train trip (no connection) no longer answers `{ none: true }`: it
  answers the same Recovery shape plus `single: true` (recovery.ts `buildTrainRecovery`). Before the train leaves
  (timetable + latest delay): `at` = the boarding station, `onward` = other trains from it to the destination
  leaving after now (see the review fixes below for the days and fares), `stay` near the boarding station, `refund` =
  `{ deadline: expected departure, linkedNeeded: false, trainNo, steps }` (TDR "train late more than three hours and
  passenger not travelled", filed before the train leaves). Once it has left: `at` = the destination, `onward: []`,
  `noteCode: 'onBoard'`, `stay` near the destination (night = expected arrival). `back` is always `[]`; no plan B text.
  `{ none: true }` stays only for a trip with no legs left to plan for.
  Part 2 review fixes: the train list is for the trip's own day and the next (from 12 h before the booked departure, never
  before now; the booked run itself left out, the same train on the next day kept), `stay.night` = the expected departure
  (not tonight) before it leaves. A cancelled train (latest observation `cancelled`, or the leg's fact `cancelled`) never
  counts as left: `at` stays the boarding station with the train list, and `refund` = `{ cancelled: true, linkedNeeded:
  false, trainNo, steps }` with no `deadline` (refunded on its own; the app shows no countdown and no TDR button).
  Budget: fares and seats are looked up only when the train is cancelled or 60+ min late (one train) or the change is not
  green (several trains); the plan B text only off green. `GET /trips/:token/recovery` on a real trip: 30 per client
  address an hour (`RECOVERY`), then 429. Trip screen: the highlighted Plan B button follows the worst change that does
  not depend on plan B (`worstChange`, web trip.ts) and opens it (`?i=`); the clear / pending Weather watch card ends when
  the last train is due.
  PNR fallback (pnr-fallback, 19 Dec): a failed PNR lookup never dead-ends. rail.ts `pnrLookup` tells apart `ok`,
  `not-found` (RailKit answered "Flushed Pnr Or Pnr Not Yet Generated", "PNR not found", "invalid PNR") and `unavailable`
  (no key, budget or quota pause, timeout, transient "Unable to Process the request", or an answer parsePnr cannot read:
  logged as `pnr ••••29 parse failed ...` with field names only); `pnrStatus(pnr, { timeoutMs, onFail })` stays
  backward compatible (null on any failure; `onFail` hears why). Logs carry masked PNRs only (`pnr ••••29 <why> <reason> "<error>"`).
  When the lookup fails and the pasted text (`text`) or the picture/PDF (`image`) also has the train number, date and
  both stations (engine `parseTickets`: IRCTC booking SMS and e-ticket text, regex only; then llm.ts `ticketsFromText`
  when the AI helper is on), the leg is built like `trains[]` (current timetable, else the 2016 timetable moved to the
  ticket's departure time, else the ticket's own departure/arrival) with `pendingPnr` and `fromTicket: true`. Otherwise:
  `502 { code: 'pnr-pending', params: { pnr: '••••29' }, error: "We couldn't check this PNR yet (new bookings can take a
  while to appear). Add the train by number instead." }`, or for a definite not-found `404 { code: 'pnr-not-found',
  params: { pnr }, error: 'PNR not found. Check the 10 digits. If you booked in the last few minutes it can take a while
  to appear: add the train by number instead.' }`. For an `image` request only, `params.keep` also carries the full PNR
  (the phone never typed it; it goes back only to the sender and never into a log). When the pasted text's tickets all
  name their PNR, only those numbers and numbers labelled "PNR" are looked up (a mobile number in an e-ticket is not).
  No real-ticket error suggests the demo. The app shows the error with
  an "Add the train by number" button that opens the Train no. tab, keeps the PNR in sessionStorage (`nama:pendingPnr`,
  one day) and sends it as `trains[i].pnr` (new, optional, 10 digits), stored as the leg's `pendingPnr` (never in a
  view). `image` may now also be `data:application/pdf;base64,...` (e-ticket PDF, sent to Claude as a document block;
  4 MB limit as for pictures); the AI helper returns PNRs plus each ticket's `trainNo/date/from/to/dep/arr/cls`, kept
  only in the exact shape asked for. LLM off: `vision-off`, whose text names the Paste and Train no. tabs.
  Tick: each `pendingPnr` is looked up again (`pnrRetryGap`: every 10 min for 2 h after the first try, every 30 min from
  12 h before departure, else every 12 h) until the leg's arrival, at most 40 lookups per leg (`PNR_MAX_TRIES`), at most
  5 a run, before tracking starts too. The lookups run last in the tick, after live status, alerts, positions, weather,
  roads and reliability, and each gets only the run's time left (none starts with under 3 s). RailKit paused, out of
  budget or no key: not counted, the pass stops. A definite not-found for over 24 h without a break stops the retries
  (`pnrStopped: 'not-found'`). Same train: it becomes `pnr`, `cls` and `bookingStatus` are updated and `fromTicket` is
  cleared. Another train: `pnrMismatch: true`, nothing changes, no more retries, a masked log line. When every pending
  leg's retries have ended, `dataNotes` says `'pnrUnchecked'` ("PNR could not be confirmed. The train is tracked by its
  number.") instead of `'pnrPending'`. The trip screen's "add the next train" box shows the same "Add the train by
  number" button for pnr-pending / pnr-not-found and sends the PNR with the train (POST /trips trains[].pnr, then merge).
  The kept PNR on the home screen shows as a removable line on the Train no. tab and is dropped when the user leaves it. View: `legs[].pnrPending?: true`, `legs[].fromTicket?: true`; `dataNotes` gains
  `'fromTicket'` ("From your ticket. PNR details not confirmed yet.") or `'pnrPending'` ("PNR not checked yet. We keep
  trying and add it when it appears."), first in `dataNote`. The WhatsApp bot answers a pending PNR with "We couldn't
  check PNR ••••29 yet (...). Paste the booking SMS here, or add the train by number in the app."
  Response: `{ token, code, warnings, trips?: [{ token, code }] }`: when several tickets do not connect they become
  several trips (`trips` lists all; `token` is the first). If the request carries a valid `Authorization: Bearer <idToken>`
  the trips are linked to the user's account.
  No duplicates (19 Dec, tester report): when the caller already has a trip (its own: `owner` is the caller's account, or
  no owner and `device` is the caller's `X-Device-Id`; a trip only linked to the account via /me/claim never counts)
  with exactly these trains (same `trainNo`, IST date leaving the boarding station, `from`, `to` for every train; not the
  demo, not 6 h past the last train's timetable arrival), that trip is returned instead of a new one: status 200, `duplicate: true`, `warnings: []`, and
  `trips[i].duplicate: true` for each trip that was already there (top-level `duplicate` only when all were). Applies to
  PNR, text, picture, trains and route (search) creates. Two requests at once both look again after saving and the newer
  trip is removed (index and trip reads are strongly consistent). Ticket details the new request brings for a train
  the trip has without them (`pnr` with booking status, a not-yet-checked `pendingPnr` from `trains[].pnr`, `cls`) are
  added to that train, so a PNR pasted after tracking the train by number still reaches the refund tab. No account and no device id: a new trip as before. Index rows `TRIPS#U:<phone>` / `TRIPS#D:<device>`
  (sk: token, the trip's ttl) are written on every save and removed with the trip. The app opens that trip with
  "You already have this trip." / "यह यात्रा आपके पास पहले से है।" and never sends a second create while one is in flight.
  `POST /trips/:token/legs` skips a train the trip already has (warning `This train is already in this trip.`; when the request
  brought that train's PNR or class and the trip's train had none, they are added to it and the warning is
  `This train is already in this trip. Its ticket was added.`) and
  `POST /trips/merge` keeps a train both trips have once.
- `DELETE /trips/:token` (19 Dec) → `{ deleted: true }`: the trip and every row of it (META, OBS#, PUSH#, WA#, ...,
  ACTIVE, CODE#, FAMILY#, the `TRIPS#` index, `PHONE#` links pointing at it, `USER#<phone>` / `TRIP#<token>` links of its
  owner and its WhatsApp numbers). Who: a trip with an `owner`, only that account (Bearer); without an owner, the phone
  that made it (`X-Device-Id` equals the stored device); with neither (old trips), whoever holds the trip token, but never
  a demo. The family token is a different token (404). Not allowed: 403 `code: 'delete-not-allowed'`, except a signed-in
  caller who has the trip in their "My trips" only (claimed): that link is removed, `{ deleted: false, unlinked: true }`.
  Already gone: 404 (the app counts it as done). `GET /trips/:token` adds `canDelete: boolean` for the caller (never in
  `/f/<family>`); the app shows "Delete trip" with an in-page confirm ("Delete this trip? This cannot be undone." /
  Delete / Cancel, en + hi) in My trips and on the trip page; a trip it may not delete keeps "Remove" (off this phone
  and out of the account, `DELETE /me/trips/:token`).
  Deleting an account (`DELETE /me`) also removes its `TRIPS#U:` index.
- Call reminder (19 Dec, `backend/src/callreminder.ts`): "Call me before my station", per trip, default off (a new,
  split or merged trip starts off). `PUT` (or `POST`) `/trips/:token/call { on: boolean, night?: boolean, lang?: 'en'|'hi' }`
  → `{ callReminder }`. Bearer required (401); a trip owned by another account: 403 `owner-only`; a trip with no owner
  becomes the caller's (owner set, linked to "My trips", like claim). `POST /trips/:token/call/test` → `{ ok: true,
  callReminder }` or `{ ok: false, error: 'unverified'|'cap'|'failed'|'off', callReminder }` (owner only, switch on, else
  400). `GET /trips/:token` adds `callReminder: { on, night, lastError?: 'unverified'|'cap'|'failed' }` for the signed-in
  owner only (never for others, never in `/f/<family>`). Stored on the trip META as `call: { on, night, lang?, lastError?,
  called: { 'call:<train>><station>': ms } }`. The tick places ONE Twilio voice call (REST Calls API with inline `Twiml`,
  `<Say voice="Polly.Aditi" language="en-IN|hi-IN">` said twice) to the account's number when a get-down station (every
  change and the final stop, same targets/ETAs as the arrival alerts, separate keys) is 0.5-15.5 min away; a trip switched
  on with less than 15 min to go is called on the next tick. No retries. Skipped 23:00-05:00 IST unless `night`. Limits
  per IST day: 3 per account (`CALLS / U#<phone>#<date>`), `TWILIO_DAILY_CAP` (60) in total (`CALLS / D#<date>`); over a
  limit `lastError: 'cap'`. Twilio error 21219/21608 or "unverified" (trial account): the switch goes off for that trip,
  `lastError: 'unverified'`, and the app says "Call reminders are in limited testing. You'll get the in-app alarm
  instead." Logs: call SID and masked number only. Env: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` (ApiFn,
  TickFn; template NoEcho parameters), `TWILIO_DAILY_CAP`. Every user also gets the in-app alarm (web, no API): full
  screen "<Station> in 15 minutes" with sound and vibration, once per station (`<code>:15` in the arrival marks on the
  phone), from `view.arrivals` or offline from the phone's own estimate.
- `GET /trips/:token` view: `connections[i].transfer?` (new, Group 4) when train i ends at one station and train i+1
  leaves from another (same city, or a town within 60 km): `TransferInfo = { from, to, fromName, toName, kind:
  'same-city'|'nearby', km, roadMin, source: 'osrm'|'google'|'estimate', transferMin, bufferMin, cabFare: { low, high },
  autoFare?: { low, high }, busFare: { low, high }, directionsUrl? }`. `km`/`roadMin`: road distance and driving minutes;
  `transferMin`: what the margin allows (road + `bufferMin`, or the city's cross-town time for a same-city change whose road
  time is not known yet); fares in rupees, typical rates x km (`packages/engine/data/transfer-rates.json`), shown as
  "approx."; `autoFare` only up to 50 km; `directionsUrl` =
  `https://www.google.com/maps/dir/?api=1&origin=<lat,lon>&destination=<lat,lon>&travelmode=driving`. The family view
  has it too. When the change is not comfortable (Tight or worse) the connection's reason ends with e.g. `Mettupalayam is
  about 50 min by road from Coimbatore JN; with getting out and in at the stations allow 1 h 11 min, and you have 50 min.`
  (`(estimate)` after the station name when the road time is an estimate).
  `roadMin` already counts `providerTimeFactor` (an offline phone divides it out before passing it back to the engine).
  The app shows a same-city change whose road time is not known yet (`kind: 'same-city'`, `source: 'estimate'`) with the
  km and the city's cross-town time only (`1 h 15 min to cross town`), never the straight-line guess of the minutes.
  Stored on the trip row: `roads?: Record<'CBE>MTP', { km, min, source, at }>` (min as the provider gave it) and
  `roadTried?: Record<'CBE>MTP', epoch>` (when each pair was last asked).
- `GET /trips/:token` view adds: `tracking: { from: epoch, started: boolean }`, `dataNote?: string`,
  `legs[].scheduleSource: 'live'|'railkit'|'timetable2016'|'demo'`, `legs[].checkedAt?`,
  `arrivals: [{ code, name, etaAt, minutesAway, final: boolean }]` (stations where the user gets down).
- `GET /trips/:token` (19 Dec, Group 0) also carries `position?: { trainNo, legId, lat, lon, stnCode, stnName?, nextCode?, nextName?,
  nextLat?, nextLon?, at, sweepAt, source: 'live-map' }`: the running train's station and the next one from RailKit's Live
  Train Map, only when its snapshot is under 15 min old (real trips; the tick calls the map at most every 5 min, one call
  for every tracked run, and keeps `LIVEPOS#<trainNo>#<runDate>` for an hour). `legs[].history?: { runs, avgDelayMin,
  avgArrDelayMin?, from, to, stations? }`: the train's average delays over its last 3 months (RailKit `getTrainDelays`,
  fetched by the tick once per leg, cached a day per train, retried every 12 h when unknown; `stations` = average arrival
  delay at this leg's stops). Live status (`trackTrainV2`) stops say `arrived` for reached stops and may carry `platform`.
  `legs[].lastStn?: { code, name, at }` (last halt the live feed says the train reached) and `legs[].platformFrom?` /
  `platformTo?: { no, live }`: the live feed's platform at the passenger's stations, else the timetable's (`live: false`,
  RailKit train info); absent when neither gives one (never guessed).
  New, optional (Group 5): `weather?: { level: 'none'|'watch'|'warning', items: [{ legId, kind: 'fog'|'rain'|'storm'|'heat'|'snow',
  level: 'watch'|'warning', place, at (epoch ms, the hour), text, textHi }], checkedAt, credit: 'Weather data by Open-Meteo.com',
  sample?: true }`. Absent before the first check (or right after the trains changed); `level` is the worst item; items an
  hour past are left out (the web card does the same with its own clock offline, and shows the worst item left); at most
  4 (one per train and hazard, warnings first). `at` is a whole IST hour. The demo always carries a sample
  (`sample: true`: dense fog near Kanpur), never fetched. A separate "Weather watch" card; `level` and `connections` unchanged.
  Part 2 (19 Dec), web only: the card shows on every real trip. A hazard as before; `weather` with `checkedAt` and no item
  left: "No weather risk on your route · checked HH:MM" (Open-Meteo credited); no `weather` yet (more than 24 h before the
  first train): "Your route is checked for weather from 24 h before the train" (inside those 24 h, until the tick's first
  check lands: "Checking the weather along your route…"), until the last train is due. The demo shows
  only its sample. Trip screen: the Plan B button ("Plan B: next trains, stay, refund"; "Trip options" on one train) is
  always shown (not in the family view); at At risk / Missed it moves under the status card, filled in the level's colour,
  with "Your plan B is ready".
  Redesign r2 (19 Dec): `weather.summary?: { line, lineHi, kind: 'clear'|'cloudy'|'rain'|'fog'|'storm'|'heat'|'snow', tempC?,
  affects: boolean, places: [{ name, kind, tempC? }], sample? }`: the sky along the route at the last good check, built in
  the tick from the same Open-Meteo answer (weather_code, temperature_2m, visibility, precipitation at the hour the train
  is due at each sampled place; no extra calls), one line worded as a risk ("Clear along your route, 24–29°C. Weather is
  unlikely to affect your timing." / "Rain near Tiruppur around 5 PM. It could slow the train a little."). Never part of
  the level. The demo has a labelled sample summary (`sample: true`). Trip cards read `summary?.line`.
  Travel options (`GET /trips/:token/recovery`): onward / back trains leave at least 30 min after now (LEAD_MIN) and after
  the arrival plus the change allowance; one-train trips the same.
  Group 5b: `kind` may also be `'landslide'|'flood'` (48 h rain); `weather.official?: [{ event, text (verbatim), lang,
  source (e.g. 'Uttarakhand SDMA'), sourceUrl, place, until, severity? }]` (NDMA SACHET; never part of `level`; the view may
  carry only `official` with `level: 'none'`, also before the first good Open-Meteo check, `checkedAt` then being when the
  warnings were matched; ended alerts left out). `legs[].trainFact?: { kind: 'cancelled'|'diverted'|
  'rescheduled', text, textHi, feedText? (the feed's own words), at, source: 'live' }`, shown first on the trip screen.
  The demo route (Lucknow–Kanpur–Delhi plains) has no hill section, so it shows no landslide sample.
- `POST /trips/:token/track` → start tracking now (otherwise tracking starts 2 h before the first departure).
- `POST /trips/:token/split { legId }` and `POST /trips/merge { tokens: [a, b] }` → fix grouping by hand.
- Recovery response adds `checkedAt` and `note?`; real trips never contain `trainNo: 'SAMPLE'`. `stay.hotelsPending` exists already.
- `GET /hotels/:code?night=` → `{ hotels: Hotel[], pending, attribution: 'google'|'osm', googleMapsUrl, bookingUrl, mmtUrl }`
  (station-level links always present, no key needed). Recovery `stay` has the same fields (`hotelsPending` for `pending`),
  retiring room first. `Hotel = { name, source: 'google'|'osm', rating?, ratingCount?, priceLevel? (0-4), openNow?, phone?,
  distM, walkMin, lat?, lon?, kind? (OpenStreetMap only), mapsUrl, directionsUrl (walking, from the station), bookingUrl,
  mmtUrl, partnerId: null, commissionPct: null, bookUrl: null }` (partner slots for later; no payments code).
  `:code` is any station in India through rail.ts `stationAsync` (bundled, renamed, learned, or one RailKit lookup); old codes
  work (`/hotels/CSTM` = CSMT) and every cache row (`HOTELS#`, `HOTELQ`, `GPLACES#`, `WEB#`) uses the current code. Search text for
  Google, Booking.com and MakeMyTrip: the current name without the bracketed old name, `Junction` for `Jn`, plus the city
  group's name when the name lacks it in every spelling (`Hazrat Nizamuddin railway station, Delhi`,
  `MGR Chennai Central railway station`); a hotel's own booking links search `<hotel>, <city>` (else the station's name).
  `lookupFailed: true` (optional, new): the OpenStreetMap servers failed (not "no hotels"); kept 1 hour, the app says the
  list could not be loaded. `GET /hotels/:code?google=0`: no live Google call (polls).
  Both also carry `web: { results: WebResult[], pending: boolean, source: 'tavily'|'serper'|'none', checkedAt? }` with
  `WebResult = { title, url, domain, iconUrl?, snippet, price?: { amount, text, night } }`: at most 8 (2 per site unless
  that leaves fewer than 3), no pages about train/flight/bus tickets, entities decoded, booking-page clutter left out of
  snippets; booking sites first, no social
  media or video, blogs only when fewer than 3 listings; `price` only when the result shows a rupee price (₹, Rs., INR;
  200–50,000; not a bound like "under ₹1,000", a tax, a price per month/hour/person/bed, or one in a sentence about
  flights, fares or tickets), `text` like "from ₹684 (as shown on the site)", with "/ night" and `night: true` only when the
  site says per night; no price -> the app says "See price on site".
  The app polls `GET /hotels/:code?google=0` while `pending` or `web.pending` and the stay tab is open. That route takes any
  code, so each client address may add at most 20 new stations an hour to the hotel queue (`limits.ts`, kind `HOTELQ`) and
  make 10 RailKit lookups of unknown codes (`STLOOKUP`); past that it answers from the cache only (`pending: false`,
  `web.source: 'none'` when nothing is cached). Polling a station already queued is not counted.
- Auth (phone number = identity; Cognito user pool, custom auth, tokens issued by the backend):
  - `POST /auth/start { phone }` (E.164 or 10-digit Indian) → `{ loginId, waLink, waText: 'LOGIN 482913', codeSent: boolean }`
    (WhatsApp; the app offers it only while `waEnabled`, the server keeps answering it so the bot and its tests stay as they are).
  - `POST /auth/start { phone, email }` (19 Dec, Group 0B, backward compatible) → `{ loginId, via: 'email', emailMasked:
    'a***@gmail.com', codeSent: true }`: a 6-digit code goes to the email; the account is still the phone number (Cognito
    username = E.164). The first email that signs a number in stays bound to it (`USER#<phone>.emailHash`). A start for a
    number bound to another email, or for an account made by WhatsApp that has no email yet (`waLastInbound` set: the
    number proved itself there; its owner signs in on WhatsApp again once that is back), gets the SAME 200 answer (masked
    typed email) but nothing is sent and every code is wrong: the answer never tells whether a number has an account or
    which email it uses. The per-number limits are counted before that check (so a stranger can delay the owner's
    sign-in by 10 minutes, not take it). Errors carry `code` for the app's Hindi: `email-bad` 400, `codes-10min` /
    `codes-day` / `email-cap` / `email-limit` 429, `email-delivery` 502; `email-mismatch` 409 only from `/auth/verify`
    when two emails raced for a new number and the other one finished first. Email logins live 10 minutes.
    Delivery: Cognito's built-in email (`EmailSendingAccount: COGNITO_DEFAULT`, no SES, from no-reply@verificationemail.com,
    **about 50 emails a day per account**) can send only Cognito's own messages (sign-up, attribute verification,
    forgot-password codes; EMAIL_OTP sign-in and email MFA need SES and the Essentials plan). So the code is a forgot-password
    code: the API makes/updates the user (`AdminCreateUser` SUPPRESS + random permanent password, `AdminUpdateUserAttributes`
    email + `email_verified=true`), calls `ForgotPassword` (recovery: `verified_email`), and `/auth/verify` checks the code with
    `ConfirmForgotPassword` (a fresh random password nobody uses: the client has no password flow), then issues tokens with
    custom auth + nonce as before. Message text (VerificationMessageTemplate): "Your Nama Rail sign-in code is {####}. ...".
    Limits: 3 email codes per number per 10 min, 10 per number per IST day, `EMAIL_DAILY_CAP` (45, template `EmailDailyCap`)
    for everyone per IST day (`AUTHEMAIL / D#<day>`), plus the start limit per client address. Never logged: the email or
    the code (logs say `auth email code sent ••••••3210`).
    Local mode (no `COGNITO_POOL_ID`): the email is not sent but kept in memory; `GET /api/dev/last-email?to=<address>` →
    `{ to, subject, text, at }` for e2e. 404 unless `LOCAL_DB` is set, there is no pool and it is not running in Lambda.
  - `POST /auth/verify { loginId, code? }` → 200 `{ idToken, accessToken, refreshToken, expiresIn, phoneMasked }`,
     202 `{ pending: true }` while waiting for the WhatsApp message (or no code typed yet), 4xx with a clear error (wrong code,
     locked, expired). Same for both ways in; 4 wrong codes end that login.
  - `POST /auth/refresh { refreshToken }` → `{ idToken, accessToken, expiresIn }`. `POST /auth/signout` (revokes refresh token).
  - Limits: 10 starts per client address per 10 min; codes sent by template 3 per number per 10 min and `WA_OTP_DAILY_CAP`
    a day; 4 wrong codes end that login (the number is never locked, so a stranger cannot lock someone out); codes stored
    only as HMACs, TTL 5 min. Client addresses are keyed with an HMAC under a secret salt (`CONFIG/LIMITS` or `LIMITS_SALT`).
  - `GET /me` → `{ phoneMasked, waOptIn, onboarded, emailMasked? }` (`emailMasked` new: the email that signs in); `GET /me/trips` → `{ trips: [{ token, title, firstDep, lastArr, legs: n }] }`;
    `POST /me/claim { tokens }` (device trips into the account); `POST /me/prefs { waOptIn?, onboarded? }` (`waOptIn: true`
    is kept only for a number that has written to us on WhatsApp; an email sign-in does not prove the number, so its
    account gets no WhatsApp alerts: notify.ts skips account numbers without `waLastInbound`);
    `DELETE /me` (delete profile, unlink trips, stop WhatsApp alerts).
  - Auth header: `Authorization: Bearer <idToken>`. Local mode (no COGNITO_POOL_ID) signs its own HMAC tokens with the same API.
- WhatsApp webhook `POST /whatsapp`: a message `LOGIN <6 digits>` completes a pending login for that WhatsApp number.
- `GET /config` → `{ vapidPublic, whatsapp, waEnabled: boolean }` (`waEnabled` new, 19 Dec). Runtime switch, no build
  needed: the table row `CONFIG / FLAGS { waEnabled: true|false }` wins, else env `WA_ENABLED` (template parameter `WaEnabled`,
  default `'false'`), else off; read at most once a minute (flags.ts). The app reads it at start. Off: no "Continue with
  WhatsApp", "Save contact", "Say hi on WhatsApp", "Ask on WhatsApp" or WhatsApp setup; a "Coming soon" card instead (sign-in
  screen, menu, and once after the first own trip is added, remembered in `localStorage nama:wa-soon`). bot.ts, whatsapp.ts
  and the `/whatsapp` webhook do not read it.
- No account needed (19 Dec, Group 0B): the app sends `X-Device-Id: <id>` (random, 10-40 of `[A-Za-z0-9_-]`, localStorage
  `nama:device`, apps/web/src/device.ts) on every call; `POST /trips` (header, or `body.device`) keeps it on the trip as
  `device` (never in any view; a bad id is ignored). `POST /devices/:id/push { subscription }` (or `{ sub }`; https endpoint)
  → `{ ok: true }` keeps the phone's push subscription (`DEVICE#<id> / PUSH#<endpoint tail>`, 30 days; 30 per client
  address an hour). Alerts (notify.ts `pushSubs`) go to the trip's own subscriptions (`POST /trips/:token/push`, unchanged)
  and to its device's, each endpoint once; split and merged trips keep the device. After sign-in the app asks
  "Move the trips on this phone into your account?" (Move → `POST /me/claim` with this phone's own trips, the account keeps
  its own; Not now → nothing); trips are no longer claimed without asking.

## WhatsApp updates through Twilio (part 4, 19 Dec; limited testing)
- Second WhatsApp transport beside Meta's (backend/src/twilio.ts; fetch to Twilio's REST API, no SDK). Runtime switches in
  the row `CONFIG / FLAGS`: `waProvider: 'twilio' | 'meta' | 'off'` (else env `WA_PROVIDER`, template `WaProvider`, default
  `off`) and `waTrialNumber: '+91…'` (else env `WA_TRIAL_NUMBER`): the one tester joined to the Twilio sandbox. flags.ts.
- `GET /config` adds `waProvider` and `twilioWa: { number: '+17372508034', join: 'join twilio-trial' }` (from
  `TWILIO_WA_FROM`, `TWILIO_WA_JOIN`).
- `GET /me/trips/:token/whatsapp` → `{ on, allowed }` (Bearer; 401 signed out, 404 no trip). `POST` same path `{ on: boolean }`
  → `{ on, allowed }`; turning on when not allowed → 403 `{ error: 'WhatsApp updates are in limited testing.', code: 'wa-limited' }`.
  `allowed` = provider is `twilio` and the account's phone is `waTrialNumber`. Per trip, default off: row `TRIP#<token> / TWA#<digits>`.
- Webhook `POST /api/twilio/whatsapp` (Twilio "A message comes in", form-encoded). `X-Twilio-Signature` = base64
  HMAC-SHA1 (`TWILIO_AUTH_TOKEN`) over the full public URL (`<app url>/api/twilio/whatsapp`, app URL from `APP_URL` / the
  `CONFIG / APP_URL` row, or the request's own host + path) + every POST param name+value sorted by name. Missing or wrong
  → 401; no token → 503 (local runs excepted). Answers empty TwiML `<Response/>` (text/xml); replies go through the Messages
  API. Only while the provider is `twilio` and only from the trial number (others: empty TwiML, nothing sent). The bot
  (bot.ts) answers as for Meta, with plain-text numbered menus ("Reply with a number"; a reply "2" picks line 2, kept in
  `TWAMENU#<digits>`). No WhatsApp sign-in through Twilio (sign-in stays email). STOP / START switch the number's updates
  (`TWAPHONE#<digits> / META { lastInbound, stopped }`).
- Alerts: level changes, station coming, weather watch (not landslide/flood) and cancelled/diverted/rescheduled facts
  (notify.ts `notify`, `notifyWeather`, `notifyFact`) also go to Twilio when the trip's switch is on for the trial number.
  Free-form only within 24 h of the number's last message; outside it the Content template `TWILIO_WA_CONTENT_SID`
  (`ContentVariables { 1: title, 2: link }`) when set, else skipped with a log line. At most `TWILIO_WA_DAILY_CAP` (60)
  messages per IST day in total (`TWACAP / D#<day>`). PNR and berth scrubbed; logs hold the message SID and masked numbers.
- Template parameters: shares the call reminder's Twilio parameters (`TwilioAccountSid`, `TwilioAuthToken`, `TwilioWaFrom`,
  `TwilioWaJoin`; the REST POST `twilioPost` in twilio.ts is shared with callreminder.ts; empty WaFrom/WaJoin fall back to `whatsapp:+17372508034` / `join twilio-trial`) and adds `WaProvider`,
  `WaTrialNumber` (NoEcho), `TwilioWaContentSid`. CI: secret `WA_TRIAL_NUMBER`; variables `WA_PROVIDER`, `TWILIO_WA_CONTENT_SID`.
- Trip screen: card "WhatsApp updates" (en + hi) right after "Call me before my station": a switch, default off; signed out "Sign in to get WhatsApp
  updates."; not allowed: disabled, "WhatsApp updates are in limited testing."; allowed: "Send  join twilio-trial  to
  +1 737 250 8034 on WhatsApp" and an "Open WhatsApp" button (`https://wa.me/17372508034?text=join%20twilio-trial`).

## Web: offline tracking (g1-offline, 19 Dec)
No new server fields. The app relies on these view fields (all already sent, all optional for older servers):
`legs[].stops[] { code, name, lat, lon, arr?, dep? }` (every stop of the passenger's part of each leg: the route geometry
offline), `legs[].delayMin` + `dataAt` (the last live delay), `connections`, `alerts[].key` (signature for no repeats),
and from main (Group 0) `position?: { trainNo, legId, lat, lon, stnCode, …, at, sweepAt, source: 'live-map' }`.
- Saved on the phone: the whole view at every successful `GET /trips/:token` (IndexedDB `trip:<token>` = `{ view, savedAt }`).
  A poll that hangs 12 s, fails to connect, or gets a 5xx answer uses that copy (offline: true), as does `navigator.onLine === false`.
  The app also checks at once on the browser's `online`/`offline` events.
- Map tiles: while online and the trip is not over, the app sends about 400 OpenFreeMap tile URLs along the route (zoom 5
  up to 11 while they fit, plus zoom 12-13 around change and get-down stations) to the service worker
  (`postMessage({ type: 'nama-prefetch-tiles', urls, maxBytes? }, [port])`, answer `{ ok, failed, bytes }`), once per route a
  week (`localStorage nama:tiles:<token>` = `{ sig, at, ok, failed, bytes? }`), never under automation (`navigator.webdriver`)
  or data saver. Budget: Wi-Fi or unknown 400 tiles / 30 MB; mobile data (`connection.type === 'cellular'`) or 2g/3g 150
  tiles / 8 MB (low zooms first); the worker stops at `maxBytes` (30 MB at most). The "Saved for offline" line shows the MB. Cache `route-tiles`
  (at most 1,600, oldest dropped) is served before the `tiles` cache. No tiles: plain background; route line, station dots
  and markers still draw. No style within 10 s: plain background.
- Marker and label: online with `position` whose `sweepAt` (else `at`) is under 15 min old → "Live position · <time>";
  otherwise the timetable with the last delay at the current clock → "Estimate"; offline from a usable GPS fix →
  "Estimate from GPS". The marker element `.mk-train` carries `data-lat`, `data-lon`, `data-kind` (`live|estimate|gps`).
- Offline GPS: a fix counts when accuracy ≤ 500 m and it is under 2 min old (else: timetable + last known delay, with a line
  saying why). Place: within `routeToleranceKm` of the straight line between two stops (3 km, or 15% of that stretch, at most
  25 km), or within the wider `routeCorridorKm` (40% of the stretch, at most 80 km: long non-stop stretches such as
  NDLS-CNB via Tundla) when the delay there is within 2 h of the leg's last known delay. Past the first or last stop only
  within 5 km of it (`ROUTE_END_KM`). Candidate legs: 1 h before departure to 12 h after arrival; when several fit, the one
  whose GPS delay is closest to its last known delay, the earlier leg on a tie. Delay = fix time − timetable time there;
  0 before the leg's departure or at a station before its departure; never more than 5 min early mid-route (early allowed
  within 15 km of the last stop). ETA: GPS speed for the last 30 km, else timetable + that delay.
- Last known delay (`lastKnownDelay`): the delay GPS last showed on that leg (`localStorage nama:offgps:<token>` =
  `{ <legId>: { delayMin, at } }`, kept 6 h, across reconnects) or the server's `delayMin`/`dataAt`, whichever is newer. It is
  what weak/stale/off-route GPS falls back to, and it stays an observation for the engine. With no GPS place the phone never
  sends a "better" level alert. Engine helpers: `placeOnRoute` (`onRoute`, `nearRoute`), `placeAtProgress`, `delayAtPlace`,
  `cumulativeKm`, `routeToleranceKm`, `routeCorridorKm`, `ROUTE_END_KM` (geo.ts).
- No repeats: offline the phone's monitor starts at the levels the server already alerted, and its alert state (hysteresis,
  arrival thresholds) moves at most once a minute like the server's tick (the map moves on every fix). A level alert
  (`<legA>><legB>:<level>`) is skipped only when the last level alerted for that change (this phone since the saved copy,
  else the server's latest) is the same level: orange, amber, then orange again alerts. An arrival alert
  (`arrive:<train>><code>:<min>`) in the saved view or shown by the phone in the last 3 h is not shown. Notifications use the server's push tags (`nama-/t/<token>`, `nama-/t/<token>?arrive=<code>`), so a push that
  arrives after reconnecting replaces the phone's own. Back online the server's view replaces the phone's alerts.
- Screen Wake Lock while a trip is tracked (toggle, default on, `localStorage nama:wake`); the screen always says tracking
  pauses when the app is closed or the phone is locked.
- Test mode (localhost, 127.0.0.1, *.localhost only): `/t/<token>?simulateGps=1` replays a fix every 1.5 s along the running
  leg (`&simSpeed=<km/h>`, default 90; `&simKmLeft=<km>` starts that far before the leg's last stop) through the same path as
  real GPS; `&blockNetwork=1` makes trip polls fail as offline. Online, the marker stays the server's (live or estimate).
  Replayed fixes are never shared (`/position`). E2E: `e2e/offline_steps.py`.

## Trip screen layout and reliability (g3-trip, 19 Dec)
- View: `legs[].reliability?: { runs, onTimePct, avgDelayMin, at, last: number[] }` (new, optional; never on the demo): the
  arrival delay at `at` (the passenger's get-down station, else the train's destination) over the train's last up-to-10
  completed runs, RailKit `getTrainHistory(trainNo, 'DD-MM-YYYY')` through `railkit.ts call()`. On time = arrival
  <= 15 min late; early counts as 0; `last` = delays newest first. Absent under 3 runs (never a percentage from 1-2 runs).
  `rail.ts trainRuns()`: dates = the run-start days (running days from the cached `getTrainInfo`, else days in a row, up to
  30 days back) whose arrival there is 3 h past; one call per date; a completed run cached 30 days, a run under way 6 h,
  "no run that date" (any definite failure, or no stations) 12 h (`call()` options `ttlFor`, `failTtl`). Fetched ONLY in the
  tick (`trips.ts fillReliability`, next to `fillHistory`): once per leg (`reliabilityAt`), retried after 12 h only when a
  date failed for a passing reason (budget, timeout, no key); otherwise `reliabilityDone` (so at most ~10 calls per leg).
- `GET /trains/:no/record` adds `avgDelayMin` (backward compatible). DEMO1's sample record: 20 runs, 4 on time, 96 min.
- Demo observations carry `lastStn` (the last stop the sample train reached), so the demo shows "Last station".
- Web (Live.tsx, TripCards.tsx, trip.ts, i18n-trip.ts): under the map one card per train, in order: train number and name,
  departure and arrival (time, station, day; "expected <time>" when late), status pill (`On time` / `Late by 25 min` /
  `Cancelled` / `No live reading yet`; offline the phone's estimate for the train it is on, labelled), last station
  (`lastStn` with the time checked; offline the GPS estimate), platforms (`Platform 4`, `Platform 4 (timetable)` when not
  live; nothing when absent), reliability (`On time 80%` + bar + `average delay 12 min, last 10 runs`; else
  `Average delay 11 min over 88 runs (3 months)` from `history`; else the `/record` endpoint, `Sample` on the demo).
  Between two cards ONE coloured change line (`.change-line[data-level]`: station, time to change, level); Group 4's
  TransferCard follows it for a change by road. The old timeline chip is gone. The top status card (RiskLines) stays.
- A Missed change (red, not an impossible one): "Claim refund (TDR)" on the top status card and on that train's card,
  not in the family view; it opens `/t/<token>/recovery?i=<n>&tab=refund` (Recovery reads `?tab=on|back|stay|refund`).
- Map: every station a small translucent dot (circle layer; the map box carries `data-stations`), labelled markers
  `.mk-start` / `.mk-end` (both also `.mk-stop`) and `.mk-change` (bigger ring in the change's level colour, both stations
  of a change by road, `data-code`); a label on the right half of the map sits left of its marker. Group 1's `.mk-train`
  and its label are unchanged. No tiles: plain background, all of these still draw.

## Web: home order and countdowns (no API change)
- Home order: "Add your tickets (PNR)" box first, "Search trains" below it, then the demo button and My trips. Laptops
  (960 px and wider): tickets and search in the left column, demo and My trips in the right one.
- `countdown(firstDep, lastArr, now, lang)` in apps/web/src/flow.ts keeps its shape `{ phase: 'before' | 'running' | 'done', text }`;
  before the first train leaves, `text` is `timeToGo(firstDep - now, lang)`. Units are whole and rounded down:
  14 days or more `In 2 weeks 3 days` (`In 2 weeks`; `1 day` singular) / `2 हफ़्ते 3 दिन में`; 1 to 13 days `In 3 days`,
  `In 1 day` / `3 दिन में`; 1 h to under 24 h `In 5 h 20 min` (`In 5 h`) / `5 घं 20 मि में`; under 1 h `Departs in 12 min` /
  `12 मि में रवाना`; under 1 min `Departs now` / `अभी रवाना`. Running and done stay `On the way` / `Trip finished`.
  The old `Starts in …` wording is gone.
- My trips: trips sorted by first departure (tickets for different dates are separate trips, one row and one countdown each);
  in a trip of 2+ trains every train that has not left shows its own countdown (`legCountdowns`). Redrawn every 15 s, on
  My trips and on the trip page (between data refreshes too).
- Countdowns count to expected times, from fields the view already has (no API change): train 2 onwards to the engine's
  `connections[i-1].expectedDep` (timetable plus that train's reported delay, or when it actually left), else
  `schedDep + max(0, delayMin)`; the trip's first departure is train 1's `schedDep + max(0, delayMin)` (`expectedDeps`,
  `tripTimes`). The last arrival is `schedArr + delayMin` of the last train, so a late trip stays `On the way` and stays
  out of "Past trips"; an unknown `schedArr` (0) means no countdown. A leg with `cancelled: true` shows `Cancelled` / `रद्द`
  instead of a countdown.

## Stations, cities and change times (all India)
- Codes are current codes (PNRs and RailKit use them). Old codes are aliases everywhere (search, trains, PNRs, 2016 timetable):
  CSTM→CSMT, BCT→MMCT, ALD→PRYJ, ALY→PRRB, MGS→DDU, HBJ→RKMP, JHS→VGLB, FD→AYC, KCVL→TVCN, MUV→BSBS. Data:
  `packages/engine/data/station-overrides.json` (aliases, current names, new stations; coordinates only from the old code or
  a real RailKit answer). `currentCode()` in the engine; `station()` in rail.ts returns the current code and name.
- City groups: `packages/engine/src/cities.ts` (`CITIES`, `cityOf`, `cityCodes`, `sameCity`, `cityRelation`). A city's `area`
  (Mumbai: TNA, KYN, BSR; Delhi: GZB, FDB, SSB; Varanasi: DDU; Kochi: AWY) is the same city for changes and searches, but
  `cityProper()` is undefined for it (own change place and hotel search place). Stations not in a group: within 12 km of the
  other station, or of the NEAREST station of the other's city when that one is in a group, is one city. Old code CP = KOAA.
- `defaultTransfer(at, nextFrom, coords?, road?)` → minutes or `null` (Group 4: `transferPlan()` gives the same minutes plus
  the `TransferInfo`): same station 30 (big junction: junctions.json plus an all-zone list) or 15; same city, other
  station: the road time + 20 min station buffer when `road` knows it, else cross-town 75 (Mumbai 120, Kolkata 90, Delhi 90);
  another city or town whose station is within 60 km in a straight line (`changeRelation()` = `'nearby'`, e.g. Coimbatore
  Jn → Mettupalayam): the road time + 20 min, else the estimate (straight km x 1.3 at 35 km/h) + 20; farther (different
  cities): `null`. Rules and fares in one file, `packages/engine/data/transfer-rates.json` (`nearbyKm`, `stationBufferMin`,
  `roadFactor`, `avgSpeedKmh`, `providerTimeFactor`, cab/auto/bus rates). Engine `Options.road(from, to)` passes known road
  times (the backend: the trip's `roads`; the phone offline: the view's `transfer`s). `canChange()` (same station, same city
  or nearby) decides grouping tickets into one trip, joining trips and search route pairs.
  Different cities: the engine marks the connection `impossible: true`, level red, reason `Train X ends at A but train Y
  starts at B: different cities. This change is not possible; check the tickets.` (finite numbers, no fake transfer time).
  Positions unknown on both sides: 75 as before. Trip warnings use the same cases; a nearby town reads `You change stations
  by road: Coimbatore JN → Mettupalayam, about 45 km and 50 min by road. We allow 1 h 11 min with getting out and in at
  the stations.` (and is not a broken connection).
- `scripts/coverage-check.mjs`: 20 city pairs in every region through `/api/search` (date 3 days ahead), markdown table of
  direct trains, one-change routes, fares, names resolved and `railkitCalls`; at most ~150 RailKit calls (fares for the first
  5 pairs, changes=1 only where no direct train runs plus 3 pairs, stops past 140). `BASE=<app url> node scripts/coverage-check.mjs`.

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
realdata 3101, trips 3102, auth 3103, whatsapp 3104, arrivals 3105, web-flow 3106, web-account 3107, integration 3110, india-network 3121,
g4-transfer 3134, g5-weather 3135, g5b-hazards 3151, g3-trip 3161, part2-planb 3192.
g4-transfer 3134, g5-weather 3135, g5b-hazards 3151, g3-trip 3161.

## Map: the track, the moving train, next station (part 3, 19 Dec)
- Route line (backend/src/route.ts): the live status the tick already reads (`trackTrainV2`, no extra RailKit call) lists
  every station the train passes, stopping or not, with `cord {lat, lon}` and `sequence`. Its trim keeps them as a compact
  `line: { path: [lat, lon][] (4 decimals, the same point twice in a row once), stns: [{ code, name, i (index in path),
  halt }] }` (the halts-only `route` rows for the delay are unchanged). `liveFeed()` returns `line` whenever the feed
  answered (live or not). Kept per train 30 days (`pk: 'ROUTE#<trainNo>', sk: 'LINE'`, at most one write a day per
  container) and on each leg, sliced from the passenger's boarding to get-down station (`sliceRoute`, old codes too):
  `TripLeg.path`, `pathStns`, `pathAt`. `refreshFeed` sets it from the answer; `fillPaths` (tick, every trip, before
  tracking too) takes the saved line for legs with none, looked for at most every 6 h per leg. Never for the demo.
- View (new, optional): `legs[].path?: [number, number][]` ([lat, lon]) and `legs[].pathStns?: { code, name, i, halt }[]`
  (absent on the demo and until a live reading of that train was seen); `legs[].stops[].platform?` (the timetable's, when
  RailKit gives one). The app saves them with the view (IndexedDB), so the track and next station work offline.
- Web (track.ts, RouteMap.tsx, NextStation.tsx, i18n-map.ts): each leg is drawn along `path` (else straight between its
  stops: the demo). Every station a dot (stops bigger; stations passed without stopping only from zoom 7); stations
  passed and the line behind the train grey (`route-done` layer). The train (`.mk-train`, `data-lat`/`data-lon`/`data-kind`
  as before = where it is going, plus `data-bearing`) is moved onto its leg's track: an estimate keeps its share of the
  stretch between the same two stops, a live place goes to the nearest point, and offline the GPS fix itself (not its
  place on the straight line between stops) snaps to a real track; it glides there along the track
  (requestAnimationFrame, 1.2 s; no glide over 150 km or with reduced motion; a new place mid-glide starts from where
  the icon is; the grey line and passed stations follow the icon about 4 times a second) with an arrow (`.mk-dir`) pointing the way
  it goes (north stays up: map rotation off). Follow mode (`.map-box[data-follow=on|off]`, button `.map-follow`
  "Stop following" / "Re-centre"): the map eases to the train on each update at zoom 8 or closer; dragging or zooming by
  hand stops it. While following, the map's position label stays at the bottom. Under the map, `.next-stn[data-code][data-src=live|estimate]`: next stop (name, km along the track,
  "expected <time>" = timetable + delay, or the phone's GPS ETA offline; platform: live at the get-down station, else
  "(timetable)"), "Get down here", a station passed without stopping before it, and "then <following stop>". "Live" only
  online when the train is placed from a fresh Live Train Map position (the map's label then says "Live position" too),
  never on the demo; otherwise "Estimate" (a feed delay on the timetable is still an estimate of where the train is).
- Not done: exact OpenStreetMap rail geometry between stations (the station-by-station line is used).
