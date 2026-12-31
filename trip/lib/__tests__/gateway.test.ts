// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  STORAGE_KEYS,
  readString,
  writeString,
  removeKey,
  hasKey,
  readJson,
  writeJson,
  identityStore,
  uiPrefs,
  clockOverride,
  favoritesStore,
  iceStore,
  journalStore,
  packingStore,
  photosStore,
  shareInboxStore,
  tourStore,
  legibilityPrefs,
  mapWakeLockPrefs,
  installHintStore,
  isQuotaError,
  notifyQuotaExceeded,
  weatherCache,
  wipeAllTripData,
  getActiveTripId,
  DEFAULT_TRIP_ID,
} from '@/core/storage/gateway';

/**
 * Typed storage gateway (D-097 LOCKED) — the ONE module fronting the non-itinerary
 * persisted keys. These tests pin the properties the design note demands and the three
 * back-compat risks it calls out:
 *   - SSR no-op (no window → read fallback / write no-op, never throws)
 *   - never-throw on quota / disabled storage
 *   - key-presence semantics (D-018 signal)
 *   - store-per-key routing (local vs SESSION for the clock override — D-075)
 *   - clearIdentity clears BOTH name + token (cross-module ownership, risk 2)
 *   - nightlife pref is String(boolean), lenient `=== 'true'` parse, NOT JSON (risk 3)
 *   - on-disk key strings + value shapes byte-identical to the pre-gateway code
 *
 * The gateway is the on-disk contract for a LIVE, sync-enabled site, so "the stored bytes
 * are exactly what the old inline code wrote" is asserted directly (not just via behavior).
 */

