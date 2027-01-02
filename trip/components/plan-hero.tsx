import PageHero from '@/components/page-hero';

/**
 * PlanHero — compact masthead so the selected day's composer lands in the first screen (#920).
 * Below `md` the tab bar already says where you are, so there the title is for screen readers.
 * No subtitle: the planner heading below carries the same line, and it was the repeated intro
 * that pushed the day workspace under the fold. The `!` classes beat PageHero's tier-3 padding,
 * which is concatenated rather than merged.
 */
export default function PlanHero() {
  return (
    <PageHero
      variant="plan"
      title="Trip Planner"
      className="md:!pb-2 max-md:sr-only"
      panelClassName="max-md:border-0 max-md:p-0 md:px-6 md:py-4"
    />
  );
}
