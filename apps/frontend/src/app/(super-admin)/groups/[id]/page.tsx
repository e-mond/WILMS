import { PageShell } from '@/components/layout/PageShell';
import { GroupProfilePanel } from '@/features/group-management/components/GroupProfilePanel';

interface GroupProfilePageProps {
  params: Promise<{
    id: string;
  }>;
}

export default async function GroupProfilePage({ params }: GroupProfilePageProps) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <GroupProfilePanel groupId={id} />
    </PageShell>
  );
}
