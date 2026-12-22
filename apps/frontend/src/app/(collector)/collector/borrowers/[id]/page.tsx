import { PageShell } from '@/components/layout/PageShell';
import { BorrowerProfilePanel } from '@/features/borrower-management/components/BorrowerProfilePanel';

interface CollectorBorrowerProfilePageProps {
  params: Promise<{
    id: string;
  }>;
}

export default async function CollectorBorrowerProfilePage({ params }: CollectorBorrowerProfilePageProps) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <BorrowerProfilePanel borrowerId={id} />
    </PageShell>
  );
}
