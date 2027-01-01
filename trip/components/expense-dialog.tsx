'use client';

import { useState, useEffect, useRef, useId } from 'react';
import { createPortal } from 'react-dom';
import { m } from 'framer-motion';
import { toast } from 'sonner';
import { X, Check, Users } from 'lucide-react';
import { CATEGORY_COLORS, type ItineraryCategory } from '@/lib/trip-data';
import { CATEGORY_ICON_MAP } from '@/components/category-icon';
import {
  legCurrency, currencySymbol, formatMoney, parseAmountInput, MAX_AMOUNT,
  BUDGET_CATEGORIES, LEGS, isLeg, type CurrencyCode, type Leg,
} from '@/core/budget/model';
import { legLabel } from '@/lib/leg-label';
import { useExpenses } from '@/hooks/use-expenses';
import PhotoAttach from '@/components/photo-attach';
import { overlayPanelMotion } from '@/lib/motion';
import { expenseCurrency, type Expense } from '@/core/budget/expenses';
import { useActiveTraveler } from '@/hooks/use-active-traveler';
import { rosterForActiveTrip, rosterAccent } from '@/lib/token-auth';
import { useTripPeople } from '@/lib/trip-people';
import { useModalKeys } from '@/hooks/use-modal-keys';

/**
 * Fast expense-log dialog. A NEW, lightweight modal, deliberately
 * separate from the itinerary add dialog (`add-to-itinerary-dialog.tsx`), reached via the
 * `expense:open` event + `ExpenseLogHost` — the itinerary quick-add FAB is left single-purpose.
 * It writes expenses THROUGH the reactive store (`useExpenses`), so the budget
 * panel's spent/remaining updates live via the shared CustomEvent.
 *
 * SUB-5s LOG (the UX constraint IS the DoD): open → amount is AUTOFOCUSED (`inputMode="decimal"`,
 * numeric keypad on mobile) → tap a one-tap category chip → the leg is PRESET (usually correct,
 * no tap) → Save (Enter also saves). Amount + category are the only required fields.
 *
 * MODAL CONTRACT (mirrors AddToItineraryDialog exactly): portal to `document.body`, first-field
 * autofocus + parent-owned focus-return (the host's `AnimatePresence onExitComplete`), pinned
 * action footer, and — from `hooks/use-modal-keys.ts`, shared with that dialog — the
 * document-level Esc, the Tab-trap and the `body[data-dialog-open]` flag while open.
 * Reduced-motion is honored by framer via the global reduced-motion CSS.
 *
 * EDIT MODE: pass an `expense` and the fields preset from it; Save calls `updateExpense`. Delete
 * lives in the budget panel's list (not here) — this dialog is add/edit only.
 */

export interface ExpenseDialogProps {
  open: boolean;
  /** Preset leg (usually correct with zero taps — resolved by the host from the trip clock). */
  presetLeg: Leg;
  /** Preset date the expense is attributed to ('YYYY-MM-DD'); optional. */
  presetDate?: string;
  /** Edit mode: an existing expense to preset from + update on Save. Absent ⇒ add mode. */
  expense?: Expense;
  onClose(): void;
}

