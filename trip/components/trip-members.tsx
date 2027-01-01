'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useActiveTraveler } from '@/hooks/use-active-traveler';
import { useOnline } from '@/hooks/use-online';
import { wasTripCreatedHere } from '@/core/storage/gateway';
import { personName, useTripPeople } from '@/lib/trip-people';
import type { MemberWriteResult, TripRole, TripRosterRead } from '@/lib/trips-remote';
import TripInvites from '@/components/trip-invites';
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog';

/** What the view says while there is no member list to show. */
const NOTES = {
  loading: 'Loading the members…',
  absent: 'This trip isn’t on the server yet. Open it once with a connection, then invite people.',
  open: 'This trip has no member list, so it can’t use invite links. Anyone who already has its link can open it.',
  denied: 'You’re not on this trip’s member list. Ask an owner for an invite link.',
  unknown: 'Couldn’t load the members. Check your connection and try again.',
} as const;
/** A trip that never reached the server is refused like one you are not on. */
const DENIED_CREATOR =
  'You can’t open this trip’s members. If you just made it, open it once with a connection. If you were removed, ask an owner for an invite link.';

/**
 * One trip's invite links and members, for any trip on the list. The rules decide who may do what;
 * this only hides what they would refuse, and says so when they refuse anyway.
 */
