import PageHeader from '@/components/page-header';

// MAP: the real MapLibre GL map, full-height treatment — the
// flex column stretches the section to fill at least the viewport so the map
// reads as the page's centerpiece (PageHeader is a <header>, so the
// [&>section]:flex-1 selector leaves it at natural height).
// (Next 15): the ssr:false MapSection island lives in ./sections (client
// module); this Server Component page exports metadata./ skeleton kept.
import { MapHeroSubtitle, MapSection } from './sections';

// Server Component: getActiveTrip() resolves off a localStorage pointer, always DEFAULT_TRIP_ID
// at build/SSR time (core/storage/gateway.ts), so a per-trip title here would just be wrong on
// custom trips rather than dynamic. Kept trip-neutral instead.
export const metadata = {
  title: 'Map · Trip Journey',
  description: 'Interactive trip map — attractions, food, photo spots, and hotels across your destinations, filterable by category.',
};

export default function MapPage() {
  return (
    <main className="min-h-screen bg-surface flex flex-col [&>section]:flex-1">
      {/* The page's <h1>; section components keep their own <h2>s. */}
      <PageHeader eyebrow="Explore" title="Trip Map" description={<MapHeroSubtitle />} tab />
      <MapSection />
    </main>
  );
}
