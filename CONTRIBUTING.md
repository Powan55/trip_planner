# Contributing

Two people work here. This file is the agreement between them. If something in
it stops matching reality, change the file in the same pull request that made it
wrong.

## Branches

| Branch | What it is |
|---|---|
| `lax` | One working branch. Force-push it, rebase it, break it. Nobody else builds on it. |
| `uttam` | The other working branch. Same freedom. |
| `dev` | Where the two meet. Everything is tested here together before it can ship. It is **not** the repository's default branch, so check the base before you open a pull request — GitHub will offer you `main`. |
| `main` | What is live at https://powan55.github.io/trip_planner/. Every push to it deploys. |

## The flow

```
lax  ─┐
      ├─►  dev  ─►  main   (deploys)
uttam ─┘
```

1. Work on your own branch. Push whenever, as often as you like.
2. Open a pull request into `dev` when the change is ready for the other person's
   code to meet it. CI has to be green.
3. When `dev` is in a state worth shipping, bump the version and write the release
   note **on `dev`** (see "Versions and deploys"), then open a pull request from
   `dev` into `main`. That one needs a review from the other person, the full suite
   green, and the release gate green. Until 8.0.0 this step is on hold and `main` only
   takes hotfixes (see "Recovering from a bad deploy" and D-904).
4. Merging into `main` runs Checks and the release gate once more against the commit
   that ships, then deploys automatically. There is nothing else for you to run.

Never push straight to `main`. It is live, and there is no staging site between
you and the people using it. If someone does it anyway the deploy still runs
Checks first and refuses to publish a red tree. That is a backstop. Do not read
it as permission.

There is no manual deploy button. It used to exist and it ran the *chosen branch's*
copy of the workflow, which meant any branch left behind at an unshipped version
could publish itself over the live site. If a deploy fails for a reason you have
since fixed elsewhere, use **Re-run all jobs** on that run — it replays the same
workflow at the same commit, which is the only thing the button was good for.

Start every new piece of work from an up-to-date `dev`:

```
git switch dev && git pull
git switch lax && git merge dev
```

## What CI runs

Six checks, in `.github/workflows/ci.yml`: Checks, Firestore rules, E2E, WebKit,
Visual regression and Release gate. E2E shows up as three shards and one result.

**Checks** (about 5 minutes) runs on every push to any branch except `main`, on
every pull request into `dev` or `main`, and again on the push to `main` that
deploys:

- repository hygiene (see below)
- `node scripts/contrast-tokens.mjs` (design-token contrast against the pinned palette)
- `node scripts/motion-loops.mjs` (ambient-loop floor: no sub-6s loop outside the allowlist, and every loop needs a reduced-motion stop)
- `npx tsc --noEmit`
- `npm run lint`
- `npm test` (Vitest)
- `npm run build`

**Firestore rules** (3-5 minutes) runs on the same triggers as Checks, and
on nothing conditional — it must not be skippable, because the deploy publishes
`firestore.rules`. It runs `scripts/rules-check.mjs` against the real rules
engine in a local emulator. No credentials: the emulator is aimed at a fake
project id, so it cannot touch the live one.

**E2E** (about 10 minutes) runs on pull requests only, after Checks passes, in
three parallel shards. Each runs `npm run build`, then its third of the behavioural
Playwright suite against the built static export, grep-excluding the visual specs.
The required check, `E2E (behavioural · visual advisory)`, passes only when all
three shards do.

**WebKit** (Safari engine) is its own job, gated on Checks and pull requests only,
the same as E2E.

**Visual regression** is its own job, gated on Checks and pull requests. It runs on
`windows-latest` because the committed screenshot baselines are Windows-canonical
(`-win32`), which makes this a real pixel compare instead of a guaranteed miss on a
Linux runner. On a pull request into `dev` a difference is only a warning: the check
stays green, so look at the run. On a pull request into `main` it fails the check. The
report and any diff are uploaded as an artifact either way. On push to `dev` the same job
goes red on a difference, under its own context name (`Visual drift on dev (advisory)`),
so drift shows without blocking anything.

