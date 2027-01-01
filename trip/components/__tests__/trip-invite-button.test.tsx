// @vitest-environment jsdom
//
// #1304: each trip opens its own invite links and members, whichever trip is open.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const net = vi.hoisted(() => ({
  online: true,
  configured: true,
  reads: {} as Record<string, unknown>,
  cached: {} as Record<string, string>,
}));
vi.mock('@/hooks/use-online', () => ({ useOnline: () => net.online }));
vi.mock('@/lib/firebase-config', () => ({
  isRemoteConfigured: () => net.configured,
  isTripRemoteConfigured: () => false, // the sample is open
  getTripId: () => '',
}));
const fetchTripMembers = vi.hoisted(() => vi.fn());
vi.mock('@/lib/trips-remote', () => ({
  fetchTripMembers,
  removeTripMember: (trip: string, uid: string) => removeTripMember(trip, uid),
  cachedTripRole: async (id: string) => net.cached[id],
}));
vi.mock('@/lib/people-remote', () => ({ syncTripPeople: async () => {} }));
vi.mock('@/lib/firebase-remote', () => ({ getRemote: async () => ({ uid: 'me' }) }));
const removeTripMember = vi.hoisted(() => vi.fn(async (_trip: string, _uid: string) => 'ok'));
const createInvite = vi.hoisted(() => vi.fn());
const listInvites = vi.hoisted(() => vi.fn());
vi.mock('@/lib/invites-remote', () => ({ createInvite, listInvites, revokeInvite: async () => true }));

import TripsHub from '@/components/trips-hub';
import TripInviteButton from '@/components/trip-invite-button';
import SettingsPanel from '@/components/settings-panel';
import { DEFAULT_TRIP_ID, markTripCreatedHere, setActiveTripId } from '@/core/storage/gateway';
import { listKnownTrips, removeKnownTrip, upsertKnownTrip } from '@/core/trips/registry';

vi.mock('@/components/itinerary-provider', () => ({ useItineraryContext: () => ({ plans: [], clearAll: vi.fn() }) }));

const LISBON = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const OSLO = 'b1b2c3d4-e5f6-4789-a012-3456789abcde';
const PERU = 'c1b2c3d4-e5f6-4789-a012-3456789abcde';
const INVITE = '0f8b6c2e-1d3a-4b5c-8d7e-9f0a1b2c3d4e';

const at = <T extends HTMLElement = HTMLButtonElement>(id: string) =>
  document.body.querySelector<T>(`[data-testid="${id}"]`);
