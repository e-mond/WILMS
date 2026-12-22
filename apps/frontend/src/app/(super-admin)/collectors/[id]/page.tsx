import { PageShell } from '@/components/layout/PageShell';
import { CollectorProfilePanel } from '@/features/collector-management/components/CollectorProfilePanel';

interface CollectorProfilePageProps {
  params: Promise<{ id: string }>;
}

export default async function CollectorProfilePage({ params }: CollectorProfilePageProps) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <CollectorProfilePanel collectorId={id} />
    </PageShell>
  );
}
