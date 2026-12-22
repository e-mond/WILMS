import { PageShell } from '@/components/layout/PageShell';
import { PendingApplicationReview } from '@/features/approval-workflow/components/PendingApplicationReview';

export default async function PendingApplicationReviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <PendingApplicationReview borrowerId={id} />
    </PageShell>
  );
}