export default function TripMembers({ tripId }: { tripId: string }) {
  const [uid, setUid] = useState('');
  const [read, setRead] = useState<TripRosterRead | { state: 'loading' }>({ state: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // After leaving, the list can no longer be read, so the view says what happened instead (#859).
  const [left, setLeft] = useState(false);
  const online = useOnline();
  const { traveler } = useActiveTraveler();
  const { names } = useTripPeople(tripId);

  const load = async () => {
    try {
      const [{ getRemote }, { fetchTripMembers }] = await Promise.all([
        import('@/lib/firebase-remote'),
        import('@/lib/trips-remote'),
      ]);
      const [next, remote] = await Promise.all([fetchTripMembers(tripId), getRemote()]);
      setUid(remote.uid);
      setRead(next);
      if (next.state !== 'roster') return;
      void import('@/lib/people-remote')
        .then(({ syncTripPeople }) => syncTripPeople(tripId))
        .catch(() => {
          /* the list falls back to short ids */
        });
    } catch {
      setRead({ state: 'unknown' });
    }
  };
  const retry = () => {
    setRead({ state: 'loading' });
    void load();
  };

  // Also once the connection is back, unless the list is already there.
  useEffect(() => {
    if (online && read.state !== 'roster') retry();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripId, online]);

  const run = async (
    write: (remote: typeof import('@/lib/trips-remote')) => Promise<MemberWriteResult>,
    denied: string,
    done: () => unknown,
  ) => {
    if (busy) return;
    setError(null);
    setStatus(null);
    // The connection can go while a confirm is open, and an offline write never settles.
    if (!online) return setError('You need a connection to change the members.');
    setBusy(true);
    try {
      const result = await write(await import('@/lib/trips-remote'));
      if (result === 'ok') await done();
      else setError(result === 'denied' ? denied : 'That didn’t work. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };
  const reload = (said: string) => () => {
    setStatus(said);
    return load();
  };

  const remove = (id: string) =>
    run(
      (remote) => remote.removeTripMember(tripId, id),
      'Only an owner can remove someone.',
      reload(
        'Removed from the member list. They can’t open this trip unless they use an invite link.',
      ),
    );
  const changeRole = (id: string, role: TripRole) =>
    run(
      (remote) => remote.setTripMemberRole(tripId, id, role),
      'Only an owner can change who owns this trip.',
      reload(
        role === 'owner'
          ? 'Made an owner. They can now invite and remove people too.'
          : 'You’re a member now. The other owner manages this trip.',
      ),
    );
  const leave = () =>
    run(
      (remote) => remote.leaveTrip(tripId, uid),
      'You’re the only owner. Make someone else an owner first, then leave.',
      () => setLeft(true),
    );

  if (left) {
    return (
      <p role="status" data-testid="settings-access-left" className="text-t-body text-ink-mid">
        You left this trip and can no longer open it. To take it off your list too, forget it on the
        Trips page. An owner can invite you back.
      </p>
    );
  }

  const members = read.state === 'roster' ? read.members : {};
  const myRole = members[uid];
  const ownerCount = Object.values(members).filter((r) => r === 'owner').length;
  const nameOf = (id: string) => (id === uid ? personName(traveler?.name) : names.get(id)) || '';
  const roster = Object.entries(members);
  const people = roster.map(([id, role]) => {
    const name = nameOf(id);
    const short = id.slice(0, 8);
    // No name, or a name someone else here has too.
    const showShort =
      !name || roster.filter(([other]) => nameOf(other).toLowerCase() === name.toLowerCase()).length > 1;
    return { id, role, name, short, showShort, who: !name ? `member ${short}` : showShort ? `${name} (${short})` : name };
  });
  const off = busy || !online;

  return (
    <div className="flex flex-col gap-4" data-testid="settings-access-card">
      {!online && (
        <p
          role="alert"
          data-testid="settings-access-offline"
          className="err flex items-center gap-2 border-hair border-border bg-surface-raised px-gut py-3 text-t-body font-medium"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          You need a connection to {myRole === 'member' ? 'leave this trip' : 'invite someone'}.
        </p>
      )}

      {/* Always mounted, so what follows "Loading" is announced. */}
      <div role="status" className="empty:hidden">
        {read.state !== 'roster' && online && (
          <p data-testid={`settings-access-${read.state}`} className="max-w-2xl text-t-body text-ink-mid">
            {read.state === 'denied' && wasTripCreatedHere(tripId) ? DENIED_CREATOR : NOTES[read.state]}
          </p>
        )}
      </div>
      {read.state === 'unknown' && online && (
        <button type="button" onClick={retry} data-testid="settings-access-retry" className="btn btn--2 self-start px-4">
          Try again
        </button>
      )}

      {myRole === 'owner' && <TripInvites tripId={tripId} />}

      {read.state === 'roster' && (
        <div className="border-hair border-border bg-surface-raised px-gut py-4">
          <h3 className="pr pr--l text-ink-hi">Members</h3>
          {myRole === 'member' && (
            <p data-testid="settings-access-ask" className="mt-1 text-t-body text-ink-mid">
              Ask an owner to invite someone.
            </p>
          )}
          <ul data-testid="settings-access-list" className="mt-3 flex flex-col gap-2">
            {people.map(({ id, role, name, short, showShort, who }) => (
              <li
                key={id}
                data-testid="settings-access-row"
                className="flex min-h-tap flex-wrap items-center gap-2 border-b-hair border-border py-2 last:border-b-0"
              >
                <span className="flex min-h-tap min-w-0 flex-1 flex-col justify-center px-2">
                  <span className="flex min-w-0 gap-2 text-t-body text-ink-hi">
                    {name && (
                      <span data-testid="settings-access-name" className="truncate">
                        {name}
                      </span>
                    )}
                    {showShort && <code className="shrink-0 font-machine">{short}…</code>}
                  </span>
                  <span className="text-t-sm text-ink-mid">
                    {role === 'owner' ? 'Owner' : 'Member'}
                    {id === uid ? ' · You' : ''}
                  </span>
                </span>
                {myRole === 'owner' && role !== 'owner' && (
                  <Confirm
                    testId="settings-access-promote"
                    disabled={off}
                    className="btn btn--2 px-3"
                    label={`Make owner: ${who}`}
                    trigger="Make owner"
                    title={`Make ${name ? `${name} (${short})` : who} an owner?`}
                    action="Make owner"
                    onConfirm={() => changeRole(id, 'owner')}
                  >
                    They will be able to invite and remove people and make other owners, the same as
                    you. You stay an owner until you step down.
                  </Confirm>
                )}
                {myRole === 'owner' && id === uid && ownerCount > 1 && (
                  <Confirm
                    testId="settings-access-stepdown"
                    disabled={off}
                    className="btn btn--2 px-3"
                    trigger="Step down"
                    title="Step down as owner?"
                    action="Step down"
                    danger
                    onConfirm={() => changeRole(id, 'member')}
                  >
                    You become a member. You can still use the trip, but you can no longer invite or
                    remove people, and only another owner can make you an owner again.
                  </Confirm>
                )}
                {myRole === 'owner' && id !== uid && (
                  <Confirm
                    testId="settings-access-remove"
                    disabled={off}
                    className="btn btn--2 btn--danger min-w-tap px-0"
                    label={`Remove ${who}`}
                    trigger={<X className="h-4 w-4" aria-hidden="true" />}
                    title={`Remove ${who}?`}
                    action="Remove"
                    danger
                    onConfirm={() => remove(id)}
                  >
                    This takes them off the member list. They can&rsquo;t open this trip again unless
                    they use an invite link.
                  </Confirm>
                )}
              </li>
            ))}
          </ul>
          <div aria-live="polite">
            {status && (
              <p data-testid="settings-access-status" className="mt-2 text-t-body text-ink-mid">
                {status}
              </p>
            )}
          </div>
          {error && (
            <p
              role="alert"
              data-testid="settings-access-error"
              className="err mt-2 flex items-center gap-2 text-t-body font-medium"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {error}
            </p>
          )}
        </div>
      )}

      {myRole && (myRole === 'member' || ownerCount > 1) && (
        <Confirm
          testId="settings-access-leave"
          disabled={off}
          className="btn btn--2 btn--danger self-start px-4"
          trigger="Leave this trip"
          title="Leave this trip?"
          action="Leave trip"
          danger
          onConfirm={leave}
        >
          You can no longer open the trip after this. What you added stays on it. To come back you
          need an invite link from an owner.
        </Confirm>
      )}
    </div>
  );
}

/** A button that asks first. */
function Confirm({
  testId,
  disabled,
  className,
  label,
  trigger,
  title,
  action,
  danger,
  onConfirm,
  children,
}: {
  testId: string;
  disabled: boolean;
  className: string;
  label?: string;
  trigger: React.ReactNode;
  title: string;
  action: string;
  danger?: boolean;
  onConfirm: () => unknown;
  children: React.ReactNode;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button type="button" disabled={disabled} data-testid={testId} aria-label={label} className={className}>
          {trigger}
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent
        className="rounded-r3 border-2 border-border bg-surface-low text-ink-hi"
        data-testid={`${testId}-dialog`}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-t-body text-ink-mid">{children}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid={`${testId}-cancel`}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            data-testid={`${testId}-confirm`}
            onClick={() => void onConfirm()}
            className={danger ? 'btn btn--danger' : undefined}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
