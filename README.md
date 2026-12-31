# Trip Planner

A trip planner for groups that keeps working with no signal. Everyone edits the same itinerary,
budget and document checklist from their own phone; changes are saved on the device first and merged
when it is back online. It installs from the browser. It was built for a 32-day trip through Nepal
and Japan.

**Live app:** https://powan55.github.io/trip_planner/ (asks you to create a free account first)<br>
**Walkthrough:** https://powan55.github.io/trip-planner.html (no account needed)

<p>
  <img src="trip/public/images/landing/shot-1-day-planner.png" alt="Day planner" width="260">
  <img src="trip/public/images/landing/shot-2-expenses.png" alt="Expense log" width="260">
  <img src="trip/public/images/landing/shot-3-map.png" alt="Map" width="260">
</p>

## What is interesting here

- **Edits made offline by several people merge instead of overwriting each other.** Two people can
  change the time and the notes of the same item with no connection and both changes survive.
- **The access rules are tested by breaking them.** There is no app server, so Firestore's security
  rules are the only gate. For the next release's rules, CI repeats each refusal that names a
  guard with that guard removed, and fails if the request is still refused.
- **After the first visit, every page but the map opens with no connection.** A service worker
  generated at build time stores every page, and CI enforces a size limit on that download.
- **It costs nothing to run.** Every service is on a free tier.

[ARCHITECTURE.md](ARCHITECTURE.md) explains how each of these works, with a diagram and the known
limits.

## Features

- Trips across several cities, countries, currencies and time zones, planned day by day
- A travel mode for the day itself: what's next, where, and how to get there
- Shared budget and expenses with settle-up, a shared document checklist, and a packing list that
  stays on the device
- Map with saved places and the day's stops, on OpenFreeMap tiles
- Journal with photos, which stay on the device
- Invite links to share a trip, and a backup file to take it elsewhere
- Optional AI assistant that proposes changes to the plan and applies them only after you confirm
- Keyboard and screen-reader support, and `prefers-reduced-motion` honoured throughout

## Tech stack

- Next.js 16.3 (App Router, static export), React 19.3, TypeScript 6
- Tailwind CSS 3 with shadcn/ui on Radix UI, Framer Motion 12
- MapLibre GL 6, date-fns 4, Zod 4
- Firebase 12: Firestore for sync, Firebase Auth for accounts
- Vitest 5 and Playwright 1.63 for tests

## Testing

As of December 2026:

- About 4,800 unit tests (Vitest), run a second time with the clock 60 days ahead
- About 770 browser tests (Playwright) against the built site, with axe accessibility
  scans; short sets also run at iPhone sizes and in WebKit
- Both Firestore rule sets checked against the real rules engine in the emulator

All of them run on every pull request. Releases go through a version check, deploy from `main` and
are tagged automatically; [CONTRIBUTING.md](CONTRIBUTING.md) describes the process.

## Running locally

```bash
cd trip
npm ci
npm run dev                   # http://localhost:3000
npm test                      # unit tests
npm run build:e2e && npm run test:e2e   # browser suite; it serves out/, so build first
```

The service worker only registers in production builds. To try sync, copy
`trip/.env.local.example` to `trip/.env.local` and fill in a Firebase web config.

## Credits

Built by Laxmi Poudel ([Powan55](https://github.com/Powan55)).
Thanks to the [other contributors](https://github.com/Powan55/trip_planner/graphs/contributors).

Destination photos under `trip/public/images/` are from Wikimedia Commons under their own
licences, listed in the [image credits](trip/public/images/CREDITS.md). Map label glyphs in `trip/public/font/` are Noto Sans
under the SIL Open Font License 1.1. The app's typeface is Archivo, under the
[same licence](trip/public/OFL-Archivo.txt).

## License

Source code is MIT licensed, see [LICENSE](LICENSE). Images and fonts are not covered by it.
