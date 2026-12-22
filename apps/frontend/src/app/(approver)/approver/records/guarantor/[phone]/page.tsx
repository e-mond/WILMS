import { PageShell } from '@/components/layout/PageShell';
import { GuarantorRecordPanel } from '@/features/records/components/GuarantorRecordPanel';

export default async function ApproverGuarantorRecordFilePage({ params }: { params: Promise<{ phone: string }> }) {
  const { phone } = await params;
  return (
    <PageShell variant="executive">
      <GuarantorRecordPanel phoneKey={phone} />
    </PageShell>
  );
}
