// @vitest-environment jsdom
//
// The "Replace your current trip?" confirm on /plan/ guards an IRREVERSIBLE import — it replaces
// the itinerary, the journal and the photos. It used to be a hand-rolled `createPortal` whose
// entire modal contract was the two attributes `role="dialog" aria-modal="true"`: no Escape, no
// focus trap, no initial focus, no focus restore, and no `body[data-dialog-open]`, so the page
// scrolled behind the scrim and focus stayed on the `sr-only` file input — a screen-reader user
// was never told the dialog had opened, and Tab walked straight out into the navbar and the
// planner behind it.
//
// This pins the contract, not the implementation: open it, and every one of those must hold.
//
// Harness mirrors `time-picker-tab-trap.test.tsx` — plain react-dom/client via `act`, no
// @testing-library in this repo. Nothing is mocked away that the contract depends on: the dialog
// primitive is real, because it IS the fix.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// The panel's data layer is not what is under test; these are the seams it reads on mount.
vi.mock('@/components/itinerary-provider', () => ({
  useItineraryContext: () => ({ restorePlans: vi.fn() }),
}));
vi.mock('@/hooks/use-my-places', () => ({ useMyPlaces: () => ({ restoreMyPlaces: vi.fn() }) }));
vi.mock('@/hooks/use-docs', () => ({ useDocs: () => ({ restoreDocsChecklist: vi.fn() }) }));
vi.mock('@/hooks/use-expenses', () => ({ useExpenses: () => ({ restoreExpenses: vi.fn() }) }));
vi.mock('@/lib/firebase-config', () => ({ isTripRemoteConfigured: () => false }));
vi.mock('@/lib/token-auth', () => ({ getActiveTraveler: () => null }));
vi.mock('@/lib/itinerary-storage', () => ({ savePlans: vi.fn() }));
vi.mock('@/lib/trip-backup', () => ({
  downloadTripBackup: vi.fn(),
  importTripBackup: vi.fn(async () => ({ ok: false, error: 'not under test' })),
  backupAgeDays: vi.fn(async () => null),
  STALE_BACKUP_DAYS: 7,
}));

import BackupRestore from '@/components/backup-restore';
import { downloadTripBackup, importTripBackup } from '@/lib/trip-backup';
import { clearIce, saveIce } from '@/core/ice/ice';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function q<T extends HTMLElement = HTMLElement>(testId: string): T | null {
  return document.body.querySelector<T>(`[data-testid="${testId}"]`);
}

function must<T extends HTMLElement = HTMLElement>(testId: string): T {
  const el = q<T>(testId);
  if (!el) throw new Error(`missing [data-testid="${testId}"]`);
  return el;
}

async function flush(ms = 60): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

let root: Root;
let container: HTMLDivElement;

/** Picks a backup file through the real hidden <input>, exactly as the e2e specs drive it. */
async function openConfirm(): Promise<void> {
  const input = must<HTMLInputElement>('backup-import-input');
  const file = new File(['{}'], 'nepal-japan-trip-backup.json', { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flush();
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(createElement(BackupRestore)));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete document.body.dataset.dialogOpen;
});

