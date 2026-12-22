import { PageShell } from '@/components/layout/PageShell';
import { GroupCollectionSheet } from '@/features/payment-collection/components/GroupCollectionSheet';

interface GroupCollectionSheetPageProps {
  params: Promise<{ id: string }>;
}

export default async function GroupCollectionSheetPage({ params }: GroupCollectionSheetPageProps) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <GroupCollectionSheet groupId={id} />
    </PageShell>
  );
}
