import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calculateCollectionMetricsSnapshot,
  calculateCollectionRatePercent,
  getCollectionMetrics,
  resolveAccraPeriodBounds,
} from '../../modules/analytics/service.js';
import {
  calculateLoanOverduePesewas,
  computeWeeklyCollectionSummary,
} from '../../modules/dashboard/financial-overview.js';
import { calculateAgingAndParExposure } from '../../modules/enterprise/service.js';
import {
  __resetExpensesForTests,
  createExpense,
  getExpenseSummary,
  reviewExpense,
} from '../../modules/expenses/service.js';
import { buildFinancialLedgerReport } from '../../domain/reports/financial-ledger.js';
import * as dbClient from '../../db/client.js';
import * as paymentRepo from '../../repositories/payment.repository.js';
import * as scheduleRepo from '../../repositories/loan-schedule.repository.js';

describe('Phase 2B financial integrity regression suite', () => {
  describe('Expected collections & collection rate', () => {
    it('handles no scheduled payments and zero expected without defaulting to 100%', () => {
      const snap = calculateCollectionMetricsSnapshot({
        period: 'DAILY',
        scope: 'ORGANISATION',
        scopeId: 'org',
        scopeLabel: 'Org',
        startIso: '2026-08-10',
        endIso: '2026-08-10',
        payments: [],
        schedules: [],
      });
      expect(snap.expectedPesewas).toBe(0);
      expect(snap.collectedPesewas).toBe(0);
      expect(snap.collectionRatePercent).toBe(0);

      expect(calculateCollectionRatePercent(0, 0)).toBe(0);
      expect(calculateCollectionRatePercent(5_000, 0)).toBe(0);
      expect(calculateCollectionRatePercent(0, 10_000)).toBe(0);
      expect(calculateCollectionRatePercent(10_000, 10_000)).toBe(100);
      expect(calculateCollectionRatePercent(5_000, 10_000)).toBe(50);
      expect(calculateCollectionRatePercent(15_000, 10_000)).toBe(150);
    });

    it('calculates independent expected vs collected across due, partial, cancelled, and reversed', () => {
      const snap = calculateCollectionMetricsSnapshot({
        period: 'WEEKLY',
        scope: 'ORGANISATION',
        scopeId: 'org',
        scopeLabel: 'Org',
        startIso: '2026-08-03',
        endIso: '2026-08-09',
        schedules: [
          { dueDate: '2026-08-04', amountPesewas: 10_000, status: 'PAID' },
          { dueDate: '2026-08-05', amountPesewas: 10_000, status: 'PENDING' },
          { dueDate: '2026-08-06', amountPesewas: 10_000, status: 'SKIPPED' },
          { dueDate: '2026-08-07', amountPesewas: 10_000, status: 'PENDING', loanEligible: false },
        ],
        payments: [
          { paymentDate: '2026-08-04', amountPesewas: 10_000, status: 'CONFIRMED' },
          { paymentDate: '2026-08-05', amountPesewas: 5_000, status: 'CONFIRMED' },
          { paymentDate: '2026-08-05', amountPesewas: 10_000, status: 'PENDING_SYNC' },
          { paymentDate: '2026-08-05', amountPesewas: 10_000, status: 'PENDING' },
          { paymentDate: '2026-08-05', amountPesewas: 10_000, status: 'FAILED' },
          { paymentDate: '2026-08-05', amountPesewas: 10_000, status: 'REVERSED' },
          { paymentDate: '2026-08-05', amountPesewas: 10_000, status: 'REJECTED' },
        ],
      });

      expect(snap.expectedPesewas).toBe(20_000);
      expect(snap.collectedPesewas).toBe(15_000);
      expect(snap.collectionRatePercent).toBe(75);
      expect(snap.transactionCount).toBe(2);
    });

    it('handles month and year boundary reporting periods in Africa/Accra', () => {
      const monthCross = resolveAccraPeriodBounds('WEEKLY', '2026-03-03');
      expect(monthCross.startIso).toBe('2026-02-25');
      expect(monthCross.endIso).toBe('2026-03-03');

      const yearCross = resolveAccraPeriodBounds('WEEKLY', '2027-01-03');
      expect(yearCross.startIso).toBe('2026-12-28');
      expect(yearCross.endIso).toBe('2027-01-03');
    });

    it('queries SQL schedule and payment repositories independently when DB is enabled', async () => {
      const dbSpy = vi.spyOn(dbClient, 'isDatabaseEnabled').mockReturnValue(true);
      const schedSpy = vi.spyOn(scheduleRepo, 'sumScheduledDueInRangePesewas').mockResolvedValue(40_000);
      const paySumSpy = vi.spyOn(paymentRepo, 'sumConfirmedPaymentsInPaymentDateRangePesewas').mockResolvedValue(30_000);
      const payCntSpy = vi.spyOn(paymentRepo, 'countConfirmedPaymentsInPaymentDateRange').mockResolvedValue(3);

      try {
        const res = await getCollectionMetrics({
          period: 'WEEKLY',
          referenceDate: '2026-08-15',
        });
        expect(res.organisationTotal.expectedPesewas).toBe(40_000);
        expect(res.organisationTotal.collectedPesewas).toBe(30_000);
        expect(res.organisationTotal.collectionRatePercent).toBe(75);
        expect(res.organisationTotal.transactionCount).toBe(3);
      } finally {
        payCntSpy.mockRestore();
        paySumSpy.mockRestore();
        schedSpy.mockRestore();
        dbSpy.mockRestore();
      }
    });
  });

  describe('Overdue balances', () => {
    it('covers active, defaulted, partial, reversed, capped, and closed loans', () => {
      const today = '2026-08-20';

      // Active loan with no missed instalments
      expect(
        calculateLoanOverduePesewas({
          externalStatus: 'ACTIVE',
          loanBalancePesewas: 50_000,
          scheduleWeeks: [{ dueDate: '2026-08-21', status: 'PENDING', amountPesewas: 10_000 }],
          todayIso: today,
        }),
      ).toBe(0);

      // Active loan with missed + past-due pending (e.g. after payment reversal) + PAID older week
      expect(
        calculateLoanOverduePesewas({
          externalStatus: 'ACTIVE',
          loanBalancePesewas: 50_000,
          scheduleWeeks: [
            { dueDate: '2026-07-30', status: 'PAID', amountPesewas: 10_000 },
            { dueDate: '2026-08-06', status: 'MISSED', amountPesewas: 10_000 },
            { dueDate: '2026-08-13', status: 'PENDING', amountPesewas: 10_000 },
            { dueDate: '2026-08-20', status: 'PENDING', amountPesewas: 10_000 },
          ],
          todayIso: today,
        }),
      ).toBe(20_000);

      // Partially paid overdue instalment contributes only remaining unpaid amount; fully paid contributes 0
      expect(
        calculateLoanOverduePesewas({
          externalStatus: 'ACTIVE',
          loanBalancePesewas: 50_000,
          scheduleWeeks: [
            { dueDate: '2026-08-06', status: 'OVERDUE', amountPesewas: 10_000, paidPesewas: 4_000 },
            { dueDate: '2026-08-13', status: 'OVERDUE', amountPesewas: 10_000, paidPesewas: 10_000 },
          ],
          todayIso: today,
        }),
      ).toBe(6_000);

      // Overdue instalments exceed remaining loanBalance -> capped at loanBalance
      expect(
        calculateLoanOverduePesewas({
          externalStatus: 'ACTIVE',
          loanBalancePesewas: 12_000,
          scheduleWeeks: [
            { dueDate: '2026-08-06', status: 'MISSED', amountPesewas: 10_000 },
            { dueDate: '2026-08-13', status: 'MISSED', amountPesewas: 10_000 },
          ],
          todayIso: today,
        }),
      ).toBe(12_000);

      // Defaulted loan with outstanding balance and no schedule rows
      expect(
        calculateLoanOverduePesewas({
          externalStatus: 'DEFAULTED',
          loanBalancePesewas: 35_000,
          scheduleWeeks: [],
          todayIso: today,
        }),
      ).toBe(35_000);

      // Closed loan -> 0
      expect(
        calculateLoanOverduePesewas({
          externalStatus: 'COMPLETED',
          loanBalancePesewas: 0,
          scheduleWeeks: [{ dueDate: '2026-08-06', status: 'MISSED', amountPesewas: 10_000 }],
          todayIso: today,
        }),
      ).toBe(0);
    });
  });

  describe('PAR30, PAR60, and PAR90 exposure', () => {
    it('nests exposure thresholds accurately across 29/30/60/90+ days, defaulted, and closed loans', () => {
      const today = '2026-09-30';
      const { par } = calculateAgingAndParExposure(
        [
          { id: 'l-29', borrowerId: 'b1', externalStatus: 'ACTIVE', outstandingPesewas: 10_000 },
          { id: 'l-30', borrowerId: 'b2', externalStatus: 'ACTIVE', outstandingPesewas: 20_000 },
          { id: 'l-60', borrowerId: 'b3', externalStatus: 'ACTIVE', outstandingPesewas: 30_000 },
          { id: 'l-90', borrowerId: 'b4', externalStatus: 'DEFAULTED', outstandingPesewas: 40_000 },
          { id: 'l-closed', borrowerId: 'b5', externalStatus: 'COMPLETED', outstandingPesewas: 0 },
        ],
        [
          { loanId: 'l-29', dueDate: '2026-09-01', status: 'MISSED' }, // 29 days
          { loanId: 'l-30', dueDate: '2026-07-01', status: 'PAID' }, // Paid older week must be ignored
          { loanId: 'l-30', dueDate: '2026-08-31', status: 'OVERDUE' }, // 30 days (oldest unpaid)
          { loanId: 'l-60', dueDate: '2026-08-01', status: 'MISSED' }, // 60 days
          // Multiple overdue weeks on l-90: exposure counted once (40_000)
          { loanId: 'l-90', dueDate: '2026-07-02', status: 'MISSED' }, // 90 days
          { loanId: 'l-90', dueDate: '2026-07-09', status: 'MISSED' },
        ],
        today,
      );

      expect(par.totalOutstandingPesewas).toBe(100_000);
      expect(par.par30Pesewas).toBe(90_000); // l-30 + l-60 + l-90
      expect(par.par60Pesewas).toBe(70_000); // l-60 + l-90
      expect(par.par90Pesewas).toBe(40_000); // l-90
      expect(par.par30Pesewas >= par.par60Pesewas).toBe(true);
      expect(par.par60Pesewas >= par.par90Pesewas).toBe(true);
    });
  });

  describe('Expenses summary status isolation', () => {
    beforeEach(() => {
      __resetExpensesForTests();
    });

    it('separates pending, approved, rejected, and submitted totals across Accra periods', async () => {
      const pending = await createExpense({
        category: 'FUEL',
        amountPesewas: 5_000,
        expenseDate: '2026-08-15',
        reason: 'Field fuel',
        recordedById: 'collector-1',
        recordedByName: 'Collector One',
      });
      const toApprove = await createExpense({
        category: 'TRANSPORT',
        amountPesewas: 12_000,
        expenseDate: '2026-08-15',
        reason: 'Bus fare',
        recordedById: 'collector-1',
        recordedByName: 'Collector One',
      });
      const toReject = await createExpense({
        category: 'AIRTIME',
        amountPesewas: 3_000,
        expenseDate: '2026-08-15',
        reason: 'Duplicate claim',
        recordedById: 'collector-1',
        recordedByName: 'Collector One',
      });

      await reviewExpense(toApprove.id, { status: 'APPROVED' }, 'admin-1');
      await reviewExpense(
        toReject.id,
        { status: 'REJECTED', reviewNote: 'Invalid receipt' },
        'admin-1',
      );

      expect(pending.status).toBe('PENDING');
      const summary = await getExpenseSummary({ referenceDate: '2026-08-15' });
      expect(summary.submittedPesewas).toBe(20_000);
      expect(summary.approvedPesewas).toBe(12_000);
      expect(summary.pendingPesewas).toBe(5_000);
      expect(summary.rejectedPesewas).toBe(3_000);
      expect(summary.todayPesewas).toBe(12_000);
      expect(summary.yearPesewas).toBe(12_000);
    });
  });

  describe('Financial ledger report', () => {
    it('includes disbursements and confirmed repayments while excluding reversed payments', () => {
      const report = buildFinancialLedgerReport(
        [
          {
            id: 'pay-1',
            borrowerId: 'b1',
            amountPesewas: 10_000,
            paymentDate: '2026-08-10',
            recordedAt: '2026-08-10T10:00:00.000Z',
            collectorId: 'col-1',
            status: 'CONFIRMED',
          },
          {
            id: 'pay-rev',
            borrowerId: 'b1',
            amountPesewas: 10_000,
            paymentDate: '2026-08-11',
            recordedAt: '2026-08-11T10:00:00.000Z',
            collectorId: 'col-1',
            status: 'REVERSED',
          },
          {
            id: 'pay-pending-sync',
            borrowerId: 'b1',
            amountPesewas: 10_000,
            paymentDate: '2026-08-12',
            recordedAt: '2026-08-12T10:00:00.000Z',
            collectorId: 'col-1',
            status: 'PENDING_SYNC',
          },
        ],
        { fromDate: '2026-08-01', toDate: '2026-08-31' },
        [
          {
            id: 'disb-1',
            loanId: 'l1',
            borrowerId: 'b1',
            amountPesewas: 100_000,
            disbursedByUserId: 'admin-1',
            disbursedAt: '2026-08-03T09:00:00.000Z',
          },
        ],
      );

      expect(report.rows).toHaveLength(2);
      expect(report.rows[0]?.type).toBe('REPAYMENT');
      expect(report.rows[1]?.type).toBe('DISBURSEMENT');
      expect(report.rows[1]?.amountPesewas).toBe(100_000);
    });
  });

  describe('Weekly dashboard collection rate semantics', () => {
    // 2026-08-19 is Wednesday (Sunday = 2026-08-16, Saturday = 2026-08-22).
    const schedules = [
      {
        dueDate: '2026-08-18', // Tuesday
        status: 'PAID',
        installmentPesewas: 100_000,
        loanExternalStatus: 'ACTIVE',
      },
      {
        dueDate: '2026-08-21', // Friday (future relative to Wednesday)
        status: 'PENDING',
        installmentPesewas: 150_000,
        loanExternalStatus: 'ACTIVE',
      },
      {
        dueDate: '2026-08-17', // Monday SKIPPED (must be excluded)
        status: 'SKIPPED',
        installmentPesewas: 50_000,
        loanExternalStatus: 'ACTIVE',
      },
    ];

    it('returns 100% on Wednesday when full week is GHc2,500, due to date is GHc1,000, and collected is GHc1,000', () => {
      const result = computeWeeklyCollectionSummary({
        referenceDateIso: '2026-08-19',
        schedules,
        payments: [
          { paymentDate: '2026-08-18', amountPesewas: 100_000, status: 'CONFIRMED' },
        ],
      });

      expect(result.weekStart).toBe('2026-08-16');
      expect(result.weekEnd).toBe('2026-08-22');
      expect(result.amountDueThisWeekPesewas).toBe(250_000);
      expect(result.amountDueToDatePesewas).toBe(100_000);
      expect(result.collectedThisWeekPesewas).toBe(100_000);
      expect(result.collectionRatePercent).toBe(100);
    });

    it('returns 50% on Wednesday when due to date is GHc1,000 and collected is GHc500', () => {
      const result = computeWeeklyCollectionSummary({
        referenceDateIso: '2026-08-19',
        schedules,
        payments: [
          { paymentDate: '2026-08-18', amountPesewas: 50_000, status: 'CONFIRMED' },
        ],
      });

      expect(result.amountDueThisWeekPesewas).toBe(250_000);
      expect(result.amountDueToDatePesewas).toBe(100_000);
      expect(result.collectionRatePercent).toBe(50);
    });

    it('does not let Friday future instalments affect Wednesday week-to-date denominator', () => {
      const withFriday = computeWeeklyCollectionSummary({
        referenceDateIso: '2026-08-19',
        schedules,
        payments: [{ paymentDate: '2026-08-18', amountPesewas: 50_000, status: 'CONFIRMED' }],
      });
      const withoutFriday = computeWeeklyCollectionSummary({
        referenceDateIso: '2026-08-19',
        schedules: schedules.filter((row) => row.dueDate !== '2026-08-21'),
        payments: [{ paymentDate: '2026-08-18', amountPesewas: 50_000, status: 'CONFIRMED' }],
      });

      expect(withFriday.amountDueToDatePesewas).toBe(withoutFriday.amountDueToDatePesewas);
      expect(withFriday.collectionRatePercent).toBe(withoutFriday.collectionRatePercent);
      expect(withFriday.amountDueThisWeekPesewas).toBe(250_000);
    });

    it('returns 0% when week-to-date expected amount is zero', () => {
      const result = computeWeeklyCollectionSummary({
        referenceDateIso: '2026-08-19',
        schedules: [
          {
            dueDate: '2026-08-21',
            status: 'PENDING',
            installmentPesewas: 150_000,
            loanExternalStatus: 'ACTIVE',
          },
        ],
        payments: [{ paymentDate: '2026-08-18', amountPesewas: 20_000, status: 'CONFIRMED' }],
      });

      expect(result.amountDueToDatePesewas).toBe(0);
      expect(result.amountDueThisWeekPesewas).toBe(150_000);
      expect(result.collectionRatePercent).toBe(0);
    });

    it('excludes REVERSED and PENDING_SYNC payments from confirmed collections', () => {
      const result = computeWeeklyCollectionSummary({
        referenceDateIso: '2026-08-19',
        schedules,
        payments: [
          { paymentDate: '2026-08-18', amountPesewas: 50_000, status: 'CONFIRMED' },
          { paymentDate: '2026-08-18', amountPesewas: 50_000, status: 'REVERSED' },
          { paymentDate: '2026-08-19', amountPesewas: 50_000, status: 'PENDING_SYNC' },
        ],
      });

      expect(result.collectedThisWeekPesewas).toBe(50_000);
      expect(result.collectionRatePercent).toBe(50);
    });
  });
});
