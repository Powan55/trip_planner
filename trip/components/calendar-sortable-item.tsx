'use client';

// pure-move extraction from calendar-planner.tsx: the drag-and-drop LIST subcomponents
// (the sortable row + its droppable day column).
// Zero behavior change — this is the same code, same props, same markup/testids, lifted out to
// shrink calendar-planner.tsx. The category-icon map it renders was a file-local copy here; it
// now lives in the dependency-free `components/category-icon.tsx` so the two dialogs that used to
// carry their own copies can share it without pulling @dnd-kit in through this file.

import { useState, useRef, useId } from 'react';
import {
  Trash2, Edit3, GripVertical, Copy,
  MapPin, AlertTriangle, Sunset,
} from 'lucide-react';
import { useSortable } from '@dnd-kit/sortable';
import { useDroppable } from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import {
  TRIP_DATES, formatDate,
  ItineraryItem, CATEGORY_COLORS,
} from '@/lib/trip-data';
import { CATEGORY_ICON_MAP } from '@/components/category-icon';
import { formatRelativeTime } from '@/lib/relative-time';
import { describeItemTime } from '@/lib/item-time-display';
import { formatTimeAmPm } from '@/core/dates';
import { endsAfterSunset } from '@/lib/sun-times';

// Cross-friend attribution line: a small, muted
// "by {updatedBy} · {relative time}" under each item. Renders NOTHING when the item
// has no `updatedBy` — which is exactly the dormant / local-only-no-name case
// (attribution fields stay undefined there), so the portfolio build is unchanged.
// Static Tailwind classes; muted but contrast-safe on the card bg.
function AttributionLine({ item }: { item: ItineraryItem }) {
  if (!item.updatedBy) return null;
  const rel = formatRelativeTime(item.updatedAt);
  return (
    <p className="mt truncate">
      by {item.updatedBy}
      {rel ? ` · ${rel}` : ''}
    </p>
  );
}

