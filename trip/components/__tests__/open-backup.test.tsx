// @vitest-environment jsdom
// The screen for a backup file on /trips/: what it asks for, what it says is lost, and where focus goes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

type Env = Record<string, unknown>;
const h = vi.hoisted(() => ({
  blobs: new Map<string, Blob>(),
  /** Runs before a picture is stored. */
  beforePut: null as null | (() => Promise<unknown> | { ok: false; reason: 'quota' | 'unavailable' }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/trips/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
}));
vi.mock('@/core/photos/blob-store', async (orig) => ({
  ...(await orig<typeof import('@/core/photos/blob-store')>()),
  defaultBlobStore: {
    get: async (id: string) => h.blobs.get(id) ?? null,
    list: async () => [...h.blobs.keys()],
    delete: async (id: string) => void h.blobs.delete(id),
    putWithId: async (id: string, blob: Blob) => {
      const stop = await h.beforePut?.();
      if (stop) return stop;
      h.blobs.set(id, blob);
      return { ok: true, id };
    },
  },
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FROZEN: Env = JSON.parse(readFileSync(join(__dirname, '../../lib/__tests__/__fixtures__/trip-backup-v7.10.3.json'), 'utf8'));
const OPEN = '11111111-2222-4333-8444-555566667777';
const LIST = 'tripPlannerKnownTrips';
const at = '2030-01-01T09:00:00.000Z';
const entry = (date: string, text: string) => ({ date, text, createdAt: at, updatedAt: at });
const photo = (id: string, owner: Env = { kind: 'journal', date: '2031-05-03' }) => ({
  id, owner, altText: id, w: 4, h: 3, bytes: 8, createdAt: at,
});

/** The modules of one page load. */
let app: typeof import('@/core/trips/registry') & typeof import('@/core/storage/gateway');
let root: Root | undefined;
const onOpened = vi.fn();
const onGo = vi.fn(() => true);

const el = <T extends HTMLElement = HTMLInputElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const body = () => document.body.textContent!;
const focused = () => document.activeElement?.textContent;
const settle = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const click = (node: HTMLElement) => act(async () => node.click());
const set = (node: HTMLElement, value: string) =>
  act(async () => {
    const proto = node instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
const chooseOnly = (env: unknown) =>
  act(async () => {
    const input = el('open-backup-input');
    const text = typeof env === 'string' ? env : JSON.stringify(env);
    Object.defineProperty(input, 'files', { value: [new File([text], 'backup.json')], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
const choose = async (env: unknown) => {
  await chooseOnly(env);
  await settle();
};
const submit = async () => {
  await click(el('open-backup-submit'));
  await settle(60);
};
const listed = () => JSON.parse(localStorage.getItem(LIST) ?? '[]') as { id: string; name: string }[];
const slot = (name: string) => JSON.parse(localStorage.getItem(`trip:${OPEN}:${name}`) ?? 'null');

async function load(what: 'block' | 'hub' = 'block') {
  act(() => root?.unmount());
  document.body.replaceChildren();
  vi.resetModules();
  app = { ...(await import('@/core/trips/registry')), ...(await import('@/core/storage/gateway')) };
  const Block = (await import('@/components/open-backup')).default;
  const Hub = (await import('@/components/trips-hub')).default;
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root!.render(what === 'hub' ? <Hub /> : <Block onOpened={onOpened} onGo={onGo} />));
  await settle();
}

/** The open trip, made from `source` when given. */
async function withOpenTrip(source?: Env) {
  if (source) {
    const lib = await import('@/lib/open-backup');
    const p = (await lib.readBackup(new Blob([JSON.stringify(source)]))) as import('@/lib/open-backup').BackupPreview;
    const res = await lib.openAsNewTrip(p, { name: 'Coast', photos: true, countries: [], cities: false, currencies: { main: 'EUR' } });
    if (!res.ok) throw new Error(res.error);
    app.joinTrip(res.id);
  }
  await load();
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  h.blobs.clear();
  h.beforePut = null;
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.setItem('tripPlannerToken', 'Wren');
  localStorage.setItem('tripPlannerUserName', 'Wren');
  await load();
  app.joinTrip(OPEN, 'Hill trip');
  app.setTripConfig(OPEN, { start: '2031-06-01', end: '2031-06-04', destinations: ['Fenwick'], vibe: 'none', updatedAt: 1 });
  await load();
}, 60_000);
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
});

describe('a new trip', () => {
  it('needs a name and a currency, moves focus to what is missing, then to the result', async () => {
    await choose(FROZEN);
    expect(focused()).toBe('Port Alder');
    expect(body()).toContain('Made on Tuesday, November 24, 2026');
    expect(body()).toContain('plans4');
    expect(body()).not.toContain('emergency card field');
    expect(el('open-backup-new').checked).toBe(true);

    await set(el('open-backup-name'), ' ');
    await submit();
    expect(el('open-backup-error').textContent).toBe('Give the trip a name.');
    expect(document.activeElement).toBe(el('open-backup-name'));
    await set(el('open-backup-name'), 'Coast');
    expect(el('open-backup-error')).toBeNull();
    await submit();
    const currency = el<HTMLSelectElement>('open-backup-currency-main');
    expect(currency.labels![0].textContent).toBe('Currency in Port Alder × Merrow Bay');
    expect(currency.options[0].text).toBe('Choose a currency');
    expect(el('open-backup-error').textContent).toBe('Choose a currency.');
    expect(document.activeElement).toBe(currency);
    expect(listed()).toHaveLength(1);

    await set(currency, 'EUR');
    await submit();
    expect(focused()).toBe('Coast is in your trips');
    expect(onOpened).toHaveBeenCalledTimes(1);
    expect(el('open-backup-result').textContent).toContain('plans4 in the file, 4 on this device');
    expect(h.blobs.size).toBe(1);
    await click(el('open-backup-go'));
    expect(onGo).toHaveBeenCalledWith(listed().find((t) => t.name === 'Coast')!.id);
    onGo.mockReturnValueOnce(false);
    await click(el('open-backup-go'));
    expect(focused()).toBe('Could not open the trip. Please try again.');
  });

  it('asks for a place when the file names none', async () => {
    await choose({ ...FROZEN, domains: { packing: (FROZEN.domains as Env).packing }, photos: {} });
    expect(body()).toContain('DatesNo dates yet');
    await set(el('open-backup-name'), 'Attic');
    await submit();
    expect(document.activeElement).toBe(el('open-backup-place'));
    expect(el('open-backup-error').textContent).toBe('Add at least one place.');
  });

  it('runs once for two presses, shows each photo, and disables every input meanwhile', async () => {
    let store = () => {};
    h.beforePut = () => new Promise<void>((r) => (store = r));
    await choose({ ...FROZEN, photos: { meta: [photo('a'), photo('b')], blobs: { a: 'data:image/jpeg;base64,AQID', b: 'data:image/jpeg;base64,AQID' } } });
    await set(el('open-backup-currency-main'), 'EUR');
    await act(async () => {
      const form = el('open-backup-preview').querySelector('form')!;
      for (let i = 0; i < 2; i++) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await settle();
    const controls = [...el('open-backup').querySelectorAll('input, select, button')];
    expect(controls.length).toBeGreaterThan(6);
    expect(controls.filter((c) => !c.matches(':disabled'))).toEqual([]);
    expect(el('open-backup-submit').getAttribute('aria-busy')).toBe('true');
    await act(async () => store());
    await settle();
    expect(el('open-backup-progress').textContent).toBe('Photo 1 of 2');
    h.beforePut = null;
    await act(async () => store());
    await settle(60);
    expect(focused()).toBe('Port Alder is in your trips');
    expect(listed()).toHaveLength(2);
  });

  it('says why it failed, works the second time, and without the photos', async () => {
    h.beforePut = () => ({ ok: false, reason: 'quota' });
    await choose(FROZEN);
    await set(el('open-backup-currency-main'), 'EUR');
    await submit();
    expect(focused()).toBe('There is not enough space on this device. Nothing was added.');
    expect(listed()).toHaveLength(1);
    await click(el('open-backup-photos'));
    await submit();
    expect(listed()).toHaveLength(2);
    expect(el('open-backup-result').textContent).toContain('photos1 in the file, 0 on this deviceYou left the photos out.');
  });

  it('ticks the places of the record, and leaves out an unticked country', async () => {
    await choose({ ...FROZEN, history: { countries: ['Peru', 'Norway'], cities: ['Cusco'], confirmed: [{ city: 'Oslo', country: 'Norway', at }] } });
    expect(body()).toContain('Cities (2)');
    await click([...document.querySelectorAll('label')].find((l) => l.textContent === 'Norway')!);
    await set(el('open-backup-currency-main'), 'EUR');
    await submit();
    const { getVisited } = await import('@/core/places/visited');
    expect(getVisited()).toMatchObject({ countries: ['Peru'], cities: ['Cusco'] });
  });
});

describe('a file that is known here', () => {
  it('the same file: no second trip, and my things are chosen', async () => {
    await withOpenTrip(FROZEN);
    await choose(FROZEN);
    expect(body()).toContain('You already opened this file as Coast.');
    expect(el('open-backup-new').disabled).toBe(true);
    expect(el('open-backup-mine').checked).toBe(true);
    await submit();
    expect(focused()).toBe('Finished adding to Coast');
    expect(body()).toContain('Nothing was added to your journal');
    expect(body()).toContain('2 shared links and map anchors stay in the file.');
  });

  it('a later backup of the same trip: a warning, and a second copy is possible', async () => {
    await withOpenTrip(FROZEN);
    await choose({ ...FROZEN, exportedAt: '2026-12-01T00:00:00.000Z' });
    expect(body()).toContain('You already have this trip as Coast. A new trip would be a second copy.');
    expect(el('open-backup-mine').checked).toBe(true);
    await click(el('open-backup-new'));
    expect(el('open-backup-submit').textContent).toBe('Open as a new trip');
  });

  it('of a trip that is not open: nothing but the way there, or a second copy', async () => {
    await withOpenTrip(FROZEN);
    const coast = app.getActiveTripId();
    app.joinTrip(OPEN);
    await load();
    await choose(FROZEN);
    expect(body()).toContain('Open Coast first.');
    expect(el('open-backup-mine').disabled).toBe(true);
    expect(el('open-backup-submit')).toBeNull();
    await click(el('open-backup-go'));
    expect(onGo).toHaveBeenCalledWith(coast);

    await choose({ ...FROZEN, exportedAt: '2026-12-01T00:00:00.000Z' });
    expect(el('open-backup-new').checked).toBe(false);
    expect(el('open-backup-submit')).toBeNull();
    await click(el('open-backup-new'));
    expect(el('open-backup-submit')).not.toBeNull();
  });

  it('asks again when the trips changed after the file was read', async () => {
    await withOpenTrip(FROZEN);
    await choose(FROZEN);
    app.joinTrip(OPEN);
    await submit();
    expect(focused()).toBe('Your trips changed in the meantime. Check what is chosen and try again.');
    expect(el('open-backup-go').textContent).toBe('Go to Coast');
    expect(slot('journal')).toBeNull();
  });

  it('asks again when another trip was opened and the file matches neither', async () => {
    const other = '33333333-3333-4333-8333-333333333333';
    await choose({ ...FROZEN, trip: { name: 'Coast' } });
    await click(el('open-backup-mine'));
    app.joinTrip(other);
    await submit();
    expect(focused()).toBe('Your trips changed in the meantime. Check what is chosen and try again.');
    expect([slot('journal'), localStorage.getItem(`trip:${other}:journal`)]).toEqual([null, null]);
  });
});

describe('my things', () => {
  it('into another trip: names both trips and the days outside, and adds nothing shared', async () => {
    await choose({ ...FROZEN, trip: { name: 'Coast' } });
    expect(body()).toContain('This file was made from Coast, not from Hill trip.');
    expect(body()).toContain('1 journal day in the file is outside the dates of Hill trip.');
    await click(el('open-backup-mine'));
    expect(el('open-backup-name')).toBeNull();
    await submit();
    expect(focused()).toBe('Finished adding to Hill trip');
    expect(el('open-backup-added').textContent).toContain('journal days1');
    expect(slot('journal')).toHaveLength(1);
    expect([slot('itinerary'), slot('expenses'), slot('myPlaces'), slot('docsChecklist')]).toEqual([null, null, null, null]);
    expect(el('open-backup-reload')).not.toBeNull();
  });

  it('that stop halfway say what is in, and the next try adds the rest', async () => {
    localStorage.setItem(`trip:${OPEN}:journal`, JSON.stringify([entry('2031-05-04', 'Here')]));
    localStorage.setItem(`trip:${OPEN}:ice`, JSON.stringify({ bloodType: 'A+' }));
    const file = {
      ...FROZEN,
      domains: { journal: [entry('2031-05-03', 'Fog'), entry('2031-05-04', 'File')] },
      photos: { meta: [photo('a', { kind: 'expense', expenseId: 'gone' })], blobs: { a: 'data:image/jpeg;base64,AQID' } },
      ice: { bloodType: 'B-' },
    };
    await choose(file);
    expect(body()).toContain('Your emergency card is in the file.');
    expect(body()).not.toContain('B-');
    await click(el('open-backup-mine'));
    h.beforePut = () => ({ ok: false, reason: 'quota' });
    await submit();
    expect(focused()).toBe('There is not enough space on this device. Open the file again to add the rest.');
    expect(el('open-backup-added').textContent).toContain('photos1');
    expect(el('open-backup-reload')).not.toBeNull();

    h.beforePut = null;
    await submit();
    const { textContent } = el('open-backup-added');
    expect(textContent).toContain('pictures1');
    expect(textContent).toContain('Your journal stays as it is: Sunday, May 4, 2031.');
    expect(textContent).toContain('1 field of your emergency card differs from the file and stays as it is.');
    expect(textContent).toContain('1 photo belongs to an expense or document this trip does not have.');
    expect(slot('journal').map((e: Env) => e.text).sort()).toEqual(['Fog', 'Here']);
  });
});

it('names every loss before the button', async () => {
  const plan = (date: string, ...ids: string[]) => ({
    date, city: `City ${date}`, country: 'main', items: ids.map((id) => ({ id, title: id, category: 'food' })),
  });
  const days = Array.from({ length: 51 }, (_, i) => plan(new Date(Date.UTC(2031, 0, 1 + i)).toISOString().slice(0, 10)));
  await choose({
    ...FROZEN,
    domains: {
      itinerary: { schemaVersion: 5, updatedAt: at, payload: [...days, plan('2035-01-01', 'late'), plan('2099-12-31', 'x', 'y')] },
      expenses: [{ id: 'a' }, { id: 'b' }],
      mystery: {},
    },
    photos: { meta: [photo('a')], blobs: {} },
  });
  for (const line of [
    '2 expenses cannot be read and will be left out.',
    '1 other part of the file cannot be read and will be left out.',
    '1 photo has no picture in this file. It was left out when the file was made.',
    "1 plan is outside the trip's dates.",
    '2 plans have no day.',
    '1 place is over the limit of 50 and will be left out. Its plans stay on their days.',
  ]) expect(body()).toContain(line);
});

it('warns when the photos may not fit', async () => {
  Object.defineProperty(navigator, 'storage', { value: { estimate: async () => ({ quota: 10, usage: 9 }) }, configurable: true });
  await choose(FROZEN);
  expect(el('open-backup-space')).not.toBeNull();
  delete (navigator as unknown as Env).storage;
});

it('shows what is wrong with a file, and only the file chosen last', async () => {
  await choose('no backup');
  expect(el('open-backup-error').textContent).toBe('That file is not valid JSON. No changes were made to your trip.');
  expect(document.activeElement).toBe(el('open-backup-error'));
  await chooseOnly({ ...FROZEN, trip: { name: 'First' } });
  await chooseOnly({ ...FROZEN, trip: { name: 'Second' } });
  await settle();
  expect(el('open-backup-error')).toBeNull();
  expect([...document.querySelectorAll('h4')].map((t) => t.textContent)).toEqual(['Second']);
});

it('on the trips page it keeps running while another form is open, and the list gets the trip', async () => {
  await load('hub');
  let store = () => {};
  h.beforePut = () => new Promise<void>((r) => (store = r));
  await choose(FROZEN);
  await set(el('open-backup-currency-main'), 'EUR');
  await submit();
  await click(el('trips-hub-log'));
  expect(el('open-backup').closest('[hidden]')).not.toBeNull();
  await act(async () => store());
  await settle(60);
  expect(el('trips-hub-list').textContent).toContain('Port Alder');
  await click(el('log-trip-cancel'));
  expect(el('open-backup').closest('[hidden]')).toBeNull();
  expect(el('open-backup-result').textContent).toContain('Port Alder is in your trips');
});
