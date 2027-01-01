import Link from 'next/link';

const LISTS = [
  { label: 'Packing', href: '/lists/' },
  { label: 'Documents', href: '/lists/documents/' },
];

/** The two links under the title on both Lists pages. */
export default function ListsNav({ current }: { current: string }) {
  return (
    <nav aria-label="Lists" className="mx-auto mb-8 flex w-full max-w-3xl gap-2 px-gut print:hidden">
      {LISTS.map(({ label, href }) => (
        <Link
          key={href}
          href={href}
          aria-current={href === current ? 'page' : undefined}
          data-testid={`lists-nav-${label.toLowerCase()}`}
          // The border exists only on the current link: forced colours would paint a transparent one.
          className={`inline-flex min-h-tap items-center px-3 text-t-body font-semibold no-underline ${
            href === current ? 'border-b-[3px] border-current text-ink-hi' : 'pb-[3px] text-ink-mid hover:text-ink-hi'
          }`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
