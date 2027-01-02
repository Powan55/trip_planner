import { parseTripToken } from '@/core/trips/registry';

const TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isInviteToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_RE.test(token);
}

/**
 * The query that opens a pasted invite link on this site, or null when there is no whole invite in
 * it. The link may sit inside a message. Its host is dropped, so a paste never leads off the site.
 */
export function inviteQuery(pasted: string): string | null {
  try {
    const params = new URL(pasted.match(/https?:\/\/\S+/)?.[0] ?? '').searchParams;
    const trip = params.get('trip')?.trim() ?? '';
    // A uuid is 36 long; the rest is the message's own punctuation.
    const invite = params.get('invite')?.trim().slice(0, 36);
    if (!parseTripToken(trip) || !isInviteToken(invite)) return null;
    return `?${new URLSearchParams({ trip, invite })}`;
  } catch {
    return null; // no link in it
  }
}
