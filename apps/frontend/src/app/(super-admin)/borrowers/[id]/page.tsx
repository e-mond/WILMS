import { PageShell } from '@/components/layout/PageShell';
import { BorrowerProfilePanel } from '@/features/borrower-management/components/BorrowerProfilePanel';

interface BorrowerProfilePageProps {
  params: Promise<{
    id: string;
  }>;
}

export default async function BorrowerProfilePage({ params }: BorrowerProfilePageProps) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <BorrowerProfilePanel borrowerId={id} />
    </PageShell>
  );
}
