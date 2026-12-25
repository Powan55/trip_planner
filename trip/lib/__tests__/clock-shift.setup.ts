const raw = process.env.SHIFT_DAYS ?? '';
if (!/^-?\d+$/.test(raw)) throw new Error(`SHIFT_DAYS must be a whole number of days, got "${raw}"`);

const off = Number(raw) * 86_400_000;
const now = Date.now;
Date.now = () => now() + off;
globalThis.Date = new Proxy(Date, {
  construct: (t, a, n) => Reflect.construct(t, a.length ? a : [now() + off], n),
});

export {};
