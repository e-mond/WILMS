import { listPayments } from '../../db/persistence.js';
import { isDatabaseEnabled } from '../../db/client.js';
import { addDaysIso, localIsoDate } from '../../domain/reconciliation/weekday.js';
import * as paymentRepo from '../../repositories/payment.repository.js';
import * as scheduleRepo from '../../repositories/loan-schedule.repository.js';

export interface CollectionMetricsQuery {
  period: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY';
  scope?: 'COLLECTOR' | 'GROUP' | 'REGION' | 'ZONE' | 'POOL' | 'ORGANISATION';
  scopeId?: string;
  referenceDate?: string;
}

export interface CollectionMetricSnapshot {
  period: CollectionMetricsQuery['period'];
  scope: NonNullable<CollectionMetricsQuery['scope']> | 'ORGANISATION';
  scopeId: string;
  scopeLabel: string;
  expectedPesewas: number;
  collectedPesewas: number;
  collectionRatePercent: number;
  transactionCount: number;
  periodStart: string;
  periodEnd: string;
}

export interface CollectionMetricsResponse {
  metrics: CollectionMetricSnapshot[];
  organisationTotal: CollectionMetricSnapshot;
}

export interface ScheduledDueInput {
  dueDate: string;
  amountPesewas: number;
  status: string;
  loanEligible?: boolean;
  collectorId?: string;
}

export function resolveAccraPeriodBounds(
  period: CollectionMetricsQuery['period'],
  referenceDateIso: string,
): { startIso: string; endIso: string; start: Date; end: Date } {
  const endIso = referenceDateIso;
  const year = Number(referenceDateIso.slice(0, 4));
  const month = Number(referenceDateIso.slice(5, 7));

  let startIso = endIso;
  switch (period) {
    case 'WEEKLY':
      startIso = addDaysIso(endIso, -6);
      break;
    case 'MONTHLY':
      startIso = `${referenceDateIso.slice(0, 7)}-01`;
      break;
    case 'QUARTERLY': {
      const quarterStartMonth = Math.floor((month - 1) / 3) * 3 + 1;
      startIso = `${year}-${String(quarterStartMonth).padStart(2, '0')}-01`;
      break;
    }
    case 'YEARLY':
      startIso = `${year}-01-01`;
      break;
    default:
      startIso = endIso;
  }

  return {
    startIso,
    endIso,
    start: new Date(`${startIso}T00:00:00.000Z`),
    end: new Date(`${endIso}T23:59:59.999Z`),
  };
}

export function calculateCollectionRatePercent(
  collectedPesewas: number,
  expectedPesewas: number,
): number {
  if (expectedPesewas <= 0) {
    return 0;
  }
  return Math.round((collectedPesewas / expectedPesewas) * 100);
}

export function calculateCollectionMetricsSnapshot(input: {
  period: CollectionMetricsQuery['period'];
  scope: CollectionMetricSnapshot['scope'];
  scopeId: string;
  scopeLabel: string;
  startIso: string;
  endIso: string;
  payments: Array<{
    paymentDate: string;
    amountPesewas: number;
    status?: string;
    collectorId?: string;
  }>;
  schedules?: ScheduledDueInput[];
  collectorId?: string;
}): CollectionMetricSnapshot {
  const filteredPayments = input.payments.filter((payment) => {
    if (payment.status !== undefined && payment.status !== 'CONFIRMED') {
      return false;
    }
    if (payment.paymentDate < input.startIso || payment.paymentDate > input.endIso) {
      return false;
    }
    if (input.collectorId && payment.collectorId !== input.collectorId) {
      return false;
    }
    return true;
  });

  const collectedPesewas = filteredPayments.reduce((sum, payment) => sum + payment.amountPesewas, 0);
  const expectedPesewas = (input.schedules ?? [])
    .filter((week) => {
      if (week.loanEligible === false) {
        return false;
      }
      if (week.status === 'SKIPPED' || week.status === 'CANCELLED') {
        return false;
      }
      if (week.dueDate < input.startIso || week.dueDate > input.endIso) {
        return false;
      }
      if (input.collectorId && week.collectorId && week.collectorId !== input.collectorId) {
        return false;
      }
      return true;
    })
    .reduce((sum, week) => sum + week.amountPesewas, 0);

  return {
    period: input.period,
    scope: input.scope,
    scopeId: input.scopeId,
    scopeLabel: input.scopeLabel,
    expectedPesewas,
    collectedPesewas,
    collectionRatePercent: calculateCollectionRatePercent(collectedPesewas, expectedPesewas),
    transactionCount: filteredPayments.length,
    periodStart: `${input.startIso}T00:00:00.000Z`,
    periodEnd: `${input.endIso}T23:59:59.999Z`,
  };
}

