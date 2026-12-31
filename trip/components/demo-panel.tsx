'use client';

import { closeDemo } from '@/core/storage/gateway';
import { useStartDemo } from '@/hooks/use-start-demo';
import { withBasePath } from '@/lib/base-path';

const BLOCK = 'border-y-2 border-border bg-surface-low px-gut py-4';

/** Stands in for the trip list and the settings while the demo trip is open. */
export default function DemoPanel() {
  const { state, start } = useStartDemo();
  const busy = state === 'busy';
  const leave = () => {
    closeDemo();
    window.location.replace(withBasePath('/'));
  };

  return (
    <section
      aria-labelledby="demo-panel-title"
      data-testid="demo-panel"
      className="mx-auto w-full max-w-5xl pb-16"
    >
      <div className={BLOCK}>
        <h2 id="demo-panel-title" className="pr pr--l text-ink-hi">
          This is a demo
        </h2>
        <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
          The trip, the people, both rooms and the train times are made up. The places are real, but
          check opening days and prices before you go. Everything you change stays in this tab and is
          gone when you close it.
        </p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            onClick={start}
            disabled={busy}
            aria-busy={busy || undefined}
            data-testid="demo-start-over"
            className="btn px-4"
          >
            Start over
          </button>
          <button
            type="button"
            onClick={leave}
            disabled={busy}
            data-testid="demo-leave"
            className="btn btn--2 px-4"
          >
            Leave the demo
          </button>
        </div>
        {state === 'failed' && (
          <p role="alert" data-testid="demo-error" className="mt-3 max-w-2xl text-t-body text-ink-hi">
            The demo could not start over, so what you changed is still here. Check your connection and
            try again.
          </p>
        )}
        <p className="mt-4 max-w-2xl text-t-body text-ink-mid">
          Want to plan your own? Leave the demo and create an account.
        </p>
      </div>
    </section>
  );
}

/** The way in for someone who is signed in. */
export function DemoRow() {
  const { state, start } = useStartDemo();
  const busy = state === 'busy';
  return (
    <div className="mx-auto -mt-12 w-full max-w-5xl pb-16">
      <div className={`${BLOCK} flex flex-wrap items-center gap-x-4 gap-y-2`}>
        <button
          type="button"
          onClick={start}
          disabled={busy}
          aria-busy={busy || undefined}
          data-testid="trips-demo"
          className="btn btn--2 px-4"
        >
          Look around the demo
        </button>
        <p className="text-t-sm text-ink-mid">
          A made-up trip. What you change in it stays in this tab, and your own trips stay as they are.
        </p>
        {state === 'failed' && (
          <p role="alert" data-testid="demo-error" className="w-full text-t-body text-ink-hi">
            The demo could not open. Check your connection, or allow site data, and try again.
          </p>
        )}
      </div>
    </div>
  );
}
