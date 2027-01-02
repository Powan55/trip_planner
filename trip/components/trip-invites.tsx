'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Copy, Link2, Share2, X } from 'lucide-react';
import { useClipboardCopy } from '@/hooks/use-clipboard-copy';
import { useOnline } from '@/hooks/use-online';
import type { TripInvite } from '@/lib/invites-remote';

const fmt = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Single-use invite links (#641). Render it for an owner only: the rules refuse everyone else. */
export default function TripInvites({ tripId }: { tripId: string }) {
  // `undefined` = loading, `null` = could not be read.
  const [invites, setInvites] = useState<TripInvite[] | null | undefined>(undefined);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const createRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const online = useOnline();
  const { copy, error: copyError } = useClipboardCopy();

  const load = async () => {
    const { listInvites } = await import('@/lib/invites-remote');
    setInvites(await listInvites(tripId));
  };

  useEffect(() => {
    if (online) void load().catch(() => setInvites(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, tripId]);

  // After a revoke the focused row is gone; focus Create once it is enabled again.
  useEffect(() => {
    if (!busy && refocus.current) {
      refocus.current = false;
      createRef.current?.focus();
    }
  }, [busy]);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const { createInvite } = await import('@/lib/invites-remote');
      const url = await createInvite(tripId);
      if (!url) {
        setError('Couldn’t create an invite link. Only an owner can, and it needs a connection. Try again.');
        return;
      }
      setLink(url);
      setStatus(
        (await copy(url))
          ? 'Invite link copied. It works once, for 7 days.'
          : 'Invite link created. It works once, for 7 days.',
      );
      await load();
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    setStatus(null);
    if (link && (await copy(link))) setStatus('Invite link copied.');
  };

  const share = async () => {
    try {
      await navigator.share({ title: 'Trip invite', url: link! });
    } catch (err) {
      if ((err as Error).name !== 'AbortError') await copyLink();
    }
  };

  const revoke = async (token: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const { revokeInvite } = await import('@/lib/invites-remote');
      if (await revokeInvite(tripId, token)) {
        if (link?.endsWith(token)) setLink(null);
        setStatus('Invite cancelled. That link no longer works.');
        await load();
      } else {
        setError('Couldn’t cancel that invite. Try again.');
      }
    } finally {
      refocus.current = true;
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="trip-invites"
      className="border-hair border-border bg-surface-raised px-gut py-4"
    >
      <h3 className="pr pr--l text-ink-hi">Invite links</h3>
      <p className="mt-1 max-w-2xl text-t-body text-ink-mid">
        Each link lets one person join this trip. It stops working once used, after 7 days, or when
        you cancel it.
      </p>
      <button
        ref={createRef}
        type="button"
        onClick={create}
        disabled={busy || !online}
        aria-busy={busy}
        data-testid="trip-invites-create"
        className="btn mt-3 px-4"
      >
        <Link2 className="h-4 w-4" aria-hidden="true" />
        Create invite link
      </button>

      {link && (
        <>
          <code
            data-testid="trip-invites-link"
            className="mt-3 block min-h-tap break-all rounded-r1 border-hair border-[color:var(--border-ui)] bg-surface-overlay px-3 py-2.5 font-machine text-t-body leading-[1.6] text-ink-hi"
          >
            {link}
          </code>
          <div className="mt-2 flex flex-wrap gap-2">
            {typeof navigator.share === 'function' && (
              <button type="button" onClick={share} data-testid="trip-invites-share" className="btn btn--2 px-4">
                <Share2 className="h-4 w-4" aria-hidden="true" />
                Share link
              </button>
            )}
            <button type="button" onClick={copyLink} data-testid="trip-invites-copy" className="btn btn--2 px-4">
              <Copy className="h-4 w-4" aria-hidden="true" />
              Copy link
            </button>
          </div>
        </>
      )}

      <div aria-live="polite" className="mt-2">
        {status && (
          <p data-testid="trip-invites-status" className="text-t-body text-ink-mid">
            {status}
          </p>
        )}
      </div>
      {(error || copyError) && (
        <p
          role="alert"
          data-testid="trip-invites-error"
          className="err mt-1 flex items-center gap-2 text-t-body font-medium"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {error ?? copyError}
        </p>
      )}

      {invites === null ? (
        <p data-testid="trip-invites-unknown" className="mt-3 text-t-body text-ink-mid">
          Couldn&rsquo;t load the invites you already sent.
        </p>
      ) : invites?.length === 0 ? (
        <p data-testid="trip-invites-none" className="mt-3 text-t-body text-ink-mid">
          No invites waiting to be used.
        </p>
      ) : invites ? (
        <ul data-testid="trip-invites-list" className="mt-3 flex flex-col gap-2">
          {invites.map((inv) => (
            <li
              key={inv.token}
              data-testid="trip-invites-row"
              className="flex min-h-tap items-center gap-2 border-b-hair border-border py-2 last:border-b-0"
            >
              <span className="flex min-w-0 flex-1 flex-col justify-center px-2">
                <code className="truncate font-machine text-t-body text-ink-hi">
                  {inv.token.slice(0, 8)}…
                </code>
                <span className="text-t-sm text-ink-mid">
                  Created {fmt(inv.createdAt)} · expires {fmt(inv.expiresAt)}
                </span>
              </span>
              <button
                type="button"
                onClick={() => revoke(inv.token)}
                disabled={busy || !online}
                data-testid="trip-invites-revoke"
                aria-label={`Cancel invite ${inv.token.slice(0, 8)}, created ${fmt(inv.createdAt)}`}
                className="btn btn--2 btn--danger min-w-tap px-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
