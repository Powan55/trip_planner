# Architecture

Trip Planner is a static web app that has to keep working on a phone with no signal, and still let
several people edit the same plan. Most of the design follows from that. This page is the short
version; [DECISIONS.md](DECISIONS.md) has the reasoning, one numbered entry per decision.

```mermaid
flowchart LR
  subgraph device["Phone or laptop"]
    ui["React UI"] --> store["Domain stores<br/>itinerary, expenses, budget,<br/>documents, places"]
    store --> gw["Storage gateway"]
    gw --> ls[("localStorage")]
    ui --> photos[("IndexedDB<br/>photos")]
    store --> outbox["Outbox"]
    listen["Snapshot listener<br/>+ merge"] --> gw
    sw["Service worker"] --> cache[("Cache Storage<br/>pages, code, fonts")]
  end
  pages["GitHub Pages<br/>static export"] --> sw
  outbox -- "transaction:<br/>read, merge, write" --> fs[("Firestore<br/>+ security rules")]
  fs --> listen
  ui -. "optional" .-> worker["Cloudflare Worker<br/>AI concierge"]
  ui --> apis["Weather, exchange rates,<br/>city search, map tiles"]
```

There is no app server. The browser talks to Firestore directly, so the security rules are the
only thing deciding who can read or write a trip.

## Code layout

Everything is under `trip/`.

| Path | What it holds |
|---|---|
| `core/` | Domain logic: dates, money, sync, storage, backup |
| `core/ports.ts` | The interfaces `core/` needs from outside: a clock, storage, sync |
| `lib/` | Adapters for those interfaces, plus Firestore, weather and content |
| `hooks/` | One store per domain; every edit goes through its `commit()` |
| `components/`, `app/` | UI and routes |
| `e2e/` | Playwright specs |

The merge code reads no clock and touches no browser API: time is passed in. That is what lets the
tests run it over random edits.

## A change, from tap to other phones

