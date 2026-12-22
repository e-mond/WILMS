import { PageShell } from '@/components/layout/PageShell';
import { LoanDetailPanel } from '@/features/loan-management/components/LoanDetailPanel';

interface LoanDetailPageProps {
  params: Promise<{
    id: string;
  }>;
}

export default async function LoanDetailPage({ params }: LoanDetailPageProps) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <LoanDetailPanel loanId={id} />
    </PageShell>
  );
}