**Release gate** (seconds) runs on a pull request into `main` only, and again on the
push to `main` that deploys. It needs no dependencies, so it answers before anything
is installed. It fails if:

- `trip/package.json`'s version already carries a `v<version>` tag, meaning it has
  been deployed before
- the version is not above the newest `v*` tag
- `trip/docs/RELEASES.md` has no `## v<version> ` entry
- the preamble at the top of `trip/docs/RELEASES.md` does not name the newest
  deployed tag
- the pull request came from a branch other than `dev`

The version, entry and preamble are the steps you take before shipping. See
"Versions and deploys".

Pushing to your own branch gives you the fast half. The full suite runs when you
open the pull request, which is where it matters. Expect to wait.

`.github/workflows/deploy.yml` calls that same Checks workflow and will not build
or deploy until it is green, so nothing reaches the live site without passing it.
One consequence worth knowing before you need it: a red check now blocks every
deploy, including a fix you are in a hurry to ship. There is deliberately no
bypass. The way out is to revert, or to fix the check.

The deploy run also publishes `firestore.rules` to Firebase, between the build
and the Pages deploy, so the rules and the client that expects them ship
together. It is inert until the owner sets the service-account secret; without
it the job warns and publishes nothing. See "Firestore rules" below.

E2E stays on the pull request. When the deploy came from a merged pull request
that is just economy, because the browser suite already ran against the merge
result and repeating it would add thirteen minutes for the same answer. A direct
push to `main` is the case that is *not* covered, because no pull request ever
ran it. Which is the older reason not to do it.

## Firestore rules

`firestore.rules` at the repo root is the source of truth for database access, and the release
publishes it from the same tree it builds.

Until the `FIREBASE_SERVICE_ACCOUNT` secret is set, that publish step does nothing and the live
ruleset is whatever was last deployed by hand, which may be older than the file here. Do not
read `git show v<version>:firestore.rules` as the live rules until then.

Once the secret is set, the Firebase console is read-only for rules. The publish is
unconditional, so a rule edited in the console is reverted by the next release without warning.
If you ever hotfix there, land the same change in this repo straight after.

The `rules-check` job runs `scripts/rules-check.mjs` against the real rules engine in a local
emulator. Run it yourself from the repo root (needs Java 21, the `firebase` CLI, and `npm ci` in
`trip/` first, since the harness loads the SDK from `trip/node_modules`):

```bash
firebase emulators:exec --only firestore,auth --project demo-rules "node scripts/rules-check.mjs"
```

It runs phases 0 to 15. Five of them are negative controls that remove a guard and are expected
to show failures in their own output; the script accounts for that. Trust its verdict over the
CLI's exit code: `emulators:exec` has exited 2 after a green run while shutting down, which is why
CI reads the harness's own exit code from a sentinel file. The auth emulator is required too,
because the rules have an auth floor; with `--only firestore` it fails in phase 0.

Break-glass, when the rules have to move and the workflow cannot do it:

```bash
firebase deploy --only firestore:rules
```

That is the command the release runs, against the project in `.firebaserc`. After any rules
deploy, check live that trip enumeration is still denied: a plain
`getDocs(collection('trips'))` must fail with permission-denied.

## Repository hygiene

`trip/scripts/marker-check.mjs` runs first in CI, before anything is installed,
so a problem fails in twenty seconds rather than after a three-minute install.

It fails the build on:

- internal planning vocabulary carried over from private notes
- personal contact details
- internal debt-register ids
- paths under a directory the root `.gitignore` keeps out of this repo
- links to documents that do not exist in this repo

Run it yourself any time:

```
cd trip && npm run marker-check
cd trip && node scripts/marker-check.mjs --self-test   # checks the patterns themselves
```