export async function getCollectionMetrics(
  query: CollectionMetricsQuery,
): Promise<CollectionMetricsResponse> {
  const referenceDateIso = query.referenceDate?.slice(0, 10) || localIsoDate();
  const { startIso, endIso, start, end } = resolveAccraPeriodBounds(query.period, referenceDateIso);
  const scope = query.scope ?? 'ORGANISATION';

  if (isDatabaseEnabled()) {
    const buildSqlSnapshot = (
      snapshotScope: CollectionMetricSnapshot['scope'],
      scopeId: string,
      scopeLabel: string,
      expected: number,
      collected: number,
      count: number,
    ): CollectionMetricSnapshot => ({
      period: query.period,
      scope: snapshotScope,
      scopeId,
      scopeLabel,
      expectedPesewas: expected,
      collectedPesewas: collected,
      collectionRatePercent: calculateCollectionRatePercent(collected, expected),
      transactionCount: count,
      periodStart: start.toISOString(),
      periodEnd: end.toISOString(),
    });

    const [orgExpected, orgCollected, orgCount] = await Promise.all([
      scheduleRepo.sumScheduledDueInRangePesewas(startIso, endIso),
      paymentRepo.sumConfirmedPaymentsInPaymentDateRangePesewas(startIso, endIso),
      paymentRepo.countConfirmedPaymentsInPaymentDateRange(startIso, endIso),
    ]);
    const organisationTotal = buildSqlSnapshot(
      'ORGANISATION',
      'organisation',
      'Organisation',
      orgExpected,
      orgCollected,
      orgCount,
    );

    if (scope === 'COLLECTOR' && query.scopeId) {
      const [expected, collected, count] = await Promise.all([
        scheduleRepo.sumScheduledDueInRangePesewas(startIso, endIso, {
          collectorId: query.scopeId,
        }),
        paymentRepo.sumConfirmedPaymentsInPaymentDateRangePesewas(startIso, endIso, {
          collectorId: query.scopeId,
        }),
        paymentRepo.countConfirmedPaymentsInPaymentDateRange(startIso, endIso, {
          collectorId: query.scopeId,
        }),
      ]);
      const collectorSnapshot = buildSqlSnapshot(
        'COLLECTOR',
        query.scopeId,
        query.scopeId,
        expected,
        collected,
        count,
      );
      return {
        metrics: [collectorSnapshot],
        organisationTotal,
      };
    }

    return {
      metrics: [organisationTotal],
      organisationTotal,
    };
  }

  const payments = await listPayments();
  const organisationTotal = calculateCollectionMetricsSnapshot({
    period: query.period,
    scope: 'ORGANISATION',
    scopeId: 'organisation',
    scopeLabel: 'Organisation',
    startIso,
    endIso,
    payments,
  });

  if (scope === 'COLLECTOR' && query.scopeId) {
    const collectorSnapshot = calculateCollectionMetricsSnapshot({
      period: query.period,
      scope: 'COLLECTOR',
      scopeId: query.scopeId,
      scopeLabel: query.scopeId,
      startIso,
      endIso,
      payments,
      collectorId: query.scopeId,
    });
    return { metrics: [collectorSnapshot], organisationTotal };
  }

  return { metrics: [organisationTotal], organisationTotal };
}
