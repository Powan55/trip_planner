// JOURNAL BROWSE: the journal is localStorage-only — the island is lazy +
// ssr:false, mirroring BudgetPanel on `/money`. Next 15: the
// ssr:false dynamic import lives in ./sections (a client module); this Server Component page
// exports metadata.
import PageHeader from '@/components/page-header';
import { JournalBrowse } from './sections';

export const metadata = {
  title: 'Journal · Trip Journey',
  description: 'Every trip day, in your own words — browse and edit your private journal entries, synced only to your own devices.',
};

export default function JournalPage() {
  return (
    <main className="min-h-screen bg-surface">
      <PageHeader
        title="Journal"
        eyebrow="Every day, in your words"
        description="Browse and edit every trip-day entry you've written — private to you, synced only to your own devices."
        className="max-w-3xl"
      />
      <JournalBrowse />
    </main>
  );
}