describe('storage gateway (D-097)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  // ── Key registry: the exact on-disk strings are frozen (back-compat) ──────
  describe('STORAGE_KEYS — the on-disk key strings are byte-identical', () => {
    it('pins every non-itinerary persisted key literal verbatim', () => {
      expect(STORAGE_KEYS.userName).toBe('tripPlannerUserName');
      expect(STORAGE_KEYS.token).toBe('tripPlannerToken');
      expect(STORAGE_KEYS.nightlifeVisible).toBe('nightlife_section_visible');
      expect(STORAGE_KEYS.todayOverride).toBe('tripPlannerTodayOverride');
    });

    it('now OWNS the itinerary keys too (D-210 — moved into the registry from the Vault)', () => {
      // Historically the itinerary Vault kept its two literals OUT of the registry. D-210
      // moves them in (byte-identical strings) so keyFor() can trip-scope a non-default pack's
      // itinerary — the local-data-bleed fix. The default pack still grandfathers these bytes.
      expect(STORAGE_KEYS.itinerary).toBe('nepal_japan_itinerary');
      expect(STORAGE_KEYS.itineraryCorrupt).toBe('nepal_japan_itinerary_corrupt');
    });

    it('the theme has our own key, not the name every next-themes site on this origin shares', () => {
      expect(STORAGE_KEYS.theme).toBe('tripPlannerTheme');
    });
  });

  // ── Low-level primitives ──────────────────────────────────────────────────
  describe('primitives — store-per-key routing (local vs session)', () => {
    it('readString/writeString round-trip on the LOCAL store, isolated from session', () => {
      writeString('local', 'k', 'v');
      expect(readString('local', 'k')).toBe('v');
      expect(readString('session', 'k')).toBeNull(); // different backend
      expect(window.localStorage.getItem('k')).toBe('v');
      expect(window.sessionStorage.getItem('k')).toBeNull();
    });

    it('readString/writeString round-trip on the SESSION store, isolated from local', () => {
      writeString('session', 'k', 'v');
      expect(readString('session', 'k')).toBe('v');
      expect(readString('local', 'k')).toBeNull();
      expect(window.sessionStorage.getItem('k')).toBe('v');
      expect(window.localStorage.getItem('k')).toBeNull();
    });

    it('removeKey removes from the correct store only', () => {
      writeString('local', 'k', 'v');
      writeString('session', 'k', 'v');
      removeKey('local', 'k');
      expect(readString('local', 'k')).toBeNull();
      expect(readString('session', 'k')).toBe('v'); // session untouched
    });

    it('readString returns null for an absent key', () => {
      expect(readString('local', 'nope')).toBeNull();
    });

    it('hasKey reflects presence regardless of value, per store (D-018 signal)', () => {
      expect(hasKey('local', 'k')).toBe(false);
      writeString('local', 'k', ''); // present but empty
      expect(hasKey('local', 'k')).toBe(true);
      expect(hasKey('session', 'k')).toBe(false); // not on session
    });

    it('readJson returns the fallback on absent, and parses a stored object', () => {
      expect(readJson('local', 'j', { a: 1 })).toEqual({ a: 1 });
      writeJson('local', 'j', { a: 2, b: true });
      expect(readJson<{ a: number; b: boolean }>('local', 'j', { a: 0, b: false })).toEqual({
        a: 2,
        b: true,
      });
    });

    it('readJson returns the fallback (never throws) on corrupt JSON', () => {
      window.localStorage.setItem('j', '{not json');
      expect(readJson('local', 'j', { safe: true })).toEqual({ safe: true });
    });

    it('readJson returns the fallback for a slot holding a JSON SCALAR, so the gateway still never throws', () => {
      // `null`/`5`/`"x"` parse fine, so they used to be handed back typed as the caller's T. The
      // accessors that dereference the result directly then threw OUT of the gateway —
      // `weatherCache.get` does hasOwnProperty.call(map, city) and `.set` does map[city] = v, both
      // TypeError on null — and weatherCache is read during Home's render, so it took Home to its
      // error boundary. One guard in the shared primitive covers every such accessor.
      for (const scalar of ['null', '5', '"x"', 'true']) {
        window.localStorage.setItem('j', scalar);
        expect(readJson<Record<string, number>>('local', 'j', {})).toEqual({});
        expect(readJson<number[]>('local', 'j', [])).toEqual([]);
      }
      // Not overbroad: a stored object/array still comes back verbatim, and the `ABSENT` sentinel
      // callers (a SYMBOL fallback — backup.ts must tell an absent slot from a stored scalar) do
      // NOT get the gate applied to them.
      window.localStorage.setItem('j', '5');
      const ABSENT = Symbol('absent');
      expect(readJson<unknown>('local', 'j', ABSENT)).toBe(5);
    });

    it('keeps the first unreadable copy of a device-only slot before the next save overwrites it (#985)', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      window.localStorage.setItem(STORAGE_KEYS.journal, '[{"date":"2026-12-10","text":"day one"');
      expect(journalStore.get([])).toEqual([]);
      journalStore.set([{ date: '2026-12-11', text: 'new' }]);
      window.localStorage.setItem(STORAGE_KEYS.journal, 'second bad copy');
      journalStore.get([]);
      for (const store of [packingStore, photosStore, shareInboxStore, favoritesStore]) store.get([]);
      window.localStorage.setItem(STORAGE_KEYS.favorites, '5');
      favoritesStore.get([]);

      expect(JSON.parse(window.localStorage.getItem(STORAGE_KEYS.localRescue)!)).toEqual({
        journal: '[{"date":"2026-12-10","text":"day one"',
        favorites: '5',
      });
    });

    it('rescues under the active custom trip and leaves an unreadable rescue slot alone (#985)', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      window.localStorage.setItem(STORAGE_KEYS.activeTrip, 'trip-x');
      window.localStorage.setItem('trip:trip-x:packing', '{bad');
      packingStore.get([]);
      expect(JSON.parse(window.localStorage.getItem('trip:trip-x:localRescue')!)).toEqual({ packing: '{bad' });

      window.localStorage.setItem('trip:trip-x:localRescue', 'mangled');
      window.localStorage.setItem('trip:trip-x:photos', '{bad');
      photosStore.get([]);
      expect(window.localStorage.getItem('trip:trip-x:localRescue')).toBe('mangled');
    });

    it('rescues a slot that parses but sanitizes to nothing, and survives a refused rescue write (#1025)', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const onlyStrings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
      const stale = '[{"id":"old-shape"}]';

      window.localStorage.setItem(STORAGE_KEYS.favorites, stale);
      expect(favoritesStore.get<unknown>([], onlyStrings)).toEqual([{ id: 'old-shape' }]);
      expect(JSON.parse(window.localStorage.getItem(STORAGE_KEYS.localRescue)!)).toEqual({ favorites: stale });

      window.localStorage.removeItem(STORAGE_KEYS.localRescue);
      window.localStorage.setItem(STORAGE_KEYS.favorites, '["a"]');
      favoritesStore.get<unknown>([], onlyStrings);
      window.localStorage.setItem(STORAGE_KEYS.favorites, '[]');
      favoritesStore.get<unknown>([], onlyStrings);
      expect(window.localStorage.getItem(STORAGE_KEYS.localRescue)).toBeNull();

      const real = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
        if (k === STORAGE_KEYS.localRescue) throw new DOMException('full', 'QuotaExceededError');
        return real.call(this, k, v);
      });
      window.localStorage.setItem(STORAGE_KEYS.favorites, stale);
      expect(favoritesStore.get<unknown>([], onlyStrings)).toEqual([{ id: 'old-shape' }]);
      expect(window.localStorage.getItem(STORAGE_KEYS.localRescue)).toBeNull();
    });

    it('rescues a stored value whose array/object shape is the opposite of the fallback (#1031)', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      window.localStorage.setItem(STORAGE_KEYS.favorites, '{"a":1}');
      expect(favoritesStore.get<string[]>([])).toEqual([]);
      expect(JSON.parse(window.localStorage.getItem(STORAGE_KEYS.localRescue)!)).toEqual({ favorites: '{"a":1}' });

      window.localStorage.removeItem(STORAGE_KEYS.localRescue);
      window.localStorage.setItem(STORAGE_KEYS.ice, '["x"]');
      expect(iceStore.get<Record<string, string>>({})).toEqual({});
      expect(JSON.parse(window.localStorage.getItem(STORAGE_KEYS.localRescue)!)).toEqual({ ice: '["x"]' });

      window.localStorage.setItem('k', '[1]');
      expect(readJson<unknown>('local', 'k', null)).toEqual([1]);
    });

    it('weatherCache survives a slot someone else wrote as JSON null (the never-throw contract)', () => {
      window.localStorage.setItem(STORAGE_KEYS.weatherCache, 'null');
      expect(() => weatherCache.get('Kathmandu')).not.toThrow();
      expect(weatherCache.get('Kathmandu')).toBeNull();
      expect(() => weatherCache.set('Kathmandu', { tempC: 12 })).not.toThrow();
      expect(weatherCache.get<{ tempC: number }>('Kathmandu')).toEqual({ tempC: 12 });
    });
  });

  // ── SSR-safety (no window) ────────────────────────────────────────────────
  describe('SSR-safety — no window ⇒ read fallback / write no-op, never throws', () => {
    let savedWindow: typeof globalThis.window;

    beforeEach(() => {
      savedWindow = globalThis.window;
      // Simulate the server: no window. jsdom lets us delete + restore it.
      // @ts-expect-error — intentionally removing window for the SSR path.
      delete globalThis.window;
    });

    afterEach(() => {
      globalThis.window = savedWindow;
    });

    it('reads return the typed fallback and writes are inert (both stores)', () => {
      expect(() => {
        expect(readString('local', STORAGE_KEYS.token)).toBeNull();
        expect(readString('session', STORAGE_KEYS.todayOverride)).toBeNull();
        writeString('local', STORAGE_KEYS.token, 'x'); // no-op
        removeKey('session', STORAGE_KEYS.todayOverride); // no-op
      }).not.toThrow();
    });

    it('domain accessors are SSR-safe too', () => {
      expect(() => {
        expect(identityStore.getName()).toBeNull();
        expect(identityStore.getToken()).toBeNull();
        expect(uiPrefs.getNightlifeVisible()).toBeNull();
        expect(clockOverride.get()).toBeNull();
        identityStore.setName('x');
        identityStore.clearIdentity();
        clockOverride.set('2026-12-09');
      }).not.toThrow();
    });
  });

  // ── Never-throw on quota / disabled storage ───────────────────────────────
  describe('never-throw on quota / disabled storage', () => {
    it('writeString swallows a throwing setItem and does not propagate', () => {
      const spy = vi
        .spyOn(Storage.prototype, 'setItem')
        .mockImplementation(() => {
          throw new DOMException('QuotaExceededError');
        });
      expect(() => writeString('local', 'k', 'v')).not.toThrow();
      expect(spy).toHaveBeenCalled();
    });

    it('writeString reports whether the write landed (#666)', () => {
      expect(writeString('local', 'k', 'v')).toBe(true);
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      expect(writeString('local', 'k', 'v')).toBe(false);
    });

    it('writeJson swallows a throwing setItem', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('disabled');
      });
      expect(() => writeJson('local', 'k', { a: 1 })).not.toThrow();
    });

    it('readString swallows a throwing getItem and returns null', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('disabled');
      });
      expect(readString('local', 'k')).toBeNull();
      expect(hasKey('local', 'k')).toBe(false);
    });

    it('removeKey swallows a throwing removeItem', () => {
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new Error('disabled');
      });
      expect(() => removeKey('local', 'k')).not.toThrow();
    });

    it('writeJson silently drops an unserializable (cyclic) value without throwing', () => {
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      expect(() => writeJson('local', 'k', cyclic)).not.toThrow();
      expect(window.localStorage.getItem('k')).toBeNull(); // nothing written
    });
  });

  // ── The storage OBJECT itself being unreachable (#153) ────────────────────
  describe('#153 — a throwing window.localStorage property access degrades, never propagates', () => {
    /**
     * Blocked site data (Chrome/Edge with on-device site data off, Safari "Block All Cookies", a
     * sandboxed iframe) throws SecurityError on the property READ. There is no Storage object, so
     * the per-operation catches above never run — only the guard in `backing()` covers this. Runs
     * `fn` with both stores stubbed that way, and restores them whatever `fn` does.
     */
    function withUnreachableStorage(fn: () => void): void {
      const savedLocal = Object.getOwnPropertyDescriptor(window, 'localStorage');
      const savedSession = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
      const blocked: PropertyDescriptor = {
        configurable: true,
        get() {
          throw new DOMException('Access is denied for this document.', 'SecurityError');
        },
      };
      Object.defineProperty(window, 'localStorage', blocked);
      Object.defineProperty(window, 'sessionStorage', blocked);
      try {
        fn();
      } finally {
        if (savedLocal) Object.defineProperty(window, 'localStorage', savedLocal);
        if (savedSession) Object.defineProperty(window, 'sessionStorage', savedSession);
      }
    }

    it('reads fall back and writes stay inert on BOTH stores', () => {
      withUnreachableStorage(() => {
        expect(readString('local', STORAGE_KEYS.token)).toBeNull();
        expect(readString('session', STORAGE_KEYS.todayOverride)).toBeNull();
        expect(hasKey('local', STORAGE_KEYS.token)).toBe(false);
        expect(readJson('local', 'j', { safe: true })).toEqual({ safe: true });
        expect(() => {
          writeString('local', STORAGE_KEYS.token, 'x');
          writeJson('local', 'j', { a: 1 });
          removeKey('session', STORAGE_KEYS.todayOverride);
        }).not.toThrow();
      });
    });

    it('domain accessors and the teardown sweep degrade too', () => {
      withUnreachableStorage(() => {
        expect(() => {
          expect(identityStore.getName()).toBeNull();
          expect(identityStore.getPriorNames()).toEqual([]);
          expect(uiPrefs.getNightlifeVisible()).toBeNull();
          expect(clockOverride.get()).toBeNull();
          identityStore.clearIdentity();
          clockOverride.set('2026-12-09');
          wipeAllTripData();
        }).not.toThrow();
      });
    });

    it('getActiveTripId resolves the default pack — the module-scope boot path', () => {
      // core/dates/trip-dates.ts resolves the active trip at MODULE SCOPE and every route imports
      // it, so a throw on this path is a failed boot rather than a degraded read.
      withUnreachableStorage(() => {
        expect(getActiveTripId()).toBe(DEFAULT_TRIP_ID);
      });
    });

    it('restores the real stores afterwards (the stub cannot leak into later tests)', () => {
      withUnreachableStorage(() => {
        expect(readString('local', 'k')).toBeNull();
      });
      writeString('local', 'k', 'v');
      expect(window.localStorage.getItem('k')).toBe('v');
    });
  });

  // ── Reactive `trip:quota-exceeded` event on a detected quota failure ───
  describe('isQuotaError()', () => {
    it('true for a QuotaExceededError-named DOMException (code 22)', () => {
      expect(isQuotaError(new DOMException('nope', 'QuotaExceededError'))).toBe(true);
    });

    it('true for Firefox NS_ERROR_DOM_QUOTA_REACHED (code 1014)', () => {
      expect(isQuotaError(new DOMException('nope', 'NS_ERROR_DOM_QUOTA_REACHED'))).toBe(true);
    });

    it('false for a differently-named DOMException (e.g. disabled storage / SecurityError)', () => {
      expect(isQuotaError(new DOMException('nope', 'SecurityError'))).toBe(false);
    });

    it('false for a non-DOMException throw (plain Error, string, undefined)', () => {
      expect(isQuotaError(new Error('disabled'))).toBe(false);
      expect(isQuotaError('nope')).toBe(false);
      expect(isQuotaError(undefined)).toBe(false);
    });
  });

  describe('writeString/writeJson fire trip:quota-exceeded ONLY on a detected quota error', () => {
    it('writeString fires the event (with the key in detail) on a QuotaExceededError-shaped setItem throw', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      const handler = vi.fn();
      window.addEventListener('trip:quota-exceeded', handler);
      try {
        expect(() => writeString('local', 'k', 'v')).not.toThrow();
        expect(handler).toHaveBeenCalledTimes(1);
        const evt = handler.mock.calls[0][0] as CustomEvent<{ key: string }>;
        expect(evt.detail.key).toBe('k');
      } finally {
        window.removeEventListener('trip:quota-exceeded', handler);
      }
    });

    it('writeJson (delegates to writeString) also fires the event on a quota-shaped throw', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      const handler = vi.fn();
      window.addEventListener('trip:quota-exceeded', handler);
      try {
        expect(() => writeJson('local', 'k', { a: 1 })).not.toThrow();
        expect(handler).toHaveBeenCalledTimes(1);
      } finally {
        window.removeEventListener('trip:quota-exceeded', handler);
      }
    });

    it('does NOT fire on a non-quota failure (disabled storage / privacy mode) — stays silent', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('disabled');
      });
      const handler = vi.fn();
      window.addEventListener('trip:quota-exceeded', handler);
      try {
        expect(() => writeString('local', 'k', 'v')).not.toThrow();
        expect(handler).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('trip:quota-exceeded', handler);
      }
    });

    it('does NOT fire on a successful write', () => {
      const handler = vi.fn();
      window.addEventListener('trip:quota-exceeded', handler);
      try {
        writeString('local', 'k', 'v');
        expect(handler).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('trip:quota-exceeded', handler);
      }
    });

    it('NEVER-THROW is absolute: dispatchEvent itself throwing (e.g. a listener blowing up, which this jsdom rethrows synchronously) does not break the write or propagate', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('quota', 'QuotaExceededError');
      });
      vi.spyOn(window, 'dispatchEvent').mockImplementation(() => {
        throw new Error('listener blew up');
      });
      expect(() => writeString('local', 'k', 'v')).not.toThrow();
    });

    it('notifyQuotaExceeded itself never throws even with no CustomEvent support', () => {
      const original = globalThis.CustomEvent;
      // @ts-expect-error — simulate an environment without CustomEvent.
      delete globalThis.CustomEvent;
      try {
        expect(() => notifyQuotaExceeded('k')).not.toThrow();
      } finally {
        globalThis.CustomEvent = original;
      }
    });

    it('notifyQuotaExceeded is a no-op (never throws) with no window (SSR)', () => {
      const saved = globalThis.window;
      // @ts-expect-error — intentionally remove window for the SSR path.
      delete globalThis.window;
      try {
        expect(() => notifyQuotaExceeded('k')).not.toThrow();
      } finally {
        globalThis.window = saved;
      }
    });
  });

  // ── identityStore (keys 3 + 4) — incl. risk 2: clearIdentity clears BOTH ──
  describe('identityStore (keys 3 + 4)', () => {
    it('name round-trips on localStorage and trims on write (unchanged contract)', () => {
      identityStore.setName('  Alex  ');
      expect(identityStore.getName()).toBe('Alex');
      expect(window.localStorage.getItem('tripPlannerUserName')).toBe('Alex'); // on-disk value
    });

    it('token round-trips on localStorage under the exact key', () => {
      identityStore.setToken('Rina');
      expect(identityStore.getToken()).toBe('Rina');
      expect(window.localStorage.getItem('tripPlannerToken')).toBe('Rina');
    });

    it('RISK 2 — clearIdentity clears BOTH the token AND the name (sign-out)', () => {
      identityStore.setName('Sam');
      identityStore.setToken('Sam');
      identityStore.clearIdentity();
      expect(identityStore.getName()).toBeNull();
      expect(identityStore.getToken()).toBeNull();
      expect(window.localStorage.getItem('tripPlannerUserName')).toBeNull();
      expect(window.localStorage.getItem('tripPlannerToken')).toBeNull();
    });
  });

  // ── uiPrefs (key 7) — RISK 3: String(boolean), lenient `=== 'true'` parse ─
  describe('uiPrefs (key 7) — RISK 3: nightlife pref is String(boolean), NOT JSON', () => {
    it('getNightlifeVisible returns null when the key is ABSENT (preserves default)', () => {
      expect(uiPrefs.getNightlifeVisible()).toBeNull();
    });

    it('setNightlifeVisible writes String(boolean) — "true"/"false", not JSON', () => {
      uiPrefs.setNightlifeVisible(true);
      expect(window.localStorage.getItem('nightlife_section_visible')).toBe('true');
      uiPrefs.setNightlifeVisible(false);
      expect(window.localStorage.getItem('nightlife_section_visible')).toBe('false');
    });

    it('getNightlifeVisible parses leniently with `=== "true"` (round-trip both bools)', () => {
      uiPrefs.setNightlifeVisible(true);
      expect(uiPrefs.getNightlifeVisible()).toBe(true);
      uiPrefs.setNightlifeVisible(false);
      expect(uiPrefs.getNightlifeVisible()).toBe(false);
    });

    it('any non-"true" stored string reads as false (lenient, never JSON.parse)', () => {
      // A stored value that JSON.parse would choke on must NOT throw here.
      window.localStorage.setItem('nightlife_section_visible', 'yes');
      expect(uiPrefs.getNightlifeVisible()).toBe(false);
      window.localStorage.setItem('nightlife_section_visible', '1');
      expect(uiPrefs.getNightlifeVisible()).toBe(false);
    });
  });

  // ── clockOverride (key 8) — SESSION store only (D-075) ────────────────────
  describe('clockOverride (key 8) — SESSION store only (D-075)', () => {
    it('set/get round-trips a YYYY-MM-DD string on SESSION storage', () => {
      clockOverride.set('2026-12-09');
      expect(clockOverride.get()).toBe('2026-12-09');
      // on-disk: SESSION storage, NOT localStorage (the store-per-key invariant).
      expect(window.sessionStorage.getItem('tripPlannerTodayOverride')).toBe('2026-12-09');
      expect(window.localStorage.getItem('tripPlannerTodayOverride')).toBeNull();
    });

    it('clear removes the SESSION key (the `?today=off` path)', () => {
      clockOverride.set('2026-12-09');
      clockOverride.clear();
      expect(clockOverride.get()).toBeNull();
      expect(window.sessionStorage.getItem('tripPlannerTodayOverride')).toBeNull();
    });

    it('is isolated from localStorage — a local value of the same key is invisible', () => {
      window.localStorage.setItem('tripPlannerTodayOverride', '2099-01-01');
      expect(clockOverride.get()).toBeNull(); // reads SESSION only
    });
  });

  // ── favoritesStore (key 14) — mirrors journalStore/expensesStore exactly ─
  describe('favoritesStore (key 14)', () => {
    it('the on-disk key string is exactly nepal_japan_favorites (additive, no migration)', () => {
      expect(STORAGE_KEYS.favorites).toBe('nepal_japan_favorites');
      expect(STORAGE_KEYS.favorites).not.toBe(STORAGE_KEYS.itinerary);
      expect(STORAGE_KEYS.favorites).not.toBe(STORAGE_KEYS.journal);
    });

    it('get returns the fallback when absent', () => {
      expect(favoritesStore.get<string[]>([])).toEqual([]);
    });

    it('set → get round-trips a string[] of ids, stored as JSON under the key', () => {
      favoritesStore.set<string[]>(['na1', 'nf2']);
      expect(window.localStorage.getItem('nepal_japan_favorites')).toBe('["na1","nf2"]');
      expect(favoritesStore.get<string[]>([])).toEqual(['na1', 'nf2']);
    });

    it('a corrupt (non-JSON) slot returns the fallback, never throws', () => {
      window.localStorage.setItem('nepal_japan_favorites', '{not json');
      expect(() => favoritesStore.get<string[]>([])).not.toThrow();
      expect(favoritesStore.get<string[]>([])).toEqual([]);
    });

    it('SSR-safe: with no window, get returns the fallback and set is inert', () => {
      const saved = globalThis.window;
      // @ts-expect-error — intentionally remove window for the SSR path.
      delete globalThis.window;
      try {
        expect(() => {
          expect(favoritesStore.get<string[]>([])).toEqual([]);
          favoritesStore.set<string[]>(['x']); // no-op
        }).not.toThrow();
      } finally {
        globalThis.window = saved;
      }
    });
  });

  // ── tourStore (key 17) — first-run tour, exactly-once presence flag ─
  describe('tourStore (key 17)', () => {
    it('the on-disk key string is exactly nepal_japan_first_run_tour_seen (additive, no migration)', () => {
      expect(STORAGE_KEYS.firstRunTour).toBe('nepal_japan_first_run_tour_seen');
      expect(STORAGE_KEYS.firstRunTour).not.toBe(STORAGE_KEYS.itinerary);
    });

    it('hasSeenTour is false when unset (fresh browser)', () => {
      expect(tourStore.hasSeenTour()).toBe(false);
    });

    it('markTourSeen sets the presence flag and hasSeenTour reads it true', () => {
      tourStore.markTourSeen();
      expect(window.localStorage.getItem('nepal_japan_first_run_tour_seen')).toBe('1');
      expect(tourStore.hasSeenTour()).toBe(true);
    });

    it('EXACTLY-ONCE: once marked, a fresh tourStore read (simulating reload / a new module instance) still reports seen', () => {
      tourStore.markTourSeen();
      // Simulate "reload": nothing but the persisted localStorage bytes carries state across a
      // reload (no in-memory cache in this slot) — re-reading via the same accessor after the
      // mark is the reload-proof, since the accessor has no module-level cache to reset.
      expect(tourStore.hasSeenTour()).toBe(true);
      expect(hasKey('local', STORAGE_KEYS.firstRunTour)).toBe(true);
    });

    it('is on the LOCAL store, not session (must survive a reload, unlike chunkReloadGuard)', () => {
      tourStore.markTourSeen();
      expect(window.sessionStorage.getItem('nepal_japan_first_run_tour_seen')).toBeNull();
    });

    it('SSR-safe: with no window, hasSeenTour returns false and markTourSeen is inert, never throws', () => {
      const saved = globalThis.window;
      // @ts-expect-error — intentionally remove window for the SSR path.
      delete globalThis.window;
      try {
        expect(() => {
          expect(tourStore.hasSeenTour()).toBe(false);
          tourStore.markTourSeen(); // no-op
        }).not.toThrow();
      } finally {
        globalThis.window = saved;
      }
    });

    it('never throws when storage is disabled/throwing', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('disabled');
      });
      expect(() => tourStore.hasSeenTour()).not.toThrow();
      expect(tourStore.hasSeenTour()).toBe(false);
    });
  });

  // ── legibilityPrefs (key 18) — Travel Mode outdoor high-legibility toggle,
  //    mirrors uiPrefs (RISK 3 shape) exactly: String(boolean), NOT JSON ──────────
  describe('legibilityPrefs (key 18) — TM outdoor toggle, mirrors uiPrefs exactly', () => {
    it('the on-disk key string is exactly nepal_japan_travel_legibility (additive, no migration)', () => {
      expect(STORAGE_KEYS.travelLegibility).toBe('nepal_japan_travel_legibility');
      expect(STORAGE_KEYS.travelLegibility).not.toBe(STORAGE_KEYS.itinerary);
      expect(STORAGE_KEYS.travelLegibility).not.toBe(STORAGE_KEYS.nightlifeVisible);
    });

    it('get() returns null when the key is ABSENT (fresh browser default)', () => {
      expect(legibilityPrefs.get()).toBeNull();
    });

    it('set writes String(boolean) — "true"/"false", not JSON', () => {
      legibilityPrefs.set(true);
      expect(window.localStorage.getItem('nepal_japan_travel_legibility')).toBe('true');
      legibilityPrefs.set(false);
      expect(window.localStorage.getItem('nepal_japan_travel_legibility')).toBe('false');
    });

    it('get parses leniently with `=== "true"` (round-trip both bools)', () => {
      legibilityPrefs.set(true);
      expect(legibilityPrefs.get()).toBe(true);
      legibilityPrefs.set(false);
      expect(legibilityPrefs.get()).toBe(false);
    });

    it('any non-"true" stored string reads as false (lenient, never JSON.parse)', () => {
      window.localStorage.setItem('nepal_japan_travel_legibility', 'yes');
      expect(legibilityPrefs.get()).toBe(false);
    });

    it('is on the LOCAL store (survives a reload, unlike clockOverride)', () => {
      legibilityPrefs.set(true);
      expect(window.sessionStorage.getItem('nepal_japan_travel_legibility')).toBeNull();
      expect(window.localStorage.getItem('nepal_japan_travel_legibility')).toBe('true');
    });

    it('SSR-safe: with no window, get returns null and set is inert, never throws', () => {
      const saved = globalThis.window;
      // @ts-expect-error — intentionally remove window for the SSR path.
      delete globalThis.window;
      try {
        expect(() => {
          expect(legibilityPrefs.get()).toBeNull();
          legibilityPrefs.set(true); // no-op
        }).not.toThrow();
      } finally {
        globalThis.window = saved;
      }
    });

    it('never throws when storage is disabled/throwing', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('disabled');
      });
      expect(() => legibilityPrefs.get()).not.toThrow();
      expect(legibilityPrefs.get()).toBeNull();
    });
  });

  // ── mapWakeLockPrefs (key 41, #247) — /map screen-wake-lock toggle, mirrors
  //    legibilityPrefs/uiPrefs exactly: String(boolean), NOT JSON, absent = off ──────
  describe('mapWakeLockPrefs (key 41, #247) — /map wake-lock toggle, mirrors legibilityPrefs exactly', () => {
    it('the on-disk key string is exactly nepal_japan_map_wake_lock_enabled (additive, no migration)', () => {
      expect(STORAGE_KEYS.mapWakeLockEnabled).toBe('nepal_japan_map_wake_lock_enabled');
      expect(STORAGE_KEYS.mapWakeLockEnabled).not.toBe(STORAGE_KEYS.travelLegibility);
    });

    it('get() returns null when the key is ABSENT — the toggle starts OFF, never on by default', () => {
      expect(mapWakeLockPrefs.get()).toBeNull();
    });

    it('round-trips both bools via String(boolean), not JSON', () => {
      mapWakeLockPrefs.set(true);
      expect(window.localStorage.getItem('nepal_japan_map_wake_lock_enabled')).toBe('true');
      expect(mapWakeLockPrefs.get()).toBe(true);
      mapWakeLockPrefs.set(false);
      expect(window.localStorage.getItem('nepal_japan_map_wake_lock_enabled')).toBe('false');
      expect(mapWakeLockPrefs.get()).toBe(false);
    });

    it('never throws when storage is disabled/throwing', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('disabled');
      });
      expect(() => mapWakeLockPrefs.get()).not.toThrow();
      expect(mapWakeLockPrefs.get()).toBeNull();
    });
  });

  // ── installHintStore (key 30) — install-to-Home hint, exactly-once presence flag,
  //    mirrors tourStore (key 17) exactly ─────────────────────────────────────
  describe('installHintStore (key 30)', () => {
    it('the on-disk key string is exactly nepal_japan_install_hint_dismissed (additive, no migration)', () => {
      expect(STORAGE_KEYS.installHintDismissed).toBe('nepal_japan_install_hint_dismissed');
      expect(STORAGE_KEYS.installHintDismissed).not.toBe(STORAGE_KEYS.firstRunTour);
    });

    it('hasBeenDismissed is false when unset (fresh browser)', () => {
      expect(installHintStore.hasBeenDismissed()).toBe(false);
    });

    it('markDismissed sets the presence flag and hasBeenDismissed reads it true', () => {
      installHintStore.markDismissed();
      expect(window.localStorage.getItem('nepal_japan_install_hint_dismissed')).toBe('1');
      expect(installHintStore.hasBeenDismissed()).toBe(true);
    });

    it('is on the LOCAL store, not session (must survive a reload)', () => {
      installHintStore.markDismissed();
      expect(window.sessionStorage.getItem('nepal_japan_install_hint_dismissed')).toBeNull();
    });

    it('SSR-safe: with no window, hasBeenDismissed returns false and markDismissed is inert, never throws', () => {
      const saved = globalThis.window;
      // @ts-expect-error — intentionally remove window for the SSR path.
      delete globalThis.window;
      try {
        expect(() => {
          expect(installHintStore.hasBeenDismissed()).toBe(false);
          installHintStore.markDismissed(); // no-op
        }).not.toThrow();
      } finally {
        globalThis.window = saved;
      }
    });

    it('never throws when storage is disabled/throwing', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('disabled');
      });
      expect(() => installHintStore.hasBeenDismissed()).not.toThrow();
      expect(installHintStore.hasBeenDismissed()).toBe(false);
    });
  });

  // ── On-disk-unchanged proof: the session key ───────────────────────────────
  describe('on-disk value is byte-identical to the pre-gateway inline code', () => {
    it('today-override (session): gateway writes the SAME raw string the old inline setItem did', () => {
      // What trip-now.ts used to write: sessionStorage.setItem(key, param) — the raw date string.
      const param = '2026-12-31';
      clockOverride.set(param);
      expect(window.sessionStorage.getItem('tripPlannerTodayOverride')).toBe(param);
    });
  });
});
