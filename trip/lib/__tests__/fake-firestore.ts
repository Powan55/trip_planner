// An in-memory Firestore for tests that check what ends up on the server. Mock the two modules with it:
//   vi.mock('@/lib/firebase-remote', async () => (await import('./fake-firestore')).firebaseRemote);
//   vi.mock('@/lib/firebase-config', async (orig) => ({ ...(await orig<object>()), ...(await import('./fake-firestore')).firebaseConfig }));

type Data = Record<string, unknown>;
type Ref = { path: string };
type SetOptions = { merge?: boolean; mergeFields?: string[] };

export const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const isMap = (v: unknown): v is Data => typeof v === 'object' && v !== null && !Array.isArray(v);
const deepMerge = (old: Data, next: Data): Data => {
  const out = { ...old };
  for (const [k, v] of Object.entries(next)) out[k] = isMap(out[k]) && isMap(v) ? deepMerge(out[k] as Data, v) : v;
  return out;
};

export const docs = new Map<string, Data>();
export let writes = 0;
/** Every path read or written, in order, with what a write sent. */
export const log: { op: 'read' | 'write'; path: string; data?: Data }[] = [];
export const server = {
  online: true,
  /** While set, a push waits here before it reads or writes anything. */
  hold: null as Promise<void> | null,
};
/** Plain writes land in the order they were made. A transaction does not wait for them. */
let line: Promise<void> = Promise.resolve();

export function forgetWrites(): void {
  writes = 0;
  log.length = 0;
}
export function resetServer(): void {
  docs.clear();
  server.online = true;
  server.hold = null;
  line = Promise.resolve();
  forgetWrites();
}

function set(ref: Ref, data: Data, { merge, mergeFields }: SetOptions = {}): void {
  writes += 1;
  log.push({ op: 'write', path: ref.path, data: clone(data) });
  const old = docs.get(ref.path) ?? {};
  if (mergeFields) docs.set(ref.path, { ...old, ...Object.fromEntries(mergeFields.map((k) => [k, clone(data[k])])) });
  else docs.set(ref.path, merge ? deepMerge(old, clone(data)) : clone(data));
}
const snapshot = (ref: Ref) => {
  log.push({ op: 'read', path: ref.path });
  return { exists: () => docs.has(ref.path), data: () => clone(docs.get(ref.path)) };
};
const refTo = (_db: unknown, ...segs: string[]): Ref => ({ path: segs.join('/') });
const metadata = { hasPendingWrites: false, fromCache: false };

export const fs = {
  doc: refTo,
  collection: refTo,
  serverTimestamp: () => 'server time',
  getDoc: async (ref: Ref) => snapshot(ref),
  getDocFromServer: async (ref: Ref) => {
    if (!server.online) throw new Error('unavailable');
    return snapshot(ref);
  },
  setDoc: async (ref: Ref, data: Data, opts?: SetOptions) => {
    if (!server.online) throw new Error('unavailable');
    const held = server.hold;
    line = line.then(() => held ?? undefined).then(() => set(ref, data, opts));
    return line;
  },
  /** Field paths of two parts at most, like `members.uid`. */
  updateDoc: async (ref: Ref, data: Data) => {
    const nested = Object.entries(data).map(([k, v]) => {
      const [top, key] = k.split('.');
      return [top, key ? { [key]: v } : v];
    });
    set(ref, Object.fromEntries(nested), { merge: true });
  },
  runTransaction: async (_db: unknown, fn: (tx: unknown) => Promise<void>) => {
    if (!server.online) throw new Error('unavailable');
    await server.hold;
    return fn({ get: async (ref: Ref) => snapshot(ref), set });
  },
  /** The first snapshot only: of a collection when the path has an odd number of parts, else of a document. */
  onSnapshot: (ref: Ref, next: (snap: unknown) => void) => {
    const inside = [...docs.keys()].filter((p) => p.startsWith(`${ref.path}/`) && !p.slice(ref.path.length + 1).includes('/'));
    const rows = inside.map((p) => ({ id: p.slice(ref.path.length + 1), data: () => clone(docs.get(p)) }));
    const isDoc = ref.path.split('/').length % 2 === 0;
    const snap = isDoc ? { ...snapshot(ref), metadata } : { docs: rows, metadata };
    let live = true;
    queueMicrotask(() => live && next(snap));
    return () => {
      live = false;
    };
  },
};

const handle = () => Promise.resolve({ db: {}, fs, uid: 'uid' });
export const firebaseRemote = { getRemote: handle, getSharedRemote: handle, isPermissionDenied: () => false };
export const firebaseConfig = { isRemoteConfigured: () => true, isTripRemoteConfigured: () => true };
