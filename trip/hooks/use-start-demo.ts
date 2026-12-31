import { useState } from 'react';
import { isDemo, readString, STORAGE_KEYS } from '@/core/storage/gateway';
import { withBasePath } from '@/lib/base-path';

export type StartDemoState = 'idle' | 'busy' | 'failed';

/** Open the demo trip in this tab, or put it back as it was. The loader's code arrives on the press. */
export function useStartDemo() {
  const [state, setState] = useState<StartDemoState>('idle');
  const start = async () => {
    setState('busy');
    const ok = await import('@/lib/demo').then((m) => m.startDemo()).catch(() => false);
    // Storage can refuse the fresh copy after the old one was dropped. Then there is no demo to stay in.
    const gone = isDemo() && readString('session', STORAGE_KEYS.demo) === null;
    if (ok || gone) window.location.replace(withBasePath('/'));
    else setState('failed');
  };
  return { state, start };
}
