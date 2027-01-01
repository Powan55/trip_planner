'use client';

// pattern (Next 15): `ssr:false` dynamic imports are only allowed in a client module —
// see app/journal/sections.tsx / app/safety/sections.tsx for the precedent. The settings panel
// is localStorage-only, so it has no meaningful server render.
import dynamic from 'next/dynamic';
import SectionSkeleton from '@/components/section-skeleton';
import { isDemo } from '@/core/storage/gateway';

// The demo has no settings: its panel takes the card's place, and nothing follows it.
export const IceCard = dynamic(() => (isDemo() ? import('@/components/demo-panel') : import('@/components/ice-card')), { ssr: false });

export const Settings = dynamic(async () => (isDemo() ? { default: () => null } : import('@/components/settings-panel')), {
  ssr: false,
  loading: () => <SectionSkeleton height="40rem" count={3} contentClassName="max-w-5xl" />,
});
