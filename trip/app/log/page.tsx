// TRAVEL LOG: the person's own record, as opposed to a trip's. First the passport sheet (issue #5),
// then the form for the countries and cities visited before this app (issue #4). Two surfaces, one
// store (`core/places/visited.ts`, D-314).
//
// The sheet is the lifetime country count as a document rather than a number — one
// pressed stamp per country in `core/places/visited.ts`'s lifetime set (key 32, D-314), with the
// stamp landing on the visit that first counts a country.
//
// THE SHEET IS PARCHMENT in both themes (D-294, D-919): the
// tokens live in one block in app/globals.css beside the recipes that paint them. Every pairing on
// this page is measured in scripts/contrast-tokens.mjs — a light material dropped into a dark app
// takes the chrome's contrast assumptions with it, so the focus ring on the sheet is INK, not the
// app-wide marigold (the harness carries that as a guard that must keep failing).
//
// This Server Component owns the <h1>, the sheet and its copy so they are all in the
// prerendered HTML; the device-dependent half is the ssr:false islands in ./sections.
//
// Reached as a companion in `lib/nav-items.ts` (the `/more/` page + the desktop "More" menu), the
// command palette, or a direct URL. That catalog is pinned by `lib/__tests__/nav-items.test.ts`
// down to the exact label list, so moving this entry fails there.
import PageHeader from '@/components/page-header';
import { Reveal } from '@/components/reveal';
import { PassportStamps, VisitedPlaces } from './sections';

export const metadata = {
  title: 'Travel log · Trip Journey',
  description:
    'Every country you have been to, stamped into one page, and a place to add the ones from earlier trips.',
};

export default function LogPage() {
  return (
    <main className="min-h-screen bg-surface">
      <PageHeader
        eyebrow="Where you have been"
        title="Travel log"
        description="Add the countries and cities you had already been to before this trip, so your totals count a lifetime of travel and not just this one journey. Your visited places are kept on this device and survive clearing a trip or signing out."
        className="max-w-[880px]"
      />
      <div className="px-gutter pb-16">
        {/* The one entrance on this surface. `<Reveal>` is the canonical one and asks
            `entranceFor()` for the decision, so the tier gate, the once-per-session ledger
            and prefers-reduced-motion are all honoured without a second opinion here. */}
        <Reveal className="mx-auto max-w-[880px]">
          <section className="passport-page" aria-labelledby="passport-title">
            <div className="passport-page__body">
              <p className="pr" style={{ color: 'var(--paper-lo)' }}>
                Lifetime record &middot; page 01
              </p>
              {/* The one display line on the sheet stays in the SERIF, and that is the
                  parchment exception rather than an oversight: the machine face is the dark
                  field's instrument voice, and a passport's own title page is set in a book
                  face. Everything under it is machine type in the D-294 inks. */}
              <h2 id="passport-title" className="font-display text-editorial-lg mt-2">
                Passport
              </h2>
              <p
                className="mt-3 max-w-lg text-t-body leading-relaxed"
                style={{ color: 'var(--on-paper)' }}
              >
                One stamp for every country you have set foot in. Trip days stamp themselves as
                they arrive. Trips you finished or added count too.
              </p>
              <PassportStamps />
            </div>
          </section>
        </Reveal>
      </div>
      <VisitedPlaces />
    </main>
  );
}
