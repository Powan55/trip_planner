/**
 * Budget ⇄ leaf-field bridge. PURE + framework-free.
 *
 * The budget syncs as a SINGLETON LWW-per-field doc, so this module is the ONE place that:
 * - `flattenBudget` — turns a `BudgetModel` into its canonical dotted leaf paths (`homeCurrency`,
 * each set `rates.{CODE}`, `legBudgets.{nepal,japan}`, and each PRESENT
 * `categoryBudgets.{leg}.{category}`).
 * - `unflattenBudget` — rebuilds a `BudgetModel` from a leaf-path map (inverse of flatten).
 * - `modelToFields` / `fieldsToModel` — convert between a model (+ its per-field HLC map) and the
 * Firestore field-doc shape (`BudgetFields`, `core/sync/merge-budget.ts`). A CLEARED field
 * (a KNOWN path stamped in `sync.fieldHlc` but with no live value) round-trips as a stamped
 * `null`; a stamped path this build cannot name is emitted only with the value the model holds.
 * - `stampBudgetChanges` — the edit stamper: diff prev vs next flatten, advance the HLC of exactly
 * the CHANGED leaf paths (via `nextSyncStamp`). Gated on `isRemoteConfigured()` by the CALLER
 * (`use-budget`) — dormant never calls it.
 */

import {
  BUDGET_CATEGORIES,
  LEGS,
  normalizeModel,
  type BudgetModel,
  type Leg,
} from './model';
import type { ItineraryCategory } from '@/lib/trip-data';
import { isSafeTripSegment } from '@/core/storage/gateway';
import { seedHlcFromLegacy } from '@/core/sync/hlc';
import { firstSyncStamp, nextSyncStamp } from '@/core/sync/stamp';
import type { BudgetFields } from '@/core/sync/merge-budget';

/** A leaf value carried in the flattened map. */
type FieldValue = number | string;

/** Every currency code is a known path, so no later build can meet a rate this one could not name. */
const RATE_PATH = /^rates\.([A-Z]{3})$/;

/**
 * Flatten a model to its canonical leaf paths → value. A rate or a category budget is included
 * ONLY when set (> 0), matching `normalizeModel` (which drops the others) so flatten/normalize
 * agree on which paths exist.
 */
export function flattenBudget(model: BudgetModel): Record<string, FieldValue> {
  const flat: Record<string, FieldValue> = { homeCurrency: model.homeCurrency };
  for (const [code, r] of Object.entries(model.rates)) {
    const path = `rates.${code}`;
    if (RATE_PATH.test(path) && typeof r === 'number' && r > 0) flat[path] = r;
  }
  // `legBudgets.{leg}` for each ACTIVE-pack leg — `.nepal` + `.japan` for the default pack.
  for (const leg of LEGS) flat[`legBudgets.${leg}`] = model.legBudgets[leg] ?? 0;
  for (const leg of LEGS) {
    const cats = model.categoryBudgets[leg];
    if (!cats) continue;
    for (const cat of BUDGET_CATEGORIES) {
      const amt = cats[cat];
      if (typeof amt === 'number' && amt > 0) flat[`categoryBudgets.${leg}.${cat}`] = amt;
    }
  }
  return flat;
}

/**
 * Tests a leaf path against those THIS BUILD can name — the superset `flattenBudget` draws from,
 * which is wider than any one model's flatten (a category budget is only flattened when set).
 * Anything else was written by a newer build, or for a leg this device has not heard of yet.
 */
function knownPaths(): (path: string) => boolean {
  const paths = new Set<string>(['homeCurrency']);
  for (const leg of LEGS) {
    paths.add(`legBudgets.${leg}`);
    for (const cat of BUDGET_CATEGORIES) paths.add(`categoryBudgets.${leg}.${cat}`);
  }
  return (path) => paths.has(path) || RATE_PATH.test(path);
}

// Generic leg segment — a leg id is any dot-free slug, known to this device or not.
const LEG_PATH = /^legBudgets\.([^.]+)$/;
const CATEGORY_PATH = /^categoryBudgets\.([^.]+)\.(.+)$/;

/**
 * Rebuild a `BudgetModel` from a leaf-path map (inverse of `flattenBudget`; NOT normalized).
 * Amounts for an unknown leg are kept: with the value gone and its stamp left, `modelToFields`
 * would send a clear to everyone as soon as this device learned the leg.
 */
export function unflattenBudget(flat: Record<string, FieldValue>): BudgetModel {
  const legBudgets: Record<Leg, number> = {};
  for (const leg of LEGS) legBudgets[leg] = Number(flat[`legBudgets.${leg}`] ?? 0);
  const model: BudgetModel = {
    version: 1,
    homeCurrency: String(flat.homeCurrency ?? 'USD'),
    rates: {},
    legBudgets,
    categoryBudgets: {},
  };
  for (const [path, v] of Object.entries(flat)) {
    const rate = RATE_PATH.exec(path);
    if (rate) model.rates[rate[1]] = Number(v);
    const m = LEG_PATH.exec(path) ?? CATEGORY_PATH.exec(path);
    if (!m || m[1] === '__proto__') continue;
    const [, leg, cat] = m;
    if (cat === undefined) {
      legBudgets[leg] = Number(v);
      continue;
    }
    // Own-key check: an id like `constructor` would otherwise resolve to the inherited function.
    if (!Object.prototype.hasOwnProperty.call(model.categoryBudgets, leg)) model.categoryBudgets[leg] = {};
    model.categoryBudgets[leg]![cat as ItineraryCategory] = Number(v);
  }
  return model;
}

