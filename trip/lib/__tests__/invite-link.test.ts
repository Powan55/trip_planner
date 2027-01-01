import { describe, it, expect } from 'vitest';
import { inviteQuery } from '@/lib/invite-link';

const TRIP = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const INVITE = '0f8b6c2e-1d3a-4b5c-8d7e-9f0a1b2c3d4e';
const LINK = `https://powan55.github.io/trip_planner/?trip=${TRIP}&invite=${INVITE}`;
const QUERY = `?trip=${TRIP}&invite=${INVITE}`;

describe('inviteQuery', () => {
  it.each([
    ['the link', LINK],
    ['the link with space around it', `  ${LINK}\n`],
    ['the link in a message', `Come with us! (${LINK}). See you`],
    ['a link from another address, kept to this site', LINK.replace('powan55.github.io', 'example.com')],
  ])('accepts %s', (_l, text) => {
    expect(inviteQuery(text)).toBe(QUERY);
  });

  it.each([
    ['nothing', ''],
    ['a trip id alone', TRIP],
    ['a link without an invite', LINK.split('&')[0]],
    ['a link cut short', LINK.slice(0, -3)],
    ['an invite without a trip', `https://x.test/?invite=${INVITE}`],
    ['a trip id that is a path', `https://x.test/?trip=a%2Fb&invite=${INVITE}`],
    ['a broken address', 'https://[oops'],
    ['another scheme', LINK.replace('https:', 'javascript:')],
  ])('refuses %s', (_l, text) => {
    expect(inviteQuery(text)).toBeNull();
  });
});