If it flags something that is genuinely fine, add a narrow pattern to
`ALLOWED_LINES` in that file with a comment explaining why. Do not widen it just
to get to green — the point of the check is that it is annoying.

The self-test is what stops the check quietly shrinking: every rule needs a line
it must still catch, and the two lists are asserted equal. Adding a rule without
its case, or deleting a rule, fails the self-test.

## Never commit

- `trip/e2e/fixtures/live-v5-vault/live-dump.json` — a real capture from a real
  browser profile: live flights, hotels, traveller names. It is gitignored. The
  acceptance spec that uses it skips itself when the file is absent, which is why
  CI is green without it. **Do not replace it with a made-up file to "fix" the
  skip.** The only reason that fixture is worth anything is that it contains
  bytes nobody would think to invent.
- `trip/.env.local` — local keys.
- Anything listed in the root `.gitignore` under internal planning files.

## Commits

`<area>: <what it does, in the imperative>` is the aim, but it is not enforced
and `git log` shows it holding for only about half of real commits — a bare
imperative subject with no area prefix is just as common:

```
map: keep the day filter when a pin is reopened
docs: correct the storage-key table
fix what review found in the print work
```

Lower case after the colon (when there is one), no trailing full stop. If the
commit closes or relates to an issue, the number goes in trailing parentheses,
not inline in the sentence: `fix: don't treat install-hint swipe-away as
permanent dismissal (#249)`. Explain the *why* in the body if it is not
obvious from the diff.

## Closing issues

Use a closing keyword in the **pull request** body — `Closes #212`, or
`Closes: #212, #213 and #214` for a batch. A bare `#212` links the issue but does
not close it, which is deliberate: a pull request body routinely cites an issue as
context rather than as work done, and a bare-number rule would close the ones you
only mentioned.

GitHub's own linking only fires on the default branch, which is `main`, so it never
fires for the pull requests you actually open. `.github/workflows/close-on-dev.yml`
does it instead, on merge into `dev`.

Closed there means merged, **not** shipped — nothing is live until `dev` merges to
`main` and the deploy runs. The workflow says so in a comment on every issue it
closes, because with no rollback available a closed issue must never be mistaken
for one that is in production.

## Versions and deploys

Every deploy must carry a version nobody has shipped before, and every deploy must
say what it changed. Both are checked, by `scripts/release-gate.mjs` — on the pull
request into `main`, and again on the push that deploys.

So before opening the pull request from `dev` into `main`, on `dev`:

1. Bump `version` in `trip/package.json`.
2. Add an entry at the top of `trip/docs/RELEASES.md` headed `## v<version> `,
   saying what changed.
3. Point the preamble at the newest deployed tag. The top of `trip/docs/RELEASES.md`
   must read ``The newest live app is `v<tag>` `` with `<tag>` the newest `v*` tag
   (`git tag --sort=-v:refname | head -1`). The version you are shipping is not live
   yet, so it does not go there.

Patch for a fix, minor for a feature. The version must also go *up*: the check refuses
anything that is not strictly above the newest `v*` tag, so even a revert bumps forward
rather than restoring an older number. And the entry may not say the release is held — a
heading carrying `NOT DEPLOYED`, `NOT SHIPPED` or `⛔` refuses the deploy, which is how you
park a built-but-unshipped version without it sliding into `main`.

After a successful deploy the workflow pushes the matching `v<version>` tag itself — and
only then, which is why a deploy that failed can be re-run on the same version. It then
publishes a GitHub Release on that tag, with the matching `trip/docs/RELEASES.md` entry as the notes
verbatim — one file to write, not a changelog kept in sync with a second one.

Then bring `main` back into `dev`. The release merge leaves a commit on `main` that
`dev` does not have, so the next release pull request would pick up a conflict. Branch
from `dev`, run `git merge origin/main`, and open a pull request into `dev`. `dev` is
protected, so this goes through a pull request too.