export default function ExpenseDialog({
  open,
  presetLeg,
  presetDate,
  expense,
  onClose,
}: ExpenseDialogProps) {
  const { addExpense, updateExpense, expenses } = useExpenses();
  const { traveler } = useActiveTraveler();
  const isEdit = expense != null;
  // The split roster for the ACTIVE trip: fixed TRAVELERS on the default pack,
  // derived from self, expense history and the trip's members on a custom trip.
  // The "me" default for the payer is the active traveler, else the first roster name (the /plan gate means an active traveler is the
  // norm; a custom trip with no history + no traveler yields an empty roster and no split UI).
  const { me, names } = useTripPeople();
  const others = [...names].filter(([uid, name]) => uid !== me && name).map(([, name]) => name);
  const allNames = rosterForActiveTrip(expenses, others);
  const onTrip = [traveler?.name ?? '', ...others].map((n) => n.toLowerCase());
  const sharedNames = allNames
    .map((name) => ({ name, count: onTrip.filter((n) => n === name.toLowerCase()).length }))
    .filter(({ count }) => count > 1);
  const meName = traveler?.name ?? allNames[0] ?? '';

  // Portal mount guard: `createPortal(…, document.body)` must not run during the
  // static-export prerender. The dialog only mounts on a user action (post-hydration), so this
  // is satisfied immediately on open; it keeps `document` untouched on the server.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Form state. Amount is a raw string (controlled) so a mid-edit blank is possible; the store
  // sanitizes on write. Leg/category preset from the edit target else the props.
  const [amount, setAmount] = useState<string>('');
  const [leg, setLeg] = useState<Leg>(presetLeg);
  // Kept apart from the leg: a stored row may be in another currency than its leg.
  const [cur, setCur] = useState<CurrencyCode>(legCurrency(presetLeg));
  // `string`, not `ItineraryCategory` (#150): editing an expense whose category this build does
  // not recognise must not throw assigning `expense.category` below. The chip grid only ever
  // WRITES one of the 10 known values (`setCategory(cat)`, `cat: ItineraryCategory`), so a
  // forward category just shows with no chip highlighted until the user picks a known one — the
  // Save value is otherwise preserved verbatim, not coerced to a guess.
  const [category, setCategory] = useState<string>('food');
  const [note, setNote] = useState<string>('');
  // Split — opt-in, default collapsed = the fast path. `paidBy` defaults to me; `members`
  // to everyone (an even split among the whole roster). Enabling with ≥1 member writes paidBy+split.
  const [splitOn, setSplitOn] = useState<boolean>(false);
  const [paidBy, setPaidBy] = useState<string>(meName);
  // null = not touched, so names that load after the dialog opened still count as everyone.
  const [picked, setPicked] = useState<string[] | null>(null);
  const splitMembers = picked ?? allNames;

  // Re-seed the form whenever the dialog (re)opens, so a reused instance never shows stale values.
  useEffect(() => {
    if (!open) return;
    setCur(expense ? expenseCurrency(expense) : legCurrency(presetLeg));
    if (expense) {
      setAmount(expense.amount > 0 ? String(expense.amount) : '');
      setLeg(expense.leg);
      setCategory(expense.category);
      setNote(expense.note ?? '');
      const hasSplit = Array.isArray(expense.split) && expense.split.length > 0;
      setSplitOn(hasSplit);
      setPaidBy(expense.paidBy ?? meName);
      setPicked(hasSplit ? expense.split! : null);
    } else {
      setAmount('');
      setLeg(presetLeg);
      setCategory('food');
      setNote('');
      setSplitOn(false);
      setPaidBy(meName);
      setPicked(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, expense?.id, presetLeg]);

  const toggleMember = (name: string) => {
    setPicked((prev) => {
      const cur = prev ?? allNames;
      return cur.includes(name) ? cur.filter((m) => m !== name) : [...cur, name];
    });
  };

  // Stable ids for label/aria wiring.
  const baseId = useId();
  const titleId = `${baseId}-modal-title`;
  const amountFieldId = `${baseId}-amount`;
  const categoryLabelId = `${baseId}-category-label`;
  const legLabelId = `${baseId}-leg-label`;
  const noteFieldId = `${baseId}-note`;

  const panelRef = useRef<HTMLDivElement>(null);
  const amountInputRef = useRef<HTMLInputElement>(null);

  const sym = currencySymbol(cur);
  // An untouched prefilled amount is kept verbatim: imports may hold values the input bounds
  // reject (huge, sub-cent, fractional JPY), and a note-only edit must not round or block them.
  const untouched = isEdit && !!expense && expense.amount > 0 && amount === String(expense.amount);
  const parsedAmount = untouched ? expense!.amount : parseAmountInput(amount, cur);
  const amountValid = parsedAmount !== null;
  // Save is blocked until a positive amount (category always has a value — chips, not empty).
  const saveDisabled = !amountValid;

  const handleSave = () => {
    if (parsedAmount === null) return; // guard (the button is also disabled)
    const value = parsedAmount;
    const trimmedNote = note.trim();
    // On a leg this device does not know, `cur` is only a guess: keep what the row had.
    const currency = isLeg(leg) ? cur : expense?.currency;
    // Split fields: ON ⇒ payer + members; OFF ⇒ undefined (add: dropped by sanitize = byte-identical
    // fast path; edit: explicitly CLEARS a previously-split expense back to the fast path).
    const splitOK = splitOn && splitMembers.length > 0;
    const splitFields = {
      paidBy: splitOK ? paidBy : undefined,
      split: splitOK ? splitMembers : undefined,
    };
    if (isEdit && expense) {
      updateExpense(expense.id, {
        leg,
        category,
        amount: value,
        currency,
        date: presetDate,
        note: trimmedNote || undefined,
        ...splitFields,
      });
      toast.success(`Updated ${formatMoney(value, cur)} ${category}`);
    } else {
      addExpense({
        leg,
        category,
        amount: value,
        currency,
        date: presetDate,
        note: trimmedNote || undefined,
        ...splitFields,
      });
      toast.success(`Logged ${formatMoney(value, cur)} ${category}`);
    }
    onClose();
  };

  // On open: focus the amount input.
  // Re-assert shortly after in case the open animation steals focus.
  useEffect(() => {
    const timer = setTimeout(() => {
      const panel = panelRef.current;
      if (panel && !panel.contains(document.activeElement)) {
        amountInputRef.current?.focus();
        amountInputRef.current?.select();
      }
    }, 50);
    return () => clearTimeout(timer);
  }, []);

  // Document-level Esc + the panel's Tab-trap + the `body[data-dialog-open]` flag the itinerary
  // FAB hides on, from the one shared hook. Registering there is also what makes a single
  // Escape close only this dialog when it is open over a sheet (D-527).
  const handleKeyDown = useModalKeys(panelRef, onClose);

  if (!mounted) return null;

  return createPortal(
    <m.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70"
      onClick={onClose}
    >
      <m.div
        ref={panelRef}
        data-testid="expense-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleKeyDown}
        // D-292: a dialog is Tier 3 whatever route opened it (issue #24). The scale-from-0.9
        // spring this used to carry is exactly what that tier revokes; the shared calm entrance
        // lives with the primitive (`components/ui/sheet-dark.tsx`), gated by `lib/motion.ts`.
        {...overlayPanelMotion()}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
        className="w-full max-w-md bg-[rgb(var(--surface-low))] border-hair border-[color:var(--border-ui)] rounded-r2 max-h-[90dvh] flex flex-col overflow-hidden"
      >
        {/* Pinned header */}
        <div className="flex items-start justify-between gap-3 px-5 sm:px-6 pt-5 sm:pt-6 pb-4 shrink-0">
          <div className="min-w-0">
            <h3 id={titleId} className="pr pr--l text-ink-hi">
              {isEdit ? 'Edit expense' : 'Log an expense'}
            </h3>
            <p className="text-t-sm text-ink-mid mt-1 truncate">
              {isEdit ? 'Update the amount, category, or leg.' : 'A meal, a taxi, a ticket — a few taps.'}
            </p>
          </div>
          <button
            type="button"
            data-testid="expense-cancel"
            onClick={onClose}
            aria-label="Close dialog"
            className="shrink-0 inline-flex items-center justify-center min-h-tap min-w-tap rounded-r1 hover:bg-white/5 hover:text-ink-hi text-ink-mid outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6">
          <div className="space-y-4 pb-1">
            {/* Amount — the autofocused, "type first" field */}
            <div>
              <label htmlFor={amountFieldId} className="pr pr--lo mb-1 block">
                Amount ({cur}) *
              </label>
              <div className="relative">
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-ink-lo ${sym === 'Rs' ? 'left-3 text-sm' : 'left-3 text-base'}`}
                >
                  {sym}
                </span>
                <input
                  id={amountFieldId}
                  ref={amountInputRef}
                  data-testid="expense-amount-input"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  value={amount}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAmount(e.target.value)}
                  onKeyDown={(e: React.KeyboardEvent) => {
                    // Enter saves from the amount field (sub-5s: type → Enter).
                    if (e.key === 'Enter' && !saveDisabled) {
                      e.preventDefault();
                      handleSave();
                    }
                  }}
                  placeholder="0"
                  autoComplete="off"
                  aria-describedby={amount !== '' && !amountValid ? `${amountFieldId}-hint` : undefined}
                  className={`w-full rounded-lg border border-[color:var(--border-ui)] bg-surface/60 py-2.5 pr-3 text-base text-white placeholder:text-ink-lo focus:outline-none focus-visible:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/60 ${sym.length > 2 ? 'pl-16' : sym.length > 1 ? 'pl-9' : 'pl-8'}`}
                />
              </div>
              {amount !== '' && !amountValid && (
                <p id={`${amountFieldId}-hint`} className="mt-1 text-t-sm text-ink-mid">
                  Enter an amount above 0, up to {formatMoney(MAX_AMOUNT, cur)}.
                </p>
              )}
            </div>

            {/* Leg toggle — preset, one tap to override */}
            <div>
              <span id={legLabelId} className="pr pr--lo mb-1 block">Leg</span>
              {/* B-5: `role="group"` + `aria-pressed`, NOT radiogroup/radio. The composite
                  role promises arrow-key navigation and a roving tabIndex that this toggle
                  never implemented; a wrong role is worse than none. */}
              <div
                role="group"
                aria-labelledby={legLabelId}
                data-testid="expense-leg-toggle"
                className="flex gap-2"
              >
                {/* the legs come from the ACTIVE trip (core/budget/model's LEGS, derived
                    from the pack) instead of a hardcoded nepal/japan pair — a custom trip shows
                    its own single leg with its own label, not two foreign countries. */}
                {LEGS.map((l) => {
                  const active = leg === l;
                  return (
                    <button
                      key={l}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setLeg(l);
                        setCur(legCurrency(l));
                      }}
                      data-testid={`expense-leg-${l}`}
                      className={`chip min-h-tap flex-1 justify-center px-4 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface focus-visible:outline-none ${
                        active ? 'chip--struck bg-white/5' : 'hover:bg-white/5 hover:text-ink-hi'
                      }`}
                    >
                      <span aria-hidden="true">{currencySymbol(legCurrency(l))}</span>
                      {legLabel(l)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Category chips — one-tap, always a value (required, no empty state) */}
            <div>
              <span id={categoryLabelId} className="pr pr--lo mb-1 block">Category *</span>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2" role="group" aria-labelledby={categoryLabelId}>
                {BUDGET_CATEGORIES.map((cat) => {
                  const colors = CATEGORY_COLORS[cat];
                  const isActive = category === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      aria-pressed={isActive}
                      aria-label={`Category: ${cat}`}
                      data-testid={`expense-category-${cat}`}
                      className={`flex flex-col items-center justify-start gap-1 min-h-[3rem] px-0.5 py-2 rounded-r1 border-hair transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
                        isActive ? `${colors.text} border-current bg-white/5` : 'border-transparent text-ink-lo hover:bg-white/5 hover:text-ink-hi'
                      }`}
                    >
                      {CATEGORY_ICON_MAP[cat]}
                      <span className="pr pr--lo capitalize tracking-normal max-sm:text-[0.65rem] leading-tight text-center break-words w-full text-current">{cat}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Note (optional) */}
            <div>
              <label htmlFor={noteFieldId} className="pr pr--lo mb-1 block">Note</label>
              <input
                id={noteFieldId}
                data-testid="expense-note-input"
                maxLength={200}
                value={note}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNote(e.target.value)}
                className="w-full min-h-tap px-3 py-2 rounded-r1 bg-[rgb(var(--surface))] border-hair border-[color:var(--border-ui)] text-t-body text-ink-hi placeholder:text-ink-lo focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                placeholder="e.g., Ramen at Ichiran"
                autoComplete="off"
              />
            </div>

            {/* Split — opt-in. Collapsed = the fast path (nothing written). */}
            <div className="rounded-r1 border-hair border-[color:hsl(var(--border))]">
              <button
                type="button"
                data-testid="expense-split-toggle"
                aria-expanded={splitOn}
                onClick={() => setSplitOn((v) => !v)}
                className="pr flex min-h-tap w-full items-center justify-between gap-2 rounded-r1 px-3 text-left text-ink-hi transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex items-center gap-2">
                  <Users className="h-3.5 w-3.5 text-ink-lo" aria-hidden="true" />
                  Split with others
                </span>
                <span aria-hidden="true" className={`text-ink-lo transition-transform ${splitOn ? 'rotate-90' : ''}`}>
                  ›
                </span>
              </button>

              {splitOn && (
                <div className="flex flex-col gap-3 px-3 pb-3 pt-1" data-testid="expense-split-panel">
                  {sharedNames.map(({ name, count }) => (
                    <p key={name} data-testid="expense-same-name" className="text-t-sm text-ink-mid">
                      {`${count === 2 ? 'Two' : count} people here are called ${name}. Their costs are counted together.`}
                    </p>
                  ))}
                  {/* Payer */}
                  <div>
                    <span id={`${baseId}-payer-label`} className="pr pr--lo mb-1 block">Paid by</span>
                    <div role="group" aria-labelledby={`${baseId}-payer-label`} className="flex flex-wrap gap-2">
                      {allNames.map((name) => {
                        const active = paidBy === name;
                        return (
                          <button
                            key={name}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setPaidBy(name)}
                            data-testid={`expense-payer-${name}`}
                            className={`chip min-h-tap gap-1.5 px-3 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                              active ? 'chip--struck bg-white/5' : 'hover:bg-white/5 hover:text-ink-hi'
                            }`}
                          >
                            <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: rosterAccent(name) }} />
                            {name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Members (split evenly among) */}
                  <div>
                    <span id={`${baseId}-members-label`} className="pr pr--lo mb-1 block">Split evenly among</span>
                    <div role="group" aria-labelledby={`${baseId}-members-label`} className="flex flex-wrap gap-2">
                      {allNames.map((name) => {
                        const active = splitMembers.includes(name);
                        return (
                          <button
                            key={name}
                            type="button"
                            aria-pressed={active}
                            onClick={() => toggleMember(name)}
                            data-testid={`expense-split-member-${name}`}
                            className={`chip min-h-tap gap-1.5 px-3 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                              active ? 'chip--struck bg-white/5' : 'hover:bg-white/5 hover:text-ink-hi'
                            }`}
                          >
                            <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: rosterAccent(name) }} />
                            {name}
                          </button>
                        );
                      })}
                    </div>
                    {splitMembers.length === 0 ? (
                      <p className="mt-1.5 font-machine text-t-sm text-[color:var(--marigold)]" data-testid="expense-split-hint">
                        Pick at least one person, or this stays a personal expense.
                      </p>
                    ) : (
                      <p className="mt-1.5 font-machine text-t-sm text-ink-mid" data-testid="expense-split-hint">
                        {amountValid
                          ? `${formatMoney((parsedAmount ?? 0) / splitMembers.length, cur)} each`
                          : `Split ${splitMembers.length} ways`}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* — receipt photos. Edit-mode only: a receipt attaches by the expense's id, which
                exists only after the row is saved (log first, then edit to add a receipt). Local-only
                IndexedDB blobs, zero egress — no photo field ever touches the synced Expense. */}
            {isEdit && expense && (
              <PhotoAttach
                owner={{ kind: 'expense', expenseId: expense.id }}
                heading="Receipt"
                altPlaceholder="e.g. Ramen receipt, Ichiran"
              />
            )}
          </div>
        </div>

        {/* Pinned action footer */}
        <div className="shrink-0 px-5 sm:px-6 pt-4 pb-5 sm:pb-6 border-t-2 border-[color:hsl(var(--border))]">
          <button
            onClick={handleSave}
            data-testid="expense-save"
            disabled={saveDisabled}
            className="btn w-full px-4 focus-visible:outline-none"
          >
            <Check className="w-4 h-4" />
            {isEdit ? 'Update expense' : 'Save expense'}
          </button>
        </div>
      </m.div>
    </m.div>,
    document.body,
  );
}
