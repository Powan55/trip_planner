'use client';

// Next.js NATIVE root error boundary. This ONE file is special: it
// fires only when the ROOT layout itself throws, which means `app/layout.tsx`
// (and everything it renders — ThemeProvider, Tailwind's globals.css, fonts)
// never mounted. Per Next's App Router convention this file must render its
// OWN complete `<html><body>` and cannot rely on Tailwind utility classes or
// app chrome being available, so every value here is a LITERAL that names the
// token it copies. Kept minimal on purpose: a reload is the only reliable
// recovery once the layout has failed.
//
// The literals, and what each is a copy of. They cannot be `var()` — nothing
// declared them on this document — so the comment is the only tie there is:
//   #0E1B20  --background   the page, and the text on the button
//   #EAF2F4  --text-hi      text and the button
//   #A3B7BE  --text-mid
//   #7C949D  --border-ui    the panel edge
import { useState } from 'react';
import { applyWaitingUpdate } from '@/lib/apply-sw-update';

const FIELD = '#0E1B20';
const TEXT_HI = '#EAF2F4';
const TEXT_MID = '#A3B7BE';
const EDGE = '#7C949D';

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '1.5rem',
          background: FIELD,
          color: TEXT_HI,
          fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
        }}
      >
        <div
          role="alert"
          style={{
            maxWidth: '28rem',
            width: '100%',
            border: `2px solid ${EDGE}`,
            borderRadius: '2px',
            padding: '1.75rem 1.5rem',
          }}
        >
          <p
            style={{
              margin: '0 0 0.9rem',
              fontSize: '0.8125rem',
              fontWeight: 600,
              letterSpacing: '0.13em',
              textTransform: 'uppercase',
              color: TEXT_MID,
            }}
          >
            System · Shell did not start
          </p>
          <h1 style={{ fontSize: '1.5rem', fontWeight: 700, margin: '0 0 0.75rem', lineHeight: 1.15 }}>
            The app hit a problem
          </h1>
          <p style={{ fontSize: '0.9375rem', color: TEXT_MID, margin: '0 0 1.5rem', lineHeight: 1.5 }}>
            Reloading usually fixes this. Your trip plans and itinerary are safe — they&apos;re
            stored on this device, not lost.
          </p>
          <button
            aria-disabled={busy}
            aria-busy={busy}
            onClick={async () => {
              if (busy) return;
              setBusy(true);
              // Take a waiting worker first, or the reload is served the same cached shell.
              await applyWaitingUpdate();
              // Reset first (Next's own recovery); a full reload backs it up
              // in case the crash left module state broken.
              try {
                reset();
              } finally {
                window.location.reload();
              }
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '100%',
              minHeight: '48px',
              background: TEXT_HI,
              color: FIELD,
              border: '2px solid transparent',
              borderRadius: '24px',
              padding: '0.625rem 1.5rem',
              fontFamily: 'inherit',
              fontSize: '1rem',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {busy ? 'Reloading…' : 'Reload'}
          </button>
        </div>
      </body>
    </html>
  );
}