What changed here is *when* you find out. The version check used to run only on the
push to `main`, so a pull request could go green, merge into the live branch, and
only then refuse to deploy — leaving `main` ahead of the site with the fastest fix
being the direct push you are not allowed to make.

You can run the same check yourself, from the repository root:

```
node scripts/release-gate.mjs
```

### Recovering from a bad deploy

There is no rollback. The site is a static export on Pages, so there is no
artifact to revert to, and reverting the merge commit on `main` does not undo
a bad deploy by itself — the version check above refuses anything not
strictly above the newest tag, so the gate refuses the downgrade and Pages
keeps serving the bad bytes. Recovery is always forward, a new
higher-numbered release, never a restore.

Until 8.0.0, `dev` holds work that is not for the current site (D-904), so a fix or a
revert goes out as a hotfix:

1. Branch from `main`: `git checkout -b hotfix-<thing> origin/main`. Never from `dev`.
2. Make the smallest change that can ship: the fix, the patch bump in `trip/package.json`,
   and an entry at the top of `trip/docs/RELEASES.md`, nothing else.
3. Open a pull request into `main` with `hotfix` in the title. `Ready for main` is red
   because the branch is not `dev`. Every other check has to be green, then the owner
   merges over that one.
4. Wait for the deploy to finish, about twenty minutes end to end.
5. Open a pull request from the same branch into `dev` and merge it with a merge commit.
   On a conflict keep `dev`'s code, re-apply the fix by hand, and keep the higher version
   and both release entries.

When the deploy run goes red, in this order:

1. Re-run the failed job. Most failures are a flaky runner or a transient API error.
2. If it fails the same way twice and the cause is not the code (a stuck required check,
   say), an admin merge is the last resort. Only the owner decides that.
3. Anything else is a forward fix, as above. Never revert on `main`.

After each deploy the `smoke` job polls the live site until `sw.js` matches the build, then
checks the home page, the manifest and the Worker's CORS preflight. A red `smoke` does not
undo the deploy. It means go and look. The only alert is GitHub's failure email to whoever
merged, so check the run yourself after every freeze-window release.

Rehearse the break-glass order once before the freeze (re-run a failed job, then the admin
merge path, then a forward fix), so nobody meets it for the first time on the road. The
`rules-check` job caches the Firestore emulator jars, but a cold cache (first run after
a `firebase-tools` bump) still downloads them, so a network blip there can block a release.

### Before the trip

Phones only pick up a new release when the service worker updates, and that can take
a couple of open-and-close cycles. So near departure:

- Freeze two weeks before departure. The last feature release goes out at least three weeks
  before departure, so every phone has had time to update.
- Inside the freeze, patches only. Pause Dependabot, and take no Playwright, Next, Firebase
  or runner-image bumps.
- No `firestore.rules` or Worker deploys in the window unless probed with real headers
  first. Leave `FIREBASE_SERVICE_ACCOUNT` deliberately set or unset, not half-changed.
- Every release PR in the freeze gets the other person's approval; no `--admin` merges.
- At trip start, write down the `main` sha and the live version.
- Ship one trivial patch as a dry run. Confirm the update toast shows on two real phones
  and write down how long it took to reach them.
- The `smoke` job must already be on `main` before the freeze starts.

Owner checklist, repo settings that are not turned on yet:

- [ ] Dismiss stale pull request approvals when new commits are pushed.

## Where to look

