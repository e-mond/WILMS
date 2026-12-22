import type { PaymentRecord } from '../../db/store.js';
import { formatGpsDisplaySummary } from '@wilms/shared-utils';

export interface FinancialLedgerReportParams {
  fromDate?: string;
  toDate?: string;
}

export interface FinancialLedgerDisbursementInput {
  id: string;
  loanId: string;
  borrowerId: string;
  amountPesewas: number;
  disbursedByUserId: string;
  disbursedAt: string;
}

export interface FinancialLedgerReportRow {
  id: string;
  type: 'REPAYMENT' | 'DISBURSEMENT';
  borrowerId: string;
  loanId?: string;
  amountPesewas: number;
  collectorId: string;
  recordedAt: string;
  gpsSummary?: string;
}

export interface FinancialLedgerReport {
  generatedAt: string;
  rows: FinancialLedgerReportRow[];
}

export type FinancialLedgerPaymentInput = PaymentRecord & {
  status?: string;
  loanId?: string;
};

export function buildFinancialLedgerReport(
  payments: FinancialLedgerPaymentInput[],
  params: FinancialLedgerReportParams = {},
  disbursements: FinancialLedgerDisbursementInput[] = [],
): FinancialLedgerReport {
  const repaymentRows: FinancialLedgerReportRow[] = payments
    .filter((payment) => {
      if (payment.status !== undefined && payment.status !== 'CONFIRMED') {
        return false;
      }
      const recordedDate = payment.paymentDate;
      if (params.fromDate && recordedDate < params.fromDate) {
        return false;
      }
      if (params.toDate && recordedDate > params.toDate) {
        return false;
      }
      return true;
    })
    .map((payment) => ({
      id: payment.id,
      type: 'REPAYMENT' as const,
      borrowerId: payment.borrowerId,
      loanId: payment.loanId,
      amountPesewas: payment.amountPesewas,
      collectorId: payment.collectorId,
      recordedAt: payment.recordedAt,
      gpsSummary: formatGpsDisplaySummary({
        ...payment.gps,
        source: payment.gps?.unavailable ? 'exception' : payment.gps ? 'device' : undefined,
      }),
    }));

  const disbursementRows: FinancialLedgerReportRow[] = disbursements
    .filter((entry) => {
      const disbursementDate = entry.disbursedAt.slice(0, 10);
      if (params.fromDate && disbursementDate < params.fromDate) {
        return false;
      }
      if (params.toDate && disbursementDate > params.toDate) {
        return false;
      }
      return true;
    })
    .map((entry) => ({
      id: entry.id,
      type: 'DISBURSEMENT' as const,
      borrowerId: entry.borrowerId,
      loanId: entry.loanId,
      amountPesewas: entry.amountPesewas,
      collectorId: entry.disbursedByUserId,
      recordedAt: entry.disbursedAt,
    }));

  const rows = [...repaymentRows, ...disbursementRows].sort((left, right) =>
    right.recordedAt.localeCompare(left.recordedAt),
  );

  return {
    generatedAt: new Date().toISOString(),
    rows,
  };
}
