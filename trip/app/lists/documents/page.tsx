// DOCUMENTS & READINESS CHECKLIST: a critical-documents checklist (passport / visa /
// insurance / tickets / vaccination / cards …) plus a day-zero readiness section (pre-departure),
// `core/docs/model.ts`, persisted via the gateway (key 25) AND synced across travelers (
// `lib/docs-remote.ts`). NOT the same as the PACKING checklist (`/lists`, clothing/gear) — this is
// DOCUMENTS + departure readiness. The island is lazy + ssr:false, mirroring app/lists/sections.tsx;
// this Server Component page exports metadata. Reached from the links under the title on `/lists`, a
// direct URL or the command palette's "Documents" entry.
import PageHeader from '@/components/page-header';
import DefaultTripOnly from '@/components/default-trip-only';
import GuideCards from '@/components/guide-cards';
import ListsNav from '@/components/lists-nav';
import { DocsChecklist, PreflightChecks } from './sections';

export const metadata = {
  title: 'Documents & Readiness · Trip Journey',
  description:
    'Critical travel documents and a day-zero readiness checklist for your trip — check off as you go, saved on this device and synced across your travelers.',
};

export default function DocumentsPage() {
  return (
    <main className="min-h-screen bg-surface">
      <PageHeader
        eyebrow="Before you fly"
        title="Documents & Readiness"
        description="Your critical travel documents and day-zero departure checklist — tick each one off as it's handled. Saved on this device and synced across your travelers."
        className="max-w-3xl"
      />
      <ListsNav current="/lists/documents/" />
      <DocsChecklist />
      {/* #20 — the machine-checked half of "am I ready?", below the human-attested list it
          complements (same page, same moment: the evening before flying). */}
      <PreflightChecks />
      <DefaultTripOnly quiet>
        <GuideCards id="checklist-setup" title="Set up before you fly" />
      </DefaultTripOnly>
    </main>
  );
}