| Where | For |
|---|---|
| `DECISIONS.md` | Every constraint that still binds, and why. **Read the relevant entry before changing an architectural decision** — most of them have a reason that is not obvious from the code. |
| `trip/app/globals.css` and `trip/tailwind.config.ts` | Colours, type, spacing, motion. The live token contract. Read before touching UI. |
| `trip/core/storage/gateway.ts` | The storage-key registry: every persisted key, its on-disk name and its shape. |
| `trip/docs/time-model-blueprint.md` | Dates, timezones, the trip clock. The easiest place to be subtly wrong. |
| `trip/docs/test-ids.md` | The `data-testid` contract the E2E specs are written against. Needed to write or fix any spec. |
| `trip/docs/sync-everywhere-blueprint.md` | Cross-device sync via Firestore. |
| `trip/docs/photo-storage-blueprint.md` | Photos and IndexedDB. |
| `trip/docs/ci-flake-policy.md` | Read before blaming a red run on flake. |
| `trip/docs/RELEASES.md` | What shipped, when. |

The blueprints record a design at the moment it was built, so where one disagrees with the
code the code wins. One known drift: section 3.3 of `trip/docs/sync-everywhere-blueprint.md`
still declares four sync domains, and `trip/core/sync/outbox.ts` has five — `places` was added
after the blueprint was written.

## Running it locally

```
cd trip
npm ci --legacy-peer-deps
npm run dev
```

The flag is required: a few dependencies still declare React 18 peers against React 19.

Tests:

```
npm test                                  # unit, fast
npm run build:e2e && npm run test:e2e     # browser suite; the build must come first
```

`build:e2e`, not `build`. It is `build` with `NEXT_PUBLIC_CONCIERGE_URL` set to the same
non-resolving origin CI uses, and without it five specs skip themselves locally while
running for real in CI — the worst kind of green. It is written as a `node -e` wrapper
rather than an inline `VAR=value` prefix because npm runs scripts through `cmd.exe` on
Windows, where that prefix is a syntax error (same constraint `analyze` works around).

Unit tests today live in `trip/lib/__tests__/` whatever they cover, with a handful of
component tests in `trip/components/__tests__/`. That is history, not a rule: until #264 the
vitest `include` glob only reached those two directories, so a test written anywhere else ran
nowhere and passed CI by being absent. The glob now covers `app`, `components`, `core`, `hooks`
and `lib` at any depth, so a new test belongs next to what it covers. `scripts/` is still
outside it — put tests for build tooling in `lib/__tests__/`, as the existing ones are.

The Playwright config serves the static export from `out/` rather than the dev
server, because that is the artifact that actually deploys. It does not build for
you, so `npm run build:e2e` first or every spec fails at startup.

## The app itself

Next.js static export. Nothing of ours serves it. Data is written to the browser
(`localStorage`, plus IndexedDB for photo bytes) and, when the build carries a
Firebase web config, mirrored to Firestore under the trip's id. `firestore.rules`
lives in this repo and is the whole access model. Everything in it sits behind
`request.auth != null`. The app starts with an anonymous Firebase session, so
there is always a uid, and the sign-in screen upgrades it to a username and
password account by linking, so the uid already in trip rosters carries over.
Above that floor a trip is in one of two
modes. If its trip document carries a `members` map, only a uid in that map can
reach the trip's *content*; an owner may remove members, change roles and delete
the trip, while a plain member has full content read and write and may add
another member — add-only, so a member can never remove or re-role an existing
entry. Two carve-outs sit deliberately outside that gate, for two different
reasons. Any signed-in user can read and write `profile/**`, because the
front-door check reads an account's identity to validate a pasted User Token,
and it has to be able to do that before any membership exists — if that read
could come back denied, token validation would go quietly vacuous instead of
loudly broken. And any signed-in user can read `meta/**`, so that someone
opening an invite link can see which trip they are being asked to join before
anyone has added them. If the document carries no `members` map, the older capability model
still applies: any signed-in holder of the trip id can read and write it. That
second mode is what keeps trips made before the members map working. Publishing
the rules is part of the release, though it stays inert until the owner sets the
service-account secret. Separately, every route sits behind the front-door wall in
`trip/components/token-gate.tsx`; there is no guest mode. There is one
Cloudflare Worker behind the AI concierge; it is deployed, and its source is not
in this repo.

Everything is on a free tier and must stay that way.
