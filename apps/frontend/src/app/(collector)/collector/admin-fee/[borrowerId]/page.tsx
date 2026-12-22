import { PageShell } from '@/components/layout/PageShell';
import { AdminFeeRecordingPanel } from '@/features/admin-fee/components/AdminFeeRecordingPanel';

interface AdminFeeBorrowerPageProps {
  params: Promise<{
    borrowerId: string;
  }>;
}

export default async function AdminFeeBorrowerPage({ params }: AdminFeeBorrowerPageProps) {
  const { borrowerId } = await params;
  return (
    <PageShell variant="executive">
      <AdminFeeRecordingPanel borrowerId={borrowerId} />
    </PageShell>
  );
}
