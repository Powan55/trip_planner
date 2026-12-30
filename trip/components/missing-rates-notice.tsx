import Link from 'next/link';
import { missingRatesText, type CurrencyCode } from '@/core/budget/model';

/** What `missingRates` leaves out of a figure, and where to fix it. */
export default function MissingRatesNotice({ codes, loading }: { codes: readonly CurrencyCode[]; loading: boolean }) {
  if (loading) return 'Getting rates';
  return (
    <>
      {missingRatesText(codes)} Type one in{' '}
      <Link
        href="/settings/"
        className="rounded-r1 underline underline-offset-2 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Settings
      </Link>
      .
    </>
  );
}