describe('BackupRestore — the confirm dialog owns the modal contract', () => {
  it('moves focus INTO the dialog when it opens (it used to leave it on the sr-only file input)', async () => {
    const before = document.activeElement;
    await openConfirm();

    const dialog = must('backup-confirm-dialog');
    expect(dialog.contains(document.activeElement), 'focus is inside the dialog').toBe(true);
    expect(document.activeElement).not.toBe(before);
    // Cancel is the safe default for a destructive, irreversible choice.
    expect(document.activeElement).toBe(must('backup-confirm-cancel'));
  });

  it('is announced as a modal alert dialog, labelled and described by its own copy', async () => {
    await openConfirm();
    const dialog = must('backup-confirm-dialog');

    expect(dialog.getAttribute('role')).toBe('alertdialog');
    // Radix does not set this one — it hides the rest of the document with `aria-hidden`, which
    // `hideOthers` skips for any subtree holding an `aria-live` region, and this panel has one.
    // So the attribute is passed explicitly; losing it would be a silent regression.
    expect(dialog.getAttribute('aria-modal')).toBe('true');

    const labelId = dialog.getAttribute('aria-labelledby');
    const describedId = dialog.getAttribute('aria-describedby');
    expect(labelId, 'aria-labelledby').toBeTruthy();
    expect(describedId, 'aria-describedby').toBeTruthy();
    expect(document.getElementById(labelId!)?.textContent).toContain('Replace your current trip?');
    expect(document.getElementById(describedId!)?.textContent).toContain(
      'nepal-japan-trip-backup.json',
    );
    // One id per describedby target — two <AlertDialogDescription>s would collide on it.
    expect(
      Array.from(document.querySelectorAll('[id]')).filter((e) => e.id === describedId).length,
    ).toBe(1);
  });

  it('Escape dismisses it', async () => {
    await openConfirm();
    expect(q('backup-confirm-dialog')).not.toBeNull();

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    await flush();

    expect(q('backup-confirm-dialog'), 'dismissed by Escape').toBeNull();
  });

  it('traps Tab — focus cannot reach the page behind the scrim', async () => {
    await openConfirm();
    const dialog = must('backup-confirm-dialog');
    const outside = must('backup-import-trigger'); // a real focusable in the page behind

    const inside = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
    expect(inside.length).toBeGreaterThan(1);

    // Anything in the page behind must be unreachable while the dialog is up.
    act(() => outside.focus());
    await flush(0);
    expect(dialog.contains(document.activeElement), 'focus pulled back into the dialog').toBe(true);

    // And Tab off the last focusable wraps to the first rather than falling through.
    act(() => inside[inside.length - 1].focus());
    act(() => {
      dialog.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      );
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('returns focus to the page when it closes', async () => {
    const trigger = must('backup-import-trigger');
    act(() => trigger.focus());
    await openConfirm();
    expect(document.activeElement).not.toBe(trigger);

    act(() => must('backup-confirm-cancel').click());
    await flush();

    expect(q('backup-confirm-dialog')).toBeNull();
    expect(document.activeElement, 'focus restored to the control that opened it').toBe(trigger);
  });

  it('sets body[data-dialog-open] while open and clears it after (the FAB seam)', async () => {
    expect(document.body.dataset.dialogOpen).toBeUndefined();
    await openConfirm();
    expect(document.body.dataset.dialogOpen, 'scroll-lock / FAB flag').toBe('1');

    act(() => must('backup-confirm-cancel').click());
    await flush();
    expect(document.body.dataset.dialogOpen).toBeUndefined();
  });
});

// `importTripBackup` drops any domain that fails its validate gate and names the survivors in
// `restored`. The panel used to read only `photosSkipped`, so a restore that dropped EVERYTHING
// rendered the same fixed "itinerary, journal, photos and more are back" as one that dropped
// nothing — on the surface a user reaches when something has already gone wrong.
describe('BackupRestore — the outcome reports what was actually restored', () => {
  const reload = vi.fn();

  beforeEach(() => {
    reload.mockClear();
    // jsdom has no navigation; the success path schedules a reload, and this is what counts it.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload },
    });
  });

  /** Confirm the import and let the awaited `importTripBackup` settle (no timers involved). */
  async function confirmAndSettle(): Promise<void> {
    act(() => must('backup-confirm-import').click());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('a restore that found nothing is a FAILURE (`ok:false`, refused before any write) — no success copy, and no reload', async () => {
    // `importTripBackup` refuses this shape itself now, before Phase B writes anything (a
    // `photos.meta: []`-only envelope used to still run `savePhotos([])` and wipe the live photo
    // index while reporting `restored: []`). The panel's job is just to render the refusal.
    vi.mocked(importTripBackup).mockResolvedValueOnce({
      ok: false,
      error:
        'Nothing in that file could be restored — no itinerary, journal, photos or other trip data was found in it. No changes were made to your trip.',
    });
    await openConfirm();
    await confirmAndSettle();

    expect(q('backup-status'), 'no success line').toBeNull();
    expect(must('backup-error').textContent).toContain('Nothing in that file could be restored');
    expect(must('backup-error').getAttribute('role')).toBe('alert');
    expect(reload).not.toHaveBeenCalled();
  });

  it('names the domains that came back, in a readable list', async () => {
    vi.mocked(importTripBackup).mockResolvedValueOnce({
      ok: true,
      restored: ['itinerary', 'journal', 'photos'],
      photosSkipped: 0,
      refused: [],
      dropped: [],
    });
    await openConfirm();
    await confirmAndSettle();

    expect(must('backup-status').textContent).toContain(
      'Trip restored — itinerary, journal and photos are back.',
    );
  });

  it('a partial restore names what was dropped, and the photo-skip count still rides along', async () => {
    // Domains that failed `spec.validate` were dropped. That used to read exactly like a clean
    // restore (#751).
    vi.mocked(importTripBackup).mockResolvedValueOnce({
      ok: true,
      restored: ['expenses', 'docsChecklist'],
      photosSkipped: 2,
      refused: [],
      dropped: ['journal', 'budget'],
    });
    await openConfirm();
    await confirmAndSettle();

    const text = must('backup-status').textContent ?? '';
    expect(text).toContain('Trip restored — expenses and documents checklist are back.');
    expect(text).toContain('2 photos came back without the image');
    expect(text).not.toContain('storage limit');
    expect(text).toContain('Not restored (damaged in the file, kept as they were): journal and budget.');
    expect(text).not.toContain('Not restored (storage is full)');
  });

  it('names the domains whose write was refused', async () => {
    vi.mocked(importTripBackup).mockResolvedValueOnce({
      ok: true,
      restored: ['itinerary'],
      photosSkipped: 0,
      refused: ['photos', 'expenses'],
      dropped: [],
    });
    await openConfirm();
    await confirmAndSettle();

    const text = must('backup-status').textContent ?? '';
    expect(text).toContain('Trip restored — itinerary is back.');
    expect(text).toContain('Not restored (storage is full): photos and expenses.');
  });
});

describe('BackupRestore — the emergency card box', () => {
  const box = () => q<HTMLInputElement>('backup-include-ice');
  const remount = () => {
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(createElement(BackupRestore)));
  };
  const backUp = () => act(async () => must('backup-export-button').click());

  beforeEach(() => {
    vi.mocked(downloadTripBackup).mockReset();
    vi.mocked(downloadTripBackup).mockResolvedValue({ filename: 'f', missing: 0, omitted: 0 });
  });
  afterEach(() => clearIce());

  it('is not shown when the card is empty', async () => {
    expect(box()).toBeNull();
    await backUp();
    expect(downloadTripBackup).toHaveBeenLastCalledWith(undefined, false);
  });

  it('is a labelled native box, off at first and off again after a backup that worked', async () => {
    saveIce({ bloodType: 'O neg' });
    remount();
    expect(box()!.type).toBe('checkbox');
    expect(box()!.tabIndex).toBe(0);
    expect(box()!.labels![0].textContent).toBe('Include my emergency card (medical and contact details)');
    expect(box()!.checked).toBe(false);

    const stored = JSON.stringify({ ...localStorage });
    act(() => box()!.click());
    expect(box()!.checked).toBe(true);
    await backUp();
    expect(downloadTripBackup).toHaveBeenLastCalledWith(undefined, true);
    expect(must('backup-status').textContent).toBe('Backed up your trip to f with your emergency card.');
    expect(box()!.checked).toBe(false);
    await backUp();
    expect(must('backup-status').textContent).toBe('Backed up your trip to f.');
    expect(downloadTripBackup).toHaveBeenLastCalledWith(undefined, false);

    act(() => box()!.click());
    remount();
    expect(box()!.checked).toBe(false);
    expect(JSON.stringify({ ...localStorage })).toBe(stored);
  });

  it('stays ticked when the backup fails, so a retry still includes the card', async () => {
    saveIce({ bloodType: 'O neg' });
    remount();
    act(() => box()!.click());
    vi.mocked(downloadTripBackup).mockRejectedValueOnce(new Error('nope'));
    await backUp();
    expect(q('backup-error')).not.toBeNull();
    expect(box()!.checked).toBe(true);
    await backUp();
    expect(downloadTripBackup).toHaveBeenLastCalledWith(undefined, true);
  });
});