const must = <T extends HTMLElement = HTMLButtonElement>(id: string): T => {
  const el = at<T>(id);
  if (!el) throw new Error(`missing [data-testid="${id}"]`);
  return el;
};
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const click = async (id: string) => {
  act(() => {
    must(id).focus();
    must(id).click();
  });
  await flush();
};
const type = (id: string, text: string) =>
  act(() => {
    const el = must<HTMLInputElement>(id);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
/** The row's button by the trip it belongs to. */
const row = (id: string) => `trips-hub-invite-${listKnownTrips().findIndex((t) => t.id === id)}`;

let root: Root;
let container: HTMLDivElement;
const render = async (el = <TripsHub />) => {
  act(() => root.render(el));
  await flush();
};
const open = async (id: string) => {
  await render();
  await click(row(id));
};

const writeText = vi.fn();
beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
  window.localStorage.clear();
  window.localStorage.setItem('tripPlannerToken', 'Sam');
  window.localStorage.setItem('tripPlannerUserName', 'Sam');
  Object.assign(net, { online: true, configured: true, cached: {} });
  net.reads = {
    [LISBON]: { state: 'roster', members: { me: 'owner', pal: 'member' } },
    [OSLO]: { state: 'roster', members: { pal: 'owner', me: 'member' } },
  };
  fetchTripMembers.mockReset().mockImplementation(async (id: string) => net.reads[id] ?? { state: 'unknown' });
  createInvite.mockReset().mockImplementation(async (id: string) => `https://x.test/?trip=${id}&invite=${INVITE}`);
  listInvites.mockReset().mockResolvedValue([]);
  removeTripMember.mockClear();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText }, share: undefined });
  upsertKnownTrip(LISBON, 'Lisbon');
  upsertKnownTrip(OSLO, 'Oslo');
  markTripCreatedHere(LISBON);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('the button on a trip row', () => {
  it('is Invite for an owner and Members for anyone else, with no server read', async () => {
    await render();
    expect(must(row(LISBON)).textContent).toBe('Invite');
    expect(must(row(LISBON)).getAttribute('aria-label')).toBe('Invite someone to Lisbon');
    expect(must(row(OSLO)).textContent).toBe('Members');
    expect(must(row(OSLO)).getAttribute('aria-label')).toBe('Members of Oslo');
    expect(fetchTripMembers).not.toHaveBeenCalled();
  });

  // One row at a time: when two import a mocked module at once, vitest hands the second the real one.
  it.each([
    [LISBON, OSLO, 'member', 'Members'],
    [OSLO, LISBON, 'owner', 'Invite'],
  ])('follows the role this device last read over who made the trip', async (id, other, role, label) => {
    removeKnownTrip(other);
    net.cached = { [id]: role };
    await render();
    expect(must(row(id)).textContent).toBe(label);
  });

  it('is not on the built-in trip or an old trip that was never opened', async () => {
    const known = JSON.parse(window.localStorage.getItem('tripPlannerKnownTrips')!);
    known.push({ id: PERU, name: 'Peru', joinedAt: 1, listOnly: true });
    window.localStorage.setItem('tripPlannerKnownTrips', JSON.stringify(known));
    await render();
    expect(listKnownTrips().some((t) => t.id === PERU)).toBe(true);
    expect(at(row(PERU))).toBeNull();
    expect(at(row(DEFAULT_TRIP_ID))).toBeNull();
  });

  it('is not there without sync', async () => {
    net.configured = false;
    await render();
    expect(at(row(LISBON))).toBeNull();
  });

  it('gets the focus back when the view closes on Escape', async () => {
    await open(LISBON);
    expect(must('trip-members-sheet').contains(document.activeElement)).toBe(true);
    act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await flush();
    expect(at('trip-members-sheet')).toBeNull();
    expect(document.activeElement).toBe(must(row(LISBON)));
  });
});

describe('the view', () => {
  it('two owned trips each create a link for themselves', async () => {
    net.reads[OSLO] = net.reads[LISBON];
    for (const id of [LISBON, OSLO]) {
      await open(id);
      expect(fetchTripMembers).toHaveBeenLastCalledWith(id);
      await click('trip-invites-create');
      expect(createInvite).toHaveBeenLastCalledWith(id);
      expect(must('trip-invites-link').textContent).toContain(id);
      act(() => root.unmount());
      root = createRoot(container);
    }
    expect(createInvite).toHaveBeenCalledTimes(2);
  });

  it('puts invite links above the members for an owner, and says when there are none', async () => {
    await open(LISBON);
    const order = must('trip-invites').compareDocumentPosition(must('settings-access-list'));
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(must('trip-invites-none').textContent).toBe('No invites waiting to be used.');
    expect(at('settings-access-ask')).toBeNull();
  });

  it('a member sees the list, who to ask, and Leave', async () => {
    await open(OSLO);
    expect(at('trip-invites')).toBeNull();
    expect(must('settings-access-ask').textContent).toBe('Ask an owner to invite someone.');
    expect(document.querySelectorAll('[data-testid="settings-access-row"]')).toHaveLength(2);
    expect(at('settings-access-leave')).not.toBeNull();
  });

  it.each([
    ['absent', 'This trip isn’t on the server yet. Open it once with a connection, then invite people.'],
    ['open', 'This trip has no member list, so it can’t use invite links.'],
    ['denied', 'Ask an owner for an invite link.'],
    ['unknown', 'Couldn’t load the members.'],
  ])('%s says so and offers no invite', async (state, text) => {
    net.reads[OSLO] = { state };
    await open(OSLO);
    expect(must(`settings-access-${state}`).textContent).toContain(text);
    expect(at('trip-invites')).toBeNull();
    expect(at('settings-access-leave')).toBeNull();
  });

  it('starts over when the trip changes while it is open', async () => {
    net.reads[OSLO] = new Promise(() => {}); // still loading
    await render(<TripInviteButton trip={{ id: LISBON, name: 'Lisbon' }} />);
    await click('trip-invite');
    expect(at('settings-access-remove')).not.toBeNull();
    await render(<TripInviteButton trip={{ id: OSLO, name: 'Oslo' }} />);
    expect(at('settings-access-remove')).toBeNull();
    expect(removeTripMember).not.toHaveBeenCalled();
  });

  it('someone who made the trip and is refused is not told to ask an owner first', async () => {
    net.reads[LISBON] = { state: 'denied' };
    await open(LISBON);
    expect(must('settings-access-denied').textContent).toMatch(/If you just made it, open it once with a connection/);
  });

  it('offline asks for a connection, then loads once there is one', async () => {
    net.online = false;
    await open(LISBON);
    expect(must('settings-access-offline').textContent).toBe('You need a connection to invite someone.');
    expect(fetchTripMembers).not.toHaveBeenCalled();
    net.online = true;
    await render();
    await flush();
    expect(at('settings-access-offline')).toBeNull();
    expect(at('trip-invites-create')).not.toBeNull();
  });

  it('never says token, code, pack or leg', async () => {
    await open(LISBON);
    await click('trip-invites-create');
    expect(must('trip-members-sheet').textContent).not.toMatch(/\b(token|code|pack|leg)s?\b/i);
  });
});

