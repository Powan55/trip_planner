'use client';

// pattern (Next 15): `ssr:false` dynamic imports are only allowed in a client module — see
// app/settings/sections.tsx for the precedent. The trips hub is localStorage-only,
// so it has no meaningful server render; this island keeps its chunk out of every other route's
// First Load JS. Extracted from app/trips/page.tsx so the page can be a Server
// Component that exports per-route metadata.
import dynamic from 'next/dynamic';
import { isDemo } from '@/core/storage/gateway';

// One island for both, so the row under the hub never paints above it first.
export const TripsHub = dynamic(
  async () => {
    const [{ default: Hub }, { default: DemoPanel, DemoRow }] = await Promise.all([
      import('@/components/trips-hub'),
      import('@/components/demo-panel'),
    ]);
    if (isDemo()) return DemoPanel;
    return function TripsHubAndDemo() {
      return (
        <>
          <Hub />
          <DemoRow />
        </>
      );
    };
  },
  { ssr: false },
);
