// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import TravelArrivalToast from '@/components/travel-arrival-toast';
import { signIn, signOut } from '@/lib/token-auth';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn() }),
}));

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;

const toast = () => document.querySelector('[data-testid="travel-arrival-toast"]');

async function mount(): Promise<void> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<TravelArrivalToast />));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-20T06:00:00Z')); // inside the trip dates
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('the arrival toast, inside the trip dates', () => {
  it('stays hidden for a signed-out visitor', async () => {
    await mount();
    expect(toast()).toBeNull();
  });

  it('shows for a signed-in traveller', async () => {
    signIn('Alex');
    await mount();
    expect(toast()).not.toBeNull();
  });

  it('goes away on sign-out, without a reload', async () => {
    signIn('Alex');
    await mount();
    expect(toast()).not.toBeNull();
    await act(async () => signOut());
    expect(toast()).toBeNull();
  });
});
