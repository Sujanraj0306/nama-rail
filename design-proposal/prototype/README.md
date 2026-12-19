# Nama Rail redesign preview

Open `index.html` in a current browser. This is a standalone visual prototype with inline CSS and JavaScript; it does not require a build, API, account, server, or installed dependencies.

Use the screen navigation to review all 13 entries and their local interactions. Nothing submits a booking, account change, notification, station lookup, or trip action to a live service.

## Coverage

The audited application has seven route surfaces: Home, My Trips, Live Journey, Family read-only Journey, Recovery, Login, and Privacy. The prototype also exposes embedded Home flows, search results, Stay & Hotels, Account, and supporting states as separate review entries. These extra entries do not imply production routes.

## Source dimensions

| Screen | Supplied capture size | Ratio |
| --- | ---: | ---: |
| Home and embedded ticket/search flows | 850 x 2860 | 0.2972 |
| Live Journey | 739 x 1600 | 0.4619 |
| Recovery options | 556 x 1280 | 0.4344 |
| Stay and Hotels | 141 x 1024 | 0.1377 |
| Login | 539 x 1280 | 0.4211 |

Search results, My Trips, Account, Privacy, and supporting dialogs have no standalone source screenshot. Their reference panels are explicitly audit-based. The supplied Continue/Refund screenshots are withheld from this preview because they include trip-specific details; the recovery options capture is clearly marked sample data. The login contact screenshot is also excluded and its placeholder is fictional.

## Files

- `index.html`: the complete interactive prototype.
- `reference/`: source captures included for side-by-side visual review.
- `SCREEN_REVIEW.md`: screen inventory, source mapping, and QA status.

## Deployment configuration

For Netlify, use `design-proposal/prototype` as the base directory and `.` as the publish directory. `index.html` is the homepage. Connect only an approved preview branch; do not connect the production application's branch. A persistent public URL and automatic deployments require Netlify account connection and GitHub write access to the preview branch.
