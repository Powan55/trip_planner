/**
 * Checks firestore.next.rules against the Firestore rules engine in the local emulator.
 *
 *   firebase emulators:exec --only firestore --project demo-rules "node scripts/rules-next-check.mjs"
 *
 * Talks to the emulator over REST: no dependency, no credential, unsigned test tokens. The ruleset
 * is loaded through the emulator's securityRules endpoint, so firebase.json is not involved.
 *
 * Every refusal that names a guard is run again with that guard taken out of the ruleset, and must
 * then go through. A refusal that survives losing its guard is not testing it. Exit 0 = all held.
 */
import { readFileSync } from 'node:fs';
import { randomUUID as uuid } from 'node:crypto';

const PROJECT = 'demo-rules';
const HOST = `http://${process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080'}`;
const ROOT = `projects/${PROJECT}/databases/(default)/documents`;
const API = `${HOST}/v1/${ROOT}`;
const RULES = readFileSync(new URL('../firestore.next.rules', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const DAY_MS = 86_400_000;
const NOW = Symbol('server time');

// ---- emulator client ----

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (uid, email) => {
  const iat = Math.floor(Date.now() / 1000);
  const provider = email ? 'password' : 'anonymous';
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid,
    iat, exp: iat + 3600, auth_time: iat, ...(email ? { email } : {}),
    firebase: { sign_in_provider: provider, identities: {} },
  })}.`;
};
const newUid = () => `u${uuid().replaceAll('-', '')}`;
const account = () => { const uid = newUid(); return { uid, token: token(uid, `${uid}@example.test`) }; };
const anonymous = () => { const uid = newUid(); return { uid, token: token(uid) }; };
const signedOut = () => ({ uid: newUid(), token: null });
const ADMIN = { uid: 'admin', token: 'owner' }; // the emulator's rules bypass

const value = (x) => {
  if (x === null) return { nullValue: null };
  if (typeof x === 'string') return { stringValue: x };
  if (typeof x === 'number') return { integerValue: x };
  if (x instanceof Date) return { timestampValue: x.toISOString() };
  if (Array.isArray(x)) return { arrayValue: { values: x.map(value) } };
  return { mapValue: { fields: fields(x) } };
};
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, value(x)]));
const serverTimes = (data) => Object.keys(data).filter((k) => data[k] === NOW)
  .map((fieldPath) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' }));
const plain = (data) => Object.fromEntries(Object.entries(data).filter(([, x]) => x !== NOW));

const del = (path) => ({ delete: `${ROOT}/${path}` });
const set = (path, data) => ({
  update: { name: `${ROOT}/${path}`, fields: fields(plain(data)) }, updateTransforms: serverTimes(data),
});
/** Field-path update: keys may be dotted, `undefined` removes the field. */
const patch = (path, data) => {
  const nested = {};
  for (const [key, x] of Object.entries(plain(data))) {
    if (x === undefined) continue;
    const parts = key.split('.');
    const last = parts.pop();
    parts.reduce((o, p) => (o[p] ??= {}), nested)[last] = x;
  }
  return {
    update: { name: `${ROOT}/${path}`, fields: fields(nested) },
    updateMask: { fieldPaths: Object.keys(plain(data)) },
    updateTransforms: serverTimes(data),
  };
};

const call = (who, url, body) => fetch(url, {
  method: body ? 'POST' : 'GET',
  headers: { 'content-type': 'application/json', ...(who.token ? { authorization: `Bearer ${who.token}` } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
/** Only a permission refusal counts as DENIED. Any other failure is reported as itself. */
const verdict = async (res, absentIsAllowed) => {
  if (res.ok) return 'ALLOWED';
  const text = await res.text();
  if (res.status === 403 && text.includes('PERMISSION_DENIED')) return 'DENIED';
  if (res.status === 404 && absentIsAllowed) return 'ALLOWED';
  return `ERROR ${res.status} ${text.replace(/\s+/g, ' ').slice(0, 200)}`;
};
const read = async (who, path) => verdict(await call(who, `${API}/${path}`), true);
const query = async (who, parent, collectionId, extra = {}) => {
  const { allDescendants = false, ...rest } = extra;
  return verdict(await call(who, `${API}${parent ? `/${parent}` : ''}:runQuery`, {
    structuredQuery: { from: [{ collectionId, allDescendants }], ...rest },
  }));
};
/** One atomic batch. Contention is retried, as the client SDK does. */
const commit = async (who, ...writes) => {
  for (let attempt = 1; ; attempt++) {
    const res = await call(who, `${API}:commit`, { writes });
    if (res.status !== 409 || attempt === 8) return verdict(res);
    await new Promise((done) => { setTimeout(done, 20 * attempt); });
  }
};
const seed = async (...writes) => {
  const got = await commit(ADMIN, ...writes);
  if (got !== 'ALLOWED') throw new Error(`seeding failed: ${got}`);
};
const exists = async (path) => (await call(ADMIN, `${API}/${path}`)).ok;
const loadRules = async (content) => {
  const res = await fetch(`${HOST}/emulator/v1/projects/${PROJECT}:securityRules`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }),
  });
  if (!res.ok) throw new Error(`the ruleset does not compile: ${await res.text()}`);
};

// ---- fixtures and app-shaped writes ----

const DAY = '2030-05-01';
const day = { date: DAY, city: 'Lisbon', items: [] };
const info = { name: 'Portugal', updatedAt: 1, config: { start: DAY, end: DAY, vibe: 'city', currency: 'EUR', destinations: ['Lisbon'] } };
const invite = (by, age = 0) => ({ createdBy: by.uid, createdAt: new Date(Date.now() - age), tripName: 'Portugal' });
const tripDoc = (members, slot = '0') => ({ schemaVersion: 1, createdAt: new Date(), members, slot });

/** A fresh trip with an owner, a member and content, plus an outsider. Nothing is shared between checks. */
const world = async () => {
  const w = { own: account(), mem: account(), out: account(), T: uuid(), I: uuid() };
  w.trip = `trips/${w.T}`;
  w.members = { [w.own.uid]: 'owner', [w.mem.uid]: 'member' };
  await seed(
    set(w.trip, tripDoc(w.members)),
    set(`users/${w.own.uid}/slots/0`, { tripId: w.T }),
    set(`users/${w.own.uid}/profile/identity`, { version: 1, name: 'Ana' }),
    set(`${w.trip}/days/${DAY}`, day),
    set(`${w.trip}/meta/info`, info),
    set(`${w.trip}/people/${w.own.uid}`, { name: 'Ana' }),
    set(`${w.trip}/people/${w.mem.uid}`, { name: 'Ben' }),
    set(`${w.trip}/invites/${w.I}`, invite(w.own)),
  );
  return w;
};
const create = (who, id, slot, over = {}) => commit(who,
  set(`trips/${id}`, { schemaVersion: 1, createdAt: NOW, members: { [who.uid]: 'owner' }, slot, ...over }),
  set(`users/${who.uid}/slots/${slot}`, { tripId: id }));
const enter = (who, trip, inviteId, over = {}) => patch(trip, { [`members.${who.uid}`]: 'member', joinInvite: inviteId, ...over });
const redeem = (who, trip, inviteId, over = {}) => patch(`${trip}/invites/${inviteId}`, { redeemedBy: who.uid, redeemedAt: NOW, ...over });
const join = (who, trip, inviteId) => commit(who, enter(who, trip, inviteId), redeem(who, trip, inviteId));
const leave = (who, trip) => patch(trip, { [`members.${who.uid}`]: undefined });
const tombstone = (trip) => set(trip, { deletedAt: NOW });
const nameOf = (who, trip) => `${trip}/people/${who.uid}`;

// ---- registration ----

const checks = [];
const allow = (name, run) => checks.push({ name, run, want: 'ALLOWED' });
/** `guard`: [text, replacement] pairs that take the guard out. */
const deny = (name, run, ...guard) => checks.push({ name, run, want: 'DENIED', guard });
/** An ordered story. Its steps report through `is(name, got, want)`. */
const flows = [];
const flow = (name, run) => flows.push({ name, run });

const NO_MEMBER_TEST = ["return me() && role() in ['owner', 'member'];", 'return true;'];
const NO_OWNER_TEST = ["return me() && role() == 'owner';", 'return true;'];
const NO_TEXT_LIMIT = ["data.get(f, '').size() <= 120", 'true'];
const NO_TEXT_TYPE = ["data.get(f, '') is string && ", ''];
const NO_SELF_TEST = ['return me() && request.auth.uid == uid;', 'return true;'];
const NO_MINE_TEST = ['return me() && uid == request.auth.uid;', 'return true;'];
const NO_LIST_TEST = ['return owner() && listOk()\n', 'return owner()\n'];
const NO_ONLY_SELF = ["return after().diff(resource.data.members).affectedKeys() == [request.auth.uid].toSet();", 'return true;'];
const NO_USED_TEST = ["!('redeemedBy' in resource.data)\n            && ", ''];
const NO_USED_TEST_ON_JOIN = ["&& !('redeemedBy' in get(invitePath()).data)\n", '\n'];
const NO_REDEEM_TEST = ['&& getAfter(invitePath()).data.redeemedBy == request.auth.uid;', ';'];
const NO_EXPIRY = ["request.time < resource.data.createdAt + duration.value(7, 'd')", 'true'];
const NO_JOINED_TEST = ["&& getAfter(path()).data.members.get(request.auth.uid, '') == 'member'\n", '\n'];
const NO_TOKEN_TEST = ["&& getAfter(path()).data.get('joinInvite', '') == token;", ';'];
const OPEN_EVERYWHERE = ['    match /users/{uid} {\n', '    match /{any=**} { allow read, write: if me(); }\n    match /users/{uid} {\n'];
const OPEN_BY_DEFAULT = ['get(path()).data.members;', "get(path()).data.get('members', {request.auth.uid: 'owner'});"];

// ---- who gets in ----

const outsiders = { 'signed-out': signedOut, anonymous, 'another account': account };
for (const [label, make] of Object.entries(outsiders)) {
  const as = (run) => async () => run(await world(), make());
  const everywhere = {
    'reads the trip': [(w, x) => read(x, w.trip), NO_MEMBER_TEST],
    'reads a day': [(w, x) => read(x, `${w.trip}/days/${DAY}`), NO_MEMBER_TEST],
    'reads the trip name': [(w, x) => read(x, `${w.trip}/meta/info`), NO_MEMBER_TEST],
    'lists days': [(w, x) => query(x, w.trip, 'days'), NO_MEMBER_TEST],
    'deletes a day': [(w, x) => commit(x, del(`${w.trip}/days/${DAY}`)), NO_MEMBER_TEST],
    'writes a day': [(w, x) => commit(x, set(`${w.trip}/days/${DAY}`, day)), NO_MEMBER_TEST],
    'lists invites': [(w, x) => query(x, w.trip, 'invites'), NO_OWNER_TEST],
    'withdraws an invite': [(w, x) => commit(x, del(`${w.trip}/invites/${w.I}`)), NO_OWNER_TEST],
    'creates an invite': [(w, x) => commit(x, set(`${w.trip}/invites/${uuid()}`, { ...invite(w.own), createdAt: NOW })),
      NO_OWNER_TEST, ['&& inData().createdBy == request.auth.uid\n', '\n']],
    'edits the member list': [(w, x) => commit(x, patch(w.trip, { [`members.${x.uid}`]: 'member' })), NO_OWNER_TEST],
    'deletes the trip': [(w, x) => commit(x, tombstone(w.trip)), NO_OWNER_TEST],
    'reads a name': [(w, x) => read(x, nameOf(w.mem, w.trip)), NO_MEMBER_TEST],
    'lists names': [(w, x) => query(x, w.trip, 'people'), NO_MEMBER_TEST],
    'rewrites a name': [(w, x) => commit(x, set(nameOf(w.mem, w.trip), { name: 'x' })), NO_MEMBER_TEST, NO_MINE_TEST],
    'deletes a name': [(w, x) => commit(x, del(nameOf(w.mem, w.trip))), NO_OWNER_TEST],
    'reads a profile': [(w, x) => read(x, `users/${w.own.uid}/profile/identity`), NO_SELF_TEST],
    'lists a profile': [(w, x) => query(x, `users/${w.own.uid}`, 'profile'), NO_SELF_TEST],
    'deletes a profile': [(w, x) => commit(x, del(`users/${w.own.uid}/profile/identity`)), NO_SELF_TEST],
    'writes a profile': [(w, x) => commit(x, set(`users/${w.own.uid}/profile/prefs`, { version: 1 })), NO_SELF_TEST],
    'reads a slot': [(w, x) => read(x, `users/${w.own.uid}/slots/0`), NO_SELF_TEST],
    'lists slots': [(w, x) => query(x, `users/${w.own.uid}`, 'slots'), NO_SELF_TEST],
  };
  for (const [what, [run, ...guard]] of Object.entries(everywhere)) deny(`${label} ${what}`, as(run), ...guard);
  deny(`${label} lists every trip`, as((w, x) => query(x, '', 'trips')), ['allow get: if member();', 'allow get, list: if true;']);
  deny(`${label} looks for trips by member`, as((w, x) => query(x, '', 'trips', {
    where: { fieldFilter: { field: { fieldPath: `members.${w.own.uid}` }, op: 'EQUAL', value: value('owner') } },
  })), ['allow get: if member();', 'allow get, list: if true;']);
}
const NO_EMAIL_TEST = ["&& request.auth.token.get('email', '') != ''", ''];
deny('anonymous creates a trip', () => create(anonymous(), uuid(), '0'), NO_EMAIL_TEST);
deny('signed-out creates a trip', () => create(signedOut(), uuid(), '0'));
deny('anonymous writes its own profile', () => { const x = anonymous(); return commit(x, set(`users/${x.uid}/profile/prefs`, { version: 1 })); }, NO_EMAIL_TEST);
deny('anonymous on the member list reads a day', async () => {
  const w = await world(); const x = anonymous();
  await seed(patch(w.trip, { [`members.${x.uid}`]: 'member' }));
  return read(x, `${w.trip}/days/${DAY}`);
}, NO_EMAIL_TEST);
deny('anonymous on the member list as owner deletes the trip', async () => {
  const w = await world(); const x = anonymous();
  await seed(patch(w.trip, { [`members.${x.uid}`]: 'owner' }));
  return commit(x, tombstone(w.trip));
}, ["return me() && role() == 'owner';", "return role() == 'owner';"]);
deny('anonymous reads an invite it holds', async () => { const w = await world(); return read(anonymous(), `${w.trip}/invites/${w.I}`); }, NO_EMAIL_TEST);
deny('anonymous joins with an invite', async () => { const w = await world(); return join(anonymous(), w.trip, w.I); }, NO_EMAIL_TEST);
deny('signed-out reads an invite it holds', async () => { const w = await world(); return read(signedOut(), `${w.trip}/invites/${w.I}`); },
  ["allow get: if owner() || (me() && role() == '' && live());", 'allow get: if live();']);
deny('signed-out joins with an invite', async () => { const w = await world(); return join(signedOut(), w.trip, w.I); });

for (const id of ['days', 'expenses', 'budget', 'docs', 'places', 'meta', 'presence', 'people', 'invites', 'profile', 'slots']) {
  deny(`an owner queries every "${id}" collection at once`, async () => query((await world()).own, '', id, { allDescendants: true }),
    OPEN_EVERYWHERE);
}

for (const who of ['own', 'mem']) {
  const label = who === 'own' ? 'owner' : 'member';
  allow(`${label} reads the trip`, async () => { const w = await world(); return read(w[who], w.trip); });
  allow(`${label} lists days`, async () => { const w = await world(); return query(w[who], w.trip, 'days'); });
  allow(`${label} deletes a day`, async () => { const w = await world(); return commit(w[who], del(`${w.trip}/days/${DAY}`)); });
  allow(`${label} deletes a day that is already gone`, async () => { const w = await world(); return commit(w[who], del(`${w.trip}/days/2030-05-02`)); });
}
allow('account reads its own profile', async () => { const w = await world(); return read(w.own, `users/${w.own.uid}/profile/identity`); });
allow('account lists its own profile', async () => { const w = await world(); return query(w.own, `users/${w.own.uid}`, 'profile'); });
allow('account lists its own slots', async () => { const w = await world(); return query(w.own, `users/${w.own.uid}`, 'slots'); });

// ---- a trip without a usable member list is closed ----

const broken = async (make) => {
  const x = account(); const trip = `trips/${uuid()}`; const doc = make(x);
  await seed(set(`${trip}/days/${DAY}`, day), ...(doc ? [set(trip, doc)] : []));
  return { x, trip };
};
const brokenTrips = [
  ['the trip document is missing', () => null, ["return me() && role() in ['owner', 'member'];", "return me() && (!exists(path()) || role() in ['owner', 'member']);"]],
  ['there is no member list', () => ({ schemaVersion: 1 }), OPEN_BY_DEFAULT],
  ['the member list is an array', (x) => ({ members: [x.uid] }), ["return me() && role() in ['owner', 'member'];", 'return me() && (get(path()).data.members is list || role() == null);']],
  ['the member list is a string', (x) => ({ members: x.uid }), ["return me() && role() in ['owner', 'member'];", 'return me() && (get(path()).data.members is string || role() == null);']],
  ['the member list has no owner', (x) => ({ members: { [x.uid]: 'member' } }), ["return list.values().hasAny(['owner']) ? list.get(request.auth.uid, '') : null;", "return list.get(request.auth.uid, '');"]],
];
for (const [label, make, guard] of brokenTrips) {
  const at = (run) => async () => { const { x, trip } = await broken(make); return run(x, trip); };
  deny(`${label}: reading the trip`, at((x, trip) => read(x, trip)), guard);
  deny(`${label}: reading a day`, at((x, trip) => read(x, `${trip}/days/${DAY}`)), guard);
  deny(`${label}: listing days`, at((x, trip) => query(x, trip, 'days')), guard);
  deny(`${label}: writing a day`, at((x, trip) => commit(x, set(`${trip}/days/${DAY}`, day))), guard);
  deny(`${label}: deleting a day`, at((x, trip) => commit(x, del(`${trip}/days/${DAY}`))), guard);
  deny(`${label}: naming oneself owner`, at((x, trip) => commit(x, patch(trip, { members: { [x.uid]: 'owner' } }))));
}

// ---- creating trips and the cap ----

allow('account creates a trip with its slot', () => create(account(), uuid(), '0'));
allow('account creates a trip in the last slot', () => create(account(), uuid(), '49'));
deny('a trip without a slot', () => { const x = account(); return commit(x, set(`trips/${uuid()}`, { schemaVersion: 1, createdAt: NOW, members: { [x.uid]: 'owner' }, slot: '0' })); },
  ["&& getAfter(/databases/$(database)/documents/users/$(request.auth.uid)/slots/$(inData().slot)).data.tripId == tripId;", ';']);
deny('two trips on one slot in one batch', () => {
  const x = account(); const [a, b] = [uuid(), uuid()];
  const doc = { schemaVersion: 1, createdAt: NOW, members: { [x.uid]: 'owner' }, slot: '0' };
  return commit(x, set(`trips/${a}`, doc), set(`trips/${b}`, doc), set(`users/${x.uid}/slots/0`, { tripId: b }));
}, ["&& getAfter(/databases/$(database)/documents/users/$(request.auth.uid)/slots/$(inData().slot)).data.tripId == tripId;", ';']);
for (const n of ['50', '51', '99', '100', '00', '-1', 'x']) {
  deny(`slot "${n}"`, () => create(account(), uuid(), n), ["n.matches('[0-9]|[1-4][0-9]')", 'true']);
}
const REUSABLE_SLOT = ["allow create: if self() && n.matches(", "allow create, update: if self() && n.matches("];
deny('a slot reused while its trip lives', async () => { const w = await world(); return create(w.own, uuid(), '0'); }, REUSABLE_SLOT);
/** Two requests at once where one may win: DENIED = exactly one landed, ALLOWED = both did. */
const race = async (attempts, landed) => {
  const got = await Promise.all(attempts.map((go) => go()));
  const odd = got.find((g) => g !== 'ALLOWED' && g !== 'DENIED');
  if (odd) return odd;
  const wins = got.filter((g) => g === 'ALLOWED').length;
  const stored = await landed();
  if (wins !== stored) return `ERROR ${wins} accepted but ${stored} stored`;
  return ['ERROR neither landed', 'DENIED', 'ALLOWED'][wins];
};
for (let round = 1; round <= 5; round++) {
  deny(`two creates race for one slot, round ${round}: a second winner`, () => {
    const x = account(); const ids = [uuid(), uuid()];
    return race(ids.map((id) => () => create(x, id, '7')),
      async () => (await Promise.all(ids.map((id) => exists(`trips/${id}`)))).filter(Boolean).length);
  }, REUSABLE_SLOT);
  deny(`two accounts race for one invite, round ${round}: a second winner`, async () => {
    const w = await world(); const pair = [account(), account()];
    return race(pair.map((x) => () => join(x, w.trip, w.I)),
      async () => (await Promise.all(pair.map((x) => read(x, w.trip)))).filter((g) => g === 'ALLOWED').length);
  }, NO_USED_TEST, NO_USED_TEST_ON_JOIN);
}
deny('a slot freed while still a member', async () => { const w = await world(); return commit(w.own, del(`users/${w.own.uid}/slots/0`)); },
  ["&& (resource == null || !(uid in getAfter(tripPath(resource.data.tripId)).data.get('members', {})));", ';']);
deny('a slot freed and reused in one batch', async () => {
  const w = await world(); const id = uuid();
  return commit(w.own, del(`users/${w.own.uid}/slots/0`),
    set(`trips/${id}`, { schemaVersion: 1, createdAt: NOW, members: { [w.own.uid]: 'owner' }, slot: '0' }),
    set(`users/${w.own.uid}/slots/0`, { tripId: id }));
});
deny("a slot claimed for someone else's trip", async () => { const w = await world(); return commit(w.out, set(`users/${w.out.uid}/slots/0`, { tripId: w.T })); },
  ['&& !exists(tripPath(inData().tripId))\n', '\n']);
deny('a slot created under another account', async () => {
  const w = await world(); const id = uuid();
  return commit(w.out, set(`trips/${id}`, { schemaVersion: 1, createdAt: NOW, members: { [w.out.uid]: 'owner' }, slot: '5' }),
    set(`users/${w.out.uid}/slots/5`, { tripId: id }), set(`users/${w.own.uid}/slots/5`, { tripId: id }));
}, ['allow create: if self() && n.matches(', 'allow create: if n.matches(']);
deny('a slot that disagrees with its trip', () => {
  const x = account(); const id = uuid();
  return commit(x, set(`trips/${id}`, { schemaVersion: 1, createdAt: NOW, members: { [x.uid]: 'owner' }, slot: '0' }),
    set(`users/${x.uid}/slots/0`, { tripId: id }), set(`users/${x.uid}/slots/1`, { tripId: id }));
}, ['&& getAfter(tripPath(inData().tripId)).data.slot == n;', ';']);
deny('a slot with an extra field', () => {
  const x = account(); const id = uuid();
  return commit(x, set(`trips/${id}`, { schemaVersion: 1, createdAt: NOW, members: { [x.uid]: 'owner' }, slot: '0' }),
    set(`users/${x.uid}/slots/0`, { tripId: id, note: 'x' }));
}, ["&& inData().keys().hasOnly(['tripId'])\n", '\n']);
deny('a trip created for another account', () => create(account(), uuid(), '0', { members: { [newUid()]: 'owner' } }), ["&& after() == {request.auth.uid: 'owner'}\n", '\n']);
deny('a trip created with a second member', () => { const x = account(); return create(x, uuid(), '0', { members: { [x.uid]: 'owner', [newUid()]: 'member' } }); }, ["&& after() == {request.auth.uid: 'owner'}\n", '\n']);
deny('a trip id that is not a uuid', () => create(account(), `trip-${newUid()}`, '0'), ['allow create: if me() && isUuid(tripId)', 'allow create: if me()']);
deny('a trip created with an unknown field', () => create(account(), uuid(), '0', { note: 'x' }), ["&& inData().keys().hasOnly(['schemaVersion', 'createdAt', 'members', 'slot'])\n", '\n']);
deny('a trip created with a made-up time', () => create(account(), uuid(), '0', { createdAt: new Date(0) }), ["&& inData().createdAt == request.time\n        && after()", '&& after()']);
deny('a trip created with text for a version', () => create(account(), uuid(), '0', { schemaVersion: 'x' }), ["&& inData().schemaVersion is int\n        && inData().createdAt", '&& inData().createdAt']);
deny('content written in the same batch as its new trip', () => {
  const x = account(); const id = uuid();
  return commit(x, set(`trips/${id}`, { schemaVersion: 1, createdAt: NOW, members: { [x.uid]: 'owner' }, slot: '0' }),
    set(`users/${x.uid}/slots/0`, { tripId: id }), set(`trips/${id}/days/${DAY}`, day));
}, ['&& bounded() && member();', '&& bounded();']);

flow('the cap', async (is) => {
  const x = account(); const ids = Array.from({ length: 50 }, () => uuid());
  const made = await Promise.all(ids.map((id, n) => create(x, id, String(n))));
  is('50 trips fit', made.find((g) => g !== 'ALLOWED') ?? 'ALLOWED', 'ALLOWED');
  const more = await Promise.all(Array.from({ length: 51 }, (_, n) => create(x, uuid(), String(n))));
  is('no slot takes a 51st trip', more.find((g) => g !== 'DENIED') ?? 'DENIED', 'DENIED');
  is('one trip and its slot go in one batch', await commit(x, tombstone(`trips/${ids[3]}`), del(`users/${x.uid}/slots/3`)), 'ALLOWED');
  is('the freed slot takes a new trip', await create(x, uuid(), '3'), 'ALLOWED');
});

// ---- the member list ----

const byOwner = (change) => async () => { const w = await world(); return commit(w.own, patch(w.trip, change(w))); };
const byMember = (change) => async () => { const w = await world(); return commit(w.mem, patch(w.trip, change(w))); };
const DROP = undefined;
allow('owner removes a member', byOwner((w) => ({ [`members.${w.mem.uid}`]: DROP })));
allow('owner promotes a member', byOwner((w) => ({ [`members.${w.mem.uid}`]: 'owner' })));
allow('owner steps down once there is another owner', byOwner((w) => ({ [`members.${w.mem.uid}`]: 'owner', [`members.${w.own.uid}`]: 'member' })));
allow('member leaves', byMember((w) => ({ [`members.${w.mem.uid}`]: DROP })));
const NO_OWNER_LEFT = ["\n          && after().values().hasAny(['owner']);", ';'];
deny('last owner leaves', byOwner((w) => ({ [`members.${w.own.uid}`]: DROP })), NO_OWNER_LEFT);
deny('last owner steps down', byOwner((w) => ({ [`members.${w.own.uid}`]: 'member' })), NO_OWNER_LEFT);
deny('owner empties the member list', byOwner(() => ({ members: {} })), NO_OWNER_LEFT);
deny('owner drops the member list', byOwner(() => ({ members: DROP })), NO_LIST_TEST);
deny('owner replaces the member list with an array', byOwner((w) => ({ members: [w.own.uid] })), NO_LIST_TEST);
deny('owner invents a role', byOwner((w) => ({ [`members.${w.mem.uid}`]: 'admin' })), ["&& after().values().hasOnly(['owner', 'member'])\n", '\n']);
for (const [field, x] of [['slot', '9'], ['createdAt', new Date(0)], ['joinInvite', uuid()], ['note', 'x'], ['deletedAt', NOW]]) {
  deny(`owner sets "${field}" on the trip`, byOwner(() => ({ [field]: x })), ["&& changed().hasOnly(['schemaVersion', 'members'])\n", '\n']);
}
deny('owner writes text for a version', byOwner(() => ({ schemaVersion: 'x' })), ['\n          && inData().schemaVersion is int;', ';']);
deny('member promotes itself', byMember((w) => ({ [`members.${w.mem.uid}`]: 'owner' })), NO_OWNER_TEST);
deny('member adds an account', byMember(() => ({ [`members.${newUid()}`]: 'member' })), NO_OWNER_TEST);
deny('member demotes the owner', byMember((w) => ({ [`members.${w.own.uid}`]: 'member', [`members.${w.mem.uid}`]: 'owner' })), NO_OWNER_TEST);
deny('member deletes the trip', async () => { const w = await world(); return commit(w.mem, tombstone(w.trip)); }, NO_OWNER_TEST);
const removeThird = async (alsoSelf) => {
  const w = await world(); const third = newUid();
  await seed(patch(w.trip, { [`members.${third}`]: 'member' }));
  return commit(w.mem, patch(w.trip, { [`members.${third}`]: DROP, ...(alsoSelf ? { [`members.${w.mem.uid}`]: DROP } : {}) }));
};
deny('member removes another member', () => removeThird(false), NO_OWNER_TEST);
deny('member leaves and takes another along', () => removeThird(true), NO_ONLY_SELF);
deny('member leaves and edits the trip', byMember((w) => ({ [`members.${w.mem.uid}`]: DROP, schemaVersion: 2 })), ["return member() && listOk() && changed().hasOnly(['members'])", 'return member() && listOk()']);
deny('the trip document is deleted outright', async () => { const w = await world(); return commit(w.own, del(w.trip)); }, ['allow update: if manages()', 'allow delete: if owner(); allow update: if manages()']);
const listOf = (n) => byOwner((w) => ({ members: { ...w.members, ...Object.fromEntries(Array.from({ length: n - 2 }, () => [newUid(), 'member'])) } }));
allow('a list of 50 members', listOf(50));
deny('a list of 51 members', listOf(51), ['return after().size() <= 50\n          && ', 'return ']);

flow('handing a trip over', async (is) => {
  const w = await world();
  is('owner promotes the member', await commit(w.own, patch(w.trip, { [`members.${w.mem.uid}`]: 'owner' })), 'ALLOWED');
  is('first owner leaves and frees its slot in one batch', await commit(w.own, leave(w.own, w.trip), del(`users/${w.own.uid}/slots/0`)), 'ALLOWED');
  is('first owner is out', await read(w.own, w.trip), 'DENIED');
  is('new owner manages members', await commit(w.mem, patch(w.trip, { [`members.${w.out.uid}`]: 'member' })), 'ALLOWED');
  is('new owner cannot leave as the last one', await commit(w.mem, leave(w.mem, w.trip)), 'DENIED');
});

// ---- invites ----

const withInvite = (run) => async () => { const w = await world(); return run(w, w.I); };
const aged = (age, run) => async () => {
  const w = await world(); const id = uuid();
  await seed(set(`${w.trip}/invites/${id}`, invite(w.own, age)));
  return run(w, id);
};
const used = (run) => async () => {
  const w = await world(); const first = account();
  const got = await join(first, w.trip, w.I);
  if (got !== 'ALLOWED') throw new Error(`first join failed: ${got}`);
  return run(w, w.I, first);
};
allow('owner creates an invite', async () => { const w = await world(); return commit(w.own, set(`${w.trip}/invites/${uuid()}`, { ...invite(w.own), createdAt: NOW })); });
allow('owner lists invites', async () => { const w = await world(); return query(w.own, w.trip, 'invites'); });
allow('owner reads an invite', withInvite((w, id) => read(w.own, `${w.trip}/invites/${id}`)));
allow('owner withdraws an invite', withInvite((w, id) => commit(w.own, del(`${w.trip}/invites/${id}`))));
allow('an account holding an invite reads it', withInvite((w, id) => read(w.out, `${w.trip}/invites/${id}`)));
allow('an account holding an invite joins', withInvite((w, id) => join(w.out, w.trip, id)));
allow('an invite one hour from expiry still works', aged(7 * DAY_MS - 3_600_000, (w, id) => join(w.out, w.trip, id)));
deny('member lists invites', withInvite((w) => query(w.mem, w.trip, 'invites')), NO_OWNER_TEST);
deny('member withdraws an invite', withInvite((w, id) => commit(w.mem, del(`${w.trip}/invites/${id}`))), NO_OWNER_TEST);
deny('member reads an invite', withInvite((w, id) => read(w.mem, `${w.trip}/invites/${id}`)), ["(me() && role() == '' && live())", '(me() && live())']);
deny('member creates an invite', async () => { const w = await world(); return commit(w.mem, set(`${w.trip}/invites/${uuid()}`, { ...invite(w.mem), createdAt: NOW })); }, NO_OWNER_TEST);
const HELD_INVITE = "(me() && role() == '' && live())";
deny('a used invite is read', used((w, id) => read(w.out, `${w.trip}/invites/${id}`)), NO_USED_TEST);
deny('an expired invite is read', aged(7 * DAY_MS + 60_000, (w, id) => read(w.out, `${w.trip}/invites/${id}`)), NO_EXPIRY);
deny('an unknown invite is read', async () => { const w = await world(); return read(w.out, `${w.trip}/invites/${uuid()}`); }, [HELD_INVITE, "(me() && role() == '')"]);
deny('a used invite joins again', used((w, id) => join(w.out, w.trip, id)), NO_USED_TEST, NO_USED_TEST_ON_JOIN);
deny('a removed member rejoins with its old invite', used(async (w, id, first) => {
  await seed(patch(w.trip, { [`members.${first.uid}`]: DROP }));
  return commit(first, enter(first, w.trip, id));
}), NO_USED_TEST_ON_JOIN);
deny('an expired invite joins', aged(7 * DAY_MS + 60_000, (w, id) => join(w.out, w.trip, id)), NO_EXPIRY);
deny('joining without an invite', async () => { const w = await world(); return commit(w.out, patch(w.trip, { [`members.${w.out.uid}`]: 'member' })); },
  ['&& isUuid(inData().joinInvite)\n', '\n'], NO_USED_TEST_ON_JOIN, NO_REDEEM_TEST);
deny('joining without marking the invite used', withInvite((w, id) => commit(w.out, enter(w.out, w.trip, id))), NO_REDEEM_TEST);
deny("joining with another trip's invite", async () => {
  const [w, other] = [await world(), await world()];
  return commit(w.out, enter(w.out, w.trip, other.I));
}, NO_USED_TEST_ON_JOIN, NO_REDEEM_TEST);
deny("joining with another trip's invite, marked used there", async () => {
  const [w, other] = [await world(), await world()];
  return commit(w.out, enter(w.out, w.trip, other.I), redeem(w.out, other.trip, other.I));
}, NO_USED_TEST_ON_JOIN, NO_REDEEM_TEST, NO_JOINED_TEST, NO_TOKEN_TEST);
deny('joining as owner', withInvite((w, id) => commit(w.out, enter(w.out, w.trip, id, { [`members.${w.out.uid}`]: 'owner' }), redeem(w.out, w.trip, id))),
  ["&& after()[request.auth.uid] == 'member'\n", '\n'], NO_JOINED_TEST);
deny('joining and removing a member', withInvite((w, id) => commit(w.out, enter(w.out, w.trip, id, { [`members.${w.mem.uid}`]: DROP }), redeem(w.out, w.trip, id))), NO_ONLY_SELF);
deny('joining and editing the trip', withInvite((w, id) => commit(w.out, enter(w.out, w.trip, id, { slot: '9' }), redeem(w.out, w.trip, id))), ["&& changed().hasOnly(['members', 'joinInvite'])\n", '\n']);
deny('joining on behalf of another account', withInvite((w, id) => {
  const other = account();
  return commit(w.out, enter(other, w.trip, id), redeem(w.out, w.trip, id));
}), NO_ONLY_SELF, ["&& after()[request.auth.uid] == 'member'\n", '\n'], NO_JOINED_TEST);
deny('joining a trip that already has 50 members', async () => {
  const w = await world();
  await seed(patch(w.trip, { members: { ...w.members, ...Object.fromEntries(Array.from({ length: 48 }, () => [newUid(), 'member'])) } }));
  return join(w.out, w.trip, w.I);
}, ['return after().size() <= 50\n          && ', 'return ']);
deny('an invite is burnt without joining', withInvite((w, id) => commit(w.out, redeem(w.out, w.trip, id))), NO_JOINED_TEST, NO_TOKEN_TEST);
deny('one join burns two invites', async () => {
  const w = await world(); const second = uuid();
  await seed(set(`${w.trip}/invites/${second}`, invite(w.own)));
  return commit(w.out, enter(w.out, w.trip, w.I), redeem(w.out, w.trip, w.I), redeem(w.out, w.trip, second));
}, NO_TOKEN_TEST);
deny('an invite is redeemed with a made-up time', withInvite((w, id) => commit(w.out, enter(w.out, w.trip, id), redeem(w.out, w.trip, id, { redeemedAt: new Date(0) }))), ['&& inData().redeemedAt == request.time\n', '\n']);
deny('joining rewrites the invite', withInvite((w, id) => commit(w.out, enter(w.out, w.trip, id), redeem(w.out, w.trip, id, { tripName: 'x' }))), ["&& changedInvite().hasOnly(['redeemedBy', 'redeemedAt'])\n", '\n']);
deny('owner extends an invite', withInvite((w, id) => commit(w.own, patch(`${w.trip}/invites/${id}`, { createdAt: NOW }))), ['allow list, delete: if owner();', 'allow list, delete, update: if owner();']);
const newInvite = (over, id = uuid()) => async () => { const w = await world(); return commit(w.own, set(`${w.trip}/invites/${id}`, { ...invite(w.own), createdAt: NOW, ...over })); };
allow('an invite with a 120-character trip name', newInvite({ tripName: 'x'.repeat(120) }));
deny('an invite with a 121-character trip name', newInvite({ tripName: 'x'.repeat(121) }), ["&& inData().tripName is string && text(inData(), 'tripName');", ';']);
deny('an invite without a trip name', async () => {
  const w = await world();
  return commit(w.own, set(`${w.trip}/invites/${uuid()}`, { createdBy: w.own.uid, createdAt: NOW }));
}, ['inData().tripName is string && ', '']);
deny('an invite dated in the future', newInvite({ createdAt: new Date(Date.now() + 365 * DAY_MS) }), ["&& inData().createdAt == request.time\n          && inData().tripName", '&& inData().tripName']);
deny('an invite in another name', newInvite({ createdBy: newUid() }), ['&& inData().createdBy == request.auth.uid\n', '\n']);
deny('an invite born used', newInvite({ redeemedBy: newUid() }), ["&& inData().keys().hasOnly(['createdBy', 'createdAt', 'tripName'])\n", '\n']);
deny('an invite with a short token', newInvite({}, 'abc'), ['allow create: if owner() && isUuid(token)', 'allow create: if owner()']);

// ---- member names ----

const named = (who, write) => async () => { const w = await world(); return write(w, w[who]); };
const ownName = (data) => named('mem', (w, x) => commit(x, set(nameOf(x, w.trip), data)));
for (const who of ['own', 'mem']) {
  const label = who === 'own' ? 'owner' : 'member';
  allow(`${label} lists names`, named(who, (w, x) => query(x, w.trip, 'people')));
  allow(`${label} changes its own name`, named(who, (w, x) => commit(x, set(nameOf(x, w.trip), { name: 'Cleo' }))));
  allow(`${label} deletes its own name`, named(who, (w, x) => commit(x, del(nameOf(x, w.trip)))));
}
allow('member reads the name of another', named('mem', (w, x) => read(x, nameOf(w.own, w.trip))));
allow('owner deletes the name of a member', named('own', (w, x) => commit(x, del(nameOf(w.mem, w.trip)))));
allow('owner deletes a name that is already gone', named('own', (w, x) => commit(x, del(`${w.trip}/people/${newUid()}`))));
allow('owner deletes 50 names in one batch', named('own', async (w, x) => {
  const all = Array.from({ length: 50 }, () => `${w.trip}/people/${newUid()}`);
  await seed(...all.map((p) => set(p, { name: 'x' })));
  return commit(x, ...all.map(del));
}));
deny('member rewrites the name of another', named('mem', (w, x) => commit(x, set(nameOf(w.own, w.trip), { name: 'x' }))), NO_MINE_TEST);
deny('owner rewrites the name of a member', named('own', (w, x) => commit(x, set(nameOf(w.mem, w.trip), { name: 'x' }))), NO_MINE_TEST);
deny('member deletes the name of another', named('mem', (w, x) => commit(x, del(nameOf(w.own, w.trip)))), NO_OWNER_TEST);
deny('an outsider adds its own name', named('out', (w, x) => commit(x, set(nameOf(x, w.trip), { name: 'x' }))), NO_MEMBER_TEST);
deny('anonymous on the member list adds its own name', async () => {
  const w = await world(); const x = anonymous();
  await seed(patch(w.trip, { [`members.${x.uid}`]: 'member' }));
  return commit(x, set(nameOf(x, w.trip), { name: 'x' }));
}, NO_EMAIL_TEST);
deny('anonymous on the member list lists names', async () => {
  const w = await world(); const x = anonymous();
  await seed(patch(w.trip, { [`members.${x.uid}`]: 'member' }));
  return query(x, w.trip, 'people');
}, NO_EMAIL_TEST);
deny('a name written in the same batch as joining', named('out', (w, x) =>
  commit(x, enter(x, w.trip, w.I), redeem(x, w.trip, w.I), set(nameOf(x, w.trip), { name: 'x' }))), NO_MEMBER_TEST);
allow('a 120-character name', ownName({ name: 'x'.repeat(120) }));
deny('a 121-character name', ownName({ name: 'x'.repeat(121) }), NO_TEXT_LIMIT);
deny('a list for a name', ownName({ name: ['x'] }), NO_TEXT_TYPE);
const NO_EMPTY_TEST = ["&& inData().name != '' && text(inData(), 'name');", "&& text(inData(), 'name');"];
deny('an empty name', ownName({ name: '' }), NO_EMPTY_TEST);
deny('a name document without a name', ownName({}), NO_EMPTY_TEST);
deny('a name with an email next to it', ownName({ name: 'Ben', email: 'x' }), ["&& inData().keys().hasOnly(['name'])\n", '\n']);
deny('a name under an odd account id', async () => {
  const w = await world(); const uid = `${newUid()}.x`; const x = { uid, token: token(uid, 'x@example.test') };
  await seed(set(w.trip, tripDoc({ ...w.members, [uid]: 'member' })));
  return commit(x, set(nameOf(x, w.trip), { name: 'x' }));
}, [" && uid.matches('[A-Za-z0-9_-]{1,128}')", '']);
deny('member writes below a name', named('mem', (w, x) => commit(x, set(`${nameOf(x, w.trip)}/junk/a`, { a: 1 }))), OPEN_EVERYWHERE);

/** The member is put out the way the app does it, name included. */
const gone = (how, run) => async () => {
  const w = await world();
  const got = how === 'leaves' ? await commit(w.mem, leave(w.mem, w.trip), del(nameOf(w.mem, w.trip)))
    : await commit(w.own, leave(w.mem, w.trip), del(nameOf(w.mem, w.trip)));
  if (got !== 'ALLOWED') throw new Error(`the batch failed: ${got}`);
  return run(w, w.mem);
};
for (const how of ['leaves', 'is removed']) {
  deny(`a member who ${how} reads a name`, gone(how, (w, x) => read(x, nameOf(w.own, w.trip))), NO_MEMBER_TEST);
  deny(`a member who ${how} lists names`, gone(how, (w, x) => query(x, w.trip, 'people')), NO_MEMBER_TEST);
  deny(`a member who ${how} adds its name back`, gone(how, (w, x) => commit(x, set(nameOf(x, w.trip), { name: 'x' }))), NO_MEMBER_TEST);
}

flow('names through joining, leaving and removal', async (is) => {
  const w = await world(); const x = w.out;
  const stored = async (who) => String(await exists(nameOf(who, w.trip)));
  is('an invite is readable', await read(x, `${w.trip}/invites/${w.I}`), 'ALLOWED');
  is('its holder cannot list names', await query(x, w.trip, 'people'), 'DENIED');
  is('join', await join(x, w.trip, w.I), 'ALLOWED');
  is('then add a name', await commit(x, set(nameOf(x, w.trip), { name: 'Cleo' })), 'ALLOWED');
  is('another member reads it', await read(w.mem, nameOf(x, w.trip)), 'ALLOWED');
  is('leave and delete the name in one batch', await commit(x, leave(x, w.trip), del(nameOf(x, w.trip))), 'ALLOWED');
  is('  the name is gone', await stored(x), 'false');
  is('the whole batch repeated', await commit(x, leave(x, w.trip), del(nameOf(x, w.trip))), 'DENIED');
  is('the delete alone repeated', await commit(x, del(nameOf(x, w.trip))), 'ALLOWED');
  is('remove a member and its name in one batch', await commit(w.own, leave(w.mem, w.trip), del(nameOf(w.mem, w.trip))), 'ALLOWED');
  is('  that name is gone', await stored(w.mem), 'false');
  is('the removal repeated', await commit(w.own, leave(w.mem, w.trip), del(nameOf(w.mem, w.trip))), 'ALLOWED');
});
flow('a name left behind', async (is) => {
  const w = await world();
  is('leave without deleting the name', await commit(w.mem, leave(w.mem, w.trip)), 'ALLOWED');
  is('its account cannot read it', await read(w.mem, nameOf(w.mem, w.trip)), 'DENIED');
  is('its account can delete it', await commit(w.mem, del(nameOf(w.mem, w.trip))), 'ALLOWED');
  is('close the trip with a name left in it', await commit(w.own, tombstone(w.trip)), 'ALLOWED');
  is('an owner no longer lists names', await query(w.own, w.trip, 'people'), 'DENIED');
  is('an owner can still delete its own', await commit(w.own, del(nameOf(w.own, w.trip))), 'ALLOWED');
  is('but not the name of another', await commit(w.own, del(nameOf(w.mem, w.trip))), 'DENIED');
});

// ---- deleted trips ----

const closed = (run) => async () => { const w = await world(); await seed(tombstone(w.trip)); return run(w); };
for (const [label, who] of [['former owner', 'own'], ['former member', 'mem']]) {
  deny(`${label} reads a deleted trip`, closed((w) => read(w[who], w.trip)), OPEN_BY_DEFAULT);
  deny(`${label} reads a day left in a deleted trip`, closed((w) => read(w[who], `${w.trip}/days/${DAY}`)), OPEN_BY_DEFAULT);
  deny(`${label} reads a name left in a deleted trip`, closed((w) => read(w[who], nameOf(w.mem, w.trip))), OPEN_BY_DEFAULT);
  deny(`${label} lists names left in a deleted trip`, closed((w) => query(w[who], w.trip, 'people')), OPEN_BY_DEFAULT);
  deny(`${label} deletes a day left in a deleted trip`, closed((w) => commit(w[who], del(`${w.trip}/days/${DAY}`))), OPEN_BY_DEFAULT);
  deny(`${label} writes a day in a deleted trip`, closed((w) => commit(w[who], set(`${w.trip}/days/${DAY}`, day))), OPEN_BY_DEFAULT);
  deny(`${label} restores a deleted trip`, closed((w) => commit(w[who], patch(w.trip, { members: w.members }))));
}
deny("another account frees a deleted trip's slot", closed((w) => commit(w.out, del(`users/${w.own.uid}/slots/0`))), ['allow delete: if self()\n          && (', 'allow delete: if (']);
deny('an invite left in a deleted trip is read', closed((w) => read(w.out, `${w.trip}/invites/${w.I}`)), [HELD_INVITE, '(me() && live())']);
deny('an invite left in a deleted trip joins', closed((w) => join(w.out, w.trip, w.I)));
deny('a deleted trip id is created again', closed((w) => create(w.out, w.T, '0')),
  ['allow create: if me() && isUuid(tripId)', 'allow create, update: if me() && isUuid(tripId)'], ['&& !exists(tripPath(inData().tripId))\n', '\n']);
deny('a deleted trip keeps its member list', async () => { const w = await world(); return commit(w.own, set(w.trip, { deletedAt: NOW, members: w.members })); }, ["return owner() && inData().keys().hasOnly(['deletedAt'])", 'return owner()']);
deny('a trip deleted with a made-up time', async () => { const w = await world(); return commit(w.own, set(w.trip, { deletedAt: new Date(0) })); }, ["hasOnly(['deletedAt']) && inData().deletedAt == request.time;", "hasOnly(['deletedAt']);"]);

// ---- deleting an account, each step repeated as an interrupted client would ----

flow('deleting an account', async (is) => {
  const w = await world(); // own holds slot 0 here with one member
  const me = w.own; const mine = `users/${me.uid}`;
  const visited = await world(); // me is a plain member here
  const solo = `trips/${uuid()}`;
  const soloDocs = [`days/${DAY}`, 'meta/info', 'budget/model', 'docs/checklist', 'places/list', 'expenses/main', `presence/${newUid()}`, `people/${me.uid}`, `people/${newUid()}`, `invites/${uuid()}`];
  await seed(
    patch(visited.trip, { [`members.${me.uid}`]: 'member' }), set(nameOf(me, visited.trip), { name: 'Ana' }),
    set(solo, tripDoc({ [me.uid]: 'owner' }, '1')), set(`${mine}/slots/1`, { tripId: solo.split('/')[1] }),
    ...soloDocs.map((d) => set(`${solo}/${d}`, { name: 'x' })),
    ...['tripList', 'prefs', 'journal_a'].map((d) => set(`${mine}/profile/${d}`, { version: 1 })),
  );
  const twice = async (name, again, ...writes) => {
    is(name, await commit(me, ...writes), 'ALLOWED');
    is(`${name}, repeated`, await commit(me, ...writes), again);
  };
  await twice('mark the account', 'ALLOWED', patch(`${mine}/profile/identity`, { deletingAt: NOW }));
  await twice('leave a trip', 'DENIED', leave(me, visited.trip), del(nameOf(me, visited.trip)));
  is('  the refusal means done: the trip is no longer readable', await read(me, visited.trip), 'DENIED');
  await twice('hand a trip over', 'ALLOWED', patch(w.trip, { [`members.${w.mem.uid}`]: 'owner' }));
  await twice('leave it and free the slot', 'DENIED', leave(me, w.trip), del(nameOf(me, w.trip)), del(`${mine}/slots/0`));
  is('  the slot is gone', String(await exists(`${mine}/slots/0`)), 'false');
  await twice('delete the content of a solo trip', 'ALLOWED', ...soloDocs.map((d) => del(`${solo}/${d}`)));
  await twice('close it and free the slot', 'DENIED', tombstone(solo), del(`${mine}/slots/1`));
  await twice('free the slot alone', 'ALLOWED', del(`${mine}/slots/1`));
  is('  no slot is left to work through', String((await (await call(me, `${API}/${mine}/slots`)).json()).documents?.length ?? 0), '0');
  await twice('delete the profile', 'ALLOWED', ...['identity', 'tripList', 'prefs', 'journal_a'].map((d) => del(`${mine}/profile/${d}`)));
  is('  nothing is left under the account', String((await (await call(ADMIN, `${API}/${mine}/profile`)).json()).documents?.length ?? 0), '0');
  is('  the trip handed over lives on', await read(w.mem, `${w.trip}/days/${DAY}`), 'ALLOWED');
});
flow('closing a trip, stopped before the slot is freed', async (is) => {
  const w = await world();
  is('close the trip', await commit(w.own, tombstone(w.trip)), 'ALLOWED');
  is('the slot still names it', await read(w.own, `users/${w.own.uid}/slots/0`), 'ALLOWED');
  is('free the slot later', await commit(w.own, del(`users/${w.own.uid}/slots/0`)), 'ALLOWED');
});

// ---- shapes and sizes ----

const profile = (id, data) => () => { const x = account(); return commit(x, set(`users/${x.uid}/profile/${id}`, data)); };
const content = (path, data) => async () => { const w = await world(); return commit(w.mem, set(`${w.trip}/${path}`, data)); };
const list = (n) => Array(n).fill(1);
const map = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 1]));
const NO_KNOWN_DOC = ['if knownDoc(sub, id) && bounded()', 'if bounded()'];

for (const [path, data] of [
  [`days/${DAY}`, day], ['expenses/main', { leg: 'main', items: [] }], ['budget/model', { version: 1, fields: {} }],
  ['docs/checklist', { version: 1, items: [] }], ['places/list', { version: 1, items: [] }], ['meta/info', info],
  ['meta/info', { name: 'x' }], [`presence/${uuid()}`, { name: 'Ana', lastSeen: NOW }],
]) allow(`member writes ${path.replace(/[0-9a-f-]{36}/, '{device}')}${data.name === 'x' ? ' with a name only' : ''}`, content(path, data));
for (const path of ['junk/a', 'invites2/a', 'days/today', `days/${DAY}x`, `expenses/${'x'.repeat(41)}`, 'expenses/a.b', 'budget/other', 'docs/other', 'places/other', 'presence/a.b', `presence/${'x'.repeat(65)}`]) {
  deny(`member writes ${path.slice(0, 24)}`, content(path, { version: 1 }), NO_KNOWN_DOC);
}
deny('member writes meta/other', content('meta/other', info), NO_KNOWN_DOC);
deny('member lists an unknown collection', async () => { const w = await world(); return query(w.mem, w.trip, 'junk'); }, ['if content(sub) && member();', "if sub != 'invites' && member();"]);
deny('member writes below a day', content(`days/${DAY}/junk/a`, { a: 1 }), OPEN_EVERYWHERE);
deny('account writes users/{uid} itself', () => { const x = account(); return commit(x, set(`users/${x.uid}`, { a: 1 })); }, OPEN_EVERYWHERE);
deny('account writes an unknown collection of its own', () => { const x = account(); return commit(x, set(`users/${x.uid}/junk/a`, { a: 1 })); }, OPEN_EVERYWHERE);
deny('account writes a top-level collection', () => commit(account(), set(`junk/${newUid()}`, { a: 1 })), OPEN_EVERYWHERE);

const limits = [
  ['items', 5000, list, (d) => content('expenses/main', d), "\n        && len('items') <= 5000"],
  ['fields', 2000, map, (d) => content('budget/model', d), "\n        && len('fields') <= 2000"],
  ['trips', 1000, list, (d) => profile('tripList', d), "\n        && len('trips') <= 1000"],
  ['removed', 1000, list, (d) => profile('tripList', d), "\n        && len('removed') <= 1000"],
  ['entries', 1000, map, (d) => profile('journal_a', d), "\n        && len('entries') <= 1000"],
];
for (const [field, max, make, write, text] of limits) {
  allow(`${max} ${field}`, () => write({ [field]: make(max) })());
  deny(`${max + 1} ${field}`, () => write({ [field]: make(max + 1) })(), [text, '']);
}
allow('32 fields', content(`days/${DAY}`, map(32)));
deny('33 fields', content(`days/${DAY}`, map(33)), ['return inData().size() <= 32\n        && ', 'return ']);
deny('33 fields in a profile document', profile('prefs', map(33)), ['return inData().size() <= 32\n        && ', 'return ']);

for (const id of ['tripList', 'prefs', 'journal_a', `journal_${'x'.repeat(128)}`]) allow(`account writes profile/${id.slice(0, 20)}`, profile(id, { version: 1 }));
for (const id of ['other', 'journal_', `journal_${'x'.repeat(129)}`]) {
  deny(`account writes profile/${id.slice(0, 20)}${id.length > 20 ? ' (too long)' : ''}`, profile(id, { version: 1 }), ["docId.matches('journal_.{1,128}')", 'true']);
}
const identity = { version: 1, name: 'Ana', createdAt: NOW, deletingAt: NOW };
const NO_IDENTITY_TEST = ["(docId == 'identity' && identityOk())", "docId == 'identity'"];
allow('identity with every field', profile('identity', identity));
allow('identity without a name', profile('identity', { version: 1 }));
allow('identity with a 120-character name', profile('identity', { version: 1, name: 'x'.repeat(120) }));
deny('identity with a 121-character name', profile('identity', { version: 1, name: 'x'.repeat(121) }), NO_TEXT_LIMIT);
deny('identity with a list for a name', profile('identity', { version: 1, name: ['x'] }), NO_TEXT_TYPE);
deny('identity with an unknown field', profile('identity', { ...identity, username: 'ana' }), ["return inData().keys().hasOnly(['version', 'name', 'createdAt', 'deletingAt'])\n            && ", 'return ']);
deny('identity with text for a version', profile('identity', { version: 'x' }), NO_IDENTITY_TEST);
deny('identity with text for createdAt', profile('identity', { version: 1, createdAt: 'x' }), NO_IDENTITY_TEST);
deny('identity with text for deletingAt', profile('identity', { version: 1, deletingAt: 'x' }), NO_IDENTITY_TEST);

const NO_INFO_TEST = ["id == 'info' && infoOk()", "id == 'info'"];
allow('a 120-character trip name', content('meta/info', { ...info, name: 'x'.repeat(120) }));
deny('a 121-character trip name', content('meta/info', { ...info, name: 'x'.repeat(121) }), NO_TEXT_LIMIT);
deny('trip details without a name', content('meta/info', { config: info.config }), ["&& inData().name is string && text(inData(), 'name')\n", '\n']);
deny('trip details with a private note', content('meta/info', { ...info, note: 'x' }), ["return inData().keys().hasOnly(['name', 'updatedAt', 'config'])\n          && ", 'return ']);
deny('trip details with text for a time', content('meta/info', { ...info, updatedAt: 'x' }), NO_INFO_TEST);
deny('trip details with text for a config', content('meta/info', { ...info, config: 'x' }), NO_INFO_TEST);
allow('a config with 32 fields', content('meta/info', { ...info, config: map(32) }));
deny('a config with 33 fields', content('meta/info', { ...info, config: map(33) }), [' && config.size() <= 32', '']);
for (const field of ['start', 'end', 'vibe', 'currency']) {
  deny(`a config with a 121-character ${field}`, content('meta/info', { ...info, config: { ...info.config, [field]: 'x'.repeat(121) } }), NO_TEXT_LIMIT);
}

// ---- run ----

const without = (guard) => guard.reduce((rules, [from, to]) => {
  if (rules.split(from).length !== 2) throw new Error(`a control no longer matches exactly one place in the ruleset: ${JSON.stringify(from)}`);
  return rules.replace(from, () => to);
}, RULES);
const attempt = async (run) => { try { return await run(); } catch (err) { return `ERROR ${err.message}`; } };
const inGroups = async (items, size, run) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(run)));
  return out;
};

const failures = [];
let checked = 0;
const is = (name, got, want) => {
  checked++;
  if (got === want) return;
  failures.push(`${name}\n      expected ${want}, got ${got}`);
};

// Rules are global to the emulator, so controls sharing a mutation run together and mutations in turn.
const controls = new Map();
for (const c of checks) {
  if (!c.guard?.length) continue;
  const rules = without(c.guard);
  controls.set(rules, [...(controls.get(rules) ?? []), c]);
}

const started = Date.now();
try { await loadRules(RULES); } catch (err) {
  console.error(`Could not load firestore.next.rules into the emulator at ${HOST}: ${err.message}`);
  process.exit(1);
}
await inGroups(checks, 16, async (c) => is(c.name, await attempt(c.run), c.want));
for (const f of flows) {
  try { await f.run((name, got, want) => is(`${f.name}: ${name.trim()}`, got, want)); }
  catch (err) { is(f.name, `ERROR ${err.message}`, 'to finish'); }
}

let flipped = 0;
let controlled = 0;
for (const [rules, group] of controls) {
  await loadRules(rules);
  await inGroups(group, 16, async (c) => {
    controlled++;
    const got = await attempt(c.run);
    if (got === 'ALLOWED') flipped++;
    else failures.push(`control: ${c.name}\n      without its guard this must be ALLOWED, got ${got}\n      guard: ${c.guard.map(([from]) => from.trim()).join('  +  ')}`);
  });
}
await loadRules(RULES);

for (const f of failures) console.log(`FAIL  ${f}`);
console.log(`checks:   ${checked} run (${checks.filter((c) => c.want === 'ALLOWED').length} allow, ${checks.filter((c) => c.want === 'DENIED').length} deny, the rest in ${flows.length} ordered flows)`);
console.log(`controls: ${flipped} of ${controlled} refusals flipped without their guard, over ${controls.size} changed rulesets`);
console.log(`${failures.length ? `${failures.length} FAILED` : 'all held'} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(failures.length ? 1 : 0);