1. The store saves the new state on the device. The screen never waits for the network.
2. The outbox records which chunk changed (one day of the itinerary, one country's expenses) before
   anything is sent. If that record can't be written, the edit is rolled back rather than left
   where a reload would lose it.
3. A Firestore transaction reads the current remote chunk, merges the local one into it and writes
   the result. If someone else wrote in between, Firestore runs it again.
4. On success the chunk is cleared, but only if nothing newer was queued in the meantime. On
   failure it stays queued and is retried with backoff, when the phone comes back online, and on
   the next start. A write the rules refuse is not retried until the app is reloaded.
5. Other devices receive the snapshot and merge it into what they have. On the first one after a
   start, the server's copy decides which items exist, except on days with unsent edits.

The outbox stores which chunks changed, not a list of operations. A retry sends the chunk as it is
now, so adding something offline and then undoing it sends only the final state, and sending the
same chunk twice has no effect.

Code: [`core/sync/outbox.ts`](trip/core/sync/outbox.ts),
[`lib/itinerary-remote.ts`](trip/lib/itinerary-remote.ts).

## How edits merge

Phone clocks disagree, so "latest wins" can't rely on them alone. Each row carries a
[hybrid logical clock](https://cse.buffalo.edu/tech-reports/2014-04.pdf) stamp: wall time, a
counter, then the editor's name as a tie-break. An edit to a row always sorts after the version it
was made from, even if the editing phone's clock is behind.

- **Different items** on the same day both survive. Rows are matched by id.
- **Different fields** of one itinerary item usually both survive. Title, time, duration, notes,
  location, end date and booking each have their own stamp, so one person can move a dinner while
  another adds a note to it. Ticking an item off and dragging it are tracked separately too. The
  rest, such as category and map pin, follow the later edit to the item.
- **The same field** goes to the higher stamp. The losing itinerary value is usually kept on the
  device that wrote it, where it can be restored.
- **Deletes** leave a marker for a year, so an old copy on a phone that was offline for months can't
  bring the item back. An edit made after the delete does.

In CRDT terms this is close to a map of last-writer-wins registers keyed by id. Merging two copies
gives the same items whichever side comes first, and merging again changes nothing. The order
updates arrive in doesn't matter either, even when an item is deleted and brought back: a test plays
1,000 random histories on four devices and compares every merge order.

Known limits:

- Old versions of the app leave out some or all of the per-field stamps. If one of them edited an
  item, then with three or more concurrent edits the arrival order can still matter for it.
- Two people editing the same note at once is still one winner. Merging the text itself would need
  a sequence CRDT, which wasn't worth it for a group of friends.
- The losing value may not be kept when the edit was made offline and first sent after a restart.
- A phone whose clock runs hours fast can win against a concurrent edit it should have lost to.
- Photos stay on the device that took them. Syncing them would need Firebase's paid plan.

Code: [`core/sync/merge-items.ts`](trip/core/sync/merge-items.ts),
[`core/sync/hlc.ts`](trip/core/sync/hlc.ts).

## Offline

`trip/scripts/gen-sw.mjs` runs after the build, works out which files each route needs, and writes
the service worker with that list.

- Installing is all or nothing, so a dropped connection can't leave half a version behind.
- Files whose hash hasn't changed are copied from the previous version instead of downloaded.
- A new version waits until the user accepts the update. It never reloads the page mid-edit.
- CI fails if the offline download grows past its byte budget (about 2.1 MB gzipped today).
- The map engine, about 1 MB before compression, is left out of that download and cached the first
  time the map opens. The map is the one screen not promised offline.

## Access rules and how they are tested

`firestore.rules` serves the current site. `firestore.next.rules` is the set for the next release: a
trip is open only to the accounts on its member list. Both run in CI against the real rules engine
in the Firestore emulator.

A test that expects "denied" can pass for the wrong reason, for example a typo in the path. So each
refusal in the new set that names a guard is run a second time with that guard removed, and must
then succeed. If it is still refused, the test wasn't testing that guard and the run fails. All 275
of these currently flip. Refusals that name no guard are checked once. The current rules use the same
idea on a smaller scale.

Code: [`scripts/rules-next-check.mjs`](scripts/rules-next-check.mjs),
[`scripts/rules-check.mjs`](scripts/rules-check.mjs).

## Checks and releases

A pull request into `dev` runs types, lint, unit tests, the build, both rule sets and the browser
suite. The unit tests run twice, the second time with the clock moved 60 days ahead, because date
bugs in a trip planner tend to show up only when the date arrives. Screenshot comparisons run too,
but are advisory until the redesign settles.

`main` is what is live. Merging to it requires a new version number and a release note, reruns
the checks except the browser suites and the clock-shifted unit run, deploys to GitHub Pages and tags
the release. The full process is in [CONTRIBUTING.md](CONTRIBUTING.md).

## Why there are no ads or subscriptions

The app runs on free tiers. The weather and city search come from
[Open-Meteo](https://open-meteo.com/en/terms), whose free service is for non-commercial use, and it
counts sites with ads or subscriptions as commercial. Its terms do allow donations, but the app
costs nothing to run, so it doesn't ask for any.

## Decisions worth reading

Search for the number in the file.

| Decision | Question it answers |
|---|---|
| D-150 in [DECISIONS-older.md](DECISIONS-older.md) | Why does the outbox store changed chunks and not operations? |
| D-705 in [DECISIONS.md](DECISIONS.md) | How do two edits to one item both survive? |
| D-795 in [DECISIONS.md](DECISIONS.md) | How does an app update avoid downloading everything again? |
| D-905 in [DECISIONS.md](DECISIONS.md) | Why does a country hold money but no dates? |
| D-906 in [DECISIONS.md](DECISIONS.md) | What day is it when the trip crosses time zones? |
| D-912 in [DECISIONS.md](DECISIONS.md) | Who can open a trip? |
