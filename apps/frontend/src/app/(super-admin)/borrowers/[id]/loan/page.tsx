import { PageShell } from '@/components/layout/PageShell';
import { BorrowerLoanDetailPanel } from '@/features/loan-management/components/BorrowerLoanDetailPanel';

interface BorrowerLoanPageProps {
  params: Promise<{
    id: string;
  }>;
  searchParams: Promise<{
    loanId?: string;
  }>;
}

export default async function BorrowerLoanPage({ params, searchParams }: BorrowerLoanPageProps) {
  const { id } = await params;
  const { loanId } = await searchParams;
  return (
    <PageShell variant="executive">
      <BorrowerLoanDetailPanel borrowerId={id} loanId={loanId} />
    </PageShell>
  );
}
