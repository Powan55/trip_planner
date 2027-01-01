'use client';

// `ssr: false` is only allowed in a client module, and the budget lives in localStorage.
import dynamic from 'next/dynamic';
import SectionSkeleton from '@/components/section-skeleton';

export const BudgetPanel = dynamic(() => import('@/components/budget-panel'), {
  ssr: false,
  loading: () => <SectionSkeleton height="28rem" count={2} contentClassName="max-w-5xl" />,
});