// Sortable Item
export function SortableItem({ item, date, clashes, sunsetMin, selectMode, selected, highlighted, mapVisible, hasMarker, dragDisabled = false, onToggleSelect, onEdit, onDelete, onDuplicate, onLocate }: { item: ItineraryItem; date: string; clashes: boolean; sunsetMin?: number; selectMode: boolean; selected: boolean; highlighted: boolean; mapVisible: boolean; hasMarker: boolean; dragDisabled?: boolean; onToggleSelect: () => void; onEdit: () => void; onDelete: () => void; onDuplicate: (targetDate: string) => void; onLocate: () => void }) {
  // `dragDisabled` is how the planner says "this row's place is decided by its time": the day
  // list is chronological now, so a timed row cannot be dragged anywhere that would survive the
  // next render. Telling dnd-kit itself (rather than only hiding the grip) is what keeps the
  // KEYBOARD sensor consistent with the pointer one — a disabled row can neither be picked up
  // nor be dropped onto. Defaults to false, so any caller that has no opinion behaves exactly
  // as before.
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled: dragDisabled });
  // duplicate-item ("same dinner, another day"): the Copy button reveals a native
  // <select> of trip days; picking one calls onDuplicate(targetDate) — a fresh-id copy of
  // this item's content lands on that day (defaults to "this day" for a one-off copy). Native
  // select = keyboard/SR-accessible with no portal or focus-trap to hand-build.
  const [dupOpen, setDupOpen] = useState(false);
  const dupSelectId = useId();

  // swipe-to-delete (touch/pen only). A horizontal left-swipe on the ROW BODY
  // (not the grip — dnd owns that, not the action buttons) past the threshold routes
  // to the SAME onDelete → delete-undo handler; the visible Delete button stays
  // as the non-gesture a11y/keyboard path. It coexists with dnd-kit + scroll cleanly:
  // • drag lives on the grip's dnd listeners only → a body swipe never starts a drag;
  // • touch-action:pan-y keeps native vertical scroll → we engage ONLY once the move
  // is horizontal-dominant (else we bail and let the browser scroll);
  // • mouse is ignored (the Delete button is the pointer path), so desktop is untouched.
  // Snap-back is an instant state reset (no transition) — reduced-motion safe by default.
  const [swipeX, setSwipeX] = useState(0);
  const swipe = useRef<{ x: number; y: number; active: boolean; dx: number } | null>(null);
  const SWIPE_DELETE_PX = 96;
  const onSwipeDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || selectMode) return;
    swipe.current = { x: e.clientX, y: e.clientY, active: false, dx: 0 };
  };
  const onSwipeMove = (e: React.PointerEvent) => {
    const s = swipe.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!s.active) {
      // First real movement decides the gesture: vertical-dominant → release to the
      // browser (native scroll); horizontal-dominant → claim it as a swipe.
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) {
        swipe.current = null;
        return;
      }
      if (Math.abs(dx) < 8) return;
      s.active = true;
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* capture is best-effort (dispatched events under test have no live pointer) */
      }
    }
    s.dx = dx;
    // Left swipe drives the delete; a right pull is resisted (×0.25) so the row barely moves.
    setSwipeX(dx < 0 ? dx : dx * 0.25);
  };
  const onSwipeEnd = () => {
    const s = swipe.current;
    swipe.current = null;
    if (s && s.active && s.dx <= -SWIPE_DELETE_PX) onDelete();
    setSwipeX(0);
  };

  const dragTransform = CSS.Transform.toString(transform);
  const style = {
    transform: swipeX ? `${dragTransform ?? ''} translateX(${swipeX}px)`.trim() : (dragTransform ?? undefined),
    transition,
    opacity: isDragging ? 0.3 : swipeX < 0 ? Math.max(0.4, 1 + swipeX / 240) : 1,
  };
  const colors = CATEGORY_COLORS[item.category] ?? CATEGORY_COLORS.free;
  // Display rule: effectiveStartMinutes -> AM/PM + day-country
  // badge; legacy-only `time` -> verbatim, unbadged; else nothing.
  const timeInfo = describeItemTime(item, date);

  // `flex-wrap` + the body's 10rem basis is what pays for the 44px targets below: on a narrow
  // phone the action cluster drops to its own line instead of squeezing the title to ~90px.
  // At >=640px everything still fits on one line, so desktop layout is unchanged.
  // FILLED means committed, UNFILLED means not yet: an item with a real start time is STRUCK,
  // an untimed one is HOLLOW and drops a tier. The phase grouping already prints "Anytime" over
  // the untimed run, so the mark is redundant rather than the sole cue.
  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid={`calendar-item-${item.id}`}
      data-highlighted={highlighted ? 'true' : undefined}
      data-mark={timeInfo ? undefined : 'hollow'}
      data-drag-disabled={dragDisabled ? 'true' : undefined}
      aria-current={selected || highlighted ? 'true' : undefined}
      className="r group !flex flex-wrap items-start !gap-2"
    >
      {selectMode ? (
        /* The BOX stays 17px — a bigger checkbox glyph is not the fix. The label around it
           carries the 44px target (the `docs-checklist.tsx` idiom), and `items-start pt-1`
           keeps the glyph exactly where `mt-1` had it while the hit area grows downward. */
        <label className="shrink-0 inline-flex min-h-tap min-w-tap items-start justify-center pt-1 cursor-pointer">
          <input
            type="checkbox"
            checked={selected}
            onChange={onToggleSelect}
            aria-label={`Select ${item.title}`}
            data-testid={`calendar-item-select-${item.id}`}
            className="h-4 w-4 accent-primary cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none rounded"
          />
        </label>
      ) : dragDisabled ? (
        /* Same box, same alignment — but no button, so nothing invites a drag that the
           chronological order would immediately undo, and no dead control lands in the tab
           order or in the screen-reader tree. The dimmed glyph keeps the row's left edge
           lined up with the draggable ones below it.

           `text-ink-lo`, the flat dimmest tier — NOT `text-ink-lo/50`. The tiers are declared
           as hex vars so Tailwind cannot attach an opacity modifier to them, and a `/50` there
           emits no CSS at all, leaving the icon to inherit whatever the row's colour is (see the
           note beside the token declarations in tailwind.config.ts). The draggable grip is
           `text-ink-mid`, so one tier down reads as unavailable without going invisible. */
        <span
          aria-hidden="true"
          title="Timed plans are ordered by time"
          data-testid={`calendar-item-grip-locked-${item.id}`}
          className="shrink-0 inline-flex min-h-tap min-w-tap items-start justify-center pt-1 cursor-default text-ink-lo"
        >
          <GripVertical className="w-4 h-4" />
        </span>
      ) : (
        <button {...attributes} {...listeners} aria-label={`Reorder ${item.title}`} className="shrink-0 inline-flex min-h-tap min-w-tap items-start justify-center pt-1 cursor-grab active:cursor-grabbing text-ink-mid hover:text-ink-hi touch-none outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none rounded">
          <GripVertical className="w-4 h-4" />
        </button>
      )}
      <div
        className="flex-1 min-w-0 basis-[10rem]"
        data-testid={`calendar-row-swipe-${item.id}`}
        style={{ touchAction: 'pan-y' }}
        onPointerDown={onSwipeDown}
        onPointerMove={onSwipeMove}
        onPointerUp={onSwipeEnd}
        onPointerCancel={onSwipeEnd}
      >
        <div className="flex items-center gap-2 mb-1">
          <span className={colors.text} aria-hidden="true">{CATEGORY_ICON_MAP[item.category]}</span>
          <span title={item.title} className={`line-clamp-2 break-words text-t-body ${timeInfo ? 'font-semibold text-ink-hi' : 'font-medium text-ink-lo'}`}>{item.title}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-machine text-t-sm text-ink-mid" data-testid={`calendar-item-time-${item.id}`}>
          {timeInfo && (
            <span className="num text-ink-hi">
              {timeInfo.label}
              {timeInfo.badge && (
                <span className="pr pr--lo ml-1" data-testid={`calendar-item-time-badge-${item.id}`}>
                  {timeInfo.badge}
                </span>
              )}
            </span>
          )}
          {item.duration && <span className="min-w-0 [overflow-wrap:anywhere]">• {item.duration}</span>}
          {item.location && <span className="min-w-0 font-sans [overflow-wrap:anywhere]">• {item.location}</span>}
          {clashes && (
            <span
              title="Overlaps another timed item"
              aria-label="Overlaps another timed item"
              data-testid={`calendar-item-clash-${item.id}`}
              className="chip border-amber-500/60 text-amber-300"
            >
              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
              Overlap
            </span>
          )}
          {sunsetMin !== undefined && endsAfterSunset(item, sunsetMin) && (
            <span
              title={`Sunset is ${formatTimeAmPm(sunsetMin)}`}
              data-testid={`calendar-item-after-dark-${item.id}`}
              className="chip border-amber-500/60 text-amber-300"
            >
              <Sunset className="w-3 h-3" aria-hidden="true" />
              Ends after sunset {formatTimeAmPm(sunsetMin)}
            </span>
          )}
        </div>
        {item.notes && <p className="mt-1 line-clamp-1 text-t-sm text-ink-mid">{item.notes}</p>}
        <AttributionLine item={item} />
        {dupOpen && (
          <div className="mt-2 flex items-center gap-2" data-testid={`calendar-item-duplicate-picker-${item.id}`}>
            <label htmlFor={dupSelectId} className="sr-only">{`Duplicate ${item.title} to a day`}</label>
            <select
              id={dupSelectId}
              defaultValue=""
              data-testid={`calendar-item-duplicate-select-${item.id}`}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                const target = e.target.value;
                if (!target) return;
                onDuplicate(target);
                setDupOpen(false);
              }}
              className="flex-1 min-w-0 min-h-tap px-2 rounded-r1 bg-[rgb(var(--surface-low))] border-hair border-[color:var(--border-ui)] font-machine text-t-micro uppercase tracking-[0.11em] text-ink-hi outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <option value="" disabled>Copy to day…</option>
              {TRIP_DATES.map((d) => (
                <option key={d} value={d}>{formatDate(d)}{d === date ? ' (this day)' : ''}</option>
              ))}
            </select>
          </div>
        )}
      </div>
      {/* "show on map" — a PERSISTENT (non-hover) affordance, shown only when the
          split map is open AND this item resolves to a curated marker. Sets the shared
          highlight so the map emphasizes the stop; keyboard-focusable + labelled. */}
      {mapVisible && hasMarker && (
        <button
          onClick={onLocate}
          aria-label={`Show ${item.title} on map`}
          aria-pressed={highlighted}
          data-testid={`calendar-item-locate-${item.id}`}
          className={`shrink-0 mt-0.5 inline-flex min-h-tap min-w-tap items-start justify-center pt-1.5 rounded hover:bg-white/10 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${highlighted ? 'text-primary' : 'text-ink-mid hover:text-primary'}`}
        >
          <MapPin className={`w-3.5 h-3.5${highlighted ? ' fill-current [&>circle]:fill-surface-raised' : ''}`} />
        </button>
      )}
      {/* Hidden only where a mouse can hover to reveal them (touch tablets and landscape phones
          stay visible). `group-focus-within` mirrors `group-hover` so keyboard focus never lands
          on transparent buttons (B-3). */}
      <div className="ml-auto flex shrink-0 gap-1 transition-opacity motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-focus-within:opacity-100">
        <button onClick={() => setDupOpen((v) => !v)} aria-label={`Duplicate ${item.title}`} aria-expanded={dupOpen} data-testid={`calendar-item-duplicate-${item.id}`} className="inline-flex min-h-tap min-w-tap items-start justify-center pt-1.5 rounded hover:bg-white/10 text-ink-mid hover:text-white outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"><Copy className="w-3.5 h-3.5" /></button>
        <button onClick={onEdit} aria-label={`Edit ${item.title}`} data-testid={`calendar-item-edit-${item.id}`} className="inline-flex min-h-tap min-w-tap items-start justify-center pt-1.5 rounded hover:bg-white/10 text-ink-mid hover:text-white outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"><Edit3 className="w-3.5 h-3.5" /></button>
        <button onClick={onDelete} aria-label={`Delete ${item.title}`} data-testid={`calendar-item-delete-${item.id}`} className="inline-flex min-h-tap min-w-tap items-start justify-center pt-1.5 rounded hover:bg-[hsl(var(--destructive)/0.08)] text-ink-mid hover:text-destructive outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"><Trash2 className="w-3.5 h-3.5" /></button>
      </div>
    </div>
  );
}

// Droppable Day Column
export function DroppableDay({ dateStr, children }: { dateStr: string; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `day-${dateStr}` });
  return (
    <div ref={setNodeRef} className={`min-h-[3.5rem] transition-colors ${isOver ? 'bg-[rgb(62_216_255_/_0.10)] shadow-[inset_0_0_0_1px_hsl(var(--accent))]' : ''}`}>
      {children}
    </div>
  );
}
