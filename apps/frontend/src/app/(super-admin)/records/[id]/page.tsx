import { PageShell } from '@/components/layout/PageShell';
import { RecordsFilePanel } from '@/features/records/components/RecordsFilePanel';

export default async function BorrowerRecordFilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <RecordsFilePanel borrowerId={id} />
    </PageShell>
  );
}