/** The amount the model holds at a leg path outside `knownPaths`, if any. */
function unknownLegAmount(model: BudgetModel, path: string): number | undefined {
  const m = LEG_PATH.exec(path) ?? CATEGORY_PATH.exec(path);
  if (!m || !isSafeTripSegment(m[1])) return undefined; // also refuses `__proto__`
  const [, leg, cat] = m;
  const own = <T>(map: Partial<Record<string, T>> | undefined, key: string): T | undefined =>
    map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  return cat === undefined ? own(model.legBudgets, leg) : own(own(model.categoryBudgets, leg), cat);
}

/**
 * Convert a model (+ its per-field HLC map) into the Firestore field-doc. Every live leaf gets its
 * stamped HLC (or an oldest-possible seed HLC when unstamped, so a seeded default always loses to a
 * real edit). A KNOWN path stamped in `sync.fieldHlc` but with NO live value is a CLEARED field →
 * written as a stamped `null`, so the deletion propagates without a tombstone list.
 *
 * A stamped path this build CANNOT name is the opposite case. With a held amount it is sent under its
 * own stamp, so an edit still queued when the leg list changed is not lost. Without one it is
 * omitted: a slot saved by an older build may hold a peer's stamp without its value, and a clear
 * here wrote `{v:null}` under the PEER'S OWN stamp — and `mergeBudget`'s equal-HLC tie-break ranks
 * `"null"` above every number and quoted string, so it won on the server AND, resolving identically
 * from the other side, on the peer. Omitting it leaves the union to carry the peer's entry through —
 * the forward-key retention D-374/D-403 give the other synced domains.
 */
export function modelToFields(model: BudgetModel): BudgetFields {
  const flat = flattenBudget(model);
  const fieldHlc = model.sync?.fieldHlc ?? {};
  const known = knownPaths();
  const fields: BudgetFields = {};
  for (const [path, v] of Object.entries(flat)) {
    fields[path] = { v, hlc: fieldHlc[path] ?? seedHlcFromLegacy(undefined) };
  }
  for (const [path, hlc] of Object.entries(fieldHlc)) {
    if (path in flat) continue;
    const held = unknownLegAmount(model, path);
    if (known(path)) fields[path] = { v: null, hlc }; // stamped-null = cleared field
    else if (held !== undefined) fields[path] = { v: held, hlc };
  }
  return fields;
}

/**
 * Rebuild a normalized `BudgetModel` (with its `sync.fieldHlc`) from a merged field-doc. A stamp is
 * kept only while the model holds the value it came with. Otherwise the next push would send this
 * build's replacement, or a clear, under the peer's own stamp.
 */
export function fieldsToModel(fields: BudgetFields): BudgetModel {
  const flat: Record<string, FieldValue> = {};
  const fieldHlc: Record<string, string> = {};
  for (const [path, entry] of Object.entries(fields ?? {})) {
    if (!entry || typeof entry.hlc !== 'string') continue;
    fieldHlc[path] = entry.hlc;
    if (entry.v !== null && entry.v !== undefined) flat[path] = entry.v as FieldValue;
  }
  const model = unflattenBudget(flat);
  model.sync = { fieldHlc };
  const out = normalizeModel(model); // normalizeModel PRESERVES sync.fieldHlc
  const held = flattenBudget(out);
  for (const [path, v] of Object.entries(flat)) {
    if ((path in held ? held[path] : unknownLegAmount(out, path)) !== v) delete out.sync!.fieldHlc[path];
  }
  return out;
}

/**
 * Stamp every value the model holds, whatever legs this device knows, dropping older stamps. For a
 * model that is new to its trip: unstamped, it ties with the defaults of another device.
 */
export function stampWholeBudget(model: BudgetModel, physicalNow: number, actor: string): BudgetModel {
  const { hlc } = firstSyncStamp(physicalNow, actor);
  const paths = [
    'homeCurrency',
    ...Object.keys(model.rates).map((code) => `rates.${code}`),
    ...Object.keys(model.legBudgets).map((leg) => `legBudgets.${leg}`),
    ...Object.entries(model.categoryBudgets).flatMap(([leg, amounts]) =>
      Object.keys(amounts ?? {}).map((cat) => `categoryBudgets.${leg}.${cat}`),
    ),
  ];
  return { ...model, sync: { fieldHlc: Object.fromEntries(paths.map((path) => [path, hlc])) } };
}

/**
 * Stamp the CHANGED leaf paths of an edit with a fresh HLC. Diffs prev vs next
 * flatten; for each path whose value changed (added / edited / cleared), advances the HLC from that
 * path's previous stamp (monotonic, via `nextSyncStamp`). Unchanged paths keep their prior HLC.
 * The CALLER gates this on `isRemoteConfigured()` — dormant never stamps.
 */
export function stampBudgetChanges(
  prev: BudgetModel,
  next: BudgetModel,
  physicalNow: number,
  actor: string,
): BudgetModel {
  const prevFlat = flattenBudget(prev);
  const nextFlat = flattenBudget(next);
  const prevHlc = prev.sync?.fieldHlc ?? {};
  // A path this device cannot name keeps its stamp only with the amount it was made for. A reset or
  // restore changes the amount, and the old stamp on a missing or different one could beat a peer's.
  // The next snapshot brings both back.
  const known = knownPaths();
  const fieldHlc: Record<string, string> = Object.fromEntries(
    Object.entries(prevHlc).filter(([path]) => {
      if (known(path)) return true;
      const held = unknownLegAmount(next, path);
      return held !== undefined && held === unknownLegAmount(prev, path);
    }),
  );
  const paths = new Set([...Object.keys(prevFlat), ...Object.keys(nextFlat)]);
  for (const path of paths) {
    if (prevFlat[path] !== nextFlat[path]) {
      fieldHlc[path] = nextSyncStamp({ hlc: prevHlc[path] }, physicalNow, actor).hlc;
    }
  }
  return { ...next, sync: { fieldHlc } };
}
