# Nama Rail: product and build structure

Dec 17, 2026 · @sujanraj

The app is now named **Nama Rail**. Earlier sections still say Fog Mode, the working name. Code: [github.com/Sujanraj0306/nama-rail](https://github.com/Sujanraj0306/nama-rail).

## Summary

Fog Mode is an installable web app that follows an Indian rail passenger through a whole trip, however many trains it has. The passenger adds each PNR once. Fog Mode tracks every train, online or offline, warns early when a connection is at risk, and opens one recovery screen: next train, way back, room for the night, refund.

The key decisions:

- **Platform:** one progressive web app (PWA). It installs on Android, iPhone, Windows, Mac and Linux from a single codebase.
- **Core:** the connection watch and risk engine. This is the hackathon’s stated hard part and the feature the demo is built around.
- **Recovery hub:** onward ticket, return ticket and rooms are hand-offs to IRCTC and booking sites in this build. Fog Mode does not take payments in the hackathon version.
- **Money:** affiliate commission on hotel hand-offs first, direct hotel partners at about 8 to 10% later. The stranded passenger is not charged a platform fee.
- **AI:** Claude runs the recovery agent and reads pasted tickets. The risk level itself is plain, explainable arithmetic.
- **Budget:** the build should use well under $25 of the $100 in AWS credits.

* **WhatsApp:** one number answers “status?” with a one-line reply and a link back to the app. It runs on Meta’s free test number this weekend.
* **Maps:** the route, the train and each junction’s colour on an open-source map.

## What the hackathon expects

Judges score five things, and a feature only counts if the demo video shows it. Source: the [Winter Hacks page](https://www.wemakedevs.org/aws/winter) and its [rules page](https://www.wemakedevs.org/aws/winter/rules).

| Criterion | What the page says | What it means for Fog Mode |
| --- | --- | --- |
| Idea and impact | Who it is for and why they would use it this season | One passenger, one foggy night, one missed connection |
| Built on AWS | Mandatory for a prize; the video must show it | Show the AWS console and architecture on screen, not only in the writeup |
| Design and usability | Could someone outside the team use it? | No instructions needed: paste a ticket, get an answer |
| Execution | One working feature beats five half-working ones | The connection alert must work end to end before anything else is added |
| Demo video | Three minutes: what it does, who it is for, where AWS fits | Script the video on day one and build toward it |

Rules that shape the build:

- **Deadline:** submissions close at midnight IST on Sunday, Dec 20, 2026.
- **Submission:** a public repository, a writeup (problem, build, where AWS fits), and a YouTube video of up to three minutes that opens in a signed-out browser.
- **New work only:** the repository history must match the event dates. Libraries, public APIs and starter templates are allowed.
- **AI tools:** allowed, and the writeup must list them (Claude, and any coding assistant used).
- **Credits:** third-party code and data need a credit and a license that permits use.
- **Verification:** every teammate verifies student status on their own AWS Builder Center profile. It can be done before or after submitting, but the Amazon interview terms ask for a verified profile, so do it now.
- **Scoring is the same for local and deployed projects**, and the page says: “We judge what you built, not what you spent.”

## Problem and product

Rail apps in India report how late one train is. None of them tells a passenger whether a connection will hold, or what to do when it will not.

**The person:** Ankit, a student in Delhi going home to Darbhanga for the winter break. No direct train has seats, so he holds two tickets: New Delhi to Lucknow arriving 6:00 AM, and Lucknow to Darbhanga leaving 8:30 AM.

**The moment:** dense fog slows the first train. The delay grows from one hour to three. He reaches Lucknow at 9:10 AM, the second train has left, seats on later trains are gone, and he is on a cold platform with no plan.

**What he needed, hours earlier:**

1. Will I make the 8:30 train?
2. If not, what is the best way home from here?
3. If I am stuck overnight, where do I sleep?
4. Do I get money back for the missed ticket?

**The product in one line:** Fog Mode answers those four questions before the passenger reaches the station, without being asked.

**Scope:** North India fog routes in December and January, for example Delhi to Lucknow to Bihar, and Delhi to Prayagraj to Varanasi.

## Platform decision

Fog Mode is a progressive web app: a website that installs to the home screen and behaves like an app. One codebase covers every operating system, and judges open it from a link with nothing to install.

| Option | Works on | Build time | Verdict |
| --- | --- | --- | --- |
| Progressive web app | Android, iPhone, Windows, Mac, Linux | One codebase, fits 3 days | Chosen |
| React Native or Flutter app | Android, iPhone | Two store builds, review delays | After the hackathon |
| Separate native apps | One OS each | Not possible in 3 days | No |

How alerts reach the passenger:

| Channel | Role | Note |
| --- | --- | --- |
| Web push notification | Main alert | Free. On iPhone it works only after the app is added to the home screen, so onboarding must prompt for that. |
| Email | Backup, and the written record of plan B | Sent with Amazon SES |
| SMS | Demo only, to two or three team numbers | Without Indian DLT registration, AWS sends over international routes from a random numeric ID at a much higher price ([AWS docs](https://docs.aws.amazon.com/sms-voice/latest/userguide/registrations-sms-senderid-india-routes.html)). Local routes need a company registered in India. |
| WhatsApp | Status on request this weekend; alerts later | Replies to the passenger’s own messages run on Meta’s test number. Alerts that Fog Mode sends first need an approved template and a business account. |

**Stack:** React with Vite, hosted on AWS Amplify, with a service worker for install and push. The layout is mobile first, since the passenger is on a train with a phone.

## UX principles and user journey

The passenger makes one input, the ticket, and never has to work out what to do next. Every screen states one status and offers one main action.

**Principles**

- **PNR is the only input.** Train, date, stations, class and passenger count all come from the PNR lookup. No forms.
- **Paste, do not type.** The passenger pastes the booking SMS or uploads a ticket screenshot; Claude extracts the PNRs.
- **One status, one sentence, one button.** “Your 8:30 connection is at risk. See your options.”
- **Silent until it matters.** An alert fires only when the risk level changes, never on every status refresh.
- **Plain language, the passenger’s language.** English and Hindi in this build.
- **Honest about uncertainty.** If the last train update is old, the screen says so.
- **No login to start.** A journey gets a private link. Accounts come later.

**The journey**

1. **Open the link** and paste the ticket SMS or type the first PNR. Fog Mode asks whether this is the whole trip or there is a change of trains, and takes as many PNRs as the trip has.
2. **Confirm one card:** “Delhi to Lucknow, then Lucknow to Darbhanga, 2 h 30 min to change trains.” One tap on “Watch my connection”.
3. **Allow notifications**, and on iPhone add the app to the home screen.
4. **Do nothing.** The home screen shows a single status: On track, Tight, At risk or Missed.
5. **Get one alert** when the status changes, with the reason and the deadline to act.
6. **Open the recovery screen** from the alert: next train, go back, stay the night, claim refund.
7. **Tap an option** and land on the right booking page with the details carried over.
8. **Share a status link** with family so they stop calling to ask.

**Screens to design (six in total)**

| Screen | Purpose |
| --- | --- |
| Add journey | Paste box, PNR fallback, “whole trip or change trains?” question, confirm card |
| Journey timeline | Every train of the trip in order, with a coloured chip on each connection |
| Live status | Risk level, route map with the train’s position, buffer left, last updated and its source |
| Alert | The push notification and its landing state |
| Recovery | Option cards, ranked, with a recommended one |
| Family view | Read-only status for a shared link |

## Core: connection watch and risk engine

The risk engine turns two train statuses into one of four levels. It is the feature that must work end to end, and it uses plain arithmetic so every alert can be explained.

**The calculation, every 5 minutes**

```
expected arrival = scheduled arrival of train 1 + projected delay
expected departure = scheduled departure of train 2 + its current delay
margin = expected departure - expected arrival - transfer time
```

| Input | How Fog Mode gets it |
| --- | --- |
| Projected delay | Current delay plus a fog allowance when the delay has grown over the last three updates |
| Transfer time | Per station: 15 minutes at a small station, 30 at a large junction (starting values, to tune) |
| Delay of train 2 | Same status feed. If the second train is also late, the connection may still hold |
| Data age | Minutes since the last status update |

**The four levels (starting thresholds, to tune on replayed data)**

| Level | Margin | What the passenger sees | Alert |
| --- | --- | --- | --- |
| On track | Over 60 min | “You will make it.” | None |
| Tight | 20 to 60 min | “Buffer is shrinking. We are watching.” | One quiet notification |
| At risk | 0 to 20 min, or data older than 45 min | “Likely to miss. Here are your options. Decide by 6:30 AM.” | Push and email |
| Missed | Below 0 | “Connection gone. Here is the best way home.” | Push and email, recovery screen opens |

**Rules that make it trustworthy**

- An alert fires only on a level change, and a level must hold for two checks before it moves back down.
- Every alert states its reason: “Train 1 is 2 h 40 min late at Kanpur and still losing time.”
- The “decide by” time is the point after which the better options close, such as the departure of the best alternative train.

**Two data modes behind one adapter**

- **Live:** an unofficial train status and PNR API, for example the [IRCTC API on RapidAPI](https://rapidapi.com/IRCTCAPI/api/irctc1/). These are third-party services, not run by Indian Railways, and can be rate limited or wrong.
- **Replay:** a recorded foggy-night timeline stored in S3 and played back at speed. The demo video uses replay so it cannot fail, and the writeup says so.

## Journeys with any number of trains

A journey is an ordered chain of trains, one PNR each, with no limit on the count. Each change of train is a connection with its own risk level, and the journey shows the worst one.

**Adding trains**

- After the first PNR, Fog Mode asks one question with two buttons: “That is my whole trip” or “I change trains”.
- Each added PNR is placed in order by date and time, and the question repeats until the passenger says the trip is complete.
- A trip with a single train is still tracked: live position, delay and expected arrival, with delay alerts.
- Fog Mode checks that each arrival station matches the next departure station. Two different stations in the same city get a longer transfer time and a note.
- If an early connection is missed, every later train is marked “depends on plan B” so the passenger sees the knock-on effect at once.

**A PNR can arrive at any time**

| When the PNR is added | What Fog Mode does |
| --- | --- |
| Days before travel | Puts the trip on the timeline, warns if a buffer looks short for fog season, starts watching a few hours before the first departure |
| While on the train | Starts watching at once and uses the phone’s GPS to find the train |
| After the trip | Keeps it in history; shows the refund countdown if the 3-hour window is still open |

**Journey timeline**

One screen lists every train of the trip in date order: train, coach and berth, departure, arrival and live delay. Between two trains sits a coloured connection chip (green, amber, orange, red) with the buffer left. Upcoming trips appear below the current one, and each trip can be exported to the phone’s calendar. A month-grid calendar view comes later.

## Offline mode

Fog Mode keeps tracking when mobile data drops, because the phone stores the timetable and GPS works without internet.

**Stored on the phone when a trip is added:** every stop of each train with scheduled times and station coordinates, the last known status, and the last recovery plan.

**Where the train is, in order of trust**

| Source | When it is used | How position and delay are found |
| --- | --- | --- |
| Railway status feed | Phone is online | Delay reported at the last station passed |
| Phone GPS | Offline, or the feed is stale | The GPS point is matched to the route between two stations; delay is the clock time minus the scheduled time at that point |
| Estimate | No data and no GPS fix | Last known position moved forward at the scheduled pace, labelled “estimated, last fix 25 min ago” |

**When the network returns**

1. The phone sends the GPS fixes it collected.
2. The server takes the newest observation, whether it came from the phone or the feed, and recomputes every connection.
3. The screen shows one status and names its source. The gap between the offline estimate and the live value is logged, which gives an accuracy figure for the writeup.

**The risk engine runs in two places from the same code**

- On the server, so alerts and the family link keep working while the phone is offline.
- On the phone, so the colours change and a local notification shows with no network at all.

**Limits to state plainly**

- A web app can read GPS only while it is open on screen. Background tracking needs a native wrapper, which comes after the hackathon.
- Push notifications need data. An offline phone gets the server’s alert on reconnecting; the on-phone engine covers the gap when the app is open.
- GPS can be weak inside a coach away from the window.
- Route matching needs station coordinates. For the demo routes these are entered by hand, with straight lines between stations.

## WhatsApp agent

Fog Mode has one WhatsApp number. A passenger messages it, gets a one-line status with a link, and the link opens the exact screen in the web app. Details stay in the app, not in the chat.

**How a chat starts**

| Who is messaging | What the agent does |
| --- | --- |
| Tapped the WhatsApp button in the app | The button opens WhatsApp with a short trip code already typed. The agent matches the code, links the phone number to the trip, and replies with the current status. No PNR is asked for again. |
| A number already linked to a trip | Greets with the trip and its status straight away: “Delhi to Darbhanga today. Connection at Lucknow: Tight.” |
| A new number with no trip | Asks for a PNR, or for the booking SMS or ticket to be forwarded. Then asks whether there is a connecting train. |

**What a reply looks like**

- One line: the colour, the reason, the decide-by time if there is one.
- One link to the matching screen: status, options, rooms or refund.
- Up to three quick-reply buttons: Status, My options, Add a train.
- Never in the chat: passenger names, coach and berth, full itineraries, or the PNR.

**What the passenger can ask**

Status, “will I make it?”, options, rooms near the station, refund steps, add a train, stop alerts. Anything else gets a short answer and the link. The numbers always come from the trip data, and Claude only words the reply.

**Two rules from WhatsApp that shape the design**

- A business can send free-form replies only inside a 24-hour window that opens each time the passenger writes ([Meta pricing docs](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)). A fog alert sent when the passenger has been silent for a day must use a pre-approved template.
- Meta gives every developer app a free test number that can message up to five listed recipients ([Wati guide](https://www.wati.io/en/blog/test-whatsapp-message-sends-safely/)). That is enough for the team and the video. A public number needs a WhatsApp Business account.

**How it is built**

- **This weekend:** Meta’s test number sends each message to a webhook on API Gateway. A Lambda runs the same Strands agent as the recovery hub, with three tools: get trip status, add a PNR, make a link.
- **AWS-native route:** AWS End User Messaging Social receives WhatsApp messages and publishes them to SNS, which invokes Lambda ([AWS blog](https://aws.amazon.com/blogs/messaging-and-targeting/send-whatsapp-business-messages-with-aws-end-user-messaging-social/)). It needs a WhatsApp Business account linked to AWS. Use it if that link is done by Friday; otherwise keep the webhook.
- **Links** carry a random trip token, never a PNR or phone number.
- **Consent:** the first reply says what Fog Mode stores and that “STOP” ends alerts.

## Maps and live view

The status screen shows the trip on a map: the route, the stations passed, the train’s position, and each junction in its connection colour.

| On the map | Detail |
| --- | --- |
| Route line | Drawn through the train’s stops, solid where passed, dashed ahead |
| Train marker | Labelled with its source: railway feed, your phone’s GPS, or estimate |
| Junctions | Coloured green, amber, orange or red, with the buffer left |
| Recovery pins | Retiring room and nearby hotels around the junction, with walking distance |

**Free and open-source parts**

- **MapLibre GL JS** draws the map in the browser.
- **OpenFreeMap** serves the map tiles with no API key and no usage fee ([OpenFreeMap](https://openfreemap.org/quick_start/)).
- **datameet/railways** provides station coordinates and timetables under a CC0 licence ([GitHub](https://github.com/datameet/railways)). The data is several years old, so check the stops on the demo routes by hand.
- **Turf.js** matches a GPS point to the route.

**When there is no network:** map tiles for the demo routes are cached on the phone. If tiles are missing, the screen falls back to a plain list of stops with the train’s position marked, which always works.

## Train track record and reviews

Before a trip, each train shows how it usually runs, so a passenger booking for next week knows whether a 2-hour buffer is enough.

**On every train card**

- A punctuality line: “Usually 1 h 40 min late at Lucknow in December. On time on 3 of the last 20 runs.”
- A small strip of the last 14 runs, each a coloured dot.
- A passenger rating out of 5, with the three most common tags (on time, clean, crowded, food, safe at night).

**Where the numbers come from**

| Source | What it gives | When |
| --- | --- | --- |
| Fog Mode’s own delay log | Every delay the status fetcher records, per train, station and date | Grows from the first watched trip |
| Seeded history for the demo trains | 30 days of past delays, entered by the team from public running-status pages and credited | This weekend |
| Passenger reviews | Stars and tags after each trip | This weekend |

Reuse of third-party running-status data needs that site’s terms checked first. Until then, the seeded history covers only the demo trains, and the writeup names its source.

**Reviews stay honest**

- Only a passenger whose trip Fog Mode tracked can review that train, once per trip.
- The prompt appears when the last train arrives, as two taps: stars, then tags. A text comment is optional.
- A rating shows only after five reviews, so a single review cannot define a train.

## Shared live position

Passengers on the same train can share their phone’s position anonymously, so everyone on that train, including people who do not share, gets an accurate position and delay.

**How it works**

1. The passenger turns on “Help others on this train”. It is off by default.
2. While the app is open, the phone sends a GPS point every 2 minutes, tagged only with the train number and date, not with the person.
3. The server keeps points that lie on the train’s route and move at a believable speed, and discards the rest.
4. When at least two phones agree, the server takes the middle of their positions and shows it to everyone watching that train, labelled “from 3 passengers on board”.
5. Points are deleted when the train reaches its last stop.

**Why this is safe to build**

- No one ever sees another passenger’s position, only the train’s.
- One phone cannot move the train: it takes two in agreement, and points off the route are dropped.
- With no sharers, the train falls back to the railway feed, then the person’s own GPS, then the estimate.

**For the demo:** three simulated phones on one train, with one sending a bad point that the server rejects on screen.

## Recovery hub

When the level reaches At risk or Missed, one screen shows four cards, ranked for this passenger, all filled in from the PNR. Fog Mode is not an IRCTC booking partner, so each card hands off to the page where the booking happens.

| Card | What it shows | Where the tap goes |
| --- | --- | --- |
| Continue my journey | Next trains from the junction to the destination, with seats by class | IRCTC or a partner app, train and date carried over |
| Go back | Next trains from the junction to the station the passenger started from | Same hand-off |
| Stay the night | Station retiring room first, then hotels within about 1 km | IRCTC retiring rooms, then Booking.com or MakeMyTrip search for that station |
| Get my money back | Refund steps for the missed ticket, with a countdown | IRCTC refund (TDR) page |

**Continue my journey has two modes, chosen by the clock**

- **Leave today:** berths left vacant after chart preparation are sold as Current Booking, with no extra charge, until about 30 minutes before departure ([report](https://bhatkallys.com/news/read/indian-railways-allows-ticket-booking-ti)). This is the realistic same-day option.
- **Leave tomorrow:** Tatkal opens one day before the journey date, so it cannot help with a train leaving today ([guide](https://www.easemytrip.com/blog/tatkal-ticket-booking-guide)). Fog Mode offers a reminder for the Tatkal opening time and shows normal availability for the following days.

Charts are now prepared the evening before for morning trains and about 8 hours ahead for later ones ([ixigo](https://www.ixigo.com/travel-stories?p=1186016)), so Fog Mode can tell the passenger which mode applies to each train.

**Stay the night starts with the cheapest safe option**

- IRCTC retiring rooms are inside the station and are booked with a confirmed or RAC PNR, for 12 to 48 hours, at the source or destination station of that PNR ([erail FAQ](https://erail.in/info/foreign-tourist-stay-at-station)). The junction is the destination of ticket 1 and the source of ticket 2, so the passenger qualifies.
- If no retiring room is free, the card lists hotels near the station, sorted by distance and price, and opens the booking site with tonight’s date.

**Get my money back is a deadline, not a form**

- IRCTC refunds a missed connecting train when the two PNRs are linked and the refund request is filed within 3 hours of the first train’s actual arrival ([ConfirmTkt help](https://confirmtkthelp.freshdesk.com/support/solutions/articles/44002559204-trains-tdr-ticket-deposit-receipt-)).
- Fog Mode therefore does two things: at onboarding it reminds the passenger to link the two PNRs on IRCTC, and after a missed connection it shows a 3-hour countdown with the steps.
- Tickets bought through some third-party apps cannot use this refund reason, per the same page. The card says so when it applies.

**Before arrival: get down early**

When the level turns At risk while the passenger is still on train 1, the hub also checks whether leaving at an earlier junction gives a better route home, and shows it as a fifth card only when it does.

## Business model

Fog Mode earns when a stranded passenger books through it, and the supplier pays, not the passenger. Alerts stay free, because trust at a bad moment is the product.

| Phase | How money comes in | On a ₹1,000 room | What it needs |
| --- | --- | --- | --- |
| 1. Hackathon and launch | Affiliate links to booking sites | About ₹40 from Booking.com (roughly 4% of booking value), or a fixed ₹120 to ₹180 from MakeMyTrip through an affiliate network | An affiliate account; no payments code |
| 2. Direct hotel partners | Commission paid by the hotel on each booking | ₹80 to ₹100 (8 to 10%) | Hotel onboarding, a booking request flow, invoicing |
| 3. Own checkout | Commission plus an optional flat convenience fee | ₹80 to ₹100 plus ₹20 to ₹30 | Payment gateway, GST registration, support |

Sources for phase 1 rates: [Booking.com programme via Travelpayouts](https://www.travelpayouts.com/en/offers/bookingcom-affiliate-program), [MakeMyTrip via vCommission](https://www.vcommission.com/blog/publishers/how-to-scale-travel-affiliate-revenue-with-makemytrip-offers/) and [EarnKaro](https://earnkaro.com/blog/earn-money-by-becoming-a-makemytrip-affiliate/). Rates change, so check them when signing up.

**On the ₹50 to ₹60 platform fee:** the amount is right, but take it from the hotel. An 8 to 10% commission gives ₹80 to ₹100 on the same room, sits below what large booking sites usually charge hotels (approximately 15 to 25%, from general knowledge, not checked for this doc), and the passenger pays the same price as walking in. A fee added on top of a stranded passenger’s bill is the first thing a reviewer or journalist would criticise.

**Hotel onboarding**

1. Start with 10 to 20 hotels within 1 km of the three busiest junctions on the fog routes.
2. Reach them by email and WhatsApp with a one-page offer: late-night guests on foggy nights, pay only per booking.
3. A self-serve form collects room types, night-arrival policy, price and a contact number.
4. An AI calling agent comes after that. It must say it is an automated assistant, and telecom rules on commercial calls need checking first.

**Other income, in order of how soon it is realistic**

- Referral income on rebooked train, bus and cab tickets through partner apps.
- Fog Mode Plus at about ₹29 per journey: SMS and WhatsApp alerts, family tracking, priority recovery plan.
- A connection-risk API for travel apps that sell two-train itineraries.
- Connection protection sold with an insurer. This is regulated and is a long-term item.

**For the hackathon:** the video shows the hotel hand-off working and gives the business model one sentence. No payment code is built.

## More feature ideas, ranked

Three extra ideas are worth building this weekend because they are cheap and show well on video: paste-a-ticket onboarding, the family status link, and the refund countdown. The rest go on the roadmap slide.

| Idea | What the passenger gets | Effort | When |
| --- | --- | --- | --- |
| Paste-a-ticket onboarding | Paste the booking SMS or a screenshot; Claude finds both PNRs | Low | Build now |
| Family status link | A read-only page: “Ankit is on train 1, 2 h late, connection at risk, plan B chosen” | Low | Build now |
| Refund countdown | A 3-hour timer and steps after a missed connection | Low | Build now |
| Hindi alerts | The same alert in Hindi, written by Claude from the same facts | Low | Build now |
| Link-your-PNRs reminder | A nudge at onboarding that protects the refund | Low | Build now |
| Buffer advisor | Before travel: “A 2 h 30 min buffer on this route in fog season is risky” | Medium | If time allows |
| Get down early | A better route from an earlier junction, shown only when it helps | Medium | If time allows |
| Safe-wait guide | Waiting rooms, retiring rooms and the 139 rail helpline for a night-time wait | Low | If time allows |
| Voice alert | The alert read aloud, for passengers who do not read notifications | Medium | Later |
| Bus and cab alternatives | Road options when no train works | Medium | Later |
| WhatsApp bot | Send a PNR to a number, get alerts in WhatsApp | Medium | Later |
| Fog forecast on the route | A warning the evening before, from weather data | Medium | Later |
| Station services | Food, cloakroom and lounge near the platform | Medium | Later |
| Direct hotel booking | Hold a room for a late arrival, pay at the desk | High | Later |
| Group journeys | A family travelling on several PNRs | High | Later |

The test for anything added this weekend: it must appear in the three-minute video and must not put the connection alert at risk.

**Ideas that set Fog Mode apart from other train apps**

| Idea | What is different | When |
| --- | --- | --- |
| Forward your ticket | Forward the booking SMS or ticket to the WhatsApp number and the trip is created | Build now, once WhatsApp works |
| Colour per connection | Other apps track trains; Fog Mode tracks the change between them | Build now (core) |
| Works with no network | Position from GPS and the stored timetable, labelled as an estimate | Build now |
| Family follows on WhatsApp | A relative sends the trip code and gets the same status and link | If time allows |
| Wake-me before the junction | A GPS alarm that needs no network | If time allows |
| Seats are going | At Tight, show seats falling on the plan B trains so the passenger decides in time | Later |
| Passengers as sensors | GPS points from Fog Mode users on a train improve that train’s position for everyone on it | Later |
| Voice status in Hindi | The alert read aloud with Amazon Polly and sent as a WhatsApp voice note | Later |
| Connection score before booking | How often this change of trains would have held, from Fog Mode’s own delay log | Later |
| Platform walk guide | Which platform to which, and how long the walk takes at each junction | Later |

## AWS architecture, AI and budget

Fog Mode is serverless on AWS in the Mumbai region: nothing runs unless a journey is being watched, which keeps the cost close to zero.

*Diagram: Every 5 minutes the watch loop turns train status into a risk level (Fog Mode on AWS · request path, watch loop, recovery)*

The top row is the passenger adding a journey. The middle row is the scheduled watch loop. When the level changes, the recovery agent builds plan B and the notifier sends it to the phone.

| Service | Job in Fog Mode |
| --- | --- |
| AWS Amplify | Hosts the web app and deploys from the repository |
| API Gateway and Lambda | Add journey, read status, family link |
| DynamoDB | Journeys, delay history, push subscriptions, curated hotel list |
| EventBridge Scheduler | Triggers the watch loop every 5 minutes |
| Lambda (status fetcher, risk engine) | Fetches both trains, computes the level, detects changes |
| S3 | Recorded fog-night timelines for replay mode |
| SES and SNS | Email alerts, and SMS to team numbers for the demo |
| Strands Agents | AWS open-source agent framework that runs the recovery agent; it is on the hackathon’s own tool list |
| Secrets Manager | API keys for train data and Claude |

WhatsApp messages enter through the same API Gateway, on a webhook route that calls the agent Lambda. The diagram above does not show that route.

**Where Claude is used, and where it is not**

- **Recovery agent:** given the journey and the level, it calls tools (trains between stations, seat availability, hotels near the station, refund rules) and returns ranked cards plus a two-sentence explanation in English and Hindi.
- **Ticket reader:** extracts PNRs from a pasted SMS or screenshot.
- **Not the risk level:** that stays as arithmetic, so it is fast, free and explainable.
- **Not live web search:** hotel and station details for the demo routes are a small list the team has checked, stored in DynamoDB. Search results at alert time would be slow and unverified.

**Which Claude account:** use Claude through Amazon Bedrock if model access is enabled on the AWS account, because it strengthens the Built on AWS score and bills to AWS credits. If access is not available in time, call the Anthropic API with the team’s $200 in Claude credits. Confirm on day one that Strands Agents can use the provider chosen, so the agent code does not change.

**Budget against the $100 in AWS credits**

| Item | Expected spend (estimate) |
| --- | --- |
| Lambda, API Gateway, DynamoDB, EventBridge, S3, Amplify | Under $5 at hackathon traffic |
| Claude on Bedrock for testing and the demo | $5 to $15 |
| SMS on international routes, a few dozen test messages | Under $5 |
| **Total** | **Under $25** |

Set an AWS Budgets alert at $25 on day one. If credits run short, the hackathon has a [credits request form](https://www.wemakedevs.org/forms/winter-hacks-credits-request).

## Prerequisites and tool stack

Everything needed is free or open source except AWS usage, which the credits cover. The accounts below should exist before any code is written.

**Accounts and access, to set up tonight**

| Item | Used for | Cost |
| --- | --- | --- |
| AWS account, Mumbai region, budget alert at $25 | All backend services | Credits |
| AWS Builder Center profile, student verified, per teammate | Eligibility | Free |
| Public GitHub repository | Code and submission | Free |
| Meta developer app with the WhatsApp test number | WhatsApp agent | Free, 5 test recipients |
| Train status API key (RapidAPI free tier) | Live mode | Free tier |
| Claude access: Amazon Bedrock model access, or an Anthropic API key | Agent and ticket reader | AWS credits or the team’s Claude credits |
| YouTube account | Demo video | Free |

**Open-source stack**

| Layer | Tool | Why |
| --- | --- | --- |
| Web app | React, Vite, TypeScript, Tailwind CSS | Fast to build, one codebase |
| Install and offline | vite-plugin-pwa (Workbox), IndexedDB through Dexie | Home-screen install, cached timetable and tiles |
| Maps | MapLibre GL JS, OpenFreeMap tiles, Turf.js | Free maps and GPS route matching |
| Rail data | datameet/railways (CC0) | Station coordinates and timetables |
| Push | Web Push with VAPID keys (web-push library) | Free notifications |
| Backend | AWS SAM CLI; Lambda in TypeScript, with the agent Lambda in Python if Strands Agents requires it | SAM is on the hackathon’s tool list; deploys the whole backend from the repository |
| Agent | Strands Agents | AWS open-source agent framework |
| Local testing | LocalStack | Runs AWS services on a laptop; also on the hackathon’s tool list |
| Design | Figma free plan | Six screens |
| Video | OBS Studio | Free screen recording |

**One shared module:** the risk engine is written once in TypeScript and imported by both the Lambda and the web app, so the phone and the server always agree.

**Credits to include in the writeup:** OpenStreetMap contributors, OpenFreeMap, datameet, the train status API, and every AI tool used.

## Scope: this weekend and later

The weekend build is the connection alert working end to end, plus a recovery screen whose four cards open real pages. Everything involving payments, partners or scale waits.

| Area | Build by Dec 20 | Later |
| --- | --- | --- |
| Onboarding | Paste ticket or PNRs, “whole trip or change trains?” question, no login | Accounts |
| Journeys | Any number of trains per trip, journey timeline, calendar export | Month-grid calendar, group trips |
| Watching | Replay mode on the demo routes, live mode if the API holds | All routes |
| Offline | Cached timetable, GPS route matching on the demo routes, labelled estimates, sync on reconnect | Background tracking in a native app, all routes |
| Risk engine | Four levels per connection, reason text, decide-by time, same code on server and phone | Learned delay model from history |
| Maps | Route, train marker and coloured junctions on the status screen; stop-list fallback | Hotel pins with walking routes, all routes |
| WhatsApp | Test number, trip code linking, status and options replies with links, forward-a-ticket | Public number, template alerts, family on WhatsApp, voice notes |
| Alerts | Web push and email; local notification when offline; SMS to team numbers | DLT-registered SMS, WhatsApp templates, voice |
| Recovery: trains | Ranked onward and return trains with hand-off links | Booking inside the app as a partner |
| Recovery: rooms | Retiring room link, checked hotel list for 3 junctions, affiliate links | Direct hotel partners, held rooms, commission |
| Recovery: refund | 3-hour countdown and steps | Guided filing |
| Sharing | Family status link | Group journeys |
| Languages | English and Hindi | More regional languages |
| Money | Business model stated in the video and writeup | Affiliate accounts live, then own checkout |

**Cut order if time runs out:** live data mode first, then GPS route matching (the cached timetable and estimates stay), then free-form WhatsApp chat (fixed Status and Options replies stay), then map tiles (the stop list stays), then Hindi, then the family link, then the refund countdown. The alert and the recovery screen are never cut.

## Build plan and submission checklist

The alert works on replayed data by Friday night, the recovery screen by Saturday night, and Sunday is for the video. Three roles cover the work; one person can hold two.

| When | Frontend and design | Backend and risk engine | Data, agent and video |
| --- | --- | --- | --- |
| Thu Dec 17, tonight | Repository, Amplify deploy of an empty app, five screen sketches | AWS account, Mumbai region, budget alert, DynamoDB tables | Test the train status API; record one foggy-night timeline; write the video script; create the Meta developer app and WhatsApp test number |
| Fri Dec 18 | Add journey (any number of PNRs), journey timeline and live status screens with the route map | Status fetcher, risk engine as one shared module for server and phone with tests, EventBridge schedule, replay mode | Ticket reader with Claude; checked hotel list for 3 junctions |
| Sat Dec 19 | Recovery screen, family view, install and push prompt, offline cache and GPS matching, Hindi | Notifier (push, email, SMS), level-change rules | Recovery agent on Strands; hand-off links; refund countdown content; WhatsApp webhook with status and link replies |
| Sun Dec 20 | Polish, empty and error states, phone testing | Bug fixes only after 2 PM; architecture image | Record video by 4 PM, writeup by 7 PM, submit by 9 PM |

**Task breakdown, in build order**

Roles: **F** frontend and design, **B** backend and risk engine, **D** data, agent and video. Each milestone ends with a check that must pass before the next starts.

*Milestone 0: foundations (Thu night)*

- [ ] All: student verification on AWS Builder Center
- [ ] B: AWS account in Mumbai, budget alert at $25, SAM project, DynamoDB tables (trips, trains, delay log, positions, reviews, push subscriptions)
- [ ] F: React, Vite and PWA skeleton deployed on Amplify; six screens sketched
- [ ] D: recorded fog-night timeline and GPS route for the demo trip; datameet stations loaded; train API key tested
- [ ] D: Meta developer app with the WhatsApp test number
- [ ] Check: the live link opens on a phone and installs to the home screen

*Milestone 1: trip and risk engine (Fri)*

- [ ] B: shared risk engine module with unit and property tests
- [ ] B: trip API: add PNR, add next train, list trip; status fetcher with replay mode; EventBridge schedule
- [ ] F: add-journey flow with “whole trip or change trains?”, journey timeline, live status with colours
- [ ] D: ticket reader with Claude; trip simulator script
- [ ] Check, Fri 10 PM: simulator scenarios 1 to 4 pass and a push alert arrives on a phone

*Milestone 2: recovery, offline and map (Sat)*

- [ ] B: notifier (push, email, SMS to team numbers); level-change and no-duplicate rules
- [ ] F: recovery screen, route map with fallback list, offline cache and GPS matching
- [ ] D: recovery agent on Strands; checked hotel and retiring-room list for 3 junctions; refund countdown
- [ ] B and D: WhatsApp webhook with status and options replies and trip links
- [ ] Check: scenarios 5 to 11 and 14 pass

*Milestone 3: extras, only if milestone 2 passed (Sat evening)*

- [ ] Track record strip and reviews for the demo trains
- [ ] Shared live position with three simulated phones
- [ ] Hindi alerts, family status link
- [ ] Check, Sat 10 PM: feature freeze; all 14 scenarios pass

*Milestone 4: ship (Sun)*

- [ ] F: polish, empty and error states, test on two phones
- [ ] D: record video by 4 PM, writeup by 7 PM
- [ ] All: submit by 9 PM

**Gates**

- **Fri 10 PM:** a replayed journey moves through all four levels and a push arrives. If not, Saturday’s extras are cut.
- **Sat 10 PM:** feature freeze. Nothing new after this.
- **Sun 9 PM:** submitted, three hours before the deadline.

**Video script, 3 minutes**

1. 0:00 to 0:25: Ankit’s missed connection, in one breath.
2. 0:25 to 0:50: paste the ticket SMS, confirm the card.
3. 0:50 to 1:50: replay the foggy night. Levels change, the push arrives in Hindi, then the second train is also late and the level eases. Switch the phone to airplane mode: the status keeps moving as an estimate, then corrects on reconnect.
4. 1:50 to 2:30: recovery screen. Open one train option, the retiring room, a hotel, the refund timer, and the family link. Then send “status?” on WhatsApp and tap the link it returns.
5. 2:30 to 2:50: the AWS architecture and the EventBridge and Lambda consoles on screen.
6. 2:50 to 3:00: who it helps this winter, and how it earns.

**Submission checklist**

- [ ] Every teammate checked in and student status verified on AWS Builder Center
- [ ] Public repository with commits dated Dec 17 to 20 and a README
- [ ] Writeup: problem, build, where AWS fits, AI tools used, data sources credited
- [ ] Writeup states that the demo uses replayed train data
- [ ] YouTube video, public or unlisted, 3 minutes or less, opens signed out
- [ ] AWS visibly shown in the video
- [ ] Live link works on a phone that has never opened it
- [ ] Submission form sent before midnight IST, Dec 20

## Testing without a real train

No team can be 100% sure an app works, but Fog Mode can be tested against every situation the team can name, at any speed, without a train. The tool for that is a trip simulator, which also produces the demo video.

**The trip simulator**

- A script that plays a trip forward on a fake clock: train delays from a timeline file, GPS points from a route file, and network on or off at set times.
- The whole app runs against it: the server through LocalStack or a test stage on AWS, the web app in a browser driven by Playwright with fake GPS and a fake clock.
- An 8-hour journey runs in about a minute.

**Scenarios that must pass before Sunday**

| # | Scenario | Expected result |
| --- | --- | --- |
| 1 | Both trains on time | Green throughout, no alerts |
| 2 | Train 1 leaves on time, loses 3 hours midway in fog | Green, amber, orange, red in order; one alert per change; options shown |
| 3 | Train 1 late, train 2 also late | Level eases back; a calm alert says so |
| 4 | Delay recovers | Level moves down only after two steady checks |
| 5 | Status feed silent for 50 minutes | “Uncertain” shown; level uses the last data and the GPS |
| 6 | Phone offline for 2 hours, then reconnects | Estimate keeps moving; on reconnect the status corrects with no duplicate alerts |
| 7 | GPS point jumps 40 km | Point rejected; position unchanged |
| 8 | Four-train trip, second connection missed | Later trains marked “depends on plan B” |
| 9 | PNR added while already on the train | Tracking starts from the current position |
| 10 | Train 2 leaves from another station in the same city | Longer transfer time and a note |
| 11 | Train cancelled | Red at once, options shown |
| 12 | Trip crosses midnight | Dates and the decide-by time are correct |
| 13 | Shared position: three phones, one bad point | Bad point dropped; position from the other two |
| 14 | WhatsApp: linked number asks “status?” | One line, one link, no personal details |

**Layers of tests**

- **Risk engine:** unit tests for every level boundary, plus property tests that throw thousands of random delays at it and check that it never crashes, never skips a level when alerting, and never alerts twice for one change.
- **Server:** each Lambda tested against LocalStack with recorded API responses, including errors and empty replies.
- **Web app:** Playwright runs scenarios 1 to 12 on a phone-sized screen, offline cases included.
- **Everything:** the full simulator run before each deploy. A red scenario blocks the deploy.

**What still cannot be tested here:** real GPS inside a moving coach, real network drop patterns, and the train API’s behaviour on a busy foggy night. The writeup says so, and the app shows its data source on screen so a wrong reading is visible.

## Risks and open decisions

The largest risk is live train data, and replay mode removes it from the demo. The others are scope and rules.

| Risk | Effect | Answer |
| --- | --- | --- |
| Unofficial train APIs fail or rate limit | No live status | Replay mode is the default for the demo; live mode is a bonus |
| Recovery features crowd out the alert | A weak core, which judges mark down | Friday 10 PM gate; cut order in the scope section |
| Booking inside the app is expected | Not possible without partner agreements | Hand-off links now, stated plainly in the writeup |
| SMS to Indian numbers | High cost and a random sender ID without DLT registration | Push and email are the main channels |
| iPhone push needs a home-screen install | Missed alerts | Onboarding prompts for it; email is the backup |
| Refund and booking rules change | Wrong advice to a passenger | Each rule in the app links to its source and carries a “check on IRCTC” note |
| Claude access on Bedrock not enabled in time | Agent blocked | Anthropic API as fallback, tested on day one |
| A teammate is not a verified student | Disqualification | Verify tonight |

**Added with offline mode and multi-train trips:** these raise the build load for three days. The cached timetable, estimates and the journey timeline are cheap. GPS route matching is the costly part and is second in the cut order. The demo replays recorded GPS points, since the video cannot be filmed on a moving train, and the writeup says so.

**Added with WhatsApp and maps:** the scope is now larger than a small team can finish in three days at full depth. The plan holds only if each addition is built as its thinnest working version: WhatsApp answers Status and Options with a link, and the map shows one route. Proactive WhatsApp alerts are not possible this weekend, because templates need approval and a business account. Phone numbers are personal data, so the app stores them only after the passenger messages first and deletes them on “STOP”.

**Decisions needed tonight**

- [ ] Team size and who holds each of the three roles
- [ ] The three demo junctions and the one demo journey (suggested: New Delhi to Lucknow to Darbhanga)
- [ ] Claude through Bedrock or the Anthropic API
- [ ] Which train status API to test first
- [ ] Product name on screen: Fog Mode, or a name of the team’s own

**Not checked for this doc**

- The exact rules for linking two PNRs on IRCTC (allowed gap between trains, same-account requirement).
- Current retiring room prices and minimum hours at the demo junctions; sources differ on the minimum stay.
- Telecom rules for automated calls to hotels.
- Typical commission that booking sites charge Indian hotels.

## Sources

- [Winter Hacks page](https://www.wemakedevs.org/aws/winter) and [rules](https://www.wemakedevs.org/aws/winter/rules): judging criteria, submission, eligibility, tool list
- [Environmental Hacks recap](https://www.wemakedevs.org/blogs/environmental-hacks-recap-what-india-built-for-the-planet): what earlier winners built
- [ConfirmTkt help: TDR reasons](https://confirmtkthelp.freshdesk.com/support/solutions/articles/44002559204-trains-tdr-ticket-deposit-receipt-): missed-connection refund conditions
- [erail: retiring rooms](https://erail.in/info/foreign-tourist-stay-at-station): PNR requirement and stay length
- [easemytrip: Tatkal guide](https://www.easemytrip.com/blog/tatkal-ticket-booking-guide) and [Current Booking report](https://bhatkallys.com/news/read/indian-railways-allows-ticket-booking-ti): booking windows
- [ixigo: chart preparation rules](https://www.ixigo.com/travel-stories?p=1186016)
- [AWS: SMS routes for India](https://docs.aws.amazon.com/sms-voice/latest/userguide/registrations-sms-senderid-india-routes.html)
- [Travelpayouts: Booking.com programme](https://www.travelpayouts.com/en/offers/bookingcom-affiliate-program), [vCommission: MakeMyTrip](https://www.vcommission.com/blog/publishers/how-to-scale-travel-affiliate-revenue-with-makemytrip-offers/), [EarnKaro: MakeMyTrip](https://earnkaro.com/blog/earn-money-by-becoming-a-makemytrip-affiliate/): affiliate rates

* [Meta: WhatsApp Business Platform pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing) and [Wati: test number guide](https://www.wati.io/en/blog/test-whatsapp-message-sends-safely/): the 24-hour window and test recipients
* [AWS blog: WhatsApp with End User Messaging Social](https://aws.amazon.com/blogs/messaging-and-targeting/send-whatsapp-business-messages-with-aws-end-user-messaging-social/)
* [OpenFreeMap quick start](https://openfreemap.org/quick_start/) and [datameet/railways](https://github.com/datameet/railways): maps and station data

Booking, refund and affiliate details come from search results read on Dec 17, 2026, mostly third-party pages rather than IRCTC itself. Confirm each on the official site before it goes into the app.
