import PageHeader from '@/components/page-header';
import { BudgetPanel } from './sections';

export const metadata = {
  title: 'Money · Trip Journey',
  description: 'Set a budget, log what you spend, see your pace, and settle up with the people you travel with.',
};

export default function MoneyPage() {
  return (
    <main className="min-h-screen bg-surface max-md:pt-[14px]">
      <PageHeader
        eyebrow="Budget and expenses"
        title="Money"
        description="Set a budget, log what you spend, and see who owes whom."
        className="max-w-5xl"
        tab
      />
      <BudgetPanel />
    </main>
  );
}