describe('a created link', () => {
  it('is copied and announced', async () => {
    await open(LISBON);
    await click('trip-invites-create');
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(LISBON));
    const status = must('trip-invites-status');
    expect(status.textContent).toBe('Invite link copied. It works once, for 7 days.');
    expect(status.closest('[aria-live="polite"]')).not.toBeNull();
    expect(at('trip-invites-share')).toBeNull();
  });

  it('stays on screen when the clipboard is blocked', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    await open(LISBON);
    await click('trip-invites-create');
    expect(must('trip-invites-link').textContent).toContain(INVITE);
    expect(must('trip-invites-error').textContent).toMatch(/blocked the clipboard/);
  });

  it('goes to the share sheet where there is one, and is copied if sharing fails', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { share });
    await open(LISBON);
    await click('trip-invites-create');
    writeText.mockClear();
    await click('trip-invites-share');
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining(INVITE) }));
    share.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'AbortError' }));
    await click('trip-invites-share');
    expect(writeText).not.toHaveBeenCalled();
    share.mockRejectedValueOnce(new Error('x'));
    await click('trip-invites-share');
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it('a refused create says who can', async () => {
    createInvite.mockResolvedValue(null);
    await open(LISBON);
    await click('trip-invites-create');
    expect(must('trip-invites-error').textContent).toContain('Only an owner can');
    expect(at('trip-invites-link')).toBeNull();
  });
});

describe('Settings', () => {
  it('opens the same view for the open trip', async () => {
    setActiveTripId(LISBON);
    await render(<SettingsPanel />);
    await click('settings-trip-invite');
    expect(fetchTripMembers).toHaveBeenCalledWith(LISBON);
    expect(at('trip-invites-create')).not.toBeNull();
  });
});

describe('the paste box', () => {
  const real = window.location;
  const assign = vi.fn();
  beforeEach(() => {
    assign.mockReset();
    Object.defineProperty(window, 'location', { value: { ...real, assign }, configurable: true, writable: true });
  });
  afterEach(() => {
    Object.defineProperty(window, 'location', { value: real, configurable: true, writable: true });
  });

  it('opens a whole invite link here, like tapping it', async () => {
    await render();
    type('trips-hub-join-key', `https://elsewhere.test/trip_planner/?trip=${PERU}&invite=${INVITE}`);
    await click('trips-hub-join');
    expect(assign).toHaveBeenCalledWith(`/?trip=${PERU}&invite=${INVITE}`);
  });

  it('refuses anything without an invite, and joins nothing', async () => {
    await render();
    for (const text of [PERU, `https://x.test/?trip=${PERU}`]) {
      type('trips-hub-join-key', text);
      await click('trips-hub-join');
      expect(must('trips-hub-join-error').textContent).toBe(
        'That isn’t a whole invite link. Ask an owner of the trip to send you one.',
      );
    }
    expect(assign).not.toHaveBeenCalled();
    expect(listKnownTrips().some((t) => t.id === PERU)).toBe(false);
  });
});
