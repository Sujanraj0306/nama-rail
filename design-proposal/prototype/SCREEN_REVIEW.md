# Screen review and QA

## Screen inventory

The seven audited production route surfaces are represented as follows:

| Production surface | Prototype entry | Review coverage |
| --- | --- | --- |
| Home | Home | Ticket add, train search, demo journey, saved journey |
| My Trips | My Trips | Upcoming, past, shared, loading/empty states, ownership, remove vs delete |
| Live Journey | Live Journey | Journey status, route/map, alerts, weather/risk distinction, transfer estimates, offline, GPS, screen-on, calls, family share, calendar, train review |
| Family read-only Journey | Family view | Read-only status and sample-data disclosure |
| Recovery | Recovery; Stay & Hotels | Continue, return, stay, refund/TDR, deadline, sample availability and listing disclosures |
| Login | Sign in | Guest path, fictional contact fields, OTP preview |
| Privacy | Privacy | Trip data, optional location/sharing, notifications, provider categories, account controls |

Additional navigation entries expose embedded or supporting flows without claiming they are production routes:

1. Ticket entry — paste, photo/PDF, train details; retained/cleared PNR, duplicate, multi-ticket and upload errors.
2. Train search — station suggestions and no-results, class semantics, passenger bounds, date, swap.
3. Search results — direct and one-change options, freshness, departed/uncertain availability, stale timetable warning.
4. Account menu — guest/signed-in affordances, language, notifications, keep-screen-on, move trips, sign-out and delete confirmations.
5. Dialogs & supporting states — onboarding, loading/error/empty, alerts, offline/GPS, station picker, notification, deletion and booking handoff previews.

## Screenshot and privacy mapping

- Home source: 850 x 2860. The PNR shown in the supplied image is masked; no login screenshot or contact detail is included.
- Live Journey source: 739 x 1600 and labelled demo/sample data.
- Recovery options source: 556 x 1280 and labelled demo/sample data.
- Stay & Hotels source: 141 x 1024.
- Login source: 539 x 1280. The reference is reconstructed with fictional placeholders.
- Search results, My Trips, Account, Privacy, and supporting states: no standalone source capture was supplied; panels are marked audit-based.
- Continue and Refund source captures are omitted because they reveal trip-specific train and route details.
- Prototype-only sample labels clarify that train availability, prices, hotels, and actions are illustrative and do not connect to services.

## QA status

- Inline JavaScript syntax: pass after correction of a malformed newline between branches.
- Navigation inventory: all 13 navigation entries map to a screen element.
- Asset inventory: included image references are checked against the `reference/` assets.
- Responsive layout: verified at a 390 px mobile viewport; the page has no horizontal body overflow and the preview frame fits inside the viewport. Desktop layout was visually inspected.
- Prototype behavior: navigation, tab/pane toggles, local dialogs, recovery tabs, passenger bounds, and sample disclosures were reviewed. The preview makes no network requests.
- Browser console: not independently certified clean in this environment; Edge emitted environment-level registry/encryption warnings during its headless run.
- Live website and deployment: not yet verified. Netlify connection and GitHub write permission for a preview branch are prerequisites.
