import { PageShell } from '@/components/layout/PageShell';
import { PaymentEntryPanel } from '@/features/payment-collection/components/PaymentEntryPanel';

interface PaymentEntryPageProps {
  params: Promise<{
    id: string;
  }>;
}

export default async function PaymentEntryPage({ params }: PaymentEntryPageProps) {
  const { id } = await params;
  return (
    <PageShell variant="executive">
      <PaymentEntryPanel borrowerId={id} />
    </PageShell>
  );
}
